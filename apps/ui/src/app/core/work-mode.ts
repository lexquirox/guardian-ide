import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { GuardianClient } from './guardian-client';

/**
 * Qué estás haciendo con el proyecto: desarrollarlo (crear y construir) o auditarlo
 * (auditoría, pen testing, calidad y publicación). El menú muestra solo lo de ese modo.
 * Se recuerda por proyecto en este equipo.
 */
export type WorkModeId = 'desarrollo' | 'auditoria';

@Injectable({ providedIn: 'root' })
export class WorkMode {
  private readonly client = inject(GuardianClient);
  readonly mode = signal<WorkModeId>('desarrollo');
  /** Modo elegido en la bienvenida antes de abrir el proyecto. */
  private pending: WorkModeId | undefined;

  constructor() {
    // Al abrir o cambiar de proyecto (también cuando el proyecto ya estaba abierto al arrancar).
    effect(() => {
      this.client.projectVersion();
      this.client.project().path;
      untracked(() => {
        const m = this.pending ?? this.stored() ?? 'desarrollo';
        this.pending = undefined;
        this.set(m);
      });
    });
  }

  /** La bienvenida elige el modo antes de abrir el proyecto. */
  prepare(m: WorkModeId): void {
    this.pending = m;
    this.set(m);
  }

  /** Se canceló abrir el proyecto: el modo elegido no se aplica al siguiente. */
  clearPending(): void {
    this.pending = undefined;
  }

  set(m: WorkModeId): void {
    this.mode.set(m);
    try {
      localStorage.setItem(this.key(), m);
    } catch {
      /* sin almacenamiento */
    }
  }

  /** Pantalla de entrada de cada modo. */
  home(m: WorkModeId = this.mode()): string {
    return m === 'auditoria' ? '/auditoria' : '/inicio';
  }

  private key(): string {
    const p = this.client.project();
    return `guardian.modo:${p.path ?? p.name ?? ''}`;
  }

  private stored(): WorkModeId | undefined {
    try {
      const v = localStorage.getItem(this.key());
      return v === 'auditoria' || v === 'desarrollo' ? v : undefined;
    } catch {
      return undefined;
    }
  }
}
