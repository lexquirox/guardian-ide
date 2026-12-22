/**
 * Relay de Guardian: une la app de escritorio con los teléfonos vinculados.
 *
 *   Escritorio ──wss /relay/desktop (conexión SALIENTE)──► relay ◄──https /relay/api── teléfono (PWA)
 *
 * - La computadora nunca abre puertos: es ella la que se conecta al relay.
 * - Vincular: la app de escritorio pide un código de un solo uso (5 min) y lo muestra
 *   en un QR; el teléfono lo canjea y recibe una cookie httpOnly + Secure + SameSite=Strict.
 * - El relay solo reenvía métodos de REMOTE_METHODS; el escritorio vuelve a comprobarlos.
 * - Guarda solo hashes (sha256) de los secretos de los equipos y de los tokens de los teléfonos.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { isRemoteMethod } from '@guardian/contracts';
import { createDownloads } from './downloads.js';
import { createFeedback, githubTokenFile, type FeedbackOptions } from './feedback.js';

export interface RelayOptions {
  /** Archivo JSON con equipos y teléfonos (solo hashes). */
  stateFile: string;
  /** Contador de descargas sincronizado con los releases de GitHub (owner/repo). */
  downloads?: { githubRepo?: string; intervalMs?: number };
  /** Origen público, p. ej. https://guardian.info-mat.com (control de CSRF y cookie Secure). */
  publicOrigin: string;
  /** Equipos que se pueden registrar como máximo. */
  maxDevices?: number;
  /** Para pruebas: duración de los códigos de vinculación. */
  pairingTtlMs?: number;
  /** Opiniones: repositorio de GitHub y, para pruebas, fetch. */
  feedback?: FeedbackOptions;
}

interface Device {
  id: string;
  secretHash: string;
  name: string;
  createdAt: string;
  lastSeen: string;
}
interface Phone {
  id: string;
  tokenHash: string;
  deviceId: string;
  label: string;
  createdAt: string;
  lastSeen: string;
}
interface TeamMember {
  deviceId: string;
  devId: string;
  joinedAt: string;
}
/** Equipo de desarrolladores: el relay solo ordena y reenvía eventos; el código viaja por Git. */
interface Team {
  id: string;
  name: string;
  repo: string;
  members: TeamMember[];
  seq: number;
  /** Últimos eventos (firmados por cada Guardian; el relay solo añade `seq`). */
  events: Record<string, unknown>[];
}
interface State {
  devices: Device[];
  phones: Phone[];
  teams: Team[];
}
interface TeamInvite {
  teamId: string;
  expiresAt: number;
}

interface Pairing {
  deviceId: string;
  expiresAt: number;
}
interface PendingCall {
  res: ServerResponse;
  timer: NodeJS.Timeout;
  deviceId: string;
}

const COOKIE = 'gr';
const COOKIE_PATH = '/relay';
const COOKIE_DAYS = 180;
const MAX_PHONES_PER_DEVICE = 10;
const MAX_API_BODY = 16 * 1024 * 1024;
const MAX_SMALL_BODY = 4 * 1024;
const MAX_TEAMS_PER_DEVICE = 20;
const MAX_TEAM_MEMBERS = 20;
const MAX_TEAM_EVENTS = 5000;
const MAX_TEAM_EVENT_BYTES = 32 * 1024;
const TEAM_INVITE_TTL = 24 * 60 * 60_000;
const TEAM_EVENT_TYPES = new Set(['team.join', 'task.upsert', 'task.claim', 'task.release', 'task.publish', 'review.result', 'task.merge']);
const TEAM_ID_RE = /^[a-z0-9-]{8,64}$/;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I
const ID_RE = /^[a-f0-9]{32}$/;
const SECRET_RE = /^[a-f0-9]{64}$/;

const sha = (v: string) => createHash('sha256').update(v).digest('hex');
function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Límite simple por clave (IP, teléfono): n peticiones por ventana. */
class Limiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly n: number,
    private readonly windowMs: number,
  ) {}
  allow(key: string): boolean {
    const now = Date.now();
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.n) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) this.hits.clear();
    return true;
  }
}

export interface Relay {
  server: Server;
  close(): Promise<void>;
  /** Sincroniza ya las opiniones pendientes con GitHub (también corre sola cada 10 minutos). */
  syncFeedback(): Promise<void>;
}

