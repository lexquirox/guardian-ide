// Equipo: varios desarrolladores, cada uno con su Guardian y su IA, sobre el mismo repo.
//
// Reglas que este módulo hace cumplir (sin red ni disco, salvo `repoFingerprintOf`):
// - El código viaja solo por Git: aquí solo hay metadatos (rama, SHA, archivos, resumen).
// - Gana quien publica primero, según la secuencia que asigna el relay, nunca el reloj local.
// - Cada evento va firmado con la clave Ed25519 del miembro; uno con firma ajena no se aplica.
// - Nadie valida su propio trabajo: la segunda capa la da otro miembro.

import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type {
  TeamDto,
  TeamEventDto,
  TeamEventType,
  TeamMemberDto,
  TeamPublicationDto,
  TeamReviewDto,
  TeamReviewResult,
  TeamTaskDto,
} from '@guardian/contracts';

/** Duración por defecto de una reserva de tarea. */
export const TEAM_LEASE_MINUTES = 120;
const MAX_SCOPE = 200;
const MAX_TEXT = 4000;

// ── Identidad del repo ──

/** `git@host:org/repo.git`, `https://user@host/org/repo`, `ssh://git@host:22/org/repo` → `host/org/repo`. */
export function normalizeRemote(url: string): string {
  let s = url.trim();
  if (!s) return '';
  const scp = /^[\w.-]+@([^:/]+):(?!\/)(.+)$/.exec(s);
  if (scp) s = `${scp[1]}/${scp[2]}`;
  else {
    try {
      const u = new URL(s);
      s = `${u.hostname}${u.pathname}`;
    } catch {
      /* ruta local u otro formato: se usa tal cual */
    }
  }
  s = s.replace(/\.git\/?$/i, '').replace(/\/+$/, '');
  const slash = s.indexOf('/');
  return slash < 0 ? s.toLowerCase() : s.slice(0, slash).toLowerCase() + s.slice(slash);
}

/** Huella del repo: remoto normalizado + commit raíz. Dos clones del mismo repo dan la misma. */
export function repoFingerprint(remote: string, rootSha: string): string {
  return `${normalizeRemote(remote)}#${rootSha.trim().slice(0, 12)}`;
}

/** Lee la huella del repo en `cwd` (remoto `origin`, o el primero, y commit raíz). */
export function repoFingerprintOf(cwd: string): string | null {
  const git = (...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const remotes = git('remote').split('\n').filter(Boolean);
    const name = remotes.includes('origin') ? 'origin' : remotes[0];
    if (!name) return null;
    const url = git('remote', 'get-url', name);
    const root = git('rev-list', '--max-parents=0', 'HEAD').split('\n').filter(Boolean).sort()[0];
    return root ? repoFingerprint(url, root) : null;
  } catch {
    return null;
  }
}

// ── Claves y firma ──

export interface TeamKeys {
  /** SPKI DER en base64: se comparte con el equipo. */
  publicKey: string;
  /** PKCS8 DER en base64: va a la keychain, nunca a disco plano ni a un .env. */
  privateKey: string;
}

export function generateTeamKeys(): TeamKeys {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
}

/** JSON con las claves ordenadas: el mismo objeto da siempre los mismos bytes. */
export function teamCanonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(teamCanonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${teamCanonicalJson(o[k])}`)
    .join(',')}}`;
}

function signedBytes(ev: Omit<TeamEventDto, 'sig' | 'seq'>): Buffer {
  const { id, type, teamId, devId, at, data } = ev;
  return Buffer.from(teamCanonicalJson({ id, type, teamId, devId, at, data }), 'utf8');
}

export function signTeamEvent(ev: Omit<TeamEventDto, 'sig' | 'seq'>, privateKey: string): TeamEventDto {
  const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  return { ...ev, sig: sign(null, signedBytes(ev), key).toString('base64') };
}

export function verifyTeamEvent(ev: TeamEventDto, publicKey: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    return verify(null, signedBytes(ev), key, Buffer.from(ev.sig, 'base64'));
  } catch {
    return false;
  }
}

