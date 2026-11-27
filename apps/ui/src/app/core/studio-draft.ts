import { Injectable, signal } from '@angular/core';

export interface StudioFile {
  path: string;
  content: string;
  /** Origen: tu equipo o el propio proyecto. */
  source: 'equipo' | 'proyecto';
}

/** Borrador del Estudio: la tarea y los archivos adjuntos viajan desde "Nueva tarea". */
@Injectable({ providedIn: 'root' })
export class StudioDraft {
  readonly task = signal('');
  readonly files = signal<StudioFile[]>([]);

  add(file: StudioFile): void {
    this.files.update((list) => [...list.filter((f) => f.path !== file.path), file]);
  }

  remove(path: string): void {
    this.files.update((list) => list.filter((f) => f.path !== path));
  }

  reset(): void {
    this.task.set('');
    this.files.set([]);
  }
}