export function createRelay(opts: RelayOptions): Relay {
  const origin = new URL(opts.publicOrigin).origin;
  const secureCookie = origin.startsWith('https://');
  const maxDevices = opts.maxDevices ?? 20;
  const pairingTtl = opts.pairingTtlMs ?? 5 * 60_000;

  // ── Estado persistente ──
  let state: State = { devices: [], phones: [], teams: [] };
  if (existsSync(opts.stateFile)) {
    try {
      const raw = JSON.parse(readFileSync(opts.stateFile, 'utf8')) as Partial<State>;
      state = {
        devices: Array.isArray(raw.devices) ? raw.devices : [],
        phones: Array.isArray(raw.phones) ? raw.phones : [],
        teams: Array.isArray(raw.teams) ? raw.teams : [],
      };
    } catch {
      throw new Error(`Estado del relay ilegible: ${opts.stateFile}`);
    }
  }
  let saveTimer: NodeJS.Timeout | undefined;
  const saveNow = () => {
    mkdirSync(dirname(opts.stateFile), { recursive: true, mode: 0o700 });
    const tmp = `${opts.stateFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, opts.stateFile);
  };
  const save = (soon = false) => {
    if (!soon) return saveNow();
    saveTimer ??= setTimeout(() => {
      saveTimer = undefined;
      saveNow();
    }, 5_000);
  };

  // ── Opiniones de la página principal ──
  const feedback = createFeedback(opts.stateFile, opts.feedback);
  // ── Descargas de la página principal (personas distintas) ──
  const downloads = createDownloads(opts.stateFile, {
    githubRepo: opts.downloads?.githubRepo,
    intervalMs: opts.downloads?.intervalMs,
    token: () => {
      try {
        return readFileSync(githubTokenFile(opts.stateFile), 'utf8').trim() || undefined;
      } catch {
        return undefined;
      }
    },
  });

  // ── Conexiones vivas ──
  const sockets = new Map<string, WebSocket>(); // deviceId → socket
  const pairings = new Map<string, Pairing>(); // código → equipo
  const calls = new Map<string, PendingCall>();
  const teamInvites = new Map<string, TeamInvite>(); // código → equipo (un solo uso)
  const teamLimit = new Limiter(120, 60_000); // eventos de equipo por equipo de escritorio


  const pairLimit = new Limiter(10, 10 * 60_000); // canjes de código por IP
  const registerLimit = new Limiter(5, 60 * 60_000); // equipos nuevos por IP
  const helloLimit = new Limiter(30, 60_000); // conexiones de escritorio por IP
  const apiLimit = new Limiter(120, 60_000); // llamadas por teléfono

  const phonesOf = (deviceId: string) =>
    state.phones.filter((p) => p.deviceId === deviceId).map(({ id, label, createdAt, lastSeen }) => ({ id, label, createdAt, lastSeen }));
  const send = (ws: WebSocket | undefined, msg: unknown) => {
    if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  // ── HTTP ──
  const server = createServer((req, res) => {
    void handle(req, res).catch((e: unknown) => {
      if (!res.headersSent) json(res, 500, { error: 'Error interno del relay.' });
      console.error('relay:', (e as Error).message);
    });
  });

  function clientIp(req: IncomingMessage): string {
    // Detrás de nginx: la IP real llega en X-Real-IP (nginx la fija; el relay solo escucha en 127.0.0.1).
    const real = req.headers['x-real-ip'];
    return (typeof real === 'string' && real) || req.socket.remoteAddress || '?';
  }

  function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}) {
    const data = JSON.stringify(body ?? null);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    });
    res.end(data);
  }

  function readBody(req: IncomingMessage, limit: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > limit) {
          reject(Object.assign(new Error('Petición demasiado grande.'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
        } catch {
          reject(Object.assign(new Error('JSON inválido.'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  /** CSRF: solo nuestro origen y con la cabecera propia (un formulario ajeno no puede ponerla). */
  function sameOrigin(req: IncomingMessage): boolean {
    const o = req.headers.origin;
    if (o !== undefined && o !== origin) return false;
    return req.headers['x-guardian-relay'] === '1';
  }

  function phoneFromCookie(req: IncomingMessage): Phone | undefined {
    const raw = req.headers.cookie ?? '';
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{32})\\.([A-Za-z0-9_-]{43})(?:;|$)`).exec(raw);
    if (!m) return undefined;
    const phone = state.phones.find((p) => p.id === m[1]);
    if (!phone || !sameHash(phone.tokenHash, sha(m[2]!))) return undefined;
    return phone;
  }

  /** Cookie del teléfono: solo la ve el servidor, solo por HTTPS y nunca desde otros sitios. */
  const COOKIE_OPTS = { httpOnly: true, secure: secureCookie, sameSite: 'strict', path: COOKIE_PATH } as const;
  const cookieAttrs = (maxAge: number) =>
    [`Path=${COOKIE_OPTS.path}`, COOKIE_OPTS.httpOnly && 'HttpOnly', COOKIE_OPTS.sameSite === 'strict' && 'SameSite=Strict', `Max-Age=${maxAge}`, COOKIE_OPTS.secure && 'Secure']
      .filter(Boolean)
      .join('; ');

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '/').split('?')[0]!.replace(/\/+$/, '');

    if (req.method === 'GET' && path === '/relay/health') return json(res, 200, { ok: true });

    if (req.method === 'GET' && path === '/relay/session') {
      const phone = phoneFromCookie(req);
      if (!phone) return json(res, 200, { paired: false });
      const device = state.devices.find((d) => d.id === phone.deviceId);
      return json(res, 200, { paired: true, phone: { label: phone.label }, device: { name: device?.name ?? 'Computadora', online: sockets.has(phone.deviceId) } });
    }

    if (await feedback.handle(req, res, path, { json, readBody, clientIp, sameOrigin })) return;
    if (await downloads.handle(req, res, path, { json, readBody, clientIp, sameOrigin })) return;

    if (req.method !== 'POST') return json(res, 405, { error: 'Método no permitido.' });
    if (!sameOrigin(req)) return json(res, 403, { error: 'Origen no permitido.' });

    if (path === '/relay/pair') {
      const ip = clientIp(req);
      if (!pairLimit.allow(ip)) return json(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' });
      const body = (await readBody(req, MAX_SMALL_BODY)) as { code?: unknown; label?: unknown };
      const code = String(body.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const pairing = pairings.get(code);
      if (!pairing || pairing.expiresAt < Date.now()) {
        if (pairing) pairings.delete(code);
        return json(res, 400, { error: 'Código inválido o vencido. Genera uno nuevo en la app de tu computadora.' });
      }
      pairings.delete(code); // un solo uso
      const mine = state.phones.filter((p) => p.deviceId === pairing.deviceId);
      if (mine.length >= MAX_PHONES_PER_DEVICE) {
        // El más antiguo deja su lugar.
        const oldest = mine.sort((a, b) => a.lastSeen.localeCompare(b.lastSeen))[0]!;
        state.phones = state.phones.filter((p) => p.id !== oldest.id);
      }
      const token = randomBytes(32).toString('base64url');
      const now = new Date().toISOString();
      const label = String(body.label ?? '').replace(/[^\p{L}\p{N} ._()-]/gu, '').slice(0, 60) || 'Teléfono';
      const phone: Phone = { id: randomBytes(16).toString('hex'), tokenHash: sha(token), deviceId: pairing.deviceId, label, createdAt: now, lastSeen: now };
      state.phones.push(phone);
      save();
      const ws = sockets.get(pairing.deviceId);
      send(ws, { type: 'paired', phone: { id: phone.id, label, createdAt: now, lastSeen: now } });
      send(ws, { type: 'phones', phones: phonesOf(pairing.deviceId) });
      const device = state.devices.find((d) => d.id === pairing.deviceId);
      return json(
        res,
        200,
        { paired: true, phone: { label }, device: { name: device?.name ?? 'Computadora', online: !!ws } },
        { 'set-cookie': `${COOKIE}=${phone.id}.${token}; ${cookieAttrs(COOKIE_DAYS * 86_400)}` },
      );
    }

    if (path === '/relay/logout') {
      const phone = phoneFromCookie(req);
      if (phone) {
        state.phones = state.phones.filter((p) => p.id !== phone.id);
        save();
        send(sockets.get(phone.deviceId), { type: 'phones', phones: phonesOf(phone.deviceId) });
      }
      return json(res, 200, { paired: false }, { 'set-cookie': `${COOKIE}=; ${cookieAttrs(0)}` });
    }

    if (path === '/relay/api') {
      const phone = phoneFromCookie(req);
      if (!phone) return json(res, 401, { error: 'Este teléfono no está vinculado. Vincúlalo desde la app de tu computadora.' });
      if (!apiLimit.allow(phone.id)) return json(res, 429, { error: 'Demasiadas peticiones. Espera un momento.' });
      const body = (await readBody(req, MAX_API_BODY).catch((e: { status?: number; message: string }) => {
        json(res, e.status ?? 400, { error: e.message });
        return undefined;
      })) as { method?: unknown; args?: unknown } | undefined;
      if (!body) return;
      if (!isRemoteMethod(body.method)) return json(res, 403, { error: 'Esa acción solo se puede hacer en la computadora.' });
      const args = Array.isArray(body.args) ? body.args : [];
      const ws = sockets.get(phone.deviceId);
      if (!ws) return json(res, 503, { error: 'Tu computadora no está conectada. Abre Guardian en ella y activa «Control desde el teléfono».' });

      phone.lastSeen = new Date().toISOString();
      save(true);
      const id = randomUUID();
      const long = body.method === 'chatSend' || body.method === 'submitTask' || body.method === 'apply';
      const timer = setTimeout(() => {
        calls.delete(id);
        json(res, 504, { error: 'La computadora tardó demasiado en responder.' });
      }, long ? 10 * 60_000 : 2 * 60_000);
      calls.set(id, { res, timer, deviceId: phone.deviceId });
      res.on('close', () => {
        const c = calls.get(id);
        if (c && !res.writableEnded) {
          clearTimeout(c.timer);
          calls.delete(id);
        }
      });
      send(ws, { type: 'call', id, phone: { id: phone.id, label: phone.label }, method: body.method, args });
      return;
    }

    return json(res, 404, { error: 'No encontrado.' });
  }

  // ── WebSocket del escritorio ──
  const wss = new WebSocketServer({ noServer: true, maxPayload: 48 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path !== '/relay/desktop') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    // Demasiadas conexiones desde esa IP: 429 explícito (antes era un 404 que confundía).
    if (!helloLimit.allow(clientIp(req))) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 60\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onDesktop(ws, clientIp(req)));
  });

  // ── Equipos de desarrolladores ──
  const teamOf = (id: unknown) => state.teams.find((t) => t.id === id);
  const memberOf = (team: Team, deviceId: string) => team.members.find((m) => m.deviceId === deviceId);
  const teamInfo = (t: Team) => ({ id: t.id, name: t.name, repo: t.repo, seq: t.seq, members: t.members.map(({ devId, joinedAt }) => ({ devId, joinedAt })) });
  const cleanEvent = (raw: unknown, team: Team): Record<string, unknown> | string => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'Evento inválido.';
    const e = raw as Record<string, unknown>;
    if (typeof e.id !== 'string' || e.id.length > 80 || typeof e.devId !== 'string' || e.devId.length > 80) return 'Evento inválido.';
    if (typeof e.type !== 'string' || !TEAM_EVENT_TYPES.has(e.type)) return 'Tipo de evento desconocido.';
    if (e.teamId !== team.id || typeof e.sig !== 'string' || typeof e.at !== 'string') return 'Evento inválido.';
    if (!e.data || typeof e.data !== 'object') return 'Evento sin datos.';
    const { seq: _seq, ...rest } = e;
    if (JSON.stringify(rest).length > MAX_TEAM_EVENT_BYTES) return 'Evento demasiado grande.';
    return rest;
  };
  const appendTeamEvent = (team: Team, ev: Record<string, unknown>) => {
    const stamped = { ...ev, seq: ++team.seq };
    team.events.push(stamped);
    if (team.events.length > MAX_TEAM_EVENTS) team.events.splice(0, team.events.length - MAX_TEAM_EVENTS);
    save(true);
    for (const m of team.members) send(sockets.get(m.deviceId), { type: 'team-event', teamId: team.id, event: stamped });
  };

  function onTeam(ws: WebSocket, deviceId: string, msg: Record<string, unknown>) {
    const fail = (error: string) => send(ws, { type: 'team-error', ref: msg.ref ?? null, error });
    if (!teamLimit.allow(deviceId)) return fail('Demasiados eventos de equipo; espera un minuto.');
    switch (msg.type) {
      case 'team-create': {
        const repo = typeof msg.repo === 'string' ? msg.repo.slice(0, 300) : '';
        const id = typeof msg.teamId === 'string' ? msg.teamId : '';
        if (!repo || !TEAM_ID_RE.test(id)) return fail('Faltan el repo o el id del equipo.');
        if (teamOf(id)) return fail('Ese equipo ya existe.');
        if (state.teams.filter((t) => t.members[0]?.deviceId === deviceId).length >= MAX_TEAMS_PER_DEVICE) return fail('Demasiados equipos en esta computadora.');
        const team: Team = { id, name: String(msg.name ?? 'Equipo').slice(0, 60), repo, members: [], seq: 0, events: [] };
        const join = cleanEvent(msg.event, team);
        if (typeof join === 'string' || join.type !== 'team.join') return fail(typeof join === 'string' ? join : 'Falta el evento de alta.');
        team.members.push({ deviceId, devId: join.devId as string, joinedAt: new Date().toISOString() });
        state.teams.push(team);
        appendTeamEvent(team, join);
        return send(ws, { type: 'team-ready', ref: msg.ref ?? null, team: teamInfo(team) });
      }
      case 'team-invite': {
        const team = teamOf(msg.teamId);
        if (!team || !memberOf(team, deviceId)) return fail('No eres miembro de ese equipo.');
        for (const [c, i] of teamInvites) if (i.expiresAt < Date.now()) teamInvites.delete(c);
        let code = '';
        do code = Array.from(randomBytes(10), (b) => ALPHABET[b % ALPHABET.length]).join('');
        while (teamInvites.has(code));
        const expiresAt = Date.now() + TEAM_INVITE_TTL;
        teamInvites.set(code, { teamId: team.id, expiresAt });
        return send(ws, { type: 'team-invite', ref: msg.ref ?? null, teamId: team.id, code, expiresAt: new Date(expiresAt).toISOString() });
      }
      case 'team-join-info': {
        const code = typeof msg.code === 'string' ? msg.code.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
        const inv = teamInvites.get(code);
        const team = inv && inv.expiresAt >= Date.now() ? teamOf(inv.teamId) : undefined;
        if (!team) return fail('La invitación no existe o venció.');
        return send(ws, { type: 'team-join-info', ref: msg.ref ?? null, teamId: team.id, name: team.name });
      }
      case 'team-join': {
        const code = typeof msg.code === 'string' ? msg.code.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
        const inv = teamInvites.get(code);
        if (!inv || inv.expiresAt < Date.now()) return fail('La invitación no existe o venció.');
        const team = teamOf(inv.teamId);
        if (!team) return fail('El equipo ya no existe.');
        if (msg.repo !== team.repo) return fail('Este proyecto no es el mismo repositorio del equipo.');
        if (memberOf(team, deviceId)) return fail('Esta computadora ya es miembro.');
        if (team.members.length >= MAX_TEAM_MEMBERS) return fail('El equipo está completo.');
        const join = cleanEvent(msg.event, team);
        if (typeof join === 'string' || join.type !== 'team.join') return fail(typeof join === 'string' ? join : 'Falta el evento de alta.');
        if (team.members.some((m) => m.devId === join.devId)) return fail('Ese desarrollador ya está en el equipo.');
        teamInvites.delete(code);
        team.members.push({ deviceId, devId: join.devId as string, joinedAt: new Date().toISOString() });
        appendTeamEvent(team, join);
        return send(ws, { type: 'team-ready', ref: msg.ref ?? null, team: teamInfo(team), events: team.events });
      }
      case 'team-event': {
        const team = teamOf(msg.teamId);
        const me = team && memberOf(team, deviceId);
        if (!team || !me) return fail('No eres miembro de ese equipo.');
        const ev = cleanEvent(msg.event, team);
        if (typeof ev === 'string') return fail(ev);
        if (ev.type === 'team.join') return fail('Para unirse se usa una invitación.');
        if (ev.devId !== me.devId) return fail('El evento no es de este desarrollador.');
        if (team.events.some((e) => e.id === ev.id)) return send(ws, { type: 'team-ack', ref: msg.ref ?? null, id: ev.id });
        appendTeamEvent(team, ev);
        return send(ws, { type: 'team-ack', ref: msg.ref ?? null, id: ev.id, seq: team.seq });
      }
      case 'team-pull': {
        const team = teamOf(msg.teamId);
        if (!team || !memberOf(team, deviceId)) return fail('No eres miembro de ese equipo.');
        const since = Number(msg.since) || 0;
        const first = (team.events[0]?.seq as number | undefined) ?? team.seq + 1;
        return send(ws, {
          type: 'team-events',
          ref: msg.ref ?? null,
          team: teamInfo(team),
          events: team.events.filter((e) => (e.seq as number) > since),
          /** El relay ya no guarda los eventos más antiguos que pide: hay que reconstruir desde cero. */
          truncated: since + 1 < first,
        });
      }
      case 'team-leave': {
        const team = teamOf(msg.teamId);
        if (!team || !memberOf(team, deviceId)) return fail('No eres miembro de ese equipo.');
        team.members = team.members.filter((m) => m.deviceId !== deviceId);
        if (!team.members.length) state.teams = state.teams.filter((t) => t !== team);
        save();
        return send(ws, { type: 'team-left', ref: msg.ref ?? null, teamId: team.id });
      }
      default:
        return fail('Mensaje de equipo desconocido.');
    }
  }

  function onDesktop(ws: WebSocket, ip: string) {
    let deviceId: string | undefined;
    const helloTimer = setTimeout(() => ws.close(4408, 'Sin saludo'), 10_000);
    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 30_000);
    ws.on('pong', () => (alive = true));

    ws.on('message', (data) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(data)) as Record<string, unknown>;
      } catch {
        return ws.close(4400, 'JSON inválido');
      }
      if (!deviceId) {
        if (msg.type !== 'hello' || typeof msg.deviceId !== 'string' || typeof msg.secret !== 'string') return ws.close(4401, 'Saludo inválido');
        if (!ID_RE.test(msg.deviceId) || !SECRET_RE.test(msg.secret)) return ws.close(4401, 'Credenciales inválidas');
        const name = String(msg.name ?? 'Computadora').replace(/[^\p{L}\p{N} ._()'’-]/gu, '').slice(0, 60) || 'Computadora';
        let device = state.devices.find((d) => d.id === msg.deviceId);
        if (device) {
          if (!sameHash(device.secretHash, sha(msg.secret))) return ws.close(4401, 'Credenciales inválidas');
        } else {
          if (state.devices.length >= maxDevices) return ws.close(4403, 'El relay no admite más equipos');
          if (!registerLimit.allow(ip)) return ws.close(4429, 'Demasiados registros');
          device = { id: msg.deviceId, secretHash: sha(msg.secret), name, createdAt: new Date().toISOString(), lastSeen: '' };
          state.devices.push(device);
        }
        device.name = name;
        device.lastSeen = new Date().toISOString();
        save();
        clearTimeout(helloTimer);
        deviceId = device.id;
        const previous = sockets.get(deviceId);
        if (previous && previous !== ws) previous.close(4409, 'Conectado desde otra ventana');
        sockets.set(deviceId, ws);
        send(ws, { type: 'ready', phones: phonesOf(deviceId) });
        return;
      }

      switch (msg.type) {
        // Latido del escritorio: confirma que la conexión sigue viva en los dos sentidos.
        case 'ping':
          send(ws, { type: 'pong' });
          return;
        case 'pair-start': {
          for (const [c, p] of pairings) if (p.deviceId === deviceId || p.expiresAt < Date.now()) pairings.delete(c);
          let code = '';
          do code = Array.from(randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');
          while (pairings.has(code));
          const expiresAt = Date.now() + pairingTtl;
          pairings.set(code, { deviceId, expiresAt });
          send(ws, { type: 'pair-code', code, expiresAt: new Date(expiresAt).toISOString() });
          break;
        }
        case 'revoke': {
          const before = state.phones.length;
          state.phones = state.phones.filter((p) => !(p.deviceId === deviceId && p.id === msg.phoneId));
          if (state.phones.length !== before) save();
          send(ws, { type: 'phones', phones: phonesOf(deviceId) });
          break;
        }
        case 'phones':
          send(ws, { type: 'phones', phones: phonesOf(deviceId) });
          break;
        case 'result': {
          const c = typeof msg.id === 'string' ? calls.get(msg.id) : undefined;
          if (!c || c.deviceId !== deviceId) break; // solo responde quien recibió la llamada
          clearTimeout(c.timer);
          calls.delete(msg.id as string);
          if (msg.ok === true) json(c.res, 200, { value: msg.value ?? null });
          else json(c.res, 400, { error: String(msg.error ?? 'Error en la computadora.').slice(0, 2000) });
          break;
        }
        default:
          if (typeof msg.type === 'string' && msg.type.startsWith('team-')) onTeam(ws, deviceId, msg);
          break;
      }
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      clearInterval(ping);
      if (deviceId && sockets.get(deviceId) === ws) {
        sockets.delete(deviceId);
        for (const [id, c] of calls) {
          if (c.deviceId !== deviceId) continue;
          clearTimeout(c.timer);
          calls.delete(id);
          json(c.res, 503, { error: 'Tu computadora se desconectó.' });
        }
      }
    });
  }

  return {
    server,
    syncFeedback: () => feedback.syncGithub(),
    close: () =>
      new Promise<void>((resolve) => {
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveNow();
        }
        downloads.flush();
        for (const ws of sockets.values()) ws.terminate();
        wss.close();
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
