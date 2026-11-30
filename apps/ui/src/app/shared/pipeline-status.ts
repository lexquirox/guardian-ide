import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { PipelineStatusDto, TaskProgressDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';
import { modelKb } from './model-kb';

const STAGE: Record<TaskProgressDto['stage'], string> = {
  context: 'Guardian prepara el contexto',
  controls: 'Guardian elige los controles',
  model: 'La IA escribe',
  validated: 'Guardian revisa la respuesta',
  done: 'Cerrando',
};
const SOURCE: Record<string, string> = { tarea: 'Tarea', automatizacion: 'Automatización', directa: 'Adecuación' };
const DECIDED: Record<string, string> = { approved: 'Aprobada · falta aplicarla', applied: 'Aprobada y aplicada', rejected: 'La rechazaste', 'rolled-back': 'Aplicada y luego deshecha' };
const STEP: Record<string, string> = {
  waiting: 'en espera', running: 'la IA lo prepara', proposed: 'propuesta para decidir', approved: 'aprobado, falta aplicar',
  applied: 'aplicado, verificando', done: 'hecho', blocked: 'bloqueado', rejected: 'rechazado', skipped: 'omitido',
};

/**
 * "Ahora mismo": qué ejecuta Guardian en este momento, qué espera en la cola,
 * cómo van las automatizaciones, qué terminó y si la app está lista para
 * producción. Se usa en el chat para orientar a la persona en todo momento.
 */
@Component({
  selector: 'app-pipeline-status',
  imports: [Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (s(); as st) {
      <button type="button" class="bar" (click)="expanded.set(!expanded())" [attr.aria-expanded]="expanded()" aria-controls="ps-detail">
        @if (st.current) {
          <span class="spin" aria-hidden="true"></span>
          <span class="bar__text"><strong>{{ stage(st.current) }}</strong> · {{ st.current.title }}</span>
          <span class="time">{{ since(st.current.startedAt) }}</span>
        } @else {
          <span class="idle" aria-hidden="true"></span>
          <span class="bar__text"><strong>IA libre</strong>@if (st.proposals.pending) { · {{ st.proposals.pending }} propuesta(s) para decidir }</span>
        }
        @if (st.queue.length) { <span class="tag">{{ st.queue.length }} en cola</span> }
        @if (st.automations.length) { <span class="tag tag--auto"><app-icon name="bolt" [size]="11" /> {{ st.automations.length }}</span> }
        @if (st.build; as b) {
          <span class="tag tag--build" [title]="'Construyendo la app: ' + b.action"><app-icon name="layers" [size]="11" /> {{ b.percent }}% · {{ b.action }}</span>
        }
        @if (st.production; as p) {
          <span class="tag" [class.tag--ok]="p.ready" [class.tag--warn]="!p.ready" [title]="p.ready ? 'Lista para producción' : 'Faltan controles de producción'">
            <app-icon name="rocket" [size]="11" /> {{ p.ready ? 'Lista' : p.passed + '/' + p.total }}
          </span>
        }
        <app-icon class="chev" [class.chev--open]="expanded()" name="chevron" [size]="14" />
      </button>

      @if (expanded()) {
        <div class="detail" id="ps-detail">
          @if (st.build; as b) {
            <section>
              <h4>Construcción de la app <span class="muted">· {{ b.percent }}%</span></h4>
              @for (ph of b.phases; track ph.id) {
                <div class="row">
                  <span class="mark" [class.mark--ok]="ph.status === 'hecho'" [class.mark--now]="ph.status === 'en-curso'">{{ ph.status === 'hecho' ? '✓' : ph.status === 'en-curso' ? '→' : '·' }}</span>
                  <div class="row__text">
                    <span class="ellipsis">{{ ph.status === 'en-curso' ? ph.action : ph.title }} <span class="muted">{{ ph.done }}/{{ ph.total }}</span></span>
                    @if (ph.status === 'en-curso') { <span class="muted">{{ ph.standards }}</span> }
                  </div>
                </div>
              }
              @if (b.next; as n) { <span class="muted">Siguiente: <strong>{{ n.title }}</strong></span> }
              <a class="go" routerLink="/arquitectura">Ver el plan de construcción</a>
            </section>
          }

          <section>
            <h4>Ahora</h4>
            @if (st.current; as c) {
              <div class="row row--run">
                <span class="spin" aria-hidden="true"></span>
                <div class="row__text">
                  <strong>{{ c.title }}</strong>
                  <span class="muted">{{ source(c.source) }} · {{ stage(c) }} · {{ since(c.startedAt) }}</span>
                </div>
                @if (c.jobId) { <a class="go" [routerLink]="['/nueva']" [queryParams]="{ trabajo: c.jobId }">Ver</a> }
              </div>
            } @else { <p class="muted">La IA no está trabajando en nada.</p> }
          </section>

          @if (st.queue.length) {
            <section>
              <h4>En cola <span class="muted">· se ejecutan de a una, en este orden</span></h4>
              <ol class="queue">
                @for (q of st.queue; track q.id; let i = $index) {
                  <li><span class="num">{{ i + 1 }}</span><span class="row__text"><span class="ellipsis">{{ q.title }}</span><span class="muted">{{ source(q.source) }}</span></span></li>
                }
              </ol>
            </section>
          }

          @if (st.automations.length) {
            <section>
              <h4>Automatizaciones</h4>
              @for (a of st.automations; track a.id) {
                <div class="auto">
                  <div class="auto__top">
                    <span class="ellipsis"><strong>{{ a.title }}</strong></span>
                    <span class="muted">{{ a.done }}/{{ a.total }}{{ a.status === 'paused' ? ' · en pausa' : '' }}</span>
                  </div>
                  <span class="meter"><span [style.width.%]="a.total ? (a.done / a.total) * 100 : 0"></span></span>
                  @if (a.step) {
                    <span class="muted">Paso actual: {{ a.step.title }} — {{ step(a.step.status) }}</span>
                    @if (a.step.note && a.status !== 'paused') { <span class="muted">{{ a.step.note }}</span> }
                  }
                  @if (a.status === 'paused' && a.reason) { <span class="warn">{{ a.reason }}</span> }
                </div>
              }
              <a class="go" routerLink="/automatizacion">Gestionar automatizaciones</a>
            </section>
          }

          @if (st.recent.length) {
            <section>
              <h4>Hecho hace poco</h4>
              @for (r of st.recent.slice(0, 4); track $index) {
                <div class="row">
                  <span class="mark" [class.mark--ok]="(r.result === 'pending_approval' && r.decided !== 'rejected' && r.decided !== 'rolled-back') || r.result === 'ok'" [class.mark--bad]="r.result === 'rejected_by_guardian' || r.result === 'error'">
                    {{ r.result === 'pending_approval' || r.result === 'ok' ? '✓' : '✕' }}
                  </span>
                  <div class="row__text">
                    <span class="ellipsis">{{ r.title }}</span>
                    <span class="muted">{{ result(r.result, r.decided) }}</span>
                  </div>
                  @if (r.result === 'pending_approval' && !r.decided && r.taskId) { <a class="go" [routerLink]="['/propuestas', r.taskId]">Revisar</a> }
                </div>
              }
            </section>
          }

          @if (st.proposals.pending || st.proposals.approvedNotApplied) {
            <section class="inline">
              <app-icon name="inbox" [size]="14" />
              <span>{{ st.proposals.pending }} para decidir · {{ st.proposals.approvedNotApplied }} aprobada(s) sin aplicar</span>
              <a class="go" routerLink="/propuestas">Ir</a>
            </section>
          }

          @if (st.production; as p) {
            <section>
              <h4>¿Lista para producción?</h4>
              <div class="prod" [class.prod--ok]="p.ready">
                <app-icon [name]="p.ready ? 'check' : 'alert'" [size]="14" />
                <span>{{ p.ready ? 'Sí: pasa todos los controles de producción.' : 'Todavía no: ' + p.passed + ' de ' + p.total + ' controles pasan.' }}</span>
              </div>
              @for (f of p.failing.slice(0, 4); track f.id) {
                <div class="fail"><strong>{{ f.title }}</strong>@if (f.fix) { <span class="muted">{{ f.fix }}</span> }</div>
              }
              <a class="go" routerLink="/produccion">Ver el pase a producción</a>
            </section>
          }
        </div>
      }
    }
  `,
  styles: `
    :host { display: block; border-bottom: 1px solid var(--color-border); }
    .bar { width: 100%; display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border: 0; background: var(--color-surface-alt); color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; text-align: left; }
    .bar:focus-visible { outline: 2px solid var(--color-primary); outline-offset: -2px; }
    .bar__text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .time { color: var(--color-text-muted); font-variant-numeric: tabular-nums; }
    .tag { display: inline-flex; align-items: center; gap: var(--space-1); padding: 1px var(--space-2); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text-muted); white-space: nowrap; }
    .tag--auto { color: var(--color-accent); background: var(--color-accent-soft); }
    .tag--ok { color: var(--color-success); background: var(--color-success-soft); }
    .tag--warn { color: var(--color-warning); background: var(--color-warning-soft); }
    .tag--build { color: var(--color-primary); background: var(--color-primary-soft); max-width: 45%; overflow: hidden; text-overflow: ellipsis; }
    .chev { color: var(--color-text-muted); transition: transform var(--dur-base) var(--ease-standard); }
    .chev--open { transform: rotate(90deg); }
    .spin { width: 12px; height: 12px; flex: none; border-radius: var(--radius-full); border: 2px solid var(--color-info-soft); border-top-color: var(--color-info); animation: spin calc(var(--dur-slow) * 2) var(--ease-standard) infinite; }
    .idle { width: 8px; height: 8px; flex: none; border-radius: var(--radius-full); background: var(--color-success); }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }

    .detail { display: grid; gap: var(--space-3); padding: var(--space-3) var(--space-4); max-height: 46vh; overflow: auto; background: var(--color-surface); font-size: var(--font-xs); }
    section { display: grid; gap: var(--space-2); min-width: 0; }
    h4 { margin: 0; font-size: var(--font-xs); text-transform: uppercase; letter-spacing: 0.04em; color: var(--color-text-muted); }
    h4 .muted { text-transform: none; letter-spacing: 0; }
    .muted { color: var(--color-text-muted); font-size: var(--font-xs); }
    p { margin: 0; }
    .row { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
    .row--run { padding: var(--space-2); border-radius: var(--radius-md); background: var(--color-info-soft); }
    .row__text { display: grid; flex: 1; min-width: 0; }
    .ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .row__text strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .go { color: var(--color-primary); text-decoration: none; white-space: nowrap; font-weight: 600; }
    .queue { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-1); }
    .queue li { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
    .num { width: 20px; height: 20px; flex: none; display: grid; place-items: center; border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font-weight: 700; }
    .auto { display: grid; gap: var(--space-1); padding: var(--space-2); border-radius: var(--radius-md); background: var(--color-surface-alt); min-width: 0; }
    .auto__top { display: flex; justify-content: space-between; gap: var(--space-2); min-width: 0; }
    .meter { display: block; height: 4px; border-radius: var(--radius-full); background: var(--color-surface); overflow: hidden; }
    .meter span { display: block; height: 100%; background: var(--color-accent); }
    .warn { color: var(--color-warning); }
    .mark { width: 18px; height: 18px; flex: none; display: grid; place-items: center; border-radius: var(--radius-full); font-weight: 700; background: var(--color-surface-alt); }
    .mark--ok { color: var(--color-success); background: var(--color-success-soft); }
    .mark--bad { color: var(--color-danger); background: var(--color-warning-soft); }
    .mark--now { color: var(--color-primary-contrast); background: var(--color-primary); }
    .inline { display: flex; align-items: center; gap: var(--space-2); }
    .inline span { flex: 1; }
    .prod { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2); border-radius: var(--radius-md); background: var(--color-warning-soft); color: var(--color-warning); }
    .prod--ok { background: var(--color-success-soft); color: var(--color-success); }
    .fail { display: grid; gap: 2px; padding-left: var(--space-4); border-left: 2px solid var(--color-warning-soft); }
  `,
})
export class PipelineStatus {
  private readonly client = inject(GuardianClient);
  /** Mientras esté visible consulta el estado; cuando hay algo en marcha, más seguido. */
  readonly active = input(true);
  protected readonly s = signal<PipelineStatusDto | undefined>(undefined);
  protected readonly expanded = signal(false);
  private readonly now = signal(Date.now());
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor() {
    const tick = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => {
      this.stopped = true;
      clearInterval(tick);
      clearTimeout(this.timer);
    });
    void this.poll();
  }

  protected readonly busy = computed(() => !!this.s()?.current || !!this.s()?.queue.length);

  private async poll(): Promise<void> {
    if (this.stopped) return;
    try {
      if (this.active() && this.client.connected()) this.s.set(await this.client.pipelineStatus());
    } catch {
      /* sin conexión: se reintenta */
    }
    this.timer = setTimeout(() => void this.poll(), this.busy() ? 1500 : 5000);
  }

  protected stage(c: NonNullable<PipelineStatusDto['current']>): string {
    if (!c.stage) return 'Guardian prepara la tarea';
    if (c.stage !== 'model') return STAGE[c.stage];
    const n = c.attempt && (c.of ?? 1) > 1 ? ` (intento ${c.attempt}/${c.of})` : '';
    if (c.phase === 'escribiendo') return `La IA escribe · ${modelKb(c.chars)}${n}`;
    if (c.phase === 'pensando') return `La IA piensa${n}`;
    if (c.phase === 'esperando') return `Esperando a la IA${n}`;
    return `${STAGE.model}${n}`;
  }
  protected source(s: string): string {
    return SOURCE[s] ?? s;
  }
  protected step(s: string): string {
    return STEP[s] ?? s;
  }
  protected result(r: string, decided?: string): string {
    if (r === 'pending_approval' && decided) return DECIDED[decided] ?? 'Propuesta decidida';
    return r === 'pending_approval' ? 'Propuesta lista para decidir' : r === 'rejected_by_guardian' ? 'Guardian la rechazó' : r === 'error' ? 'Se detuvo' : 'Terminó';
  }
  protected since(at: string): string {
    const s = Math.max(0, Math.round((this.now() - Date.parse(at)) / 1000));
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  }
}