/** Crea y firma un evento nuevo (sin `seq`: lo asigna el relay). */
export function makeTeamEvent(
  type: TeamEventType,
  teamId: string,
  devId: string,
  data: Record<string, unknown>,
  privateKey: string,
  at = new Date(),
): TeamEventDto {
  return signTeamEvent({ id: randomUUID(), type, teamId, devId, at: at.toISOString(), data }, privateKey);
}

// ── Alcance y solapamiento ──

/** Ruta del repo limpia: sin `./`, sin barra final, con `/`. Vacía o con `..` → null. */
export function cleanRepoPath(p: string): string | null {
  const s = p.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/');
  if (!s || s.startsWith('/') || s.split('/').includes('..')) return null;
  return s;
}

/** Archivos que coinciden: iguales, o uno dentro de una carpeta del otro. */
export function overlappingPaths(a: readonly string[], b: readonly string[]): string[] {
  const out = new Set<string>();
  for (const x of a)
    for (const y of b) {
      if (x === y || y.startsWith(`${x}/`)) out.add(y);
      else if (x.startsWith(`${y}/`)) out.add(x);
    }
  return [...out].sort();
}

// ── Estado del equipo (reductor de eventos) ──

export interface TeamState {
  team: TeamDto;
  tasks: TeamTaskDto[];
}

export interface TeamApplyResult {
  state: TeamState;
  applied: boolean;
  /** Por qué no se aplicó (en español, para mostrar). */
  reason?: string;
}

export function emptyTeamState(team: Omit<TeamDto, 'lastSeq'> & { lastSeq?: number }): TeamState {
  return { team: { ...team, lastSeq: team.lastSeq ?? 0 }, tasks: [] };
}

const str = (v: unknown, max = MAX_TEXT) => (typeof v === 'string' ? v.slice(0, max) : '');
const strList = (v: unknown) =>
  Array.isArray(v)
    ? [...new Set(v.map((x) => (typeof x === 'string' ? cleanRepoPath(x) : null)).filter((x): x is string => !!x))].slice(0, MAX_SCOPE)
    : [];
const SHA_RE = /^[0-9a-f]{7,64}$/i;

export function leaseExpired(task: TeamTaskDto, now: Date): boolean {
  return !task.leaseUntil || Date.parse(task.leaseUntil) <= now.getTime();
}

/** Estados en los que una publicación cuenta para decidir precedencia. */
const LIVE: ReadonlySet<TeamTaskDto['status']> = new Set(['published', 'in_review', 'validated', 'merged']);

/**
 * Aplica un evento ya ordenado por el relay. Es puro: devuelve un estado nuevo.
 * Un evento repetido (seq ya visto), mal firmado o no permitido no cambia nada.
 */
