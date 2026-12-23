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
      untracked(() => this.currentId.set(this.read()));
    });
  }

  select(id: string | undefined): void {
    this.currentId.set(id);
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
