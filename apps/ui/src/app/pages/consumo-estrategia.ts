import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import type { CostSettingsDto, CostSettingsUpdateDto, CostStrategyDto, UsageInsightsDto, UsageTipDto } from '@guardian/contracts';
import { resourceError } from '../core/safe-resource';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { LinkedText } from '../shared/config-link';

const STRATEGIES: { id: CostStrategyDto; label: string; hint: string }[] = [
  { id: 'ahorro', label: 'Ahorro', hint: 'Todo usa el modelo de trabajo; el principal solo en el último intento.' },
  { id: 'equilibrado', label: 'Equilibrado', hint: 'Tus tareas en el principal; las automatizaciones en el de trabajo y suben al principal en el último intento.' },
  { id: 'calidad', label: 'Calidad', hint: 'Siempre el modelo principal (lo más caro).' },
];

const THINKING: { value: number; label: string }[] = [
  { value: 0, label: 'El del proveedor' },
  { value: 4000, label: 'Corto (4 k)' },
  { value: 8000, label: 'Medio (8 k)' },
  { value: 16000, label: 'Largo (16 k)' },
];

const REJECTION: Record<string, string> = {
  'formato-invalido': 'JSON inválido',
  'esquema-invalido': 'Formato incompleto',
  'respuesta-cortada': 'Respuesta cortada',
  'control-sin-evaluar': 'Control sin responder',
  'test-faltante': 'Falta prueba',
  'regla-no-declarada': 'Regla sin declarar',
  'edicion-no-aplica': 'Edición no aplica',
  'presupuesto-tarea': 'Tope por tarea',
};

/**
 * Análisis del consumo y estrategia de costo: dónde se va el dinero (reintentos, pasos repetidos,
 * salida, caché) y los ajustes que lo bajan, aplicables con un clic.
 */
