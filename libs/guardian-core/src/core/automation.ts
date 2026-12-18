import { relatedWork, workLedger } from './work-ledger.js';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import { matchesAny, normalizePath } from './paths.js';
import { runInLane } from './ai-lane.js';
import { applyProposal } from './apply.js';
import { cancelProposal, decide, isCancellable, pendingPath, runTask, type LlmProvider, type PendingRecord } from './pipeline.js';
import { assessProject } from './assess.js';
import { PROGRESS_MARK, readProgress, syncProgress } from './progress.js';
import type { FollowUp, FollowUpCheck } from './proposal.js';
import { worthRedispatch } from './cost-strategy.js';
import { spentSince } from './usage.js';
import { projectSnapshot } from './snapshot.js';
import type { AutomationConfig, GuardianProject } from './types.js';
import { resolveInside } from './workspace.js';
import { skillStepDone } from './skills.js';

/**
 * Automatización de Guardian: cadenas de solicitudes que avanzan solas, como un
 * agente, pero con la IA SOLO en el momento justo.
 *
 * - La IA deja planificadas las solicitudes siguientes (followUps) en su propuesta.
 * - Una tarea programada (cada N minutos, y también al aplicar una propuesta) revisa
 *   la cadena SIN IA: lee si el paso actual está aplicado y si sus comprobaciones
 *   pasan (archivo existe, endpoint con prueba, pendiente del progreso hecho).
 * - Solo cuando el paso está COMPLETADO, Guardian llama a la IA para preparar el
 *   siguiente. La propuesta resultante pasa por todas las validaciones y espera tu
 *   aprobación como cualquier otra: nada se aplica sin ti.
 * - Límites: llamadas a la IA por hora, pasos por cadena, 2 intentos por paso; si
 *   rechazas o deshaces un paso, la cadena se pausa.
 * - Aprobación automática (opcional, por cadena): si Guardian valida la propuesta sin
 *   bloqueos (nivel estándar, sin zonas sensibles, sin borrar archivos, endpoints con prueba), la
 *   aprueba y aplica sola y sigue. Si algo no cumple, espera tu aprobación y te avisa.
 * - Si un paso quedó aplicado pero le falta algo (p. ej. una prueba), la IA prepara
 *   solo lo que falta (hasta 2 correcciones) en lugar de quedarse esperando.
 */
export type StepStatus = 'waiting' | 'running' | 'proposed' | 'approved' | 'applied' | 'done' | 'blocked' | 'rejected' | 'skipped';
export type ChainStatus = 'active' | 'paused' | 'done' | 'cancelled';

export interface ChainStep {
  id: string;
  title: string;
  task: string;
  checks: FollowUpCheck[];
  status: StepStatus;
  taskId?: string;
  attempts: number;
  /** Último resultado de las comprobaciones o motivo del estado. */
  note?: string;
  /** De qué propuesta salió este paso. */
  fromTaskId?: string;
  progressId?: string;
  startedAt?: string;
  doneAt?: string;
  /** Lo que faltaba tras aplicar: la IA prepara solo eso. */
  fix?: string[];
  /** incompleto: se aplicó pero falta algo · compilacion: no compiló y se deshizo · rechazo: Guardian rechazó la respuesta. */
  fixKind?: 'incompleto' | 'compilacion' | 'rechazo';
  fixes?: number;
  /** Revisiones seguidas en que el paso estuvo aplicado pero incompleto. */
  incompleteTicks?: number;
  /** Con el límite de llamadas alcanzado: cuándo se libera un cupo. */
  waitUntil?: string;
}

export interface Chain {
  id: string;
  title: string;
  status: ChainStatus;
  everyMinutes: number;
  nextCheckAt: string;
  lastCheckAt?: string;
  createdAt: string;
  updatedAt: string;
  origin: { kind: 'proposal'; taskId: string } | { kind: 'progress' } | { kind: 'manual' };
  steps: ChainStep[];
  /** Aprueba y aplica sola las propuestas que cumplen todo (decisión tuya, por cadena). */
  autoApprove?: boolean;
  /** Lugar en la fila (1 = primero). Solo las primeras cadenas activas avanzan con la IA. */
  priority?: number;
  /** Llamadas a la IA hechas por esta cadena (para el límite por hora). */
  aiCalls: string[];
  reason?: string;
  log: { at: string; text: string }[];
}

export const DEFAULT_AUTOMATION: AutomationConfig = { enabled: true, autoCreate: true, everyMinutes: 5, maxAiCallsPerHour: 6, maxSteps: 12, maxActiveChains: 1 };
const MAX_ATTEMPTS = 2;
const MAX_FIXES = 2;
const STALE_RUNNING_MS = 15 * 60_000;
const running = new Set<string>();

export class AutomationError extends Error {}

/** ¿Guardian está revisando ahora esta cadena (o la IA preparando su paso)? Solo en memoria. */
export function isChainBusy(id: string): boolean {
  return running.has(id);
}

/** Uso del límite de llamadas a la IA en la última hora (todas las cadenas) y cuándo se libera un cupo. */
export function aiUsage(project: GuardianProject, now = Date.now()): { used: number; limit: number; freeAt?: string } {
  const hourAgo = now - 3_600_000;
  const calls = listChains(project.root)
    .flatMap((c) => c.aiCalls)
    .map((t) => Date.parse(t))
    .filter((t) => t > hourAgo)
    .sort((a, b) => a - b);
  const limit = cfg(project).maxAiCallsPerHour;
  const freeAt = calls.length >= limit ? new Date(calls[calls.length - limit]! + 3_600_000).toISOString() : undefined;
  return { used: calls.length, limit, freeAt };
}

function cfg(project: GuardianProject): AutomationConfig {
  return { ...DEFAULT_AUTOMATION, ...(project.config.automation ?? {}) };
}

function dir(root: string): string {
  return join(root, '.guardian', 'automation');
}

function file(root: string, id: string): string {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new AutomationError('Cadena inválida.');
  return join(dir(root), `${id}.json`);
}

