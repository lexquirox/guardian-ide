import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { RemoteStatusDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

/**
 * Bienvenida → tarjeta del teléfono: estado de la conexión y acceso directo para
 * vincular un teléfono (iPhone o Android) con el QR. Solo en la app de escritorio.
 */
@Component({
  selector: 'app-phone-card',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (client.isDesktop) {
      <section class="phone">
        <span class="phone__icon" aria-hidden="true"><app-icon name="phone" [size]="22" /></span>
        <div class="phone__body">
          <strong>Controla Guardian desde tu teléfono</strong>
          <span class="muted small">{{ summary() }}</span>
        </div>
        @if (st(); as s) {
          <span class="state" [class.state--on]="s.state === 'conectado'" role="status"><span class="state__dot" aria-hidden="true"></span>{{ stateLabel() }}</span>
        }
        <a class="btn btn-sm" [class.btn-primary]="!linked()" routerLink="/telefono">{{ linked() ? 'Ver teléfono' : 'Vincular con QR' }} <app-icon name="chevron" [size]="14" /></a>
      </section>
    }
  `,
  styles: `
    .phone { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); padding: var(--space-4); border-radius: var(--radius-xl); background: var(--color-surface); }
    .phone__icon { display: grid; place-items: center; flex: none; width: 44px; height: 44px; border-radius: var(--radius-full); background: var(--color-info-soft); color: var(--color-info); }
    .phone__body { flex: 1; min-width: 200px; display: grid; gap: var(--space-1); }
    .small { font-size: var(--font-xs); }
    .state { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); }
    .state__dot { width: 8px; height: 8px; border-radius: var(--radius-full); background: currentColor; }
    .state--on { background: var(--color-success-soft); color: var(--color-success); }
    .btn-sm { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 36px; padding: 0 var(--space-4); font-size: var(--font-sm); }
  `,
})
export class PhoneCard {
  protected readonly client = inject(GuardianClient);
  protected readonly st = signal<RemoteStatusDto | undefined>(undefined);
  protected readonly linked = computed(() => !!this.st()?.phones.length);
  protected readonly stateLabel = computed(() => {
    const s = this.st()?.state;
    return s === 'conectado' ? 'Conectado' : s === 'conectando' ? 'Conectando…' : s === 'sin-conexion' ? 'Sin conexión' : 'Apagado';
  });
  protected readonly summary = computed(() => {
    const s = this.st();
    if (!s) return 'Chatea con la IA, crea encargos y aprueba propuestas desde el teléfono.';
    if (!s.phones.length) return 'Escanea un código QR con la cámara de tu teléfono (iPhone o Android) y queda vinculado.';
    const last = s.phones.map((p) => p.lastSeen).sort().at(-1);
    const when = last ? new Date(last).toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    return `${s.phones.length} teléfono(s) vinculado(s)${when ? ` · último uso ${when}` : ''}${s.enabled ? '' : ' · el control está desactivado'}`;
  });

  constructor() {
    if (!this.client.isDesktop) return;
    void this.client.remote
      .status()
      .then((s) => this.st.set(s))
      .catch(() => undefined);
    const off = this.client.remote.onChanged((s) => this.st.set(s));
    inject(DestroyRef).onDestroy(off);
  }
}
