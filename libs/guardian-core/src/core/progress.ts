import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Assessment } from './assess.js';
import { AuditLog } from './audit.js';
import { auditFile, pendingDir } from './config.js';
import { buildHistory, type TaskHistory } from './history.js';
import { checkProduction } from './production.js';
import { projectSnapshot, type ProjectSnapshot } from './snapshot.js';
import type { GuardianProject } from './types.js';

/**
 * Progreso del proyecto: qué está HECHO y qué FALTA, para seguir el desarrollo sin
 * perder la pista (entre sesiones, equipos o IAs).
 *
 * Guardian lo mantiene a partir de datos verificables, no de lo que diga la IA:
 * - Tareas: su ciclo (esperando aprobación, aplicada, bloqueada por Guardian…).
 * - Controles: hallazgos del último diagnóstico de adecuación (se cierran cuando un
 *   diagnóstico posterior ya no los encuentra).
 * - Pruebas de endpoints: cada endpoint sin prueba, o protegido sin prueba 401/403.
 * - Pendientes propios: los que añade la persona (los cierra ella o una tarea aplicada).
 *
 * Se guarda en .guardian/progress/progreso.json (va al repositorio, no se ignora) y se
 * genera PROGRESO.md para leerlo en cualquier editor.
 */
export type ProgressStatus = 'pending' | 'in-progress' | 'blocked' | 'done' | 'accepted-risk' | 'discarded';
export type ProgressSource = 'task' | 'control' | 'endpoint' | 'production' | 'manual';

export interface ProgressEvidence {
  at: string;
  kind: 'task' | 'assessment' | 'test' | 'manual' | 'commit';
  note: string;
  ref?: string;
}

export interface ProgressItem {
  id: string;
  source: ProgressSource;
  /** Control (SEC-…), endpoint ("POST /orders"), id de tarea… */
  ref?: string;
  title: string;
  detail?: string;
  status: ProgressStatus;
  files?: string[];
  /** Encargo listo para "Continuar" (va a Nueva tarea). */
  task?: string;
  /** Tarea de Guardian que lo está resolviendo. */
  taskId?: string;
  /** La persona fijó el estado (riesgo aceptado / descartado). */
  pinned?: boolean;
  evidence: ProgressEvidence[];
  createdAt: string;
  updatedAt: string;
}

export interface ProgressLogEntry {
  at: string;
  kind: 'new' | 'done' | 'reopened' | 'status' | 'note';
  text: string;
  itemId?: string;
}

export interface ProgressFile {
  version: 1;
  updatedAt: string;
  lastAssessmentAt?: string;
  items: ProgressItem[];
  log: ProgressLogEntry[];
}

export interface ProgressReport extends ProgressFile {
  summary: { total: number; done: number; pending: number; inProgress: number; blocked: number; acceptedRisk: number; percent: number };
  /** Siguientes pasos sugeridos, en orden. */
  next: ProgressItem[];
}

const OPEN: ProgressStatus[] = ['pending', 'in-progress', 'blocked'];
const MAX_LOG = 300;
const MAX_CLOSED = 400;
/** Marca que vincula una tarea con un pendiente: se añade al encargo al pulsar "Continuar". */
export const PROGRESS_MARK = /\[progreso:([a-z0-9:_\-./ ]{1,160})\]/i;

export function progressDir(root: string): string {
  return join(root, '.guardian', 'progress');
}

function emptyFile(): ProgressFile {
  return { version: 1, updatedAt: new Date().toISOString(), items: [], log: [] };
}

export function readProgress(root: string): ProgressFile {
  const file = join(progressDir(root), 'progreso.json');
  if (!existsSync(file)) return emptyFile();
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as ProgressFile;
    if (data?.version !== 1 || !Array.isArray(data.items)) return emptyFile();
    return { ...data, log: Array.isArray(data.log) ? data.log : [] };
  } catch {
    return emptyFile();
  }
}