function save(root: string, chain: Chain): void {
  mkdirSync(dir(root), { recursive: true });
  chain.updatedAt = new Date().toISOString();
  chain.log = chain.log.slice(-120);
  const tmp = join(dir(root), `.${chain.id}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(chain, null, 2));
  renameSync(tmp, file(root, chain.id));
}

/** Lo que puedes cambiar de una cadena mientras Guardian la revisa (updateChain). */
const USER_FIELDS = ['status', 'reason', 'priority', 'autoApprove', 'everyMinutes'] as const;

/**
 * Incorpora a `chain` (la copia en memoria de una revisión) lo que cambiaste en disco desde
 * `base` mientras la revisión esperaba (aplicar, compilar, la IA): cancelar, pausar, reanudar,
 * prioridad, intervalo, aprobación automática o saltar un paso. Tus cambios ganan; el registro
 * conserva las entradas de ambos. Devuelve la versión en disco como nueva base.
 */
function absorbUserChanges(root: string, chain: Chain, base: Chain): Chain {
  let disk: Chain;
  try {
    disk = getChain(root, chain.id);
  } catch {
    return base;
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // Se compara el contenido, no solo updatedAt: un cambio tuyo en el mismo milisegundo
  // (p. ej. cancelar mientras se aplica) tiene la misma marca de tiempo y se perdería.
  if (same(disk, base)) return disk;
  const target = chain as unknown as Record<string, unknown>;
  for (const k of USER_FIELDS) if (!same(disk[k], base[k])) target[k] = disk[k];
  if (!same(disk.nextCheckAt, base.nextCheckAt)) chain.nextCheckAt = disk.nextCheckAt;
  chain.steps = chain.steps.map((s) => {
    const d = disk.steps.find((x) => x.id === s.id);
    const b = base.steps.find((x) => x.id === s.id);
    return d && b && (d.status !== b.status || d.note !== b.note || d.taskId !== b.taskId) ? d : s;
  });
  const known = new Set(base.log.map((l) => `${l.at}|${l.text}`));
  const theirs = disk.log.filter((l) => !known.has(`${l.at}|${l.text}`));
  if (theirs.length) chain.log = [...chain.log, ...theirs].sort((a, b) => a.at.localeCompare(b.at));
  // Cancelar es definitivo: ninguna revisión en curso la vuelve a activar ni a pausar.
  if (disk.status === 'cancelled') chain.status = 'cancelled';
  return disk;
}

/** Guarda el resultado de una revisión sin pisar lo que cambiaste mientras tanto. */
function saveTick(root: string, chain: Chain, base: Chain): void {
  absorbUserChanges(root, chain, base);
  save(root, chain);
}

export function getChain(root: string, id: string): Chain {
  const f = file(root, id);
  if (!existsSync(f)) throw new AutomationError('Esa cadena no existe.');
  return JSON.parse(readFileSync(f, 'utf8')) as Chain;
}

export function listChains(root: string): Chain[] {
  if (!existsSync(dir(root))) return [];
  return readdirSync(dir(root))
    .filter((f) => /^[0-9a-f-]{36}\.json$/.test(f))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(dir(root), f), 'utf8')) as Chain;
      } catch {
        return undefined;
      }
    })
    .filter((c): c is Chain => !!c)
    .sort(byQueue);
}

const STATUS_ORDER: Record<ChainStatus, number> = { active: 0, paused: 1, done: 2, cancelled: 3 };

/** Orden de la fila: activas, en pausa, terminadas y canceladas; dentro, por prioridad. */
function byQueue(a: Chain, b: Chain): number {
  const g = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
  if (g) return g;
  if (a.status === 'done' || a.status === 'cancelled') return b.updatedAt.localeCompare(a.updatedAt);
  return (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER) || a.createdAt.localeCompare(b.createdAt);
}

export type ChainQueueState = 'en-curso' | 'en-fila' | 'pausada' | 'terminada' | 'cancelada';
export interface ChainQueueInfo {
  state: ChainQueueState;
  /** Lugar en la fila entre las cadenas pendientes (activas y en pausa), desde 1. */
  position?: number;
  /** Si espera su turno: la cadena que va antes y está avanzando. */
  after?: string;
}

/**
 * La fila de cadenas: solo las primeras `maxActiveChains` activas avanzan con la IA
 * («en curso»); las demás esperan («en fila») sin gastar llamadas. Así siempre se sabe
 * cuál va primero, cuál sigue y qué conviene cancelar.
 */
export function chainQueue(project: GuardianProject, chains = listChains(project.root)): Map<string, ChainQueueInfo> {
  const max = Math.max(1, cfg(project).maxActiveChains ?? 1);
  const out = new Map<string, ChainQueueInfo>();
  const open = chains.filter((c) => c.status === 'active' || c.status === 'paused');
  // El turno solo se reparte entre las cadenas que necesitan a la IA. Las que esperan tu
  // aprobación o sus comprobaciones siguen «en curso» pero no lo ocupan: otra puede avanzar.
  // La IA ya trabajando en una cadena conserva su turno (no se interrumpe).
  const current = (c: Chain) => c.steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
  const holders = open.filter((c) => c.status === 'active' && current(c)?.status === 'running');
  let used = holders.length;
  open.forEach((c, i) => {
    let state: ChainQueueState;
    const step = current(c);
    if (c.status === 'paused') state = 'pausada';
    else if (!step || step.status === 'running' || !(step.status === 'waiting' || step.status === 'blocked')) state = 'en-curso';
    else if (used < max) {
      state = 'en-curso';
      used += 1;
      holders.push(c);
    } else state = 'en-fila';
    out.set(c.id, { state, position: i + 1 });
  });
  // A las que esperan se les dice detrás de cuál van (la última que tiene el turno).
  for (const [id, info] of out) if (info.state === 'en-fila') info.after = holders.at(-1)?.title;
  for (const c of chains) if (!out.has(c.id)) out.set(c.id, { state: c.status === 'done' ? 'terminada' : 'cancelada' });
  return out;
}

/** Siguiente prioridad libre (al final de la fila). */
function nextPriority(root: string): number {
  return listChains(root).reduce((n, c) => Math.max(n, c.priority ?? 0), 0) + 1;
}

function firstLine(text: string): string {
  const l = text.split('\n').map((x) => x.replace(/^#+\s*/, '').replace(/\[(progreso|cadena):[^\]]*\]/g, '').trim()).find(Boolean) ?? 'Paso';
  return l.length > 110 ? `${l.slice(0, 107)}…` : l;
}

function readPending(root: string, taskId: string): PendingRecord | undefined {
  try {
    const f = pendingPath(root, taskId);
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as PendingRecord) : undefined;
  } catch {
    return undefined;
  }
}

function audit(root: string, type: 'automation.created' | 'automation.step' | 'automation.updated', chain: Chain, data: Record<string, unknown>): void {
  try {
    new AuditLog(auditFile(root)).append(type, `cadena:${chain.id}`, { chain: chain.id, title: chain.title, ...data });
  } catch {
    /* la auditoría no debe parar la cadena */
  }
}

/** Título comparable: sin tildes, mayúsculas, signos ni espacios de más. */
export function stepKey(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const FILLER = new Set(['corregir', 'arreglar', 'resolver', 'solucionar', 'fix', 'agregar', 'anadir', 'crear', 'implementar', 'aplicar', 'proteccion', 'contra', 'en', 'de', 'del', 'la', 'el', 'los', 'las', 'para', 'con', 'y', 'a', 'un', 'una', 'al', 'ts', 'js']);

/** Palabras que distinguen un paso (sin verbos de relleno). «Corregir XSS en video-embed.ts» = «XSS en video-embed.ts». */
function stepWords(title: string): Set<string> {
  return new Set(stepKey(title).split(' ').filter((w) => w && !FILLER.has(w)));
}

/** Mismo título o la misma tarea con otras palabras de relleno (todas las palabras clave de uno están en el otro). */
export function sameStep(a: string, b: string): boolean {
  if (stepKey(a) === stepKey(b)) return true;
  const wa = stepWords(a);
  const wb = stepWords(b);
  if (wa.size < 2 || wb.size < 2) return false;
  const [small, big] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
  return [...small].every((w) => big.has(w));
}

const DUP_STATES: StepStatus[] = ['running', 'proposed', 'approved', 'applied', 'done'];
const DUP_WINDOW_MS = 7 * 86_400_000;

/** Otro paso (de otra cadena) con el mismo título que ya corre o se hizo en los últimos 7 días. */
export function duplicateOf(chains: Chain[], chain: Chain, step: ChainStep): { chain: Chain; step: ChainStep } | undefined {
  const key = stepKey(step.title);
  if (!key) return undefined;
  const since = Date.now() - DUP_WINDOW_MS;
  // En la misma cadena: un paso anterior que ya hizo lo mismo (p. ej. «Corregir XSS en x.ts» y «XSS en x.ts»).
  for (const x of chain.steps) {
    if (x.id === step.id) break;
    if ((x.status === 'done' || x.status === 'applied') && sameStep(x.title, step.title)) return { chain, step: x };
  }
  for (const c of chains) {
    if (c.id === chain.id || c.status === 'cancelled') continue;
    for (const x of c.steps) {
      if (!DUP_STATES.includes(x.status) || !sameStep(x.title, step.title)) continue;
      if (step.progressId && x.progressId && step.progressId !== x.progressId) continue;
      const at = Date.parse(x.doneAt ?? x.startedAt ?? c.updatedAt);
      if (x.status === 'done' && at < since) continue;
      return { chain: c, step: x };
    }
  }
  return undefined;
}

function stepsFrom(followUps: FollowUp[], fromTaskId: string | undefined, start: number): ChainStep[] {
  return followUps.map((f, i) => ({ id: `s${start + i}`, title: f.title, task: f.task, checks: f.check ?? [], status: 'waiting', attempts: 0, fromTaskId }));
}

/** Ítem del Progreso que la tarea dice resolver (`[progreso:prod:ID]`), si lo trae. */
export function linkedProgressId(task: string | undefined): string | undefined {
  const id = task ? PROGRESS_MARK.exec(task)?.[1]?.trim() : undefined;
  return id || undefined;
}

/**
 * Si algún paso viene de un ítem del Progreso (p. ej. «Pase a producción: …»), la cadena no
 * termina hasta que ese ítem pase: el ÚLTIMO paso pendiente lleva la comprobación. Así un
 * primer paso parcial (crear el servicio) no cuenta como «resuelto» si falta aplicarlo.
 * Devuelve true si cambió algo (sirve también para cadenas ya creadas).
 */
export function linkChainProgress(steps: ChainStep[]): boolean {
  const id = steps.map((s) => s.progressId ?? linkedProgressId(s.task)).find(Boolean);
  if (!id || steps.some((s) => s.progressId === id)) return false;
  const last = [...steps].reverse().find((s) => s.status !== 'skipped');
  if (!last || last.status === 'done') return false;
  last.progressId = id;
  if (!last.checks.some((c) => c.kind === 'progress-done' && c.id === id)) last.checks = [...last.checks, { kind: 'progress-done', id }];
  return true;
}

function newChain(root: string, title: string, origin: Chain['origin'], steps: ChainStep[], everyMinutes: number): Chain {
  const now = new Date().toISOString();
  const priority = nextPriority(root);
  return { id: randomUUID(), title, status: 'active', everyMinutes, nextCheckAt: now, createdAt: now, updatedAt: now, origin, steps, priority, aiCalls: [], log: [{ at: now, text: `Cadena creada con ${steps.length} paso(s); queda en el lugar ${priority} de la fila.` }] };
}

/** Crea la cadena de una propuesta con solicitudes siguientes (el primer paso es la propia propuesta). */
export function createChainFromProposal(project: GuardianProject, taskId: string, opts: { everyMinutes?: number } = {}): Chain {
  const rec = readPending(project.root, taskId);
  if (!rec) throw new AutomationError('No encuentro esa propuesta.');
  const existing = listChains(project.root).find((c) => c.origin.kind === 'proposal' && c.origin.taskId === taskId && c.status !== 'cancelled');
  if (existing) return existing;
  const followUps = rec.proposal.followUps ?? [];
  if (!followUps.length) throw new AutomationError('Esta propuesta no trae solicitudes siguientes.');
  const c = cfg(project);
  const first: ChainStep = { id: 's0', title: firstLine(rec.task), task: rec.task, checks: [], status: 'proposed', taskId, attempts: 1, startedAt: rec.createdAt };
  const steps = [first, ...stepsFrom(followUps, taskId, 1)].slice(0, c.maxSteps);
  linkChainProgress(steps);
  const chain = newChain(project.root, first.title, { kind: 'proposal', taskId }, steps, opts.everyMinutes ?? c.everyMinutes);
  save(project.root, chain);
  audit(project.root, 'automation.created', chain, { origin: taskId, steps: steps.map((s) => s.title) });
  return chain;
}

/** Cadena a partir de pasos explícitos (p. ej. los siguientes pasos del Progreso). */
export function createChain(project: GuardianProject, input: { title: string; steps: { title: string; task: string; checks?: FollowUpCheck[]; progressId?: string }[]; everyMinutes?: number }): Chain {
  const c = cfg(project);
  const title = String(input.title ?? '').trim().slice(0, 140);
  if (title.length < 3) throw new AutomationError('La cadena necesita un título.');
  if (!input.steps?.length) throw new AutomationError('La cadena necesita al menos un paso.');
  // Un pendiente que otra cadena abierta ya trabaja no se duplica: queda saltado con el motivo.
  const open = listChains(project.root).filter((x) => x.status === 'active' || x.status === 'paused');
  const owner = (progressId?: string) => (progressId ? open.find((x) => x.steps.some((st) => st.progressId === progressId && st.status !== 'done' && st.status !== 'skipped')) : undefined);
  const steps: ChainStep[] = input.steps.slice(0, c.maxSteps).map((s, i) => {
    const other = owner(s.progressId);
    return {
      id: `s${i}`,
      title: String(s.title).slice(0, 140),
      task: String(s.task).slice(0, 4000),
      checks: s.checks ?? (s.progressId ? [{ kind: 'progress-done', id: s.progressId }] : []),
      progressId: s.progressId,
      status: other ? 'skipped' : 'waiting',
      note: other ? `Ya lo trabaja la cadena «${other.title}»: Guardian no lo repite.` : undefined,
      attempts: 0,
    };
  });
  if (steps.every((s) => s.status === 'skipped')) throw new AutomationError(`Esos pasos ya están en la cadena «${owner(steps[0]!.progressId)?.title ?? 'abierta'}». Revísala en Automatización.`);
  const chain = newChain(project.root, title, input.steps.some((s) => s.progressId) ? { kind: 'progress' } : { kind: 'manual' }, steps, clampMinutes(input.everyMinutes ?? c.everyMinutes));
  save(project.root, chain);
  audit(project.root, 'automation.created', chain, { steps: steps.map((s) => s.title) });
  return chain;
}

function clampMinutes(n: number): number {
  return Math.min(1440, Math.max(1, Math.round(Number(n) || DEFAULT_AUTOMATION.everyMinutes)));
}

/** Comprueba SIN IA si un paso aplicado cumple sus comprobaciones. */
export function evaluateChecks(project: GuardianProject, checks: FollowUpCheck[]): { ok: boolean; failing: string[] } {
  const failing: string[] = [];
  let snapshot: ReturnType<typeof projectSnapshot> | undefined;
  let progress: ReturnType<typeof readProgress> | undefined;
  for (const c of checks) {
    if (c.kind === 'file-exists') {
      try {
        const rel = normalizePath(c.path);
        if (matchesAny(rel, project.policy.forbiddenPaths) || !existsSync(resolveInside(project.root, rel).abs)) failing.push(`Falta el archivo ${c.path}`);
      } catch {
        failing.push(`Ruta inválida: ${c.path}`);
      }
    } else if (c.kind === 'endpoint-tested') {
      snapshot ??= projectSnapshot(project);
      const [method, path] = c.endpoint.split(' ');
      const norm = (p: string) => p.replace(/\/+$/, '').replace(/:[^/]+/g, ':p') || '/';
      const e = snapshot.endpoints.find((x) => x.method === method && norm(x.path) === norm(path ?? ''));
      if (!e) failing.push(`No existe ${c.endpoint}`);
      else if (!e.tested) failing.push(`${c.endpoint} no tiene prueba`);
      else if (e.protected && !e.authTested) failing.push(`${c.endpoint} no tiene prueba 401/403`);
    } else if (c.kind === 'skill-step') {
      const r = skillStepDone(project.root, c.skill, c.step);
      if (!r.ok) failing.push(...r.missing.slice(0, 6).map((m) => `Skill ${c.step}: falta ${m}`));
    } else if (c.kind === 'progress-done') {
      progress ??= readProgress(project.root);
      const item = progress.items.find((i) => i.id === c.id);
      if (!item) failing.push(`El pendiente ${c.id} ya no existe en el Progreso`);
      else if (item.status !== 'done' && item.status !== 'accepted-risk' && item.status !== 'discarded') {
        const where = item.files?.length ? ` en ${item.files.slice(0, 3).join(', ')}${item.files.length > 3 ? ` y ${item.files.length - 3} más` : ''}` : '';
        failing.push(item.source === 'control' || item.source === 'production' || item.source === 'endpoint' ? `«${item.title}» sigue apareciendo al revisar el código${where}` : `«${item.title}» sigue abierto en el Progreso`);
      }
    }
  }
  return { ok: failing.length === 0, failing };
}

const lastReverify = new Map<string, number>();
const REVERIFY_MS = 60_000;

/**
 * Vuelve a comprobar SIN IA los pendientes de los que dependen las comprobaciones: el
 * diagnóstico (controles como «Protección contra XSS») solo se recalculaba al pulsar
 * «Diagnosticar», así que un paso ya aplicado se quedaba «comprobando» para siempre.
 * Ahora se re-escanea el código (máximo una vez por minuto) y se actualiza el Progreso.
 */
export function reverifyChecks(project: GuardianProject, checks: FollowUpCheck[], force = false): void {
  const ids = checks.filter((c): c is Extract<FollowUpCheck, { kind: 'progress-done' }> => c.kind === 'progress-done').map((c) => c.id);
  if (!ids.length) return;
  const items = readProgress(project.root).items.filter((i) => ids.includes(i.id) && ['pending', 'in-progress', 'blocked'].includes(i.status));
  if (!items.length) return;
  const last = lastReverify.get(project.root) ?? 0;
  if (!force && Date.now() - last < REVERIFY_MS) return;
  lastReverify.set(project.root, Date.now());
  try {
    syncProgress(project, items.some((i) => i.source === 'control') ? { assessment: assessProject(project) } : {});
  } catch {
    /* la comprobación no debe frenar la cadena */
  }
}

/** ¿Las comprobaciones dicen algo del resultado? (que exista un archivo no prueba que se corrigió). */
function meaningfulChecks(checks: FollowUpCheck[]): boolean {
  return checks.some((c) => c.kind !== 'file-exists');
}

/** Estado real del paso, leído del disco (sin IA). */
function refreshStep(project: GuardianProject, step: ChainStep): void {
  if (!step.taskId || step.status === 'blocked' || step.status === 'running') return;
  const rec = readPending(project.root, step.taskId);
  if (!rec) return;
  if (rec.rolledBackAt) {
    step.status = 'rejected';
    step.note = 'Se deshizo la propuesta de este paso.';
  } else if (rec.applied) {
    let r = evaluateChecks(project, step.checks);
    if (!r.ok) {
      reverifyChecks(project, step.checks);
      r = evaluateChecks(project, step.checks);
    }
    step.status = r.ok ? 'done' : 'applied';
    step.note = r.ok ? 'Aplicado y comprobado.' : `Aplicado, pero Guardian lo volvió a revisar y falta: ${r.failing.join(' · ')}`;
    if (r.ok) step.doneAt = new Date().toISOString();
  } else if (rec.status === 'rejected') {
    step.status = 'rejected';
    step.note = 'Rechazaste la propuesta de este paso.';
  } else if (rec.status === 'approved') {
    step.status = 'approved';
    step.note = 'Aprobada: falta aplicarla.';
  } else {
    step.status = 'proposed';
    step.note = 'Propuesta esperando tu aprobación.';
  }
}

/** ¿Puede aprobarse sola? Solo si Guardian no encontró nada que requiera a una persona. */
export function autoApprovable(rec: PendingRecord): { ok: boolean; reason?: string } {
  if (rec.approvalLevel !== 'standard') return { ok: false, reason: 'requiere aprobación reforzada' };
  if (rec.proposal.changes.some((c) => c.action === 'delete')) return { ok: false, reason: 'borra archivos' };
  if (rec.endpoints?.some((e) => !e.tests.length || (e.protected && !e.authTested))) return { ok: false, reason: 'tiene endpoints sin prueba completa' };
  return { ok: true };
}

/** Aprobación y aplicación automáticas del paso (si la cadena lo permite y la propuesta cumple). */
async function autoAdvance(project: GuardianProject, chain: Chain, step: ChainStep, log: (t: string) => void): Promise<void> {
  if (!chain.autoApprove || !step.taskId) return;
  const rec = readPending(project.root, step.taskId);
  if (!rec || rec.applied || rec.rolledBackAt) return;
  if (rec.status === 'pending') {
    const ok = autoApprovable(rec);
    if (!ok.ok) {
      const note = `Necesita tu aprobación: ${ok.reason}.`;
      if (step.note !== note) log(`${step.title}: ${note}`);
      step.note = note;
      return;
    }
    decide(project.root, rec.taskId, 'approved', `Aprobación automática de la cadena «${chain.title}»: Guardian validó todo sin bloqueos.`);
    log(`${step.title}: aprobada automáticamente (cumple todos los controles).`);
  }
  try {
    await applyProposal(project, rec.taskId, { commit: false });
    log(`${step.title}: aplicada automáticamente.`);
  } catch (e) {
    // No compila: se deshizo; la IA lo vuelve a preparar con los errores exactos del compilador.
    const vs = (e as { violations?: { code: string; file?: string; line?: number; message: string }[] }).violations ?? [];
    // Los archivos cambiaron desde que se generó: se cancela esa propuesta y la IA la rehace sobre lo actual.
    const changed = vs.filter((v) => v.code === 'archivo-cambiado').map((v) => v.file ?? '');
    if (changed.length && (step.fixes ?? 0) < MAX_FIXES) {
      cancelProposal(project.root, rec.taskId, 'Los archivos cambiaron desde que se generó; la cadena la rehace sobre la versión actual.');
      step.fixes = (step.fixes ?? 0) + 1;
      step.fix = undefined;
      step.fixKind = undefined;
      step.status = 'waiting';
      step.taskId = undefined;
      step.attempts = 0;
      step.note = `${changed.slice(0, 3).join(', ')} cambió desde que se preparó el paso; la IA lo rehace sobre la versión actual (${step.fixes}/${MAX_FIXES}).`;
      log(`${step.title}: ${step.note}`);
      return;
    }
    const compile = vs.filter((v) => v.code === 'no-compila');
    if (compile.length && (step.fixes ?? 0) < MAX_FIXES) {
      step.fixKind = 'compilacion';
      step.fix = compile.slice(0, 25).map((v) => `${v.file ?? ''}${v.line ? `:${v.line}` : ''} ${v.message}`.trim());
      step.fixes = (step.fixes ?? 0) + 1;
      step.status = 'waiting';
      step.taskId = undefined;
      step.attempts = 0;
      step.note = `No compiló (${compile.length} error(es)); Guardian lo deshizo y la IA lo corrige (${step.fixes}/${MAX_FIXES}).`;
      log(`${step.title}: ${step.note}`);
      return;
    }
    chain.status = 'paused';
    chain.reason = `No se pudo aplicar «${step.title}»: ${(e as Error).message}`;
    log(`Pausada: ${chain.reason}`);
  }
  refreshStep(project, step);
}

export interface TickResult {
  chain: Chain;
  /** true si se llamó a la IA en esta revisión. */
  aiCalled: boolean;
}

/**
 * Revisa una cadena. Solo llama a la IA si el paso anterior está COMPLETADO
 * (aplicado y con sus comprobaciones en verde) y el siguiente aún no empezó.
 */
export async function tickChain(project: GuardianProject, provider: LlmProvider, id: string, opts: { force?: boolean } = {}): Promise<TickResult> {
  const root = project.root;
  if (running.has(id)) return { chain: getChain(root, id), aiCalled: false };
  running.add(id);
  // «Comprobar ahora»: se re-escanea el código aunque se haya hecho hace menos de un minuto.
  if (opts.force) lastReverify.delete(root);
  try {
    const chain = getChain(root, id);
    // Copia de cómo estaba en disco: si la cambias mientras la revisión espera, se respeta.
    let base = structuredClone(chain);
    const conf = cfg(project);
    const now = new Date();
    const log = (text: string) => chain.log.push({ at: new Date().toISOString(), text });
    chain.lastCheckAt = now.toISOString();
    chain.nextCheckAt = new Date(now.getTime() + chain.everyMinutes * 60_000).toISOString();
    if (chain.status !== 'active' && !opts.force && !(chain.status === 'paused' && resumeIfResolved(project, chain, log))) {
      saveTick(root, chain, base);
      return { chain, aiCalled: false };
    }

    // Cadenas creadas antes: si vienen de un ítem del Progreso, el último paso lo comprueba.
    if (linkChainProgress(chain.steps)) log('El último paso ahora comprueba el ítem del Progreso: la cadena no termina hasta que pase.');

    // Avanza por los pasos ya completados.
    let step: ChainStep | undefined;
    for (const s of chain.steps) {
      if (s.status === 'done' || s.status === 'skipped') continue;
      const before = s.status;
      if (s.status === 'running' && s.startedAt && now.getTime() - Date.parse(s.startedAt) > STALE_RUNNING_MS) {
        s.status = 'waiting';
        s.note = 'La preparación anterior se interrumpió; se reintenta.';
      }
      refreshStep(project, s);
      if (s.status === 'proposed' || s.status === 'approved') await autoAdvance(project, chain, s, log);
      if ((s.status as StepStatus) === 'done') {
        log(`✓ Completado: ${s.title}`);
        audit(root, 'automation.step', chain, { step: s.id, status: 'done' });
        continue;
      }
      if (before !== s.status) log(`${s.title}: ${s.note ?? s.status}`);
      step = s;
      break;
    }

    // Aplicar un paso pudo tardar: si mientras tanto la cancelaste o pausaste, se detiene aquí
    // (antes de llamar a la IA) y se guarda lo avanzado sin pisar tu cambio.
    base = absorbUserChanges(root, chain, base);
    if (chain.status !== 'active' && !opts.force) {
      save(root, chain);
      return { chain, aiCalled: false };
    }

    if (!step) {
      chain.status = 'done';
      chain.reason = undefined;
      log('Cadena terminada: todos los pasos completados.');
      audit(root, 'automation.updated', chain, { status: 'done' });
      saveTick(root, chain, base);
      return { chain, aiCalled: false };
    }

    if ((step.status as StepStatus) === 'rejected') {
      chain.status = 'paused';
      chain.reason = `${step.title}: ${step.note}`;
      log(`Pausada: ${chain.reason}`);
      audit(root, 'automation.updated', chain, { status: 'paused', reason: chain.reason });
      saveTick(root, chain, base);
      return { chain, aiCalled: false };
    }

    // Aplicado pero incompleto: tras una revisión de margen, la IA prepara solo lo que falta.
    if (step.status === 'applied') {
      step.incompleteTicks = (step.incompleteTicks ?? 0) + 1;
      // Antes de gastar una corrección: re-escanear (puede que ya esté bien y solo faltara comprobarlo).
      if (step.incompleteTicks >= 2) reverifyChecks(project, step.checks, true);
      const failing = evaluateChecks(project, step.checks).failing;
      if (!failing.length) {
        step.status = 'done';
        step.note = 'Aplicado y comprobado.';
        step.doneAt = now.toISOString();
        step.incompleteTicks = 0;
        chain.nextCheckAt = now.toISOString();
        log(`✓ Completado: ${step.title}`);
        audit(root, 'automation.step', chain, { step: step.id, status: 'done' });
        saveTick(root, chain, base);
        return { chain, aiCalled: false };
      }
      if (step.incompleteTicks >= 2 && (step.fixes ?? 0) < MAX_FIXES && failing.length) {
        step.fix = failing;
        step.fixKind = 'incompleto';
        step.fixes = (step.fixes ?? 0) + 1;
        step.status = 'waiting';
        step.taskId = undefined;
        step.attempts = 0;
        step.incompleteTicks = 0;
        log(`${step.title}: quedó incompleto (${failing.slice(0, 2).join(' · ')}); la IA preparará lo que falta (corrección ${step.fixes}/${MAX_FIXES}).`);
      } else if (step.incompleteTicks >= 2 && (step.fixes ?? 0) >= MAX_FIXES) {
        chain.status = 'paused';
        chain.reason = `«${step.title}» sigue incompleto tras ${MAX_FIXES} correcciones: ${failing.slice(0, 2).join(' · ')}. Revísalo y reanuda o salta el paso.`;
        log(`Pausada: ${chain.reason}`);
        audit(root, 'automation.updated', chain, { status: 'paused', reason: chain.reason });
      }
    }

    const needsAi = chain.status === 'active' && (step.status === 'waiting' || (step.status === 'blocked' && step.attempts < MAX_ATTEMPTS));
    if (step.status === 'blocked' && step.attempts >= MAX_ATTEMPTS) {
      chain.status = 'paused';
      chain.reason = `Guardian rechazó ${MAX_ATTEMPTS} veces la respuesta de la IA para "${step.title}". Revísalo y reanuda.`;
      log(`Pausada: ${chain.reason}`);
      audit(root, 'automation.updated', chain, { status: 'paused', reason: chain.reason });
      saveTick(root, chain, base);
      return { chain, aiCalled: false };
    }
    // Fila: solo las cadenas «en curso» llaman a la IA; las demás esperan su turno sin gastar cupo.
    const turn = needsAi ? chainQueue(project, listChains(root).map((c) => (c.id === chain.id ? chain : c))).get(chain.id) : undefined;
    if (needsAi && turn?.state === 'en-fila') {
      const note = `En fila (lugar ${turn.position}): empieza cuando termine${turn.after ? ` «${turn.after}»` : ' la cadena anterior'} o cuando la priorices.`;
      if (step.note !== note) log(`${step.title}: ${note}`);
      step.note = note;
      saveTick(root, chain, base);
      return { chain, aiCalled: false };
    }
    if (!needsAi || !conf.enabled) {
      if (step.waitUntil) {
        step.waitUntil = undefined;
        if (step.note?.startsWith('Esperando cupo')) step.note = undefined;
      }
      saveTick(root, chain, base);
      return { chain, aiCalled: false };
    }

    // Límite de llamadas a la IA (todas las cadenas del proyecto en la última hora).
    const hourAgo = now.getTime() - 3_600_000;
    chain.aiCalls = chain.aiCalls.filter((t) => Date.parse(t) > hourAgo);
    const used = listChains(root)
      .filter((c) => c.id !== chain.id)
      .reduce((n, c) => n + c.aiCalls.filter((t) => Date.parse(t) > hourAgo).length, chain.aiCalls.length);
    if (used >= conf.maxAiCallsPerHour) {
      const usage = aiUsage(project, now.getTime());
      step.waitUntil = usage.freeAt;
      const at = usage.freeAt ? new Date(usage.freeAt) : undefined;
      step.note = `Esperando cupo: ya se usaron ${used} de ${conf.maxAiCallsPerHour} llamadas a la IA en la última hora (entre todas las cadenas)${at ? `; se libera a las ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` : ''}.`;
      // Revisa justo cuando se libera el cupo, no en el siguiente intervalo.
      if (usage.freeAt && Date.parse(usage.freeAt) < Date.parse(chain.nextCheckAt)) chain.nextCheckAt = new Date(Date.parse(usage.freeAt) + 5_000).toISOString();
      saveTick(root, chain, base);
      return { chain, aiCalled: false };
    }

    // Ya resuelto en otra parte (otra ventana, el chat, otra cadena, a mano): se comprueba sin IA.
    if (step.progressId || meaningfulChecks(step.checks)) {
      const checks = step.progressId && !step.checks.some((c) => c.kind === 'progress-done' && c.id === step!.progressId) ? [...step.checks, { kind: 'progress-done' as const, id: step.progressId }] : step.checks;
      reverifyChecks(project, checks);
      if (evaluateChecks(project, checks).ok) {
        step.status = 'done';
        step.note = 'Ya estaba resuelto (en otra ventana, otra cadena o a mano): Guardian lo comprobó sin gastar IA.';
        step.doneAt = now.toISOString();
        step.fix = undefined;
        chain.nextCheckAt = now.toISOString();
        log(`✓ ${step.title}: ${step.note}`);
        audit(root, 'automation.step', chain, { step: step.id, status: 'done', verified: 'sin-ia' });
        saveTick(root, chain, base);
        return { chain, aiCalled: false };
      }
    }

    // Paso repetido: otra cadena ya hace (o hizo) lo mismo. No se paga dos veces.
    if (!step.fix?.length && step.attempts === 0) {
      const dup = duplicateOf(listChains(root), chain, step);
      if (dup) {
        step.status = 'skipped';
        step.note = `Igual a «${dup.step.title}» de la cadena «${dup.chain.title}» (${dup.step.status === 'done' ? 'ya hecho' : 'en curso'}): Guardian no lo repite.`;
        step.doneAt = now.toISOString();
        chain.nextCheckAt = now.toISOString();
        log(`${step.title}: ${step.note}`);
        audit(root, 'automation.step', chain, { step: step.id, status: 'skipped', duplicateOf: `${dup.chain.id}/${dup.step.id}` });
        saveTick(root, chain, base);
        return { chain, aiCalled: false };
      }
    }

    // El mismo trabajo ya se encargó desde otra sección (Adecuación, Producción, Datos, chat…):
    // en marcha o por aprobar → no se paga otra vez; hecho esta semana y el paso no tiene
    // comprobación propia → tampoco.
    if (!step.fix?.length && step.attempts === 0) {
      const other = relatedWork(workLedger(root), step.task, { since: new Date(now.getTime() - DUP_WINDOW_MS).toISOString() });
      if (other && (other.state === 'en-curso' || other.state === 'por-aprobar' || !step.checks.length)) {
        const label = other.state === 'en-curso' ? 'en marcha' : other.state === 'por-aprobar' ? 'por aprobar' : other.state === 'ya-cumplida' ? 'ya cumplida' : 'aplicada';
        step.status = 'skipped';
        step.note = `Ya está ${label} desde otra tarea: «${other.title}». Guardian no lo repite.`;
        step.doneAt = now.toISOString();
        chain.nextCheckAt = now.toISOString();
        log(`${step.title}: ${step.note}`);
        audit(root, 'automation.step', chain, { step: step.id, status: 'skipped', duplicateOf: other.id });
        saveTick(root, chain, base);
        return { chain, aiCalled: false };
      }
    }

    // Tope diario de gasto (usage.dailyBudgetUsd): las automatizaciones esperan al día siguiente.
    const daily = project.config.usage?.dailyBudgetUsd;
    if (daily && daily > 0) {
      const midnight = new Date(now);
      midnight.setHours(0, 0, 0, 0);
      const today = spentSince(root, midnight.toISOString());
      if (today >= daily) {
        const tomorrow = new Date(midnight.getTime() + 86_400_000);
        const note = `Esperando: hoy ya se gastaron $${today.toFixed(2)} de $${daily.toFixed(2)} (tope diario). Sigue mañana o sube usage.dailyBudgetUsd.`;
        if (step.note !== note) log(`${step.title}: ${note}`);
        step.note = note;
        step.waitUntil = tomorrow.toISOString();
        chain.nextCheckAt = new Date(tomorrow.getTime() + 60_000).toISOString();
        saveTick(root, chain, base);
        return { chain, aiCalled: false };
      }
    }

    // Paso anterior completado → AHORA sí, la IA prepara el siguiente.
    step.status = 'running';
    step.waitUntil = undefined;
    step.note = 'La IA está preparando la propuesta; Guardian la revisará al terminar.';
    step.startedAt = now.toISOString();
    step.attempts += 1;
    chain.aiCalls.push(now.toISOString());
    log(`Paso anterior completado: la IA prepara "${step.title}" (intento ${step.attempts}).`);
    saveTick(root, chain, base);

    const marks = [`[cadena:${chain.id}/${step.id}]`, step.progressId ? `[progreso:${step.progressId}]` : ''].filter(Boolean).join(' ');
    const fixText = step.fix?.length
      ? step.fixKind === 'rechazo'
        ? `\n\n## Corrección: Guardian rechazó la respuesta anterior\nEvita estos motivos desde el principio:\n${step.fix.map((f) => `- ${f}`).join('\n')}`
        : step.fixKind === 'compilacion'
        ? `\n\n## Corrección: no compiló\nLa propuesta anterior de este paso NO compiló y Guardian la deshizo. Errores del compilador:\n${step.fix.map((f) => `- ${f}`).join('\n')}\nEntrega la propuesta COMPLETA de nuevo, corregida: imports con su extensión si el proyecto usa nodenext, solo archivos y exports que existen (o créalos en la misma propuesta) y tipos correctos.`
        : `\n\n## Corrección\nUna propuesta anterior de este paso ya se aplicó, pero falta:\n${step.fix.map((f) => `- ${f}`).join('\n')}\nEntrega SOLO lo que falta; no repitas lo que ya existe.`
      : '';
    let result: Awaited<ReturnType<typeof runTask>>;
    try {
      result = await runInLane({ title: `${chain.title} · ${step.title}`, source: 'automatizacion', ref: chain.id }, () => runTask(project, provider, `${step.task.trim()}${fixText}\n\n${marks}`, []));
    } catch (err) {
      // Sin proveedor, sin red…: no gasta intento; la cadena se pausa con el motivo.
      const fresh = getChain(root, id);
      const s = fresh.steps.find((x) => x.id === step!.id)!;
      s.status = 'waiting';
      s.note = undefined;
      s.attempts = Math.max(0, s.attempts - 1);
      fresh.status = 'paused';
      fresh.reason = `No se pudo llamar a la IA: ${(err as Error).message}`;
      fresh.log.push({ at: new Date().toISOString(), text: `Pausada: ${fresh.reason}` });
      audit(root, 'automation.updated', fresh, { status: 'paused', reason: fresh.reason });
      save(root, fresh);
      return { chain: fresh, aiCalled: true };
    }
    const fresh = getChain(root, id);
    const freshBase = structuredClone(fresh);
    const s = fresh.steps.find((x) => x.id === step!.id)!;
    s.taskId = result.taskId;
    // La cancelaste mientras la IA preparaba el paso: su propuesta no queda pendiente.
    if (fresh.status === 'cancelled') {
      if (result.status === 'pending_approval') cancelProposal(root, result.taskId, `La cadena «${fresh.title}» se canceló mientras la IA preparaba este paso.`);
      s.status = 'rejected';
      s.note = 'Cancelada junto con la cadena.';
      save(root, fresh);
      return { chain: fresh, aiCalled: true };
    }
    fresh.aiCalls = chain.aiCalls;
    if (result.status === 'pending_approval') {
      s.status = 'proposed';
      s.fix = undefined;
      s.note = fresh.autoApprove ? 'Propuesta lista: Guardian la aprobará sola si cumple todo.' : 'Propuesta lista: esperando tu aprobación.';
      fresh.log.push({ at: new Date().toISOString(), text: fresh.autoApprove ? `Propuesta creada para "${s.title}".` : `Propuesta creada para "${s.title}": revísala y apruébala.` });
      // La propuesta puede traer más solicitudes: se añaden detrás de este paso.
      const more = (result.proposal.followUps ?? []).filter((f) => !fresh.steps.some((x) => x.title === f.title));
      const room = conf.maxSteps - fresh.steps.length;
      if (more.length && room > 0) {
        const idx = fresh.steps.indexOf(s);
        const base = fresh.steps.length;
        fresh.steps.splice(idx + 1, 0, ...stepsFrom(more.slice(0, room), result.taskId, base));
        fresh.log.push({ at: new Date().toISOString(), text: `La propuesta añadió ${Math.min(more.length, room)} solicitud(es) siguiente(s).` });
      }
    } else {
      s.status = 'blocked';
      s.fix = [...new Set(result.violations.map((v) => `${v.file ? `${v.file}: ` : ''}${v.message}`))].slice(0, 8);
      s.fixKind = 'rechazo';
      s.note = `Guardian rechazó la respuesta de la IA tras ${result.attempts} intento(s): ${result.violations.slice(0, 3).map((v) => v.code).join(', ')}.`;
      fresh.log.push({ at: new Date().toISOString(), text: `${s.title}: ${s.note}` });
      // Corte de gasto: si falló por el contenido, repetir el mismo encargo cuesta lo mismo y suele
      // dar lo mismo. Se pausa para que lo revises; solo se relanza solo si la respuesta salió cortada.
      if (!worthRedispatch(result.violations)) {
        s.attempts = MAX_ATTEMPTS;
        fresh.status = 'paused';
        fresh.reason = `«${s.title}»: Guardian rechazó la respuesta tras ${result.attempts} intento(s) por su contenido (${[...new Set(result.violations.map((v) => v.code))].slice(0, 3).join(', ')}). Para no gastar otra vez en lo mismo, la cadena se pausó: ajusta el paso (o las reglas) y reanuda; la IA recibirá estos motivos.`;
        fresh.log.push({ at: new Date().toISOString(), text: `Pausada: ${fresh.reason}` });
        audit(root, 'automation.updated', fresh, { status: 'paused', reason: fresh.reason });
      }
    }
    // Aprobación automática en el acto (sin esperar a la siguiente revisión).
    if (s.status === 'proposed') await autoAdvance(project, fresh, s, (text) => fresh.log.push({ at: new Date().toISOString(), text }));
    audit(root, 'automation.step', fresh, { step: s.id, status: s.status, taskId: result.taskId });
    saveTick(root, fresh, freshBase);
    return { chain: fresh, aiCalled: true };
  } finally {
    running.delete(id);
  }
}