@Component({
  selector: 'app-consumo-estrategia',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, LinkedText],
  template: `
    @let i = insights();
    <section class="card wrap" aria-labelledby="an-title">
      <header class="top">
        <h2 id="an-title"><app-icon name="chart" [size]="18" /> Dónde se va el gasto</h2>
        @if (saving() > 0) { <span class="pill pill--ok">Ahorro posible ≈ {{ usd(saving()) }}</span> }
      </header>

      <div class="kpis">
        <div class="kpi" [class.kpi--bad]="i.retries.pct >= 40" [class.kpi--warn]="i.retries.pct >= 20 && i.retries.pct < 40">
          <span class="kpi__n">{{ pct(i.retries.pct) }} %</span>
          <span class="kpi__l">en reintentos · {{ usd(i.retries.costUsd) }} ({{ i.retries.calls }} llamadas)</span>
        </div>
        <div class="kpi" [class.kpi--warn]="dupExtra() > 0">
          <span class="kpi__n">{{ usd(dupExtra()) }}</span>
          <span class="kpi__l">en pasos repetidos ({{ i.duplicates.length }})</span>
        </div>
        <div class="kpi" [class.kpi--warn]="i.outputPct >= 60">
          <span class="kpi__n">{{ pct(i.outputPct) }} %</span>
          <span class="kpi__l">del costo es salida · {{ num(i.avgOutputTokens) }} tokens por llamada</span>
        </div>
        <div class="kpi" [class.kpi--warn]="i.cache.writePct >= 40 && i.cache.readPct < 40">
          <span class="kpi__n">{{ pct(i.cache.readPct) }} %</span>
          <span class="kpi__l">de la entrada leída de caché · {{ pct(i.cache.writePct) }} % escrita</span>
        </div>
      </div>

      @if (i.tips.length) {
        <ul class="tips" aria-label="Recomendaciones">
          @for (t of i.tips; track t.id) {
            <li class="tip" [class]="'tip tip--' + t.level">
              <div class="tip__body">
                <strong>{{ t.title }}</strong>
                <p><app-linked-text [text]="t.detail" /></p>
                @if (t.savingUsd) { <span class="small muted">Ahorro estimado en el período: {{ usd(t.savingUsd) }}</span> }
              </div>
              @if (t.apply) {
                <button class="btn btn--sm" type="button" [disabled]="busy()" (click)="applyTip(t)">{{ applyLabel(t) }}</button>
              }
            </li>
          }
        </ul>
      } @else {
        <p class="note note--ok small"><app-icon name="check" [size]="16" /> Sin focos de gasto en este período.</p>
      }

      @if (i.duplicates.length || i.top.length || i.rejections.length) {
        <div class="cols">
          @if (i.top.length) {
            <div>
              <h3>Lo más caro</h3>
              <ol class="list">
                @for (t of i.top; track $index) {
                  <li><span class="ellipsis" [title]="t.title">{{ t.title }}</span> <span class="n">{{ usd(t.costUsd) }}</span> <span class="small muted">{{ t.calls }} llam. · {{ t.attempts }} int.</span></li>
                }
              </ol>
            </div>
          }
          @if (i.duplicates.length) {
            <div>
              <h3>Pasos repetidos</h3>
              <ul class="list">
                @for (d of i.duplicates; track d.title) {
                  <li><span class="ellipsis" [title]="d.title">{{ d.title }}</span> <span class="n">+{{ usd(d.extraUsd) }}</span> <span class="small muted">{{ d.runs }} veces</span></li>
                }
              </ul>
            </div>
          }
          @if (i.rejections.length) {
            <div>
              <h3>Motivos de rechazo</h3>
              <div class="chips">
                @for (r of i.rejections; track r.code) { <span class="chip" [title]="r.code">{{ rejection(r.code) }} · {{ r.count }}</span> }
              </div>
            </div>
          }
        </div>
      }
    </section>

    @if (form(); as f) {
      <section class="card wrap" aria-labelledby="st-title">
        <header class="top">
          <h2 id="st-title"><app-icon name="bolt" [size]="18" /> Estrategia de costo</h2>
          <span class="small muted">Proveedor: {{ f.provider }}{{ f.mainModel ? ' · ' + f.mainModel : '' }}</span>
        </header>

        <div class="seg" role="radiogroup" aria-label="Estrategia">
          @for (s of strategies; track s.id) {
            <button type="button" role="radio" [attr.aria-checked]="f.strategy === s.id" (click)="patch({ strategy: s.id })">{{ s.label }}</button>
          }
        </div>
        <p class="small muted hint">{{ hint(f.strategy) }}</p>

        <div class="grid">
          <label class="field">
            <span>Modelo de trabajo</span>
            <input type="text" [value]="f.workModel" [placeholder]="f.effectiveWorkModel || 'sin modelo más barato'" (change)="patch({ workModel: $any($event.target).value })" />
            <span class="small muted">Vacío: {{ f.effectiveWorkModel || 'este proveedor no tiene uno' }}.</span>
          </label>
          <label class="field">
            <span>Razonamiento por llamada</span>
            <select [value]="f.thinkingTokens ?? 0" (change)="patch({ thinkingTokens: +$any($event.target).value || undefined })">
              @for (t of thinking; track t.value) { <option [value]="t.value" [selected]="(f.thinkingTokens ?? 0) === t.value">{{ t.label }}</option> }
            </select>
          </label>
          <label class="field">
            <span>Reintentos tras un rechazo</span>
            <select (change)="patch({ maxRetries: +$any($event.target).value })">
              @for (n of [0, 1, 2, 3]; track n) { <option [value]="n" [selected]="f.maxRetries === n">{{ n }}</option> }
            </select>
          </label>
          <label class="field">
            <span>Tope diario (automatizaciones, US$)</span>
            <input type="number" min="0" step="0.5" [value]="f.dailyBudgetUsd ?? ''" placeholder="sin tope" (change)="patch({ dailyBudgetUsd: money($any($event.target).value) })" />
          </label>
          <label class="field">
            <span>Tope por tarea (US$)</span>
            <input type="number" min="0" step="0.5" [value]="f.taskBudgetUsd ?? ''" placeholder="sin tope" (change)="patch({ taskBudgetUsd: money($any($event.target).value) })" />
          </label>
          <label class="field">
            <span>Tope diario por agente (US$)</span>
            <input type="number" min="0" step="0.5" [value]="f.agentDailyBudgetUsd ?? ''" placeholder="sin tope" (change)="patch({ agentDailyBudgetUsd: money($any($event.target).value) })" />
          </label>
          <label class="field">
            <span>Presupuesto mensual (aviso, US$)</span>
            <input type="number" min="0" step="1" [value]="f.monthlyBudgetUsd ?? ''" placeholder="sin presupuesto" (change)="patch({ monthlyBudgetUsd: money($any($event.target).value) })" />
          </label>
        </div>

        <div class="actions">
          @if (error()) { <p class="load-error small" role="alert">{{ error() }}</p> }
          @if (saved()) { <span class="small tone-ok" role="status">Guardado en guardian.config.yaml.</span> }
          <button class="btn" type="button" [disabled]="busy() || !dirty()" (click)="save()">
            <app-icon name="save" [size]="16" /> Guardar
          </button>
        </div>
      </section>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-4); }
    .wrap { display: grid; gap: var(--space-3); padding: var(--space-4); border-radius: var(--radius-xl); }
    .top { display: flex; justify-content: space-between; align-items: center; gap: var(--space-3); flex-wrap: wrap; }
    h2 { display: inline-flex; align-items: center; gap: var(--space-2); margin: 0; font-size: var(--font-base); }
    h3 { margin: 0 0 var(--space-2); font-size: var(--font-sm); color: var(--color-text-muted); font-weight: 600; }
    .small { font-size: var(--font-xs); }
    .muted { color: var(--color-text-muted); }
    .hint { margin: 0; }
    .pill { font-size: var(--font-xs); padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); }
    .pill--ok { background: var(--color-success-soft); color: var(--color-success); font-weight: 600; }

    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: var(--space-3); }
    .kpi { display: grid; gap: var(--space-1); padding: var(--space-3); border-radius: var(--radius-lg); background: var(--color-surface-alt); border: 1px solid var(--color-border); }
    .kpi__n { font-size: var(--font-xl); font-weight: 700; line-height: 1.1; font-variant-numeric: tabular-nums; }
    .kpi__l { font-size: var(--font-xs); color: var(--color-text-muted); }
    .kpi--warn { border-color: var(--color-warning); }
    .kpi--warn .kpi__n { color: var(--color-warning); }
    .kpi--bad { border-color: var(--color-danger); }
    .kpi--bad .kpi__n { color: var(--color-danger); }

    .tips { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .tip { display: flex; gap: var(--space-3); align-items: flex-start; justify-content: space-between; padding: var(--space-3); border-radius: var(--radius-lg); border: 1px solid var(--color-border); border-left-width: 3px; background: var(--color-surface); }
    .tip--alta { border-left-color: var(--color-danger); }
    .tip--media { border-left-color: var(--color-warning); }
    .tip--info { border-left-color: var(--color-primary); }
    .tip__body { display: grid; gap: var(--space-1); min-width: 0; }
    .tip__body p { margin: 0; font-size: var(--font-sm); color: var(--color-text-muted); }
    .tip .btn { flex-shrink: 0; }

    .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: var(--space-4); }
    .list { margin: 0; padding-left: var(--space-4); display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .list li { display: flex; gap: var(--space-2); align-items: baseline; min-width: 0; }
    .ellipsis { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .n { font-variant-numeric: tabular-nums; font-weight: 600; white-space: nowrap; }
    .chips { display: flex; gap: var(--space-2); flex-wrap: wrap; }
    .chip { font-size: var(--font-xs); padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--color-surface-alt); border: 1px solid var(--color-border); }

    .seg { display: flex; gap: var(--space-1); padding: var(--space-1); background: var(--color-surface-alt); border: 1px solid var(--color-border); border-radius: var(--radius-full); width: fit-content; max-width: 100%; overflow-x: auto; }
    .seg button { border: 0; background: transparent; color: var(--color-text-muted); padding: var(--space-2) var(--space-4); border-radius: var(--radius-full); font: inherit; font-size: var(--font-sm); cursor: pointer; white-space: nowrap; transition: background var(--dur-fast) var(--ease-standard); }
    .seg button[aria-checked='true'] { background: var(--color-primary-soft); color: var(--color-primary-strong); font-weight: 600; }

    .grid { align-items: start; display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: var(--space-3); }
    .field { display: grid; gap: var(--space-1); font-size: var(--font-sm); min-width: 0; }
    .field > span:first-child { font-weight: 600; font-size: var(--font-xs); }
    .field input, .field select { box-sizing: border-box; height: calc(var(--font-sm) * 1.5 + var(--space-2) * 2 + 2px); font: inherit; font-size: var(--font-sm); padding: var(--space-2); border-radius: var(--radius-md); border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); min-width: 0; }
    .actions { display: flex; gap: var(--space-3); align-items: center; justify-content: flex-end; flex-wrap: wrap; }
    .actions p { margin: 0; }
    .tone-ok { color: var(--color-success); }
    .note { display: flex; gap: var(--space-2); align-items: center; margin: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-lg); }
    .note--ok { background: var(--color-success-soft); color: var(--color-success); }
  `,
})
export class ConsumoEstrategia {
  private readonly client = inject(GuardianClient);

