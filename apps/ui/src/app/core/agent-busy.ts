import { Injectable, computed, inject, signal } from '@angular/core';
import { TaskRunner } from './task-runner';

const MARK = /<!--\s*guardian:agente\s+([a-z][a-z0-9-]{1,40})\s*-->/;

/**
 * Qué agentes están usando la IA en este momento: el que te está respondiendo en su conversación
 * aparte y el que hace una tarea en marcha o en cola. Su burbuja se pone verde y su cara, atenta,
 * para que sepas con quién hablas y quién está trabajando.
 */
@Injectable({ providedIn: 'root' })
export class AgentBusy {
  private readonly runner = inject(TaskRunner);
  private readonly talking = signal<ReadonlySet<string>>(new Set());
  readonly ids = computed<ReadonlySet<string>>(() => {
    const out = new Set(this.talking());
    for (const j of this.runner.active()) {
      const id = MARK.exec(this.runner.taskOf(j.id) ?? '')?.[1];
      if (id) out.add(id);
    }
    return out;
  });

  /** El agente empieza a pensar su respuesta. */
  start(id: string): void {
    this.talking.update((s) => new Set(s).add(id));
  }

  stop(id: string): void {
    this.talking.update((s) => {
      const n = new Set(s);
      n.delete(id);
      return n;
    });
  }

  has(id: string): boolean {
    return this.ids().has(id);
  }
}
