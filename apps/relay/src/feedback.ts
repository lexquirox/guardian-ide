/**
 * Opiniones de quienes usan Guardian (página principal): ideas, errores y comentarios.
 *
 * - Cualquiera puede enviar una opinión (sin cuenta). Límite por IP, trampa para bots y
 *   textos cortos. La IP nunca se guarda: solo un hash con sal para no contar dos votos.
 * - Transparencia: toda opinión se publica al momento con su estado (recibida, planeada,
 *   en curso, hecha o descartada) y la respuesta del equipo. Solo se oculta el spam o el abuso
 *   (estado «oculto»), y eso queda reflejado en el contador.
 * - Antes de mostrarla se ocultan correos, teléfonos, enlaces y cadenas con forma de clave.
 *   El administrador puede además reescribir el texto público.
 * - El correo de contacto (opcional) nunca se publica.
 * - Si hay token de GitHub (`guardar-token-github`), cada opinión se crea también como issue en
 *   el repositorio público, con el texto ya ocultado y sin el correo. El estado se sincroniza:
 *   hecha → cerrada como completada; descartada u oculta → cerrada como no planeada; tu
 *   respuesta se publica como comentario.
 * - Administración con una clave: solo se guarda su hash sha256 en el servidor
 *   (`guardian-relay.mjs crear-clave-opiniones` la genera y la muestra una sola vez).
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';

export type FeedbackKind = 'idea' | 'error' | 'comentario';
export type FeedbackStatus = 'nuevo' | 'planeado' | 'en-curso' | 'hecho' | 'descartado' | 'oculto';
const KINDS: FeedbackKind[] = ['idea', 'error', 'comentario'];
const STATUSES: FeedbackStatus[] = ['nuevo', 'planeado', 'en-curso', 'hecho', 'descartado', 'oculto'];
/** Todo es público salvo lo oculto por spam o abuso. */
const PUBLIC: FeedbackStatus[] = ['nuevo', 'planeado', 'en-curso', 'hecho', 'descartado'];

export interface FeedbackItem {
  id: string;
  kind: FeedbackKind;
  text: string;
  /** Texto que se publica (si el administrador lo reescribe). */
  publicText?: string;
  status: FeedbackStatus;
  /** Respuesta pública del equipo. */
  response?: string;
  /** Versión en la que quedó hecho (p. ej. 0.2.6). */
  doneIn?: string;
  contact?: string;
  appVersion?: string;
  platform?: string;
  votes: number;
  voters: string[];
  /** Issue en GitHub (si está configurado). */
  issueNumber?: number;
  issueUrl?: string;
  /** Último estado sincronizado con GitHub («open», «closed:completed», «closed:not_planned»). */
  issueState?: string;
  /** Última respuesta publicada como comentario en el issue. */
  issueResponse?: string;
  createdAt: string;
  updatedAt: string;
}

interface FeedbackState {
  salt: string;
  items: FeedbackItem[];
}

export interface FeedbackOptions {
  /** Repositorio donde se crean los issues (owner/nombre). */
  githubRepo?: string;
  /** Para pruebas. */
  fetchImpl?: typeof fetch;
  /** Para pruebas: sin sincronización periódica. */
  githubIntervalMs?: number;
}

export interface FeedbackContext {
  json(res: ServerResponse, status: number, body: unknown): void;
  readBody(req: IncomingMessage, limit: number): Promise<unknown>;
  clientIp(req: IncomingMessage): string;
  sameOrigin(req: IncomingMessage): boolean;
}

const MAX_ITEMS = 5000;
const MAX_BODY = 8 * 1024;
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

class Window {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly n: number,
    private readonly ms: number,
  ) {}
  allow(key: string): boolean {
    const now = Date.now();
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.ms);
    if (list.length >= this.n) return false;
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) this.hits.clear();
    return true;
  }
}

/** Texto limpio: sin caracteres de control, espacios normalizados y con tope. Se muestra siempre como texto. */
function clean(v: unknown, max: number): string {
  return String(v ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

/** Oculta datos personales y secretos antes de publicar un texto escrito por una persona. */
export function redact(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[dato oculto]')
    .replace(/\b(?:sk|rk|pk)[-_](?:live|test|ant|proj)?[-_]?[A-Za-z0-9_-]{16,}/g, '[dato oculto]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[bp]|AKIA|AIza)[A-Za-z0-9_-]{10,}/g, '[dato oculto]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?/g, '[dato oculto]')
    .replace(/[^\s@<>()]{1,64}@[^\s@<>()]{1,100}\.[A-Za-z]{2,}/g, '[correo]')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[enlace]')
    .replace(/\b[A-Za-z0-9-]{2,}\.(?:com|net|org|io|dev|app|do|xyz|info|co|me|ly|gg|ru|cn)(?:\/\S*)?\b/gi, '[enlace]')
    .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, (m) => (m.replace(/\D/g, '').length >= 7 && !/^\d{4}-\d{2}-\d{2}$/.test(m.trim()) ? '[teléfono]' : m))
    // Cadenas largas con letras y números mezclados (tokens, hashes), no rutas ni palabras.
    .replace(/\b[A-Za-z0-9_-]{32,}={0,2}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '[dato oculto]' : m));
}

