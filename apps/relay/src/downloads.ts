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

export function createDownloads(stateFile: string) {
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

  const stats = () => ({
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
    flush: () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      saveNow();
    },
  };
}
