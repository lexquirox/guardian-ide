/**
 * Contador de descargas de la página principal.
 *
 * - Cuenta personas, no clics: cada descarga se identifica con un hash con sal de la IP y el
 *   navegador (la IP nunca se guarda). La misma persona que vuelve a descargar (otra versión,
 *   otro instalador o el mismo) no suma otra vez al total; sí queda contada una vez en la versión
 *   y la plataforma nuevas.
 * - Sin bots: solo desde nuestra página (cabecera propia y mismo origen), navegadores reales
 *   (se descartan curl, wget, rastreadores y similares) y con límite por IP y global.
 * - Público: GET /relay/downloads devuelve el total, por plataforma y por versión, y la fecha
 *   de la última descarga contada. Nada personal.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';

const PLATFORMS = ['macos', 'windows', 'linux', 'android'] as const;
type Platform = (typeof PLATFORMS)[number];

interface DownloadsState {
  salt: string;
  /** Personas distintas que descargaron (cualquier versión o plataforma). */
  total: number;
  byPlatform: Partial<Record<Platform, number>>;
  byVersion: Record<string, number>;
  /** Hashes cortos ya contados: «p:<persona>», «v:<persona>:<versión>», «o:<persona>:<plataforma>». */
  seen: string[];
  firstAt?: string;
  lastAt?: string;
}

export interface DownloadsContext {
  json(res: ServerResponse, status: number, body: unknown): void;
  readBody(req: IncomingMessage, limit: number): Promise<unknown>;
  clientIp(req: IncomingMessage): string;
  sameOrigin(req: IncomingMessage): boolean;
}

/** Tope de hashes guardados (los más viejos salen primero; el total no baja). */
const MAX_SEEN = 300_000;
const BOT = /bot|crawl|spider|slurp|curl|wget|python|httpclient|okhttp|java\/|go-http|axios|node-fetch|headless|phantom|lighthouse|preview|monitor|uptime|scan/i;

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

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

/** Descargas según GitHub: lo que cuentan los instaladores publicados en los releases. */
export interface GithubDownloads {
  total: number;
  byPlatform: Record<string, number>;
  byVersion: Record<string, number>;
  /** Instaladores por versión, con su URL de GitHub (la página enlaza ahí para que cada descarga cuente). */
  assets: Record<string, { name: string; url: string; count: number }[]>;
  at: string;
}

/** Plataforma de un instalador por su nombre; los archivos auxiliares (latest.yml, .blockmap, sumas) no cuentan. */
export function assetPlatform(name: string): Platform | undefined {
  const n = name.toLowerCase();
  if (/\.(yml|yaml|blockmap|sha256|sha512|txt|json|sig|asc)$/.test(n)) return undefined;
  if (/\.apk$|\.aab$/.test(n)) return 'android';
  if (/\.(dmg|pkg)$/.test(n) || (/\.zip$/.test(n) && /mac|darwin|osx/.test(n))) return 'macos';
  if (/\.(exe|msi|msix|appx)$/.test(n) || (/\.zip$/.test(n) && /win/.test(n))) return 'windows';
  if (/\.(appimage|deb|rpm|snap|flatpak)$/.test(n) || /\.tar\.(gz|xz)$/.test(n)) return 'linux';
  return undefined;
}

/** Suma las descargas de los instaladores de todos los releases (respuesta de la API de GitHub). */
export function githubDownloads(releases: unknown, now = new Date()): GithubDownloads {
  const out: GithubDownloads = { total: 0, byPlatform: {}, byVersion: {}, assets: {}, at: now.toISOString() };
  if (!Array.isArray(releases)) return out;
  for (const r of releases as { tag_name?: string; draft?: boolean; assets?: { name?: string; browser_download_url?: string; download_count?: number }[] }[]) {
    if (r.draft || typeof r.tag_name !== 'string') continue;
    const version = r.tag_name.replace(/^v/, '').slice(0, 40);
    for (const a of r.assets ?? []) {
      const p = typeof a.name === 'string' ? assetPlatform(a.name) : undefined;
      if (!p || typeof a.browser_download_url !== 'string' || !a.browser_download_url.startsWith('https://github.com/')) continue;
      const c = Math.max(0, Number(a.download_count) || 0);
      out.total += c;
      out.byPlatform[p] = (out.byPlatform[p] ?? 0) + c;
      out.byVersion[version] = (out.byVersion[version] ?? 0) + c;
      (out.assets[version] ??= []).push({ name: a.name!, url: a.browser_download_url, count: c });
    }
  }
  return out;
}

