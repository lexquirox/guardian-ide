import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import type { AgentReuseDto, TaskJobDto, TaskRequestDto, WorkStatusDto } from '@guardian/contracts';
import { Conversations } from './conversations';
import { GuardianClient } from './guardian-client';

/** La misma tarea ya se aplicó y sus archivos no cambiaron: no hace falta llamar a la IA otra vez. */
export class TaskAlreadyDone extends Error {
  constructor(readonly reuse: AgentReuseDto) {
    super('Esta tarea ya se aplicó y sus archivos no cambiaron.');
  }
}

/** El mismo trabajo (o uno que cubre lo mismo, desde otra sección) ya está en marcha o por aprobar. */
export class TaskInProgress extends Error {
  constructor(readonly status: WorkStatusDto) {
    super(status.state === 'en-curso' ? `La IA ya está haciendo este trabajo${status.related ? ` (desde otra tarea: «${status.title}»)` : ''}. Espera a que termine.` : `Ya hay una propuesta por aprobar para este trabajo${status.related ? ` (de otra tarea: «${status.title}»)` : ''}. Revísala antes de encargarlo otra vez.`);
  }
}

/**
 * Tareas de la IA en segundo plano. Vive fuera de las pantallas: si cambias de
 * sección, la tarea sigue en Guardian y aquí se sigue su progreso.
 */
@Injectable({ providedIn: 'root' })
export class TaskRunner {
  private readonly client = inject(GuardianClient);
  private readonly conversations = inject(Conversations);
  /** Conversación donde quedó registrada cada tarea (para anotar cómo terminó). */
  private readonly chatOf = new Map<string, string>();
  readonly jobs = signal<TaskJobDto[]>([]);
  /** Tarea que se muestra en Nueva (la última que enviaste o la que abriste). */
  readonly current = signal<string | undefined>(undefined);
  /** En marcha ahora (como mucho una: la IA trabaja de a una). */
  readonly running = computed(() => this.jobs().filter((j) => j.status === 'running'));
  /** Esperando turno en la cola de la IA. */
  readonly queued = computed(() => this.jobs().filter((j) => j.status === 'queued').sort((a, b) => (a.position ?? 99) - (b.position ?? 99)));
  /** En marcha o en cola. */
  readonly active = computed(() => [...this.running(), ...this.queued()]);
  readonly currentJob = computed(() => this.jobs().find((j) => j.id === this.current()));
  /** Encargo de cada tarea (para editarlo o reintentarlo). */
  private readonly tasks = new Map<string, string>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    effect(() => {
      this.client.projectVersion();
      if (!this.client.connected()) return;
      untracked(() => {
        this.current.set(undefined);
        void this.refresh();
      });
    });
  }

  taskOf(id: string): string | undefined {
    return this.tasks.get(id);
  }

  async start(req: TaskRequestDto, title?: string, opts: { force?: boolean } = {}): Promise<TaskJobDto> {
    // Reutilizar trabajo hecho: si la tarea ya se aplicó y nada cambió, se avisa antes de gastar IA.
    if (!opts.force) {
      const reuse = await this.client.agentReuse(req.task).catch(() => undefined);
      if (reuse?.inProgress) throw new TaskInProgress(reuse.inProgress);
      if (reuse?.reusable) throw new TaskAlreadyDone(reuse);
    }
    const job = await this.client.taskStart(req);
    this.tasks.set(job.id, req.task);
    this.jobs.update((list) => [job, ...list.filter((j) => j.id !== job.id)]);
    this.current.set(job.id);
    this.schedule(400);
    void this.record(job.id, req.task, title);
    return job;
  }

  /** La tarea queda en la conversación actual (Nueva tarea y chat son la misma conversación). */
  private async record(jobId: string, task: string, title?: string): Promise<void> {
    try {
      const s = await this.client.chatAddTask({ chatId: this.conversations.currentId(), task, title, jobId });
      this.chatOf.set(jobId, s.id);
      this.conversations.select(s.id);
      this.conversations.changed();
    } catch {
      /* sin conversación: la tarea sigue igual */
    }
  }

  /** Anota en la conversación cómo terminó cada tarea registrada. */
  private settle(list: TaskJobDto[]): void {
    for (const j of list) {
      const chatId = this.chatOf.get(j.id);
      if (!chatId || isActive(j)) continue;
      this.chatOf.delete(j.id);
      const status = j.status === 'error' ? 'error' : j.result?.status === 'pending_approval' ? 'propuesta' : 'rechazada';
      const detail = j.status === 'error' ? j.error : j.result?.violations?.length ? j.result.violations.slice(0, 3).map((v) => `[${v.code}] ${v.message}`).join('\n') : undefined;
      void this.client
        .chatUpdateTask({ chatId, jobId: j.id, status, taskId: j.result?.taskId, detail })
        .then(() => this.conversations.changed())
        .catch(() => undefined);
    }
  }

  /** Quita de la cola una tarea que aún no empezó. */
  async cancel(id: string): Promise<void> {
    const job = await this.client.taskCancel(id);
    this.jobs.update((list) => list.map((j) => (j.id === id ? { ...job, status: 'error', error: 'La quitaste de la cola antes de empezar.' } : j)));
    void this.refresh();
  }

  open(id: string): void {
    this.current.set(id);
  }

  clearCurrent(): void {
    this.current.set(undefined);
  }

  async refresh(): Promise<void> {
    try {
      const list = await this.client.taskJobs();
      this.jobs.set(list);
      this.settle(list);
      if (list.some(isActive)) this.schedule(1000);
    } catch {
      /* sin conexión: se reintenta en la próxima acción */
    }
  }

  private schedule(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.poll(), ms);
  }

  /** Solo consulta las que siguen en marcha (barato: lee memoria/disco, sin IA). */
  private async poll(): Promise<void> {
    const active = this.jobs().filter(isActive);
    if (!active.length) return;
    const fresh = await Promise.all(active.map((j) => this.client.taskJob(j.id).catch(() => j)));
    this.jobs.update((list) => list.map((j) => fresh.find((f) => f.id === j.id) ?? j));
    this.settle(fresh);
    if (fresh.some(isActive)) this.schedule(1000);
  }
}

function isActive(j: TaskJobDto): boolean {
  return j.status === 'running' || j.status === 'queued';
}