/**
 * Una cadena que Guardian pausó porque un paso quedaba incompleto se reanuda SOLA cuando ese
 * paso ya está hecho y comprobado (lo corregiste en otra ventana, en el chat o a mano).
 * Si la pausaste tú, no se toca. No llama a la IA.
 */
function resumeIfResolved(project: GuardianProject, chain: Chain, log: (text: string) => void): boolean {
  if (!chain.reason || chain.reason === 'Pausada por ti.') return false;
  const s = chain.steps.find((x) => x.status !== 'done' && x.status !== 'skipped');
  if (!s) {
    chain.status = 'active';
    chain.reason = undefined;
    return true;
  }
  let ok = false;
  if (s.status === 'applied' || s.status === 'proposed' || s.status === 'approved') {
    reverifyChecks(project, s.checks);
    refreshStep(project, s);
    ok = (s.status as StepStatus) === 'done';
  } else if ((s.status === 'waiting' || s.status === 'blocked' || s.status === 'rejected') && (s.progressId || meaningfulChecks(s.checks))) {
    const checks = s.progressId ? [...s.checks, { kind: 'progress-done' as const, id: s.progressId }] : s.checks;
    reverifyChecks(project, checks);
    ok = evaluateChecks(project, checks).ok;
    if (ok) {
      s.status = 'done';
      s.note = 'Ya estaba resuelto: Guardian lo comprobó sin gastar IA.';
      s.doneAt = new Date().toISOString();
    }
  }
  if (!ok) return false;
  chain.status = 'active';
  chain.reason = undefined;
  log(`Reanudada sola: «${s.title}» ya está hecho y comprobado.`);
  audit(project.root, 'automation.updated', chain, { status: 'active', resumed: 'resuelto' });
  return true;
}