export function githubTokenFile(stateFile: string): string {
  return join(dirname(stateFile), 'github-token');
}

/** Guarda el token de GitHub (fine-grained, solo Issues: lectura y escritura) con permisos 0600. */
export function saveGithubToken(stateFile: string, token: string): void {
  const t = token.trim();
  if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(t)) throw new Error('Eso no parece un token de GitHub (empieza con github_pat_ o ghp_).');
  const file = githubTokenFile(stateFile);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${t}\n`, { mode: 0o600 });
}

const KIND_LABEL: Record<FeedbackKind, string> = { idea: 'Idea', error: 'Error', comentario: 'Comentario' };
/** Evita menciones (@usuario) y referencias (#123) involuntarias en Markdown de GitHub. */
const quiet = (t: string) => t.replace(/@/g, '@\u200b').replace(/#(\d)/g, '#\u200b$1');

export function adminKeyFile(stateFile: string): string {
  return join(dirname(stateFile), 'opiniones-admin.sha256');
}

/** Genera la clave de administración: guarda su hash y devuelve la clave (se muestra una vez). */
export function createAdminKey(stateFile: string): string {
  const key = randomBytes(24).toString('base64url');
  const file = adminKeyFile(stateFile);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${sha(key)}\n`, { mode: 0o600 });
  return key;
}

