import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import type { UsageGroupDto, UsageKindDto, UsageRangeDto, UsageReportDto, UsageSummaryDto } from '@guardian/contracts';
import { resourceError, safeResource } from '../core/safe-resource';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { ConfigLink } from '../shared/config-link';
import { ConsumoEstrategia } from './consumo-estrategia';

type Period = '5h' | 'mes' | '7' | '30' | 'todo' | 'rango';
type Tab = 'tareas' | 'tipos' | 'modelos' | 'dias' | 'llamadas';

const KIND: Record<UsageKindDto, string> = {
  tarea: 'Tarea',
  automatizacion: 'Automatización',
  directa: 'Tarea directa',
  chat: 'Chat',
  externa: 'Gateway externo',
};

const SOURCE: Record<string, string> = {
  proveedor: 'Informado por el proveedor',
  tarifa: 'Calculado con la tarifa pública',
  'tarifa-propia': 'Calculado con tu tarifa (guardian.config.yaml)',
  'sin-tarifa': 'Sin tarifa: no se calculó',
};

/** Fecha local YYYY-MM-DD. */
function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Consumo de la IA: cuántos tokens gastó cada solicitud y cuánto costó.
 * Los montos salen de la auditoría encadenada: si alguien los cambia, la página lo avisa.
 */