/** Revisa las cadenas activas a las que les toca (o todas con `all`). */
export async function tickDueChains(project: GuardianProject, provider: LlmProvider, opts: { all?: boolean } = {}): Promise<TickResult[]> {
  if (!cfg(project).enabled) return [];
  const now = Date.now();
  const out: TickResult[] = [];
  for (const c of listChains(project.root)) {
    // Las pausadas por Guardian también se revisan (sin IA) por si el paso ya se resolvió.
    if (c.status !== 'active' && !(c.status === 'paused' && c.reason && c.reason !== 'Pausada por ti.')) continue;
    if (!opts.all && Date.parse(c.nextCheckAt) > now) continue;
    try {
      out.push(await tickChain(project, provider, c.id));
    } catch {
      /* una cadena con error no frena a las demás */
    }
  }
  return out;
}

export type ChainAction = 'pause' | 'resume' | 'cancel' | 'skip-step' | 'interval' | 'auto-on' | 'auto-off' | 'priority-up' | 'priority-down' | 'priority-first';

/**
 * Cambia el lugar de la cadena en la fila (entre las activas y en pausa) y renumera
 * las prioridades 1..n para que no queden huecos ni empates.
 */
function reorder(root: string, chain: Chain, action: 'priority-up' | 'priority-down' | 'priority-first'): string {
  if (chain.status !== 'active' && chain.status !== 'paused') throw new AutomationError('Solo se ordenan las cadenas que siguen pendientes.');
  const open = listChains(root).filter((c) => c.status === 'active' || c.status === 'paused');
  const i = open.findIndex((c) => c.id === chain.id);
  if (i < 0) throw new AutomationError('Esa cadena no está en la fila.');
  const [me] = open.splice(i, 1);
  const to = action === 'priority-first' ? 0 : action === 'priority-up' ? Math.max(0, i - 1) : Math.min(open.length, i + 1);
  open.splice(to, 0, me!);
  open.forEach((c, n) => {
    if (c.id === chain.id) return;
    if (c.priority !== n + 1) {
      c.priority = n + 1;
      save(root, c);
    }
  });
  chain.priority = to + 1;
  chain.nextCheckAt = new Date().toISOString();
  return `Movida al lugar ${to + 1} de la fila por ti.`;
}