function save(root: string, data: ProgressFile): void {
  const dir = progressDir(root);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.progreso.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, join(dir, 'progreso.json'));
  writeFileSync(join(dir, 'PROGRESO.md'), renderProgressMarkdown(report(data)));
}

function firstLine(text: string): string {
  const line = text.split('\n').map((l) => l.replace(/^#+\s*/, '').replace(PROGRESS_MARK, '').trim()).find(Boolean) ?? 'Tarea';
  return line.length > 110 ? `${line.slice(0, 107)}…` : line;
}

function latestAssessment(root: string): Assessment | undefined {
  const dir = join(root, '.guardian', 'reports');
  if (!existsSync(dir)) return undefined;
  const last = readdirSync(dir).filter((f) => /^adecuacion-.*\.json$/.test(f)).sort().at(-1);
  if (!last) return undefined;
  try {
    return JSON.parse(readFileSync(join(dir, last), 'utf8')) as Assessment;
  } catch {
    return undefined;
  }
}

function endpointTask(e: { method: string; path: string; file: string; line: number; protected: boolean }, authOnly: boolean): string {
  return [
    `# Pruebas del endpoint ${e.method} ${e.path}`,
    '',
    `Archivo: ${e.file}:${e.line}`,
    authOnly
      ? 'Añade la prueba que demuestra que sin token responde 401 y con un usuario sin permiso 403.'
      : `Crea la prueba de endpoint que llama a ${e.method} ${e.path}: respuesta correcta con datos válidos, 400 con datos inválidos${e.protected ? ' y 401/403 sin token o sin permiso' : ''}.`,
    'Sigue los controles de seguridad y el patrón de pruebas del proyecto.',
  ].join('\n');
}

interface Ctx {
  data: ProgressFile;
  now: string;
  byId: Map<string, ProgressItem>;
}

function upsert(ctx: Ctx, id: string, init: Omit<ProgressItem, 'id' | 'evidence' | 'createdAt' | 'updatedAt'>): ProgressItem {
  let item = ctx.byId.get(id);
  if (!item) {
    item = { id, ...init, evidence: [], createdAt: ctx.now, updatedAt: ctx.now };
    ctx.data.items.push(item);
    ctx.byId.set(id, item);
    if (OPEN.includes(item.status)) ctx.data.log.push({ at: ctx.now, kind: 'new', text: `Pendiente: ${item.title}`, itemId: id });
    else if (item.status === 'done') ctx.data.log.push({ at: ctx.now, kind: 'done', text: `Hecho: ${item.title}`, itemId: id });
    return item;
  }
  const { status, ...rest } = init;
  Object.assign(item, rest);
  setStatus(ctx, item, status);
  return item;
}

function setStatus(ctx: Ctx, item: ProgressItem, status: ProgressStatus, evidence?: Omit<ProgressEvidence, 'at'>): void {
  if (item.pinned && (item.status === 'accepted-risk' || item.status === 'discarded') && status !== 'done') return;
  if (item.status === status) return;
  const wasOpen = OPEN.includes(item.status);
  item.status = status;
  item.updatedAt = ctx.now;
  if (status === 'done') item.pinned = false;
  if (evidence) item.evidence.push({ at: ctx.now, ...evidence });
  if (status === 'done') ctx.data.log.push({ at: ctx.now, kind: 'done', text: `Hecho: ${item.title}`, itemId: item.id });
  else if (OPEN.includes(status) && !wasOpen) ctx.data.log.push({ at: ctx.now, kind: 'reopened', text: `Vuelve a faltar: ${item.title}`, itemId: item.id });
}

function taskStatus(h: TaskHistory): ProgressStatus {
  switch (h.outcome) {
    case 'applied':
      return 'done';
    case 'pending':
    case 'approved':
      return 'in-progress';
    case 'rejected_by_guardian':
      return 'blocked';
    case 'rolled_back':
      return 'pending';
    case 'rejected_by_human':
      return 'discarded';
  }
}

function taskNote(h: TaskHistory): string {
  switch (h.outcome) {
    case 'applied':
      return `Aplicada${h.applied?.commit ? ` (commit ${h.applied.commit.slice(0, 8)})` : ''}: ${h.applied?.files.length ?? 0} archivo(s).`;
    case 'pending':
      return 'Propuesta esperando tu aprobación.';
    case 'approved':
      return 'Aprobada: falta aplicarla.';
    case 'rejected_by_guardian': {
      const last = h.violationsByAttempt.at(-1)?.violations ?? [];
      return `Guardian rechazó la respuesta de la IA: ${last.slice(0, 3).map((v) => v.code).join(', ') || 'no cumplió los controles'}.`;
    }
    case 'rolled_back':
      return 'Se deshizo: vuelve a faltar.';
    case 'rejected_by_human':
      return 'La rechazaste.';
  }
}

/**
 * Recalcula el progreso con los datos actuales de Guardian y lo guarda.
 * `assessment`: el diagnóstico recién hecho (si no, se usa el último guardado).
 */
export function syncProgress(project: GuardianProject, opts: { assessment?: Assessment; snapshot?: ProjectSnapshot } = {}): ProgressReport {
  const root = project.root;
  const data = readProgress(root);
  const ctx: Ctx = { data, now: new Date().toISOString(), byId: new Map(data.items.map((i) => [i.id, i])) };

  // 1) Tareas (auditoría).
  const history = buildHistory(new AuditLog(auditFile(root)).readAll(), project.rules);
  for (const h of history) {
    let status = taskStatus(h);
    // La propuesta ya no existe en disco (se borró o se limpió): no puede seguir "en curso".
    const orphan = (h.outcome === 'pending' || h.outcome === 'approved') && /^[0-9a-f-]{36}$/.test(h.taskId) && !existsSync(join(pendingDir(root), `${h.taskId}.json`));
    if (orphan) status = 'discarded';
    const linked = PROGRESS_MARK.exec(h.task)?.[1];
    const id = `task:${h.taskId}`;
    const item = upsert(ctx, id, {
      source: 'task',
      ref: h.taskId,
      title: firstLine(h.task),
      detail: orphan ? 'La propuesta ya no está disponible (se eliminó o se limpió). Si aún hace falta, vuelve a pedirla.' : taskNote(h),
      status,
      files: h.applied?.files ?? h.proposal?.changes?.map((c) => c.file),
      taskId: h.taskId,
      task: status === 'blocked' || status === 'pending' ? h.task : undefined,
    });
    if (item.createdAt === ctx.now) item.createdAt = h.startedAt;
    if (status === 'done' && !item.evidence.length) {
      item.evidence.push({ at: h.applied?.at ?? ctx.now, kind: h.applied?.commit ? 'commit' : 'task', note: taskNote(h), ref: h.applied?.commit ?? h.taskId });
    }
    // La tarea vinculada a un pendiente lo pone "en curso"; si es propio y se aplica, lo cierra.
    const target = linked ? ctx.byId.get(linked) : undefined;
    if (target && target.id !== id) {
      target.taskId = h.taskId;
      if (status === 'done' && target.source === 'manual') setStatus(ctx, target, 'done', { kind: 'task', note: `Resuelto por la tarea aplicada: ${firstLine(h.task)}`, ref: h.taskId });
      else if ((status === 'in-progress' || status === 'blocked') && target.status === 'pending') setStatus(ctx, target, 'in-progress');
      else if ((status === 'discarded' || status === 'pending') && target.status === 'in-progress') setStatus(ctx, target, 'pending');
    }
  }

  // Una tarea reintentada (mismo título) deja atrás a las anteriores sin cerrar.
  const tasks = data.items.filter((i) => i.source === 'task').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const newest = new Set<string>();
  for (const t of tasks) {
    if (newest.has(t.title)) {
      if (t.status === 'blocked' || t.status === 'pending') setStatus(ctx, t, 'discarded', { kind: 'task', note: 'Se reintentó en una tarea más reciente.' });
    } else newest.add(t.title);
  }

  // 2) Controles: solo cuando hay un diagnóstico nuevo.
  const assessment = opts.assessment ?? latestAssessment(root);
  if (assessment && assessment.createdAt !== data.lastAssessmentAt) {
    const seen = new Set<string>();
    for (const g of assessment.groups) {
      const id = `control:${g.code}`;
      seen.add(id);
      upsert(ctx, id, {
        source: 'control',
        ref: g.code,
        title: g.label,
        detail: `${g.count} hallazgo(s) en ${g.files.length} archivo(s) según el diagnóstico del ${assessment.createdAt.slice(0, 10)}.`,
        status: ctx.byId.get(id)?.status === 'in-progress' ? 'in-progress' : 'pending',
        files: g.files.slice(0, 30),
        task: g.task,
      });
    }
    for (const item of data.items) {
      if (item.source === 'control' && !seen.has(item.id) && OPEN.includes(item.status)) {
        setStatus(ctx, item, 'done', { kind: 'assessment', note: `El diagnóstico del ${assessment.createdAt.slice(0, 10)} ya no lo encuentra.` });
      }
    }
    data.lastAssessmentAt = assessment.createdAt;
  }

  // 3) Pruebas de endpoints (estado actual del código).
  let snap = opts.snapshot;
  try {
    snap ??= projectSnapshot(project);
  } catch {
    snap = undefined;
  }
  if (snap) {
    const present = new Set<string>();
    for (const e of snap.endpoints) {
      const name = `${e.method} ${e.path}`;
      const testId = `endpoint:${name}`;
      const authId = `endpoint-auth:${name}`;
      present.add(testId);
      present.add(authId);
      if (!e.tested) {
        upsert(ctx, testId, { source: 'endpoint', ref: name, title: `Prueba para ${name}`, detail: `${e.file}:${e.line}${e.protected ? ' · protegido' : ''}`, status: ctx.byId.get(testId)?.status === 'in-progress' ? 'in-progress' : 'pending', files: [e.file], task: endpointTask(e, false) });
      } else if (ctx.byId.has(testId)) {
        setStatus(ctx, ctx.byId.get(testId)!, 'done', { kind: 'test', note: 'Ya hay una prueba que llama al endpoint.' });
      }
      if (e.tested && e.protected && !e.authTested) {
        upsert(ctx, authId, { source: 'endpoint', ref: name, title: `Prueba 401/403 para ${name}`, detail: `${e.file}:${e.line} · protegido`, status: ctx.byId.get(authId)?.status === 'in-progress' ? 'in-progress' : 'pending', files: [e.file], task: endpointTask(e, true) });
      } else if (ctx.byId.has(authId) && e.authTested) {
        setStatus(ctx, ctx.byId.get(authId)!, 'done', { kind: 'test', note: 'Ya hay prueba 401/403.' });
      }
    }
    for (const item of data.items) {
      if (item.source === 'endpoint' && !present.has(item.id) && OPEN.includes(item.status)) {
        setStatus(ctx, item, 'discarded', { kind: 'test', note: 'El endpoint ya no existe en el código.' });
      }
    }
  }

  // 4) Pase a producción: cada control que falla es un pendiente; se cierra cuando pasa.
  if (snap) {
    try {
      const prod = checkProduction(project, { snapshot: snap, save: false });
      for (const c of prod.checks) {
        const id = `prod:${c.id}`;
        if (c.status === 'fail') {
          upsert(ctx, id, { source: 'production', ref: c.id, title: `Producción: ${c.title}`, detail: c.evidence.slice(0, 2).join(' '), status: ctx.byId.get(id)?.status === 'in-progress' ? 'in-progress' : 'pending', files: c.files, task: c.fix });
        } else if (ctx.byId.has(id)) {
          const item = ctx.byId.get(id)!;
          if (c.status === 'na') setStatus(ctx, item, 'discarded', { kind: 'assessment', note: c.evidence[0] ?? 'Ya no aplica.' });
          else setStatus(ctx, item, 'done', { kind: 'assessment', note: c.evidence[0] ?? 'Cumple.' });
        }
      }
    } catch {
      /* la revisión de producción no debe frenar el progreso */
    }
  }

  prune(data);
  data.updatedAt = ctx.now;
  save(root, data);
  return report(data);
}

function prune(data: ProgressFile): void {
  const closed = data.items.filter((i) => !OPEN.includes(i.status)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const drop = new Set(closed.slice(MAX_CLOSED).map((i) => i.id));
  if (drop.size) data.items = data.items.filter((i) => !drop.has(i.id));
  for (const i of data.items) i.evidence = i.evidence.slice(-10);
  data.log = data.log.slice(-MAX_LOG);
}

const PRIORITY: Record<ProgressStatus, number> = { blocked: 0, 'in-progress': 1, pending: 2, 'accepted-risk': 8, done: 9, discarded: 9 };
const SOURCE_PRIORITY: Record<ProgressSource, number> = { task: 0, control: 1, endpoint: 2, production: 2, manual: 1 };

export function report(data: ProgressFile): ProgressReport {
  const count = (s: ProgressStatus) => data.items.filter((i) => i.status === s).length;
  const done = count('done');
  const pending = count('pending');
  const inProgress = count('in-progress');
  const blocked = count('blocked');
  const acceptedRisk = count('accepted-risk');
  const relevant = done + pending + inProgress + blocked + acceptedRisk;
  const next = data.items
    .filter((i) => OPEN.includes(i.status))
    .sort((a, b) => PRIORITY[a.status] - PRIORITY[b.status] || SOURCE_PRIORITY[a.source] - SOURCE_PRIORITY[b.source] || a.createdAt.localeCompare(b.createdAt))
    .slice(0, 8);
  return {
    ...data,
    summary: { total: data.items.length, done, pending, inProgress, blocked, acceptedRisk, percent: relevant ? Math.round(((done + acceptedRisk) / relevant) * 100) : 0 },
    next,
  };
}

export class ProgressError extends Error {}

/** Pendiente propio de la persona (p. ej. "Integrar pagos con Azul"). */
export function addProgressItem(project: GuardianProject, input: { title: string; detail?: string }): ProgressReport {
  const title = String(input.title ?? '').trim();
  if (title.length < 3 || title.length > 200) throw new ProgressError('El pendiente necesita un título de 3 a 200 caracteres.');
  const detail = input.detail ? String(input.detail).trim().slice(0, 2000) : undefined;
  const data = readProgress(project.root);
  const now = new Date().toISOString();
  const id = `manual:${randomUUID().slice(0, 8)}`;
  data.items.push({ id, source: 'manual', title, detail, status: 'pending', task: [`# ${title}`, '', detail ?? ''].join('\n').trim(), evidence: [{ at: now, kind: 'manual', note: 'Añadido por ti.' }], createdAt: now, updatedAt: now });
  data.log.push({ at: now, kind: 'new', text: `Pendiente: ${title}`, itemId: id });
  data.updatedAt = now;
  save(project.root, data);
  new AuditLog(auditFile(project.root)).append('progress.updated', 'progress', { id, action: 'add', title });
  return report(data);
}

/**
 * Cambia el estado de un pendiente. Lo que verifica Guardian (controles, pruebas,
 * tareas) no se puede marcar "hecho" a mano: se cierra cuando la verificación pasa.
 * Riesgo aceptado y descartar piden un motivo.
 */
export function updateProgressItem(project: GuardianProject, input: { id: string; status?: ProgressStatus; note?: string }): ProgressReport {
  const data = readProgress(project.root);
  const item = data.items.find((i) => i.id === input.id);
  if (!item) throw new ProgressError('Ese pendiente ya no existe.');
  const note = input.note ? String(input.note).trim().slice(0, 500) : '';
  const now = new Date().toISOString();
  if (input.status) {
    const allowed: ProgressStatus[] = item.source === 'manual' ? ['pending', 'in-progress', 'done', 'discarded'] : ['pending', 'accepted-risk', 'discarded'];
    if (!allowed.includes(input.status)) {
      throw new ProgressError(item.source === 'manual' ? 'Estado no válido.' : 'Guardian lo marca como hecho cuando lo verifica (diagnóstico, pruebas o tarea aplicada).');
    }
    if ((input.status === 'accepted-risk' || input.status === 'discarded') && note.length < 10) throw new ProgressError('Explica el motivo (mínimo 10 caracteres).');
    const ctx: Ctx = { data, now, byId: new Map() };
    item.pinned = false;
    setStatus(ctx, item, input.status, { kind: 'manual', note: note || `Marcado como «${LABEL[input.status].toLowerCase()}» por ti.` });
    item.pinned = input.status === 'accepted-risk' || input.status === 'discarded';
    data.log.push({ at: now, kind: 'status', text: `${item.title} → ${input.status}${note ? ` (${note})` : ''}`, itemId: item.id });
  } else if (note) {
    item.evidence.push({ at: now, kind: 'manual', note });
    item.updatedAt = now;
    data.log.push({ at: now, kind: 'note', text: `Nota en ${item.title}: ${note}`, itemId: item.id });
  }
  data.updatedAt = now;
  prune(data);
  save(project.root, data);
  new AuditLog(auditFile(project.root)).append('progress.updated', 'progress', { id: item.id, action: input.status ? 'status' : 'note', status: input.status, note });
  return report(data);
}

const LABEL: Record<ProgressStatus, string> = { pending: 'Falta', 'in-progress': 'En curso', blocked: 'Bloqueado', done: 'Hecho', 'accepted-risk': 'Riesgo aceptado', discarded: 'Descartado' };

export function renderProgressMarkdown(r: ProgressReport): string {
  const s = r.summary;
  const open = r.items.filter((i) => OPEN.includes(i.status));
  const done = r.items.filter((i) => i.status === 'done').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 60);
  const line = (i: ProgressItem) => `- **${LABEL[i.status]}** · ${i.title}${i.detail ? ` — ${i.detail}` : ''}${i.files?.length ? ` (\`${i.files.slice(0, 3).join('`, `')}\`)` : ''}`;
  return [
    '# Progreso del proyecto',
    '',
    `Generado por Guardian el ${r.updatedAt.slice(0, 16).replace('T', ' ')}. No lo edites a mano: usa la pantalla Progreso.`,
    '',
    `**${s.percent}% completado** · ${s.done} hecho(s) · ${s.pending} por hacer · ${s.inProgress} en curso · ${s.blocked} bloqueado(s) · ${s.acceptedRisk} riesgo(s) aceptado(s)`,
    '',
    '## Siguientes pasos',
    ...(r.next.length ? r.next.map((i, n) => `${n + 1}. ${i.title}${i.detail ? ` — ${i.detail}` : ''}`) : ['Nada pendiente.']),
    '',
    '## Falta por completar',
    ...(open.length ? open.map(line) : ['Nada pendiente.']),
    '',
    '## Hecho (recientes)',
    ...(done.length ? done.map(line) : ['Todavía nada.']),
    '',
  ].join('\n');
}

/** Resumen corto para el chat: lo que falta y lo que sigue. */
export function progressBlock(root: string): string | undefined {
  const r = report(readProgress(root));
  if (!r.items.length) return undefined;
  const s = r.summary;
  return [
    `Progreso guardado por Guardian: ${s.percent}% · ${s.done} hecho(s), ${s.pending} por hacer, ${s.inProgress} en curso, ${s.blocked} bloqueado(s).`,
    'Siguientes pasos (continúa desde aquí, en este orden, salvo que la persona pida otra cosa):',
    ...r.next.map((i, n) => `${n + 1}. [${LABEL[i.status]}] ${i.title}${i.detail ? ` — ${i.detail}` : ''}`),
  ].join('\n');
}
