import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cancelQueued, lanePosition, laneStatus, runInLane, type LaneSource } from './ai-lane.js';
import { sha256Of } from './audit.js';
import { runTask, type ImageAttachment, type LlmProvider, type TaskProgress, type TaskResult } from './pipeline.js';
import type { GuardianProject, InputFile } from './types.js';

/**
 * Tareas en segundo plano: la UI recibe un id al instante y consulta el progreso.
 * Si cambias de pantalla (o cierras la ventana), la tarea sigue en el proceso de
 * Guardian y su progreso queda en .guardian/runs/jobs para retomarlo.
 */
export interface TaskJob {
  id: string;
  title: string;
  /** queued: espera su turno en el carril de la IA (una tarea a la vez). */
  status: 'queued' | 'running' | 'done' | 'error';
  /** Cuándo se pidió. */
  startedAt: string;
  /** Cuándo empezó de verdad a trabajar la IA. */
  runningAt?: string;
  /** En la cola: 1 = la siguiente. */
  position?: number;
  /** Qué está ocupando el carril mientras esta espera. */
  waitingFor?: string;
  source?: LaneSource;
  /** Huella del encargo: evita lanzar dos veces la misma tarea. */
  fingerprint?: string;
  /** El encargo (para relacionarlo con lo que sugieren otras secciones). */
  task?: string;
  finishedAt?: string;
  events: TaskProgress[];
  result?: { status: TaskResult['status']; taskId: string; attempts: number; violations?: { code: string; message: string; file?: string }[]; followUps?: number };
  error?: string;
}

const MAX_KEEP = 30;
const live = new Map<string, TaskJob>();

function dir(root: string): string {
  return join(root, '.guardian', 'runs', 'jobs');
}

function persist(root: string, job: TaskJob): void {
  try {
    mkdirSync(dir(root), { recursive: true });
    const tmp = join(dir(root), `.${job.id}.tmp`);
    writeFileSync(tmp, JSON.stringify(job));
    renameSync(tmp, join(dir(root), `${job.id}.json`));
  } catch {
    /* el registro no debe frenar la tarea */
  }
}

function titleOf(task: string): string {
  const l = task.split('\n').map((x) => x.replace(/^#+\s*/, '').replace(/\[(progreso|cadena):[^\]]*\]/g, '').trim()).find(Boolean) ?? 'Tarea';
  return l.length > 100 ? `${l.slice(0, 97)}…` : l;
}

/** Arranca una tarea y devuelve su registro sin esperar a la IA. */
export function startTaskJob(
  project: GuardianProject,
  provider: LlmProvider,
  task: string,
  files: InputFile[],
  onDone?: (result: TaskResult) => void,
  opts: { source?: LaneSource; images?: ImageAttachment[] } = {},
): TaskJob {
  // La misma tarea ya está en cola o en marcha: se devuelve esa, no se duplica.
  const fingerprint = sha256Of(`${task.trim()}\n${files.map((f) => f.path).sort().join('\n')}\n${(opts.images ?? []).map((i) => i.base64.length).join(',')}`);
  for (const j of live.values()) {
    if (j.fingerprint === fingerprint && (j.status === 'queued' || j.status === 'running')) return withLane(j);
  }

  const job: TaskJob = { id: randomUUID(), title: titleOf(task), status: 'queued', startedAt: new Date().toISOString(), events: [], source: opts.source ?? 'tarea', fingerprint, task: task.slice(0, 6000) };
  live.set(job.id, job);
  persist(project.root, job);

  void runInLane({ id: job.id, title: job.title, source: job.source ?? 'tarea' }, () => {
    job.status = 'running';
    job.runningAt = new Date().toISOString();
    persist(project.root, job);
    return runTask(project, provider, task, files, (e) => {
      // El evento de la IA se actualiza con su avance: no se repite en la lista.
      if (job.events.at(-1) !== e) job.events.push(e);
      persist(project.root, job);
    }, opts.images);
  })
    .then((r) => {
      job.status = 'done';
      job.result = {
        status: r.status,
        taskId: r.taskId,
        attempts: r.attempts,
        violations: r.status === 'rejected_by_guardian' ? r.violations.slice(0, 12).map((v) => ({ code: v.code, message: v.message, file: v.file })) : undefined,
        followUps: r.status === 'pending_approval' ? (r.proposal.followUps?.length ?? 0) : undefined,
      };
      try {
        onDone?.(r);
      } catch {
        /* p. ej. crear la cadena; no cambia el resultado */
      }
    })
    .catch((err: unknown) => {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : String(err);
    })
    .finally(() => {
      job.finishedAt = new Date().toISOString();
      persist(project.root, job);
      prune(project.root);
    });
  return withLane(job);
}

/** Quita de la cola una tarea que todavía no empezó. */
export function cancelTaskJob(root: string, id: string): TaskJob {
  const job = live.get(id);
  if (!job) throw new Error('Esa tarea no existe.');
  if (job.status !== 'queued' || !cancelQueued(id)) throw new Error('Solo se puede quitar una tarea que aún espera en la cola.');
  return job;
}

/** Añade la posición en la cola y quién ocupa el carril. */
function withLane(job: TaskJob): TaskJob {
  if (job.status !== 'queued') return { ...job, position: undefined, waitingFor: undefined };
  const pos = lanePosition(job.id);
  return { ...job, position: pos > 0 ? pos : undefined, waitingFor: laneStatus().current?.title };
}

export function getTaskJob(root: string, id: string): TaskJob | undefined {
  if (!/^[0-9a-f-]{36}$/.test(id)) return undefined;
  const mem = live.get(id);
  if (mem) return withLane(mem);
  const f = join(dir(root), `${id}.json`);
  if (!existsSync(f)) return undefined;
  try {
    const job = JSON.parse(readFileSync(f, 'utf8')) as TaskJob;
    // Quedó "en curso" en disco pero no está en memoria: el proceso se reinició.
    if (job.status === 'running' || job.status === 'queued') return { ...job, status: 'error', error: 'Guardian se reinició mientras la IA trabajaba. Vuelve a enviar la tarea.' };
    return job;
  } catch {
    return undefined;
  }
}

export function listTaskJobs(root: string, limit = 15): TaskJob[] {
  const ids = existsSync(dir(root)) ? readdirSync(dir(root)).filter((f) => /^[0-9a-f-]{36}\.json$/.test(f)).map((f) => f.slice(0, -5)) : [];
  for (const id of live.keys()) if (!ids.includes(id)) ids.push(id);
  return ids
    .map((id) => getTaskJob(root, id))
    .filter((j): j is TaskJob => !!j)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, limit);
}

function prune(root: string): void {
  try {
    const all = readdirSync(dir(root)).filter((f) => f.endsWith('.json')).sort();
    const jobs = all.map((f) => ({ f, at: JSON.parse(readFileSync(join(dir(root), f), 'utf8')).startedAt as string })).sort((a, b) => b.at.localeCompare(a.at));
    for (const { f } of jobs.slice(MAX_KEEP)) {
      unlinkSync(join(dir(root), f));
      live.delete(f.slice(0, -5));
    }
  } catch {
    /* limpieza opcional */
  }
}
