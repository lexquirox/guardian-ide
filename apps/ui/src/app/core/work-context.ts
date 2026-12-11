import { Injectable, signal } from '@angular/core';
import type { ChatContextDto } from '@guardian/contracts';

/**
 * Lo que la persona está mirando ahora (archivo, línea, fragmento, endpoint…).
 * Las pantallas lo actualizan y el chat lo envía como contexto a la IA.
 */
@Injectable({ providedIn: 'root' })
export class WorkContext {
  readonly current = signal<ChatContextDto>({});
  /**
   * Pide al chat que se abra con este mensaje listo para enviar. Con `send`, se envía ya (en modo
   * Preguntar) con el contexto indicado, aunque el interruptor «Contexto» esté apagado.
   */
  readonly ask = signal<{ text: string; at: number; send?: boolean; context?: ChatContextDto } | undefined>(undefined);

  askChat(text: string, opts: { send?: boolean; context?: ChatContextDto } = {}): void {
    this.ask.set({ text, at: Date.now(), ...opts });
  }

  set(patch: ChatContextDto): void {
    this.current.update((c) => ({ ...c, ...patch }));
  }

  clear(keys: (keyof ChatContextDto)[]): void {
    this.current.update((c) => {
      const next = { ...c };
      for (const k of keys) delete next[k];
      return next;
    });
  }
}
