import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { safeResource } from '../core/safe-resource';
import { Attention } from '../core/attention';
import { RouterLink } from '@angular/router';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { ProposalCard } from '../shared/proposal-card';

/** Propuestas pendientes en tarjetas con acciones directas (aprobar, aplicar, rechazar). */
@Component({
  selector: 'app-propuestas',
  imports: [Icon, ProposalCard, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <div>
        <h1>Propuestas</h1>
        <p class="muted">Lo que la IA propuso y Guardian ya validó. Nada toca tu código hasta que lo apruebes.</p>
      </div>
      <div class="filters" role="group" aria-label="Filtrar">
        <button type="button" [class.is-on]="filter() === 'todas'" (click)="filter.set('todas')">Todas <span>{{ total() }}</span></button>
        <button type="button" [class.is-on]="filter() === 'reforzada'" (click)="filter.set('reforzada')">Reforzadas <span>{{ elevated() }}</span></button>
        <button type="button" [class.is-on]="filter() === 'estandar'" (click)="filter.set('estandar')">Estándar <span>{{ total() - elevated() }}</span></button>
      </div>
    </header>

    @if (list.isLoading() && !list.value()) {
      <p class="muted">Cargando…</p>
    } @else if (list.error()) {
      <p class="badge badge-danger">{{ errorText() }}</p>
    } @else if (!visible().length) {
      <section class="empty">
        <app-icon name="inbox" [size]="28" />
        <p><strong>No hay propuestas esperando tu decisión.</strong></p>
        <a class="cta" routerLink="/nueva">Crear una tarea</a>
      </section>
    }
    @if (toApply().length) {
      <h2 class="group"><span class="dot dot--ok"></span> Aprobadas · falta aplicarlas <span class="count">{{ toApply().length }}</span></h2>
      <div class="grid">
        @for (p of toApply(); track p.taskId) { <app-proposal-card [proposal]="p" (decided)="refreshSoon()" /> }
      </div>
    }
    @if (toApply().length && toDecide().length) {
      <h2 class="group"><span class="dot"></span> Para decidir <span class="count">{{ toDecide().length }}</span></h2>
    }
    <div class="grid">
      @for (p of toDecide(); track p.taskId) {
        <app-proposal-card [proposal]="p" (decided)="refreshSoon()" />
      }
    </div>
  `,
  styles: `
    :host { display: grid; gap: var(--space-6); max-width: 1280px; margin: 0 auto; }
    .head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: var(--space-4); }
    .head h1 { margin: 0 0 var(--space-1); }
    .head p { margin: 0; }
    .muted { color: var(--color-text-muted); font-size: var(--font-sm); }
    .filters { display: inline-flex; padding: 2px; border-radius: var(--radius-md); background: var(--color-surface); }
    .filters button { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 36px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .filters button.is-on { background: var(--color-primary); color: var(--color-primary-contrast); }
    .filters span { font-size: var(--font-xs); opacity: 0.8; }
    .grid { display: grid; gap: var(--space-4); grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); align-items: start; }
    .group { display: flex; align-items: center; gap: var(--space-2); margin: 0 0 calc(var(--space-2) * -1); font-size: var(--font-sm); font-weight: 600; color: var(--color-text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .group .dot { width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--color-warning); }
    .group .dot--ok { background: var(--color-success); }
    .group .count { padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-xs); }
    .empty { display: grid; justify-items: center; gap: var(--space-2); padding: var(--space-8); border-radius: var(--radius-lg); background: var(--color-surface); color: var(--color-text-muted); text-align: center; }
    .empty p { margin: 0; }
    .cta { color: var(--color-primary); text-decoration: none; }
    @media (max-width: 600px) { .grid { grid-template-columns: 1fr; } }
  `,
})
export class Propuestas {
  private readonly client = inject(GuardianClient);
  protected readonly list = safeResource({ params: () => this.client.projectVersion(), loader: () => this.client.listPending() });
  private readonly attention = inject(Attention);

  constructor() {
    // Llegó una propuesta nueva (o se atendió una) mientras la pantalla está abierta: se refresca
    // sin vaciar la lista (reload conserva lo que se ve hasta tener lo nuevo).
    let last = '';
    effect(() => {
      const sig = this.attention.alerts().map((a) => `${a.id}:${a.kind}`).sort().join(',');
      if (last && sig !== last) untracked(() => this.list.reload());
      last = sig;
    });
  }
  protected readonly filter = signal<'todas' | 'reforzada' | 'estandar'>('todas');
  protected readonly total = computed(() => this.list.value()?.length ?? 0);
  protected readonly elevated = computed(() => (this.list.value() ?? []).filter((p) => p.approvalLevel === 'elevated').length);
  protected readonly toApply = computed(() => this.visible().filter((p) => p.status === 'approved'));
  /** Primero las reforzadas (más riesgo), luego las más antiguas. */
  protected readonly toDecide = computed(() =>
    this.visible()
      .filter((p) => p.status !== 'approved')
      .sort((a, b) => (a.approvalLevel === b.approvalLevel ? a.createdAt.localeCompare(b.createdAt) : a.approvalLevel === 'elevated' ? -1 : 1)),
  );
  protected readonly visible = computed(() => {
    const all = [...(this.list.value() ?? [])].reverse();
    const f = this.filter();
    return f === 'todas' ? all : all.filter((p) => (f === 'reforzada') === (p.approvalLevel === 'elevated'));
  });
  protected errorText = () => (this.list.error() as Error | undefined)?.message ?? 'Error';

  protected refreshSoon(): void {
    setTimeout(() => this.list.reload(), 1500);
  }
}
