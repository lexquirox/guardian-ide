import { ChangeDetectionStrategy, Component, inject, output } from '@angular/core';
import { Attention } from '../core/attention';
import { Icon } from './icon';

/**
 * Aviso instantáneo dentro del chat: propuestas listas para revisar o aprobadas sin
 * aplicar. Llega con una campanita (Attention) y se va solo cuando ya se decidió.
 * Diseño: aviso en línea con icono circular y acción (.guardian/design/alerts/).
 */
@Component({
  selector: 'app-attention-alerts',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (attention.alerts().length) {
      <div class="alerts" role="alert" aria-live="assertive">
        @for (a of attention.alerts().slice(0, 3); track a.id) {
          <div class="alert" [class.alert--apply]="a.kind === 'aplicar'">
            <span class="alert__icon" aria-hidden="true"><app-icon [name]="a.kind === 'revisar' ? 'inbox' : 'check'" [size]="16" /></span>
            <span class="alert__text">
              <strong>{{ a.kind === 'revisar' ? 'Propuesta lista: revisa y aprueba' : 'Aprobada: falta aplicarla' }}</strong>
              <span class="alert__title">{{ a.title }}</span>
            </span>
            <button type="button" class="alert__go" (click)="review.emit(a.id)">{{ a.kind === 'revisar' ? 'Revisar' : 'Aplicar' }}</button>
            <button type="button" class="alert__x" (click)="attention.dismiss(a.id)" aria-label="Ocultar aviso"><app-icon name="x" [size]="14" /></button>
          </div>
        }
        @if (attention.alerts().length > 3) { <button type="button" class="more" (click)="more.emit()">+{{ attention.alerts().length - 3 }} más</button> }
      </div>
    }
  `,
  styles: `
    .alerts { display: grid; gap: var(--space-2); padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--color-border); background: var(--color-warning-soft); }
    .alert { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2); border-radius: var(--radius-md); background: var(--color-surface); box-shadow: 0 4px 12px var(--color-shadow-soft); animation: alert-in var(--dur-base) var(--ease-emphasized); }
    @keyframes alert-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
    .alert__icon { display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: var(--radius-full); background: var(--color-warning-soft); color: var(--color-warning); }
    .alert--apply .alert__icon { background: var(--color-success-soft); color: var(--color-success); }
    .alert__text { flex: 1; min-width: 0; display: grid; font-size: var(--font-xs); }
    .alert__title { color: var(--color-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .alert__go { flex: none; min-height: 32px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-full); background: var(--color-primary); color: var(--color-primary-contrast); font: inherit; font-size: var(--font-xs); font-weight: 600; cursor: pointer; }
    .alert__go:focus-visible, .alert__x:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .alert__x { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .more { justify-self: start; border: 0; background: none; color: var(--color-primary); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    @media (prefers-reduced-motion: reduce) { .alert { animation: none; } }
  `,
})
export class AttentionAlerts {
  protected readonly attention = inject(Attention);
  readonly review = output<string>();
  readonly more = output<void>();
}