@Component({
  selector: 'app-consumo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, Icon, ConsumoEstrategia, ConfigLink],
  template: `
    <header class="head">
      <div>
        <h1>Consumo de IA</h1>
        <p class="muted">Tokens y costo de cada solicitud a la IA: tareas, automatizaciones y chat.</p>
      </div>
      <button class="btn" type="button" (click)="exportCsv()" [disabled]="exporting() || !data.value()?.totals?.calls">
        <app-icon name="external" [size]="16" /> Exportar CSV
      </button>
    </header>
    @if (exportError()) { <p class="load-error" role="alert">No se pudo exportar: {{ exportError() }}</p> }

    <div class="filters">
      <div class="chips" role="group" aria-label="Período">
        @for (p of periods; track p.id) {
          <button type="button" class="chip" [class.chip--on]="period() === p.id" (click)="period.set(p.id)">{{ p.label }}</button>
        }
      </div>
      @if (period() === 'rango') {
        <label class="date">Desde <input type="date" [value]="from()" (change)="from.set($any($event.target).value)" /></label>
        <label class="date">Hasta <input type="date" [value]="to()" (change)="to.set($any($event.target).value)" /></label>
      }
    </div>

    @if (data.isLoading() && !data.value()) { <p class="muted">Cargando…</p> }
    @if (data.error()) {
      <p class="load-error" role="alert">No se pudo cargar el consumo: {{ loadError() }} <button class="btn btn--sm" type="button" (click)="data.reload()">Reintentar</button></p>
    }

    @if (data.value(); as r) {
      @if (r.integrity.ok) {
        <p class="note note--ok"><app-icon name="shield" [size]="16" /> Auditoría íntegra: ningún monto se modificó después de registrarse.</p>
      } @else {
        <p class="note note--bad" role="alert">
          <app-icon name="alert" [size]="16" />
          La auditoría está alterada (evento {{ r.integrity.brokenAt }}: {{ r.integrity.reason }}). Los montos pueden no ser fiables; revísalo en Seguridad → Auditoría.
        </p>
      }

      <section class="stats" aria-label="Resumen del período">
        <div class="stat stat--main">
          <span class="stat__n">{{ usd(r.totals.costUsd) }}</span>
          <span class="stat__l">Costo{{ r.totals.unpriced ? ' (sin ' + r.totals.unpriced + ' llamada' + (r.totals.unpriced === 1 ? '' : 's') + ' sin tarifa)' : '' }}</span>
        </div>
        <div class="stat"><span class="stat__n">{{ num(r.totals.calls) }}</span><span class="stat__l">Llamadas a la IA</span></div>
        <div class="stat"><span class="stat__n">{{ short(input(r.totals)) }}</span><span class="stat__l">Tokens de entrada</span></div>
        <div class="stat"><span class="stat__n">{{ short(r.totals.outputTokens) }}</span><span class="stat__l">Tokens de salida</span></div>
        <div class="stat"><span class="stat__n">{{ r.totals.calls ? usd(r.totals.costUsd / (r.totals.calls - r.totals.unpriced || 1)) : '—' }}</span><span class="stat__l">Promedio por llamada</span></div>
      </section>

      @if (r.budget; as b) {
        <section class="card budget" aria-label="Presupuesto del mes">
          <div class="budget__top">
            <strong>Presupuesto de {{ b.month }}</strong>
            <span>{{ usd(b.spentUsd) }} de {{ usd(b.monthlyUsd) }} · {{ b.pct }} %</span>
          </div>
          <div class="meter" role="meter" [attr.aria-valuenow]="b.pct" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="'Usado ' + b.pct + ' por ciento'">
            <span class="meter__fill" [class.meter__fill--warn]="b.pct >= 80" [class.meter__fill--bad]="b.pct >= 100" [style.width.%]="b.pct > 100 ? 100 : b.pct"></span>
          </div>
          @if (b.pct >= 100) { <p class="small tone-bad">Superaste el presupuesto del mes. Guardian no frena las solicitudes: decide tú si sigues.</p> }
          @else if (b.pct >= 80) { <p class="small tone-warn">Vas por el {{ b.pct }} % del presupuesto del mes.</p> }
        </section>
      }

      @if (r.hasSubscriptionCosts) {
        <p class="note small">
          <app-icon name="spark" [size]="16" />
          Las llamadas por <strong>Claude Code</strong> muestran el costo que informa Claude Code. Con suscripción (Pro/Max) es el equivalente en la API, no un cobro aparte; con API key, sí es lo que se cobra.
        </p>
      }

      @if (r.insights) {
        <app-consumo-estrategia [insights]="r.insights" [settings]="r.settings" (changed)="data.reload()" />
      }

      @if (!r.totals.calls) {
        <p class="empty card">No hay llamadas a la IA en este período. El consumo se registra desde esta versión de Guardian.</p>
      } @else {
        <nav class="seg" role="tablist" aria-label="Agrupar consumo">
          @for (t of tabs; track t.id) {
            <button role="tab" type="button" [attr.aria-selected]="tab() === t.id" (click)="tab.set(t.id)">{{ t.label }}</button>
          }
        </nav>

        @if (tab() === 'tareas') {
            <div class="table-wrap card">
              <table>
                <thead><tr><th scope="col">Solicitud</th><th scope="col">Tipo</th><th scope="col" class="n">Llamadas</th><th scope="col" class="n">Entrada</th><th scope="col" class="n">Salida</th><th scope="col" class="n">Costo</th></tr></thead>
                <tbody>
                  @for (g of r.byTask; track g.key) {
                    <tr>
                      <td class="title">
                        {{ g.label }}
                        <span class="muted small">{{ g.lastAt | date: 'short' }}</span>
                      </td>
                      <td>{{ kind(g.kind) }}</td>
                      <td class="n">{{ g.calls }}</td>
                      <td class="n">{{ num(input(g)) }}</td>
                      <td class="n">{{ num(g.outputTokens) }}</td>
                      <td class="n strong">{{ cost(g) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
        } @else if (tab() === 'llamadas') {
            <div class="table-wrap card">
              <table>
                <thead><tr><th scope="col">Fecha</th><th scope="col">Solicitud</th><th scope="col">Modelo</th><th scope="col" class="n">Entrada</th><th scope="col" class="n">Salida</th><th scope="col" class="n">Costo</th><th scope="col">Prueba</th></tr></thead>
                <tbody>
                  @for (i of r.items; track i.hash) {
                    <tr>
                      <td class="nowrap">{{ i.at | date: 'short' }}</td>
                      <td class="title">{{ i.title || i.taskId }} <span class="muted small">{{ kind(i.kind) }}{{ i.attempt ? ' · intento ' + i.attempt : '' }}</span></td>
                      <td class="small">{{ i.model || '—' }} <span class="muted">({{ i.provider }})</span></td>
                      <td class="n">{{ num(i.inputTokens + i.cacheReadTokens + i.cacheWriteTokens) }}@if (i.cacheReadTokens) { <span class="muted small" title="Leídos de la caché (más baratos)"> · {{ short(i.cacheReadTokens) }} caché</span> }</td>
                      <td class="n">{{ num(i.outputTokens) }}</td>
                      <td class="n strong" [title]="source(i.costSource) + (i.rate ? ' · $' + i.rate.input + ' / $' + i.rate.output + ' por millón' : '')">{{ i.costUsd === null ? 'sin tarifa' : usd(i.costUsd) }}</td>
                      <td><code [title]="'Hash del evento en la auditoría: ' + i.hash">{{ i.hash.slice(0, 10) }}</code></td>
                    </tr>
                  }
                </tbody>
              </table>
              @if (r.items.length < r.totals.calls) { <p class="muted small pad">Se muestran las {{ r.items.length }} más recientes; el CSV trae todas.</p> }
            </div>
        } @else {
        <div class="table-wrap card">
          <table>
            <thead><tr><th scope="col"></th><th scope="col" class="n">Llamadas</th><th scope="col" class="n">Entrada</th><th scope="col" class="n">Salida</th><th scope="col" class="n">Costo</th><th scope="col" class="n">% del costo</th></tr></thead>
            <tbody>
              @for (g of groups(r); track g.key) {
                <tr>
                  <td class="title">{{ g.label }}</td>
                  <td class="n">{{ g.calls }}</td>
                  <td class="n">{{ num(input(g)) }}</td>
                  <td class="n">{{ num(g.outputTokens) }}</td>
                  <td class="n strong">{{ cost(g) }}</td>
                  <td class="n">{{ share(g, r.totals) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        }
      }

      <p class="muted small">
        Tarifas: el costo se calcula al momento de cada llamada con la tarifa pública del modelo (o la tuya en <app-config-link path="guardian.config.yaml" key="usage.prices" />) y queda guardado; cambiar la tarifa no reescribe lo ya gastado.
        Los ajustes de «Estrategia de costo» se guardan en <app-config-link path=".guardian/guardian.config.yaml" /> (pipeline y usage) y quedan en la auditoría.
      </p>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-4); }
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--space-4); flex-wrap: wrap; }
    .head h1 { margin: 0 0 var(--space-1); }
    .head .muted { margin: 0; }
    .small { font-size: var(--font-xs); }
    .strong { font-weight: 600; }
    .nowrap { white-space: nowrap; }
    .pad { padding: 0 var(--space-4) var(--space-3); margin: 0; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-xs); background: var(--color-surface-alt); padding: 0 var(--space-1); border-radius: var(--radius-sm); }

    .filters { display: flex; gap: var(--space-3); flex-wrap: wrap; align-items: center; }
    .chips { display: flex; gap: var(--space-2); flex-wrap: wrap; }
    .chip { border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text-muted); border-radius: var(--radius-full); padding: var(--space-1) var(--space-3); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .chip--on { border-color: var(--color-primary); color: var(--color-primary-strong); background: var(--color-primary-soft); }
    .date { display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--font-xs); color: var(--color-text-muted); }
    .date input { font: inherit; font-size: var(--font-sm); padding: var(--space-1) var(--space-2); border-radius: var(--radius-md); border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); }

    .note { display: flex; gap: var(--space-2); align-items: flex-start; margin: 0; padding: var(--space-3) var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface-alt); }
    .note--ok { background: var(--color-success-soft); color: var(--color-success); }
    .note--bad { background: var(--color-warning-soft); color: var(--color-danger); }

    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--space-3); }
    .stat { display: grid; gap: var(--space-1); padding: var(--space-4); border-radius: var(--radius-xl); background: var(--color-surface); border: 1px solid var(--color-border); }
    .stat__n { font-size: var(--font-2xl); font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; }
    .stat__l { font-size: var(--font-xs); color: var(--color-text-muted); }
    .stat--main .stat__n { color: var(--color-primary-strong); }

    .budget { display: grid; gap: var(--space-2); padding: var(--space-4); }
    .budget__top { display: flex; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; font-size: var(--font-sm); }
    .meter { height: 10px; border-radius: var(--radius-full); background: var(--color-surface-alt); overflow: hidden; }
    .meter__fill { display: block; height: 100%; background: var(--color-success); border-radius: var(--radius-full); }
    .meter__fill--warn { background: var(--color-warning); }
    .meter__fill--bad { background: var(--color-danger); }
    .tone-warn { color: var(--color-warning); margin: 0; }
    .tone-bad { color: var(--color-danger); margin: 0; }

    .seg { display: flex; gap: var(--space-1); padding: var(--space-1); background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-full); width: fit-content; max-width: 100%; overflow-x: auto; }
    .seg button { border: 0; background: transparent; color: var(--color-text-muted); padding: var(--space-2) var(--space-4); border-radius: var(--radius-full); font: inherit; font-size: var(--font-sm); cursor: pointer; white-space: nowrap; }
    .seg button[aria-selected='true'] { background: var(--color-primary-soft); color: var(--color-primary-strong); font-weight: 600; }

    .empty { padding: var(--space-6); text-align: center; color: var(--color-text-muted); margin: 0; }
    .table-wrap { overflow-x: auto; padding: 0; border-radius: var(--radius-xl); }
    table { width: 100%; border-collapse: collapse; font-size: var(--font-sm); }
    th { text-align: left; font-size: var(--font-xs); font-weight: 600; color: var(--color-text-muted); padding: var(--space-3) var(--space-4); border-bottom: 1px solid var(--color-border); white-space: nowrap; }
    td { padding: var(--space-2) var(--space-4); border-bottom: 1px solid var(--color-border); vertical-align: top; }
    tbody tr:last-child td { border-bottom: 0; }
    .n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .title { max-width: 420px; }
    .title a { color: inherit; }
    .title .small { display: block; }
  `,
})
export class Consumo {
  private readonly client = inject(GuardianClient);

