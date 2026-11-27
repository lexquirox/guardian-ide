import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Attention } from './attention';
import { TaskRunner } from './task-runner';

/** Cara de Guardian según lo que está pasando. */
export type MascotMood = 'trabajando' | 'espera' | 'error' | 'feliz';

const FLASH_MS = { feliz: 6000, error: 12000 } as const;

/**
 * Estado de ánimo de la mascota del chat:
 * - trabajando (cara de guardián): la IA o Guardian están procesando algo.
 * - espera: hay algo que aprobar, o espera a que le pidas algo.
 * - error: una tarea falló o Guardian rechazó la respuesta (unos segundos).
 * - feliz: un proceso terminó bien o la mascota ladra (unos segundos).
 */
@Injectable({ providedIn: 'root' })
export class MascotMoodService {
  private readonly runner = inject(TaskRunner);
  private readonly attention = inject(Attention);
  /** Procesos fuera de las tareas (el chat respondiendo, una aplicación en curso…). */
  private readonly working = signal(new Set<string>());
  private readonly flash = signal<'feliz' | 'error' | undefined>(undefined);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly seen = new Set<string>();

  readonly mood = computed<MascotMood>(() => {
    const f = this.flash();
    if (f) return f;
    if (this.runner.active().length || this.working().size) return 'trabajando';
    return 'espera';
  });
  /** Hay algo que necesita tu aprobación (además de la cara de espera, el chat lo marca). */
  readonly needsYou = computed(() => this.attention.count() > 0);

  constructor() {
    // Las caras se cargan antes para que el cambio sea instantáneo.
    if (typeof Image !== 'undefined') for (const m of ['espera', 'error', 'feliz']) for (const px of [64, 128]) new Image().src = `brand/guardian-${m}-${px}.webp`;
    // Una tarea que termina: bien → feliz; rechazada o con error → error.
    effect(() => {
      const jobs = this.runner.jobs();
      untracked(() => {
        for (const j of jobs) {
          if (j.status === 'running' || j.status === 'queued') this.seen.add(j.id);
          else if (this.seen.delete(j.id)) (j.result?.status === 'pending_approval' ? this.celebrate() : this.fail());
        }
      });
    });
  }

  /** Marca un proceso en curso (devuelve la función para terminarlo). */
  begin(key: string): () => void {
    this.working.update((s) => new Set(s).add(key));
    return () =>
      this.working.update((s) => {
        const n = new Set(s);
        n.delete(key);
        return n;
      });
  }

  celebrate(): void {
    this.show('feliz');
  }

  fail(): void {
    this.show('error');
  }

  private show(m: 'feliz' | 'error'): void {
    clearTimeout(this.timer);
    this.flash.set(m);
    this.timer = setTimeout(() => this.flash.set(undefined), FLASH_MS[m]);
  }
}
