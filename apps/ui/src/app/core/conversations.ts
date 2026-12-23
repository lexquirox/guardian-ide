import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { GuardianClient } from './guardian-client';

/**
 * La conversación actual del proyecto. «Nueva tarea» y el chat son la misma conversación:
 * las tareas quedan registradas en ella y el chat las muestra junto a las preguntas.
 */
@Injectable({ providedIn: 'root' })
export class Conversations {
  private readonly client = inject(GuardianClient);
  /** Id de la conversación abierta (se recuerda por proyecto en este equipo). */
  readonly currentId = signal<string | undefined>(undefined);
  /** Sube cada vez que la conversación cambia fuera del chat (una tarea nueva o terminada). */
  readonly version = signal(0);

  constructor() {
    // Cuando termina una sesión de IA en la terminal (claude, codex…), entra en esta conversación:
    // lo que se le pidió y el resumen de Guardian. Todo centralizado en un solo lugar.
    window.guardian?.onAiSession?.((ev) => {
      if (ev.phase !== 'end') return;
      // Sin cambios, commits ni hallazgos no hace falta tarjeta: queda en el historial.
      if (!ev.files && !ev.commits && !ev.findings) return;
      void this.client
        .chatTerminalSession({ chatId: this.currentId(), sessionId: ev.sessionId })
        .then((session) => {
          if (!session) return;
          if (!this.currentId()) this.select(session.id);
          this.changed();
        })
        .catch(() => undefined);
    });
    effect(() => {
      this.client.projectVersion();
      this.client.project().path;
      untracked(() => {
        this.currentId.set(this.read());
        this.lastSeen = undefined;
        void this.sync();
      });
    });
    // Computadora y teléfono siguen la misma conversación y ven sus avances sin recargar:
    // cada pocos segundos (solo con la pantalla visible) se pregunta cuál está activa y si cambió.
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') void this.sync();
    }, 4000);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void this.sync());
    void timer;
  }

  /** Última versión vista de la conversación activa (id + fecha de cambio). */
  private lastSeen: string | undefined;
  private syncing = false;

  /** Sigue la conversación activa compartida y recarga si cambió en otro lado. */
  private async sync(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const cur = await this.client.chatCurrent();
      if (!cur.id) return;
      const seen = `${cur.id}@${cur.updatedAt}`;
      if (cur.id !== this.currentId()) this.select(cur.id, false);
      if (seen !== this.lastSeen) {
        if (this.lastSeen !== undefined) this.changed();
        this.lastSeen = seen;
      }
    } catch {
      /* sin conexión: se intenta en la próxima vuelta */
    } finally {
      this.syncing = false;
    }
  }

  /** Abre una conversación. Con `share` (por defecto) también la ven los demás dispositivos. */
  select(id: string | undefined, share = true): void {
    this.currentId.set(id);
    if (share) void this.client.chatSetCurrent(id ?? null).catch(() => undefined);
    try {
      const k = this.key();
      if (k) {
        if (id) localStorage.setItem(k, id);
        else localStorage.removeItem(k);
      }
    } catch {
      /* sin almacenamiento: se recuerda solo en esta sesión */
    }
  }

  changed(): void {
    this.version.update((v) => v + 1);
    // Lo que cambió aquí ya lo tenemos: que la próxima comprobación no recargue de nuevo.
    void this.client
      .chatCurrent()
      .then((cur) => cur.id && (this.lastSeen = `${cur.id}@${cur.updatedAt}`))
      .catch(() => undefined);
  }

  private key(): string | undefined {
    const p = this.client.project();
    const id = p.path ?? p.name;
    return id ? `guardian.chat.current:${id}` : 'guardian.chat.current';
  }

  private read(): string | undefined {
    try {
      const k = this.key();
      return (k && localStorage.getItem(k)) || undefined;
    } catch {
      return undefined;
    }
  }
}
