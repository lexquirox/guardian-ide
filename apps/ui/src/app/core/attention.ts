import { DestroyRef, Injectable, computed, effect, inject, signal } from '@angular/core';
import { GuardianClient } from './guardian-client';
import { UiPrefs } from './ui-prefs';

export interface AttentionAlert {
  /** taskId de la propuesta. */
  id: string;
  kind: 'revisar' | 'aplicar';
  title: string;
  at: number;
}

const POLL_MS = 6000;

/**
 * Lo que necesita a la persona: propuestas para revisar y aprobadas sin aplicar.
 * Avisa al instante (sonido corto + aviso en el chat) cuando aparece algo nuevo,
 * para no dejar a la IA esperando. Un solo sondeo para toda la app.
 */
@Injectable({ providedIn: 'root' })
export class Attention {
  private readonly client = inject(GuardianClient);
  private readonly prefs = inject(UiPrefs);
  private readonly seen = new Set<string>();
  private first = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private static audio: AudioContext | undefined;

  /** Avisos sin atender (los más nuevos primero). */
  readonly alerts = signal<AttentionAlert[]>([]);
  readonly count = computed(() => this.alerts().length);
  /** Sube con cada aviso nuevo (para animar el botón del chat). */
  readonly pulse = signal(0);

  constructor() {
    // iOS/Safari solo permite sonido después de un toque: se desbloquea con el primero.
    const unlock = () => {
      this.ctx()?.resume().catch(() => undefined);
      document.removeEventListener('pointerdown', unlock);
    };
    document.addEventListener('pointerdown', unlock);
    // Al cambiar de proyecto se empieza de cero.
    let version = this.client.projectVersion();
    effect(() => {
      const v = this.client.projectVersion();
      if (v === version) return;
      version = v;
      this.seen.clear();
      this.first = true;
      this.alerts.set([]);
    });
    void this.poll();
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  /** Revisa ya (p. ej. tras enviar un encargo), sin esperar al siguiente ciclo. */
  checkSoon(ms = 1500): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.poll(), ms);
  }

  dismiss(id: string): void {
    this.alerts.update((l) => l.filter((a) => a.id !== id));
  }

  dismissAll(): void {
    this.alerts.set([]);
  }

  private async poll(): Promise<void> {
    try {
      if (this.client.connected() && this.client.project().ready !== false) {
        const list = await this.client.listPending();
        const open = new Set<string>();
        const fresh: AttentionAlert[] = [];
        for (const p of list) {
          if (p.status === 'rejected' || p.applied || p.rolledBackAt) continue;
          const kind = p.status === 'approved' ? 'aplicar' : 'revisar';
          const key = `${p.taskId}:${kind}`;
          open.add(p.taskId);
          if (this.seen.has(key)) continue;
          this.seen.add(key);
          fresh.push({ id: p.taskId, kind, title: (p.proposal?.plan || p.task || 'Propuesta').replace(/\s+/g, ' ').slice(0, 120), at: Date.now() });
        }
        // Lo que ya se decidió (aquí, en el teléfono o en otra ventana) deja de avisar.
        this.alerts.update((l) => l.filter((a) => open.has(a.id)));
        if (fresh.length) {
          this.alerts.update((l) => [...fresh, ...l.filter((a) => !fresh.some((f) => f.id === a.id))].slice(0, 10));
          this.pulse.update((v) => v + 1);
          // Al abrir la app no suena por lo que ya esperaba; solo por lo que llega después.
          if (!this.first && this.prefs.alertSound()) this.chime(fresh.some((f) => f.kind === 'revisar'));
        }
        this.first = false;
      }
    } catch {
      /* sin conexión: se reintenta */
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.poll(), POLL_MS);
  }

  private ctx(): AudioContext | undefined {
    const Ctx = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return undefined;
    return (Attention.audio ??= new Ctx());
  }

  /** Campanita de dos notas (tres si hay algo para revisar). Sintetizada, volumen bajo. */
  chime(urgent = true): void {
    try {
      const ctx = this.ctx();
      if (!ctx) return;
      void ctx.resume();
      const now = ctx.currentTime;
      const notes = urgent ? [880, 1175, 1568] : [880, 1175];
      notes.forEach((f, i) => {
        const t = now + i * 0.14;
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, t);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.5);
      });
    } catch {
      /* sin audio */
    }
  }
}
