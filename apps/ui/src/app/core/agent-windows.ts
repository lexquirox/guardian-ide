import { Injectable, signal } from '@angular/core';

/**
 * Qué ventana de agente está abierta. La comparten las burbujas flotantes y la franja «Equipo» del
 * chat: con el chat abierto las burbujas se esconden (no tapan la caja de mensajes) y el agente se
 * abre desde su nombre en esa franja.
 */
@Injectable({ providedIn: 'root' })
export class AgentWindows {
  readonly openId = signal<string | undefined>(undefined);

  toggle(id: string): void {
    this.openId.update((cur) => (cur === id ? undefined : id));
  }

  close(): void {
    this.openId.set(undefined);
  }
}