export function createFeedback(stateFile: string, opts: FeedbackOptions = {}) {
  const file = join(dirname(stateFile), 'opiniones.json');
  let state: FeedbackState = { salt: randomBytes(16).toString('hex'), items: [] };
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<FeedbackState>;
      state = { salt: typeof raw.salt === 'string' ? raw.salt : state.salt, items: Array.isArray(raw.items) ? raw.items : [] };
    } catch {
      throw new Error(`Opiniones ilegibles: ${file}`);
    }
  }
  const save = () => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  };

  const sendLimit = new Window(5, 60 * 60_000); // opiniones por IP y hora
  const globalLimit = new Window(300, 60 * 60_000); // todas, por hora (contra campañas)
  const voteLimit = new Window(60, 60 * 60_000);
  const adminFail = new Window(10, 15 * 60_000);

  const visible = (i: FeedbackItem) => PUBLIC.includes(i.status);
  const toPublic = (i: FeedbackItem) => ({
    id: i.id,
    kind: i.kind,
    text: i.publicText || redact(i.text),
    status: i.status,
    response: i.response,
    doneIn: i.doneIn,
    votes: i.votes,
    issueUrl: i.issueUrl,
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
  });
  const stats = () => {
    const n = (s: FeedbackStatus) => state.items.filter((i) => i.status === s).length;
    return {
      received: state.items.length,
      published: state.items.filter(visible).length,
      hidden: n('oculto'),
      planned: n('planeado'),
      inProgress: n('en-curso'),
      done: n('hecho'),
      votes: state.items.reduce((t, i) => t + i.votes, 0),
    };
  };

  // ── GitHub: cada opinión como issue ──────────────────────────────────────────
  const repo = opts.githubRepo ?? 'lexquirox/guardian-ide';
  const doFetch = opts.fetchImpl ?? fetch;
  const ghToken = () => {
    const f = githubTokenFile(stateFile);
    return existsSync(f) ? readFileSync(f, 'utf8').trim() : '';
  };
  async function gh(method: string, path: string, body: unknown): Promise<Record<string, unknown>> {
    const r = await doFetch(`https://api.github.com/repos/${repo}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${ghToken()}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'guardian-relay',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`GitHub respondió ${r.status}`);
    return (await r.json()) as Record<string, unknown>;
  }
  const wanted = (i: FeedbackItem) => (i.status === 'hecho' ? 'closed:completed' : i.status === 'descartado' || i.status === 'oculto' ? 'closed:not_planned' : 'open');
  const issueTitle = (i: FeedbackItem) => {
    if (i.status === 'oculto') return '[Oculta] Opinión retirada por spam o abuso';
    const first = (i.publicText || redact(i.text)).split('\n')[0]!.slice(0, 80);
    return `[${KIND_LABEL[i.kind]}] ${quiet(first)}`;
  };
  const issueBody = (i: FeedbackItem) => {
    if (i.status === 'oculto') return 'Contenido retirado por spam o abuso.';
    const text = quiet(i.publicText || redact(i.text)).split('\n').map((l) => `> ${l}`).join('\n');
    const rows = [['Tipo', KIND_LABEL[i.kind]], ['Versión', i.appVersion || '—'], ['Plataforma', i.platform || '—'], ['Recibida', i.createdAt.slice(0, 10)]];
    return `${text}\n\n| | |\n|---|---|\n${rows.map(([k, v]) => `| ${k} | ${v} |`).join('\n')}\n\n_Enviada desde la página principal de Guardian IDE (opiniones). Los correos, teléfonos, enlaces y claves se ocultan automáticamente._`;
  };
  const needsSync = (i: FeedbackItem) =>
    (!i.issueNumber && i.status !== 'oculto') || (!!i.issueNumber && (i.issueState !== wanted(i) || (i.response ?? '') !== (i.issueResponse ?? '')));

  let queue: Promise<void> = Promise.resolve();
  async function syncItem(i: FeedbackItem) {
    if (!i.issueNumber) {
      const created = await gh('POST', '/issues', { title: issueTitle(i), body: issueBody(i) });
      i.issueNumber = Number(created.number);
      i.issueUrl = String(created.html_url);
      i.issueState = 'open';
      save();
    }
    if ((i.response ?? '') !== (i.issueResponse ?? '') && i.response) {
      await gh('POST', `/issues/${i.issueNumber}/comments`, { body: `**Respuesta:** ${quiet(i.response)}${i.doneIn ? `\n\nHecho en la versión ${i.doneIn}.` : ''}` });
    }
    i.issueResponse = i.response;
    const w = wanted(i);
    if (i.issueState !== w || i.status === 'oculto') {
      const [state, reason] = w.split(':');
      await gh('PATCH', `/issues/${i.issueNumber}`, { state, ...(reason ? { state_reason: reason } : {}), ...(i.status === 'oculto' ? { title: issueTitle(i), body: issueBody(i) } : {}) });
      i.issueState = w;
    }
    save();
  }
  /** Sincroniza en orden lo pendiente. Si GitHub falla, se reintenta en la próxima vuelta. */
  function syncGithub(): Promise<void> {
    if (!ghToken()) return Promise.resolve();
    // Si ya hay una vuelta en curso, se encadena otra al terminar (puede haber cambios nuevos).
    const run = async () => {
      for (const i of state.items.filter(needsSync).slice(0, 20)) {
        try {
          await syncItem(i);
        } catch (e) {
          console.error(`Opiniones → GitHub: ${(e as Error).message}`);
          break;
        }
      }
    };
    queue = queue.then(run, run);
    return queue;
  }
  const every = opts.githubIntervalMs ?? 10 * 60_000;
  if (every > 0) {
    setTimeout(() => void syncGithub(), 5_000).unref();
    setInterval(() => void syncGithub(), every).unref();
  }

  function isAdmin(req: IncomingMessage): boolean {
    const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(String(req.headers.authorization ?? ''));
    const f = adminKeyFile(stateFile);
    if (!m || !existsSync(f)) return false;
    const want = Buffer.from(readFileSync(f, 'utf8').trim(), 'hex');
    const got = Buffer.from(sha(m[1]!), 'hex');
    return want.length === got.length && timingSafeEqual(want, got);
  }

  /** Atiende /relay/feedback*. Devuelve false si la ruta no es suya. */
  async function handle(req: IncomingMessage, res: ServerResponse, path: string, ctx: FeedbackContext): Promise<boolean> {
    if (!path.startsWith('/relay/feedback')) return false;

    if (req.method === 'GET' && path === '/relay/feedback') {
      const order: Record<string, number> = { 'en-curso': 0, planeado: 1, nuevo: 2, hecho: 3, descartado: 4 };
      const items = state.items
        .filter(visible)
        .sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || b.votes - a.votes || b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 200)
        .map(toPublic);
      ctx.json(res, 200, { stats: stats(), items });
      return true;
    }

    if (req.method !== 'POST') {
      ctx.json(res, 405, { error: 'Método no permitido.' });
      return true;
    }
    if (!ctx.sameOrigin(req)) {
      ctx.json(res, 403, { error: 'Origen no permitido.' });
      return true;
    }
    const ip = ctx.clientIp(req);
    let body: Record<string, unknown>;
    try {
      body = (await ctx.readBody(req, MAX_BODY)) as Record<string, unknown>;
    } catch (e) {
      ctx.json(res, (e as { status?: number }).status ?? 400, { error: (e as Error).message });
      return true;
    }

    if (path === '/relay/feedback') {
      // Trampa para bots: un campo oculto que una persona nunca llena.
      if (clean(body.website, 200)) {
        ctx.json(res, 200, { ok: true });
        return true;
      }
      if (!sendLimit.allow(sha(state.salt + ip)) || !globalLimit.allow('*')) {
        ctx.json(res, 429, { error: 'Recibimos muchas opiniones desde tu conexión. Prueba de nuevo en un rato.' });
        return true;
      }
      const kind = KINDS.includes(body.kind as FeedbackKind) ? (body.kind as FeedbackKind) : 'comentario';
      const text = clean(body.text, 1200);
      if (text.length < 10) {
        ctx.json(res, 400, { error: 'Cuéntanos un poco más (al menos 10 caracteres).' });
        return true;
      }
      const contact = clean(body.contact, 120);
      if (contact && !/^[^\s@]{1,64}@[^\s@]{1,100}\.[^\s@]{2,}$/.test(contact)) {
        ctx.json(res, 400, { error: 'El correo no parece válido (o déjalo vacío).' });
        return true;
      }
      if (state.items.length >= MAX_ITEMS) {
        // Primero sale lo oculto; si no hay, la recibida más antigua sin votos.
        const oldest = [state.items.findIndex((i) => i.status === 'oculto'), state.items.findIndex((i) => i.status === 'nuevo' && !i.votes)].find((x) => x >= 0) ?? -1;
        if (oldest >= 0) state.items.splice(oldest, 1);
      }
      const now = new Date().toISOString();
      const item: FeedbackItem = {
        id: randomUUID(),
        kind,
        text,
        status: 'nuevo',
        contact: contact || undefined,
        appVersion: clean(body.appVersion, 20).replace(/[^0-9a-z.+-]/gi, '') || undefined,
        platform: clean(body.platform, 20).replace(/[^a-z0-9 -]/gi, '') || undefined,
        votes: 0,
        voters: [],
        createdAt: now,
        updatedAt: now,
      };
      state.items.push(item);
      save();
      void syncGithub();
      ctx.json(res, 200, { ok: true, stats: stats(), item: toPublic(item) });
      return true;
    }

    if (path === '/relay/feedback/vote') {
      const item = state.items.find((i) => i.id === body.id && visible(i));
      if (!item) {
        ctx.json(res, 404, { error: 'No encontrado.' });
        return true;
      }
      const voter = sha(`${state.salt}|${ip}|${item.id}`);
      if (!voteLimit.allow(sha(state.salt + ip))) {
        ctx.json(res, 429, { error: 'Demasiados votos seguidos.' });
        return true;
      }
      if (!item.voters.includes(voter)) {
        item.voters.push(voter);
        item.votes = item.voters.length;
        if (item.voters.length > 5000) item.voters.shift();
        save();
      }
      ctx.json(res, 200, { id: item.id, votes: item.votes, voted: true });
      return true;
    }

    if (path === '/relay/feedback/admin') {
      if (!adminFail.allow(ip) || !isAdmin(req)) {
        ctx.json(res, 401, { error: 'Clave de administración inválida.' });
        return true;
      }
      if (body.action === 'list') {
        const items = [...state.items].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(({ voters: _v, ...rest }) => rest);
        ctx.json(res, 200, { stats: stats(), items });
        return true;
      }
      if (body.action === 'update') {
        const item = state.items.find((i) => i.id === body.id);
        if (!item) {
          ctx.json(res, 404, { error: 'No encontrado.' });
          return true;
        }
        if (body.status !== undefined) {
          if (!STATUSES.includes(body.status as FeedbackStatus)) {
            ctx.json(res, 400, { error: 'Estado inválido.' });
            return true;
          }
          item.status = body.status as FeedbackStatus;
        }
        if (body.publicText !== undefined) item.publicText = clean(body.publicText, 1200) || undefined;
        if (body.response !== undefined) item.response = clean(body.response, 600) || undefined;
        if (body.doneIn !== undefined) item.doneIn = clean(body.doneIn, 20).replace(/[^0-9a-z.+-]/gi, '') || undefined;
        item.updatedAt = new Date().toISOString();
        save();
        void syncGithub();
        const { voters: _v, ...rest } = item;
        ctx.json(res, 200, { item: rest, stats: stats() });
        return true;
      }
      if (body.action === 'delete') {
        const before = state.items.length;
        state.items = state.items.filter((i) => i.id !== body.id);
        if (state.items.length !== before) save();
        ctx.json(res, 200, { ok: true, stats: stats() });
        return true;
      }
      ctx.json(res, 400, { error: 'Acción desconocida.' });
      return true;
    }

    ctx.json(res, 404, { error: 'No encontrado.' });
    return true;
  }

  return { handle, stats, syncGithub };
}