export function applyTeamEvent(state: TeamState, ev: TeamEventDto, now = new Date(ev.at)): TeamApplyResult {
  const no = (reason: string): TeamApplyResult => ({ state, applied: false, reason });
  if (ev.teamId !== state.team.id) return no('El evento es de otro equipo.');
  if (typeof ev.seq !== 'number' || ev.seq <= state.team.lastSeq) return no('Evento ya aplicado o sin secuencia del relay.');

  const members = state.team.members;
  const author = members.find((m) => m.devId === ev.devId);
  const key = ev.type === 'team.join' && !author ? str(ev.data.publicKey, 200) : author?.publicKey;
  if (!key || !verifyTeamEvent(ev, key)) return no('Firma inválida o miembro desconocido.');

  const next: TeamState = { team: { ...state.team, lastSeq: ev.seq }, tasks: state.tasks };
  const skip = (reason: string): TeamApplyResult => ({ state: { ...state, team: { ...state.team, lastSeq: ev.seq! } }, applied: false, reason });
  const tasks = state.tasks;
  const find = (id: unknown) => tasks.find((t) => t.id === id);
  const put = (task: TeamTaskDto) => {
    next.tasks = tasks.some((t) => t.id === task.id) ? tasks.map((t) => (t.id === task.id ? task : t)) : [...tasks, task];
  };

  switch (ev.type) {
    case 'team.join': {
      if (author) return skip('Ya es miembro.');
      const m: TeamMemberDto = {
        devId: ev.devId,
        name: str(ev.data.name, 60) || 'Desarrollador',
        publicKey: key,
        role: members.length === 0 ? 'owner' : 'member',
        joinedAt: ev.at,
      };
      next.team = { ...next.team, members: [...members, m] };
      return { state: next, applied: true };
    }

    case 'task.upsert': {
      const id = str(ev.data.id, 80);
      if (!id) return skip('Falta el id de la tarea.');
      const prev = find(id);
      if (prev && prev.createdBy !== ev.devId && prev.assignee !== ev.devId) return skip('Solo quien la creó o quien la tiene puede editarla.');
      const title = str(ev.data.title, 200) || prev?.title || '';
      if (!title) return skip('La tarea necesita un título.');
      put({
        id,
        title,
        detail: ev.data.detail !== undefined ? str(ev.data.detail) : (prev?.detail ?? ''),
        status: prev?.status ?? 'open',
        createdBy: prev?.createdBy ?? ev.devId,
        assignee: prev?.assignee ?? null,
        scope: ev.data.scope !== undefined ? strList(ev.data.scope) : (prev?.scope ?? []),
        leaseUntil: prev?.leaseUntil ?? null,
        updatedAt: ev.at,
        publication: prev?.publication ?? null,
        reviews: prev?.reviews ?? [],
        conflictWith: prev?.conflictWith ?? null,
        merged: prev?.merged ?? null,
      });
      return { state: next, applied: true };
    }

    case 'task.claim': {
      const t = find(ev.data.taskId);
      if (!t) return skip('La tarea no existe.');
      const mine = t.assignee === ev.devId;
      const free = t.status === 'open' || ((t.status === 'claimed' || t.status === 'in_progress') && leaseExpired(t, now));
      if (!mine && !free) return skip('La tarea ya la tiene otro miembro.');
      if (!mine && !['open', 'claimed', 'in_progress'].includes(t.status)) return skip('La tarea ya se publicó.');
      const minutes = Math.min(Math.max(Number(ev.data.leaseMinutes) || TEAM_LEASE_MINUTES, 5), 24 * 60);
      put({
        ...t,
        assignee: ev.devId,
        status: mine && t.status !== 'open' && t.status !== 'claimed' ? t.status : ev.data.started === true ? 'in_progress' : 'claimed',
        leaseUntil: new Date(now.getTime() + minutes * 60_000).toISOString(),
        updatedAt: ev.at,
      });
      return { state: next, applied: true };
    }

    case 'task.release': {
      const t = find(ev.data.taskId);
      if (!t) return skip('La tarea no existe.');
      if (t.assignee !== ev.devId) return skip('Solo quien la tiene puede soltarla.');
      if (!['claimed', 'in_progress', 'conflicted'].includes(t.status)) return skip('Una tarea publicada no se suelta.');
      put({ ...t, assignee: null, status: 'open', leaseUntil: null, updatedAt: ev.at });
      return { state: next, applied: true };
    }

    case 'task.publish': {
      const t = find(ev.data.taskId);
      if (!t) return skip('La tarea no existe.');
      if (t.assignee !== ev.devId) return skip('Solo quien tiene la tarea puede publicarla.');
      if (t.status === 'merged') return skip('La tarea ya está integrada; crea otra para nuevos cambios.');
      const baseSha = str(ev.data.baseSha, 64);
      const headSha = str(ev.data.headSha, 64);
      const branch = str(ev.data.branch, 200);
      if (!SHA_RE.test(baseSha) || !SHA_RE.test(headSha) || !branch) return skip('Faltan la rama o los SHA de la publicación.');
      const files = strList(ev.data.files);
      const builtOn = new Set([baseSha, ...(Array.isArray(ev.data.includes) ? ev.data.includes.map(String).filter((x) => SHA_RE.test(x)).slice(0, 200) : [])]);
      const pub: TeamPublicationDto = { taskId: t.id, devId: ev.devId, branch, baseSha, headSha, files, summary: str(ev.data.summary), builtOn: [...builtOn], seq: ev.seq, at: ev.at };
      // Precedencia: otra tarea ya publicada (seq menor) que toca los mismos archivos y sobre
      // la que esta no se construyó. No cuenta una que se construyó sobre una versión anterior
      // de esta misma tarea: depende de ella, no compite con ella.
      const winner = tasks.find(
        (o) =>
          o.id !== t.id &&
          o.publication &&
          LIVE.has(o.status) &&
          o.publication.seq < ev.seq! &&
          !builtOn.has(o.publication.headSha) &&
          !(t.publication && (o.publication.builtOn ?? []).includes(t.publication.headSha)) &&
          overlappingPaths(o.publication.files, files).length > 0,
      );
      put({
        ...t,
        publication: pub,
        status: winner ? 'conflicted' : 'published',
        conflictWith: winner ? winner.id : null,
        reviews: [],
        leaseUntil: null,
        updatedAt: ev.at,
      });
      return { state: next, applied: true };
    }

    case 'review.result': {
      const t = find(ev.data.taskId);
      if (!t?.publication) return skip('No hay publicación que revisar.');
      if (t.publication.devId === ev.devId) return skip('Nadie valida su propio trabajo.');
      if (t.status === 'merged') return skip('La tarea ya está integrada.');
      if (str(ev.data.headSha, 64) !== t.publication.headSha) return skip('La revisión es de una versión anterior.');
      const result = ev.data.result as TeamReviewResult;
      if (!['validated', 'improvement', 'rejected'].includes(result)) return skip('Resultado de revisión desconocido.');
      if (t.status === 'conflicted') return skip('La tarea está en conflicto: primero hay que adaptarla.');
      const review: TeamReviewDto = {
        taskId: t.id,
        reviewer: ev.devId,
        headSha: t.publication.headSha,
        result,
        notes: Array.isArray(ev.data.notes) ? ev.data.notes.map((n) => str(n, 500)).filter(Boolean).slice(0, 30) : [],
        patchRef: result === 'improvement' ? str(ev.data.patchRef, 200) || null : null,
        at: ev.at,
      };
      const reviews = [...t.reviews.filter((r) => r.reviewer !== ev.devId), review];
      const status = reviews.some((r) => r.result === 'rejected') ? 'rejected' : reviews.some((r) => r.result === 'validated') && !reviews.some((r) => r.result === 'improvement') ? 'validated' : 'in_review';
      put({ ...t, reviews, status, updatedAt: ev.at });
      return { state: next, applied: true };
    }

    case 'task.merge': {
      const t = find(ev.data.taskId);
      if (!t?.publication) return skip('No hay publicación que integrar.');
      if (t.status !== 'validated') return skip('Solo se integra una tarea validada por otro miembro.');
      if (str(ev.data.headSha, 64) !== t.publication.headSha) return skip('La integración es de una versión que no es la validada.');
      if (!t.reviews.some((r) => r.result === 'validated' && r.reviewer !== t.publication!.devId && r.headSha === t.publication!.headSha)) return skip('Falta la validación de otro miembro.');
      const sha = str(ev.data.mergeSha, 64);
      const target = str(ev.data.target, 200);
      if (!SHA_RE.test(sha) || !target) return skip('Faltan el commit o la rama de la integración.');
      put({ ...t, status: 'merged', merged: { sha, target, by: ev.devId, at: ev.at }, updatedAt: ev.at });
      return { state: next, applied: true };
    }
  }
  return skip('Tipo de evento desconocido.');
}

/** Aplica una lista de eventos en orden de secuencia. */
export function replayTeamEvents(state: TeamState, events: readonly TeamEventDto[]): TeamState {
  return [...events].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)).reduce((s, e) => applyTeamEvent(s, e).state, state);
}

/** Rama de Git de una tarea: `guardian/<dev>/<tarea>`, apta para `git check-ref-format`. */
export function teamBranch(devName: string, taskId: string): string {
  const slug = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .replace(/\.{2,}/g, '.')
      .slice(0, 40) || 'x';
  return `guardian/${slug(devName)}/${slug(taskId)}`;
}
