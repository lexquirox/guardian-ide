import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { GuardianClient } from '../core/guardian-client';
import { PhoneLink } from '../shared/phone-link';

/**
 * Teléfono: sección propia del menú para vincular cualquier teléfono con un QR y controlar
 * Guardian desde él (chat, encargos, propuestas y automatizaciones).
 */
@Component({
  selector: 'app-control-telefono',
  imports: [PhoneLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <h1>Teléfono</h1>
      <p class="muted">Vincula tu teléfono (iPhone o Android) escaneando el código QR y controla Guardian desde cualquier lugar. Lo que pidas desde el teléfono se ejecuta en esta computadora y pasa por las mismas verificaciones.</p>
    </header>
    @if (client.isDesktop) {
      <app-phone-link />
    } @else {
      <p class="muted">El control desde el teléfono se activa en la app de escritorio de Guardian.</p>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-6); max-width: 960px; margin: 0 auto; }
    .head h1 { margin-bottom: var(--space-1); }
    .head p { margin: 0; max-width: 720px; }
  `,
})
export class ControlTelefono {
  protected readonly client = inject(GuardianClient);
}