  protected readonly periods: { id: Period; label: string }[] = [
    { id: '5h', label: 'Últimas 5 horas' },
    { id: 'mes', label: 'Este mes' },
    { id: '7', label: 'Últimos 7 días' },
    { id: '30', label: 'Últimos 30 días' },
    { id: 'todo', label: 'Todo' },
    { id: 'rango', label: 'Elegir fechas' },
  ];
  protected readonly tabs: { id: Tab; label: string }[] = [
    { id: 'tareas', label: 'Por solicitud' },
    { id: 'tipos', label: 'Por tipo' },
    { id: 'modelos', label: 'Por modelo' },
    { id: 'dias', label: 'Por día' },
    { id: 'llamadas', label: 'Cada llamada' },
  ];

  protected readonly period = signal<Period>('mes');
  protected readonly tab = signal<Tab>('tareas');
  protected readonly from = signal(ymd(new Date(Date.now() - 6 * 86_400_000)));
  protected readonly to = signal(ymd(new Date()));

  private readonly range = computed<UsageRangeDto>(() => {
    const today = new Date();
    switch (this.period()) {
      case '5h':
        // La misma ventana que el límite de 5 horas de Claude Max (solo lo que pidió Guardian).
        return { from: new Date(Date.now() - 5 * 3_600_000).toISOString() };
      case 'mes':
        return { from: ymd(new Date(today.getFullYear(), today.getMonth(), 1)) };
      case '7':
        return { from: ymd(new Date(Date.now() - 6 * 86_400_000)) };
      case '30':
        return { from: ymd(new Date(Date.now() - 29 * 86_400_000)) };
      case 'rango':
        return { from: this.from() || undefined, to: this.to() || undefined };
      default:
        return {};
    }
  });