  readonly insights = input.required<UsageInsightsDto>();
  readonly settings = input<CostSettingsDto | undefined>();
  /** Se guardaron ajustes: la página recarga el informe. */
  readonly changed = output<void>();

  protected readonly strategies = STRATEGIES;
  protected readonly thinking = THINKING;
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly saved = signal(false);
  /** Lo que estás editando: empieza con los ajustes del informe y se reinicia cuando cambian. */
  protected readonly form = linkedSignal<CostSettingsDto | undefined>(() => this.settings());
  private readonly pending = linkedSignal<CostSettingsUpdateDto>(() => (this.settings(), {}));
  protected readonly dirty = computed(() => Object.keys(this.pending()).length > 0);

  protected readonly dupExtra = computed(() => this.insights().duplicates.reduce((n, d) => n + d.extraUsd, 0));
  protected readonly saving = computed(() => this.insights().tips.reduce((n, t) => n + (t.savingUsd ?? 0), 0));

  protected hint(s: CostStrategyDto): string {
    return STRATEGIES.find((x) => x.id === s)?.hint ?? '';
  }

  protected rejection(code: string): string {
    return REJECTION[code] ?? code;
  }

  protected applyLabel(t: UsageTipDto): string {
    const a = t.apply ?? {};
    if (a.strategy) return `Usar «${a.strategy}»`;
    if (a.dailyBudgetUsd) return `Tope diario ${this.usd(a.dailyBudgetUsd)}`;
    if (a.taskBudgetUsd) return `Tope por tarea ${this.usd(a.taskBudgetUsd)}`;
    if (a.thinkingTokens) return 'Limitar razonamiento';
    if (a.maxRetries !== undefined) return `${a.maxRetries} reintento${a.maxRetries === 1 ? '' : 's'}`;
    return 'Aplicar';
  }

