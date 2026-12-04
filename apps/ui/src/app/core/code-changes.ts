import { DestroyRef, Injectable, inject } from '@angular/core';
import type { ActivityDto } from '@guardian/contracts';
import { GuardianClient } from './guardian-client';

/** Cada cuánto se revisa, mientras una pantalla escucha y la ventana está visible. */
const EVERY_MS = 15_000;

/**
 * Detecta cambios de código hechos fuera de esta pantalla: propuestas aplicadas o revertidas
 * por una cadena automática, desde el chat o desde otra ventana. Cuando los hay, sube
 * `GuardianClient.codeVersion` y las pantallas de auditoría se recalculan solas.
 *
 * Solo revisa mientras alguna pantalla lo usa (`watch`) y la ventana está visible; lee el
 * historial de actividad, que es liviano, no vuelve a analizar el código por su cuenta.
 */
@Injectable({ providedIn: 'root' })
export class CodeChanges {
  private readonly client = inject(GuardianClient);
  private users = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private signature: string | undefined;
  /** Última versión que ya contemplaba la firma: evita recalcular dos veces lo aplicado aquí. */
  private seen = -1;
  private checking = false;

  private readonly onVisible = (): void => {
    if (document.visibilityState === 'visible') void this.check();
  };

  /** Empieza a vigilar mientras viva la pantalla que lo pide. */
  watch(destroyRef: DestroyRef): void {
    if (this.users++ === 0) this.start();
    destroyRef.onDestroy(() => {
      if (--this.users === 0) this.stop();
    });
  }

  private start(): void {
    this.signature = undefined;
    void this.check();
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible') void this.check();
    }, EVERY_MS);
    document.addEventListener('visibilitychange', this.onVisible);
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    document.removeEventListener('visibilitychange', this.onVisible);
  }

  private async check(): Promise<void> {
    if (this.checking || !this.client.project().path) return;
    this.checking = true;
    try {
      const activity = await this.client.activity().catch(() => undefined);
      if (!activity) return;
      const next = signatureOf(this.client.project().path ?? '', activity);
      const version = this.client.codeVersion();
      // Cambió el código y nadie lo avisó todavía (la versión no subió desde la última revisión).
      if (this.signature !== undefined && next !== this.signature && next.split('|')[0] === this.signature.split('|')[0] && version === this.seen) {
        this.client.codeChanged();
      }
      this.signature = next;
      this.seen = this.client.codeVersion();
    } finally {
      this.checking = false;
    }
  }
}

/** Proyecto + aplicadas + la última aplicada o revertida: cambia solo cuando cambia el código. */
export function signatureOf(project: string, activity: ActivityDto): string {
  const last = activity.items.find((i) => i.kind === 'aplicada' || i.kind === 'revertida');
  return `${project}|${activity.totals.applied}|${last ? `${last.kind}@${last.at}` : ''}`;
}