  protected readonly data = safeResource({ params: () => this.range(), loader: ({ params }) => this.client.usageReport(params) });
  protected readonly loadError = computed(() => resourceError(this.data));
  protected readonly exporting = signal(false);
  protected readonly exportError = signal('');

  protected kind(k: UsageKindDto): string {
    return KIND[k] ?? k;
  }

  protected source(s: string): string {
    return SOURCE[s] ?? s;
  }

  protected input(s: UsageSummaryDto): number {
    return s.inputTokens + s.cacheReadTokens + s.cacheWriteTokens;
  }

  protected num(n: number): string {
    return n.toLocaleString('es');
  }

  /** 1.234.567 → «1,2 M»; 12.345 → «12,3 k». */
  protected short(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString('es', { maximumFractionDigits: 1 })} M`;
    if (n >= 10_000) return `${(n / 1_000).toLocaleString('es', { maximumFractionDigits: 1 })} k`;
    return n.toLocaleString('es');
  }

  /** Montos pequeños con 4 decimales para que no se vean como $0,00. */
  protected usd(n: number): string {
    const digits = n > 0 && n < 1 ? 4 : 2;
    return `US$ ${n.toLocaleString('es', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  }

  protected cost(g: UsageSummaryDto): string {
    if (g.unpriced === g.calls) return 'sin tarifa';
    return this.usd(g.costUsd) + (g.unpriced ? ' +' : '');
  }

  protected share(g: UsageSummaryDto, total: UsageSummaryDto): string {
    return total.costUsd > 0 ? `${Math.round((g.costUsd / total.costUsd) * 100)} %` : '—';
  }

  protected groups(r: UsageReportDto): UsageGroupDto[] {
    const t = this.tab();
    return t === 'tipos' ? r.byKind : t === 'modelos' ? r.byModel : r.byDay.slice().reverse();
  }

  protected async exportCsv(): Promise<void> {
    this.exporting.set(true);
    this.exportError.set('');
    try {
      const csv = await this.client.usageCsv(this.range());
      // BOM: Excel abre el CSV con acentos correctos.
      const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `consumo-ia-guardian-${ymd(new Date())}.csv`;
      a.click();
      // Safari (iPhone) lee el archivo después del clic: liberarlo al instante deja la descarga vacía.
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      this.exportError.set(resourceError({ error: () => e }));
    } finally {
      this.exporting.set(false);
    }
  }
}