  /** Campo vacío o 0 → quitar el tope. */
  protected money(v: string): number | null {
    const n = Number(v);
    return v === '' || !Number.isFinite(n) || n <= 0 ? null : n;
  }

  protected patch(p: CostSettingsUpdateDto): void {
    this.saved.set(false);
    this.pending.update((x) => ({ ...x, ...p }));
    this.form.update((f) => {
      if (!f) return f;
      const next = { ...f } as CostSettingsDto & Record<string, unknown>;
      for (const [k, v] of Object.entries(p)) next[k] = v === null ? undefined : v;
      return next;
    });
  }

  protected async save(): Promise<void> {
    const update = { ...this.pending() };
    if ('thinkingTokens' in update && !update.thinkingTokens) update.thinkingTokens = null;
    await this.send(update);
  }

  protected async applyTip(t: UsageTipDto): Promise<void> {
    if (t.apply) await this.send(t.apply);
  }

  private async send(update: CostSettingsUpdateDto): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.client.setCostSettings(update);
      this.saved.set(true);
      this.changed.emit();
    } catch (e) {
      this.error.set(resourceError({ error: () => e }));
    } finally {
      this.busy.set(false);
    }
  }

  protected pct(n: number): string {
    return n.toLocaleString('es', { maximumFractionDigits: 1 });
  }

  protected num(n: number): string {
    return n.toLocaleString('es');
  }

  protected usd(n: number): string {
    return `US$ ${n.toLocaleString('es', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
}