export function createDownloads(stateFile: string, opts: { githubRepo?: string; token?: () => string | undefined; fetchImpl?: typeof fetch; intervalMs?: number } = {}) {
  const file = join(dirname(stateFile), 'descargas.json');
  let state: DownloadsState = { salt: randomBytes(16).toString('hex'), total: 0, byPlatform: {}, byVersion: {}, seen: [] };
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<DownloadsState>;
      state = {
        salt: typeof raw.salt === 'string' ? raw.salt : state.salt,
        total: Number(raw.total) || 0,
        byPlatform: raw.byPlatform ?? {},
        byVersion: raw.byVersion ?? {},
        seen: Array.isArray(raw.seen) ? raw.seen : [],
        firstAt: raw.firstAt,
        lastAt: raw.lastAt,
      };
    } catch {
      throw new Error(`Descargas ilegibles: ${file}`);
    }
  }
  const seen = new Set(state.seen);
  let timer: NodeJS.Timeout | undefined;
  const saveNow = () => {
    state.seen = [...seen].slice(-MAX_SEEN);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    renameSync(tmp, file);
  };
  // Varias descargas seguidas se guardan juntas.
  const save = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      saveNow();
    }, 2_000);
  };

  const ipLimit = new Window(20, 60 * 60_000);
  const globalLimit = new Window(5_000, 60 * 60_000);

  // ── Sincronía con GitHub: el número público es el que cuenta GitHub ──
  let github: GithubDownloads | undefined;
  const ghFile = join(dirname(stateFile), 'descargas-github.json');
  try {
    if (existsSync(ghFile)) github = JSON.parse(readFileSync(ghFile, 'utf8')) as GithubDownloads;
  } catch {
    /* se vuelve a pedir */
  }
  async function syncGithub(): Promise<GithubDownloads | undefined> {
    if (!opts.githubRepo || !/^[\w.-]+\/[\w.-]+$/.test(opts.githubRepo)) return github;
    const f = opts.fetchImpl ?? fetch;
    const token = opts.token?.();
    const all: unknown[] = [];
    for (let page = 1; page <= 5; page++) {
      const r = await f(`https://api.github.com/repos/${opts.githubRepo}/releases?per_page=100&page=${page}`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'guardian-relay', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) throw new Error(`GitHub respondió ${r.status}`);
      const list = (await r.json()) as unknown[];
      all.push(...list);
      if (list.length < 100) break;
    }
    github = githubDownloads(all);
    mkdirSync(dirname(ghFile), { recursive: true, mode: 0o700 });
    writeFileSync(ghFile, JSON.stringify(github), { mode: 0o600 });
    return github;
  }
  let ghTimer: NodeJS.Timeout | undefined;
  if (opts.githubRepo && opts.intervalMs !== 0) {
    const tick = () => void syncGithub().catch(() => undefined);
    tick();
    ghTimer = setInterval(tick, opts.intervalMs ?? 10 * 60_000);
    ghTimer.unref();
  }

  const stats = () => ({
    github: github ?? null,
    total: state.total,
    byPlatform: state.byPlatform,
    byVersion: state.byVersion,
    lastAt: state.lastAt ?? null,
    since: state.firstAt ?? null,
  });

  /**
   * Registra una descarga. Devuelve si sumó al total (persona nueva). `who` es lo que identifica
   * a la persona (IP y navegador); solo se guarda su hash con sal.
   */
  function count(who: string, platform: Platform, version: string | undefined, now = new Date()): boolean {
    const person = sha(`${state.salt}|${who}`).slice(0, 20);
    const mark = (k: string) => {
      if (seen.has(k)) return false;
      seen.add(k);
      if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value as string);
      return true;
    };
    const isNew = mark(`p:${person}`);
    if (isNew) state.total += 1;
    if (mark(`o:${person}:${platform}`)) state.byPlatform[platform] = (state.byPlatform[platform] ?? 0) + 1;
    if (version && mark(`v:${person}:${version}`)) state.byVersion[version] = (state.byVersion[version] ?? 0) + 1;
    state.lastAt = now.toISOString();
    state.firstAt ??= state.lastAt;
    save();
    return isNew;
  }

  /** Atiende /relay/downloads*. Devuelve false si la ruta no es suya. */
  async function handle(req: IncomingMessage, res: ServerResponse, path: string, ctx: DownloadsContext): Promise<boolean> {
    if (path !== '/relay/downloads') return false;
    if (req.method === 'GET') {
      ctx.json(res, 200, stats());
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
    const ua = String(req.headers['user-agent'] ?? '');
    const ip = ctx.clientIp(req);
    let body: { platform?: unknown; version?: unknown };
    try {
      body = (await ctx.readBody(req, 1024)) as typeof body;
    } catch (e) {
      ctx.json(res, (e as { status?: number }).status ?? 400, { error: (e as Error).message });
      return true;
    }
    const platform = String(body.platform ?? '') as Platform;
    const version = /^\d+\.\d+\.\d+$/.test(String(body.version ?? '')) ? String(body.version) : undefined;
    if (!PLATFORMS.includes(platform)) {
      ctx.json(res, 400, { error: 'Plataforma desconocida.' });
      return true;
    }
    // A un bot o a quien insiste se le responde igual, pero no se cuenta.
    if (!ua || ua.length < 20 || BOT.test(ua) || !ipLimit.allow(sha(state.salt + ip)) || !globalLimit.allow('*')) {
      ctx.json(res, 200, { ok: true, counted: false, total: state.total });
      return true;
    }
    const counted = count(`${ip}|${ua}`, platform, version);
    ctx.json(res, 200, { ok: true, counted, total: state.total });
    return true;
  }

  return {
    handle,
    stats,
    count,
    syncGithub,
    flush: () => {
      if (ghTimer) clearInterval(ghTimer);
      if (timer) clearTimeout(timer);
      timer = undefined;
      saveNow();
    },
  };
}