/** Cancela la propuesta del paso actual si aún no se aplicó (para que no quede suelta en Propuestas). */
function cancelStepProposals(root: string, chain: Chain): string[] {
  const cancelled: string[] = [];
  for (const s of chain.steps) {
    if (!s.taskId || (s.status !== 'proposed' && s.status !== 'approved')) continue;
    const rec = readPending(root, s.taskId);
    if (!rec || !isCancellable(rec)) continue;
    cancelProposal(root, s.taskId, `Cancelada junto con la cadena «${chain.title}».`);
    s.status = 'rejected';
    s.note = 'Cancelada junto con la cadena.';
    cancelled.push(s.title);
  }
  return cancelled;
}

export function updateChain(project: GuardianProject, id: string, input: { action: ChainAction; everyMinutes?: number }): Chain {
  const chain = getChain(project.root, id);
  const now = new Date().toISOString();
  let extra: string | undefined;
  switch (input.action) {
    case 'pause':
      if (chain.status === 'active') chain.status = 'paused';
      chain.reason = 'Pausada por ti.';
      break;
    case 'resume': {
      if (chain.status === 'cancelled' || chain.status === 'done') throw new AutomationError('Esta cadena ya terminó.');
      chain.status = 'active';
      chain.reason = undefined;
      chain.nextCheckAt = now;
      // Un paso rechazado o bloqueado se vuelve a preparar desde cero.
      const cur = chain.steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
      if (cur && (cur.status === 'rejected' || cur.status === 'blocked')) {
        // Lo reanudaste tú: se vuelve a preparar, esta vez con los motivos del rechazo anterior.
        if (cur.status === 'blocked' && cur.fixKind === 'rechazo' && cur.fix?.length) cur.fixes = 0;
        else {
          cur.fix = undefined;
          cur.fixKind = undefined;
        }
        cur.status = 'waiting';
        cur.taskId = undefined;
        cur.attempts = 0;
        cur.note = 'Se volverá a preparar.';
      }
      break;
    }
    case 'cancel': {
      if (chain.status === 'done' || chain.status === 'cancelled') throw new AutomationError('Esta cadena ya terminó.');
      chain.status = 'cancelled';
      chain.reason = 'Cancelada por ti.';
      const gone = cancelStepProposals(project.root, chain);
      if (gone.length) extra = `Cancelada por ti; también su propuesta pendiente: ${gone.join(', ')}.`;
      if (chain.steps.some((s) => s.status === 'running')) extra = `${extra ?? 'Cancelada por ti.'} La IA estaba preparando un paso: su propuesta se cancelará al terminar.`;
      break;
    }
    case 'priority-up':
    case 'priority-down':
    case 'priority-first':
      extra = reorder(project.root, chain, input.action);
      break;
    case 'skip-step': {
      const cur = chain.steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
      if (!cur) throw new AutomationError('No hay paso que saltar.');
      if (cur.status === 'running') throw new AutomationError('La IA está preparando este paso; espera a que termine.');
      cur.status = 'skipped';
      cur.note = 'Saltado por ti.';
      chain.nextCheckAt = now;
      break;
    }
    case 'auto-on':
    case 'auto-off':
      chain.autoApprove = input.action === 'auto-on';
      chain.nextCheckAt = now;
      break;
    case 'interval':
      chain.everyMinutes = clampMinutes(input.everyMinutes ?? chain.everyMinutes);
      chain.nextCheckAt = new Date(Date.now() + chain.everyMinutes * 60_000).toISOString();
      break;
    default:
      throw new AutomationError('Acción no válida.');
  }
  const text = extra ?? (
    input.action === 'interval'
      ? `Revisión cada ${chain.everyMinutes} min.`
      : input.action === 'auto-on'
        ? 'Aprobación automática activada por ti: lo que cumpla todos los controles se aprueba y aplica solo.'
        : input.action === 'auto-off'
          ? 'Aprobación automática desactivada por ti.'
          : `${{ pause: 'Pausada', resume: 'Reanudada', cancel: 'Cancelada', 'skip-step': 'Paso saltado' }[input.action as 'pause']} por ti.`);
  chain.log.push({ at: now, text });
  save(project.root, chain);
  audit(project.root, 'automation.updated', chain, { action: input.action, everyMinutes: chain.everyMinutes, priority: chain.priority });
  return chain;
}

/**
 * Programador: revisa las cadenas cada `tickMs` (por defecto 30 s) y cuando se pide
 * (`kick`, p. ej. al aplicar una propuesta). Una revisión a la vez.
 */
export function startAutomation(getProject: () => GuardianProject, provider: () => LlmProvider, tickMs = 30_000): { kick: () => void; stop: () => void } {
  let busy = false;
  let again = false;
  const run = async (all: boolean) => {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      await tickDueChains(getProject(), provider(), { all });
    } catch {
      /* se reintenta en la siguiente vuelta */
    } finally {
      busy = false;
      if (again) {
        again = false;
        void run(true);
      }
    }
  };
  const timer = setInterval(() => void run(false), tickMs);
  timer.unref?.();
  return { kick: () => void run(true), stop: () => clearInterval(timer) };
}
