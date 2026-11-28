import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import type { ProgressItemDto, ProgressReportDto, ProgressStatusDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { ReadinessCard } from '../shared/readiness-card';
import { BuildProgress } from '../shared/build-progress';

type Filter = 'open' | 'done' | 'all';
type Source = ProgressItemDto['source'] | 'all';

const STATUS: Record<ProgressStatusDto, { label: string; icon: string }> = {
  pending: { label: 'Falta', icon: 'clock' },
  'in-progress': { label: 'En curso', icon: 'spark' },
  blocked: { label: 'Bloqueado', icon: 'alert' },
  done: { label: 'Hecho', icon: 'check' },
  'accepted-risk': { label: 'Riesgo aceptado', icon: 'shield' },
  discarded: { label: 'Descartado', icon: 'x' },
};
const SOURCE: Record<ProgressItemDto['source'], string> = { task: 'Tarea', control: 'Control', endpoint: 'Prueba de endpoint', production: 'Pase a producción', manual: 'Pendiente propio' };
const OPEN: ProgressStatusDto[] = ['pending', 'in-progress', 'blocked'];

/**
 * Progreso del proyecto: lo hecho y lo que falta, guardado por Guardian en
 * .guardian/progress (va al repositorio). "Continuar" abre la siguiente tarea con el
 * pendiente vinculado, así nunca se pierde la pista del desarrollo.
 * Diseño según .guardian/design/dashboard/dashboard.md (tarjetas, listas con icono circular).
 */
@Component({
  selector: 'app-progreso',
  imports: [BuildProgress, DatePipe, Icon, NgTemplateOutlet, ReadinessCard, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <div>
        <h1>Progreso del proyecto</h1>
        <p class="muted">{{ client.project().name ?? 'Proyecto' }} · Guardian guarda lo hecho y lo que falta en <code>.guardian/progress</code> (va a tu repositorio).</p>
      </div>
      <span class="head__actions">
        <a class="pill pill--ghost" routerLink="/adecuacion"><app-icon name="chart" [size]="16" /> Diagnóstico</a>
        <button type="button" class="pill" (click)="load()" [disabled]="loading()"><app-icon name="refresh" [size]="16" /> {{ loading() ? 'Revisando…' : 'Actualizar' }}</button>
      </span>
    </header>

    @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }

    <!-- Cuánto de la app está construido (verificado en el código): va primero. -->
    <app-build-progress />

    <!-- ¿Está lista? Lo mismo que dice Automatización: hecho, en proceso, te espera, falta. -->
    <app-readiness-card />

    @if (data(); as d) {
      <section class="summary">
        <article class="card-xl total">
          <span class="ring" [style.--p]="d.summary.percent" aria-hidden="true"><strong>{{ d.summary.percent }}%</strong></span>
          <div>
            <h2>{{ d.summary.percent === 100 ? 'Controles al día' : 'Controles de calidad' }}</h2>
            <p class="muted">Controles de seguridad y calidad que Guardian verificó sobre el código que existe (tareas aplicadas, diagnósticos y pruebas). No mide cuánto de la app está construido: eso se ve en «Construyendo tu app».</p>
            @if (d.lastAssessmentAt) { <p class="muted small">Último diagnóstico: {{ d.lastAssessmentAt | date: 'd MMM, HH:mm' }}</p> }
          </div>
        </article>
        <div class="stats">
          <button type="button" class="stat stat--done" (click)="filter.set('done')"><strong>{{ d.summary.done }}</strong><span>Hecho</span></button>
          <button type="button" class="stat stat--pending" (click)="filter.set('open')"><strong>{{ d.summary.pending }}</strong><span>Falta</span></button>
          <button type="button" class="stat stat--run" (click)="filter.set('open')"><strong>{{ d.summary.inProgress }}</strong><span>En curso</span></button>
          <button type="button" class="stat stat--blocked" (click)="filter.set('open')"><strong>{{ d.summary.blocked }}</strong><span>Bloqueado</span></button>
        </div>
      </section>

      <div class="cols">
        <div class="main">
          <section class="card next">
            <header class="card__head">
              <h2>Siguientes pasos</h2>
              @if (automatable().length) {
                <button type="button" class="mini mini--primary" [disabled]="busy()" (click)="automate()" title="Guardian los ejecuta uno a uno: revisa sin IA y solo pide a la IA el siguiente cuando el anterior está completado">
                  <app-icon name="bolt" [size]="12" /> Automatizar {{ automatable().length }} paso(s)
                </button>
              } @else { <span class="muted small">en este orden</span> }
            </header>
            @for (i of d.next; track i.id; let n = $index) {
              <article class="step">
                <span class="step__n">{{ n + 1 }}</span>
                <div class="step__body">
                  <strong>{{ i.title }}</strong>
                  <span class="muted small">{{ sourceLabel(i) }} · {{ statusLabel(i.status) }}{{ i.detail ? ' · ' + i.detail : '' }}</span>
                </div>
                <ng-container [ngTemplateOutlet]="actions" [ngTemplateOutletContext]="{ $implicit: i, primary: true }" />
              </article>
            } @empty { <p class="muted pad">Nada pendiente. Haz un diagnóstico para revisar el proyecto.</p> }
          </section>

          <section class="card">
            <header class="card__head">
              <div class="tabs" role="tablist">
                <button type="button" role="tab" [class.is-on]="filter() === 'open'" [attr.aria-selected]="filter() === 'open'" (click)="filter.set('open')">Falta ({{ openCount() }})</button>
                <button type="button" role="tab" [class.is-on]="filter() === 'done'" [attr.aria-selected]="filter() === 'done'" (click)="filter.set('done')">Hecho ({{ d.summary.done }})</button>
                <button type="button" role="tab" [class.is-on]="filter() === 'all'" [attr.aria-selected]="filter() === 'all'" (click)="filter.set('all')">Todo ({{ d.items.length }})</button>
              </div>
              <label class="select">
                <span class="sr-only">Origen</span>
                <select [value]="source()" (change)="source.set($any($event.target).value)">
                  <option value="all">Todos los orígenes</option>
                  <option value="task">Tareas</option>
                  <option value="control">Controles</option>
                  <option value="endpoint">Pruebas de endpoints</option>
                  <option value="production">Pase a producción</option>
                  <option value="manual">Pendientes propios</option>
                </select>
              </label>
            </header>

            <form class="add" (submit)="$event.preventDefault(); add(title, detail)">
              <app-icon name="plus" [size]="16" />
              <input #title type="text" maxlength="200" placeholder="Añadir un pendiente propio (p. ej. Integrar pagos con Azul)…" aria-label="Título del pendiente" />
              <input #detail type="text" maxlength="2000" placeholder="Detalle (opcional)" aria-label="Detalle del pendiente" />
              <button type="submit" class="mini mini--primary" [disabled]="busy()">Añadir</button>
            </form>

            <ul class="list" role="list">
              @for (i of visible(); track i.id) {
                <li class="row" [class]="'row row--' + i.status">
                  <span class="dot-ic" [attr.aria-label]="statusLabel(i.status)" [title]="statusLabel(i.status)"><app-icon [name]="statusIcon(i.status)" [size]="14" /></span>
                  <div class="row__body">
                    <strong>{{ i.title }}</strong>
                    <span class="muted small">{{ sourceLabel(i) }}{{ i.detail ? ' · ' + i.detail : '' }}</span>
                    @if (i.files?.length) { <span class="files">@for (f of i.files!.slice(0, 3); track f) { <code>{{ f }}</code> }@if (i.files!.length > 3) { <span class="muted small">+{{ i.files!.length - 3 }}</span> }</span> }
                    @if (i.evidence.length) { <span class="evidence small"><app-icon name="check" [size]="11" /> {{ i.evidence[i.evidence.length - 1].note }} · {{ i.evidence[i.evidence.length - 1].at | date: 'd MMM, HH:mm' }}</span> }
                    @if (editing() === i.id) {
                      <form class="decide" (submit)="$event.preventDefault(); decide(i, decision(), note.value)">
                        <input #note type="text" maxlength="500" [placeholder]="decision() === 'note' ? 'Nota…' : 'Motivo (mínimo 10 caracteres)…'" aria-label="Motivo o nota" />
                        <button type="submit" class="mini mini--primary" [disabled]="busy()">Guardar</button>
                        <button type="button" class="mini" (click)="editing.set(undefined)">Cancelar</button>
                      </form>
                    }
                  </div>
                  <ng-container [ngTemplateOutlet]="actions" [ngTemplateOutletContext]="{ $implicit: i, primary: false }" />
                </li>
              } @empty { <li class="muted pad">No hay elementos en esta vista.</li> }
            </ul>
          </section>
        </div>

        <aside class="card log">
          <header class="card__head"><h2>Bitácora</h2></header>
          <ol class="timeline">
            @for (l of recentLog(); track $index) {
              <li [class]="'tl tl--' + l.kind"><span class="tl__dot"></span><span>{{ l.text }}</span><time class="muted small">{{ l.at | date: 'd MMM, HH:mm' }}</time></li>
            } @empty { <li class="muted">Sin movimientos todavía.</li> }
          </ol>
        </aside>
      </div>
    } @else if (loading()) {
      <p class="muted">Revisando el proyecto…</p>
    }

    <ng-template #actions let-i let-primary="primary">
      <span class="actions">
        @if (i.status === 'in-progress' && i.taskId && i.source !== 'manual') {
          <a class="mini" [routerLink]="['/propuestas', i.taskId]">Ver propuesta</a>
        } @else if (isOpen(i) && i.task) {
          <button type="button" class="mini" [class.mini--primary]="primary" (click)="continue(i)"><app-icon name="play" [size]="11" /> Continuar</button>
        }
        @if (!primary && isOpen(i)) {
          @if (i.source === 'manual') {
            <button type="button" class="mini" (click)="setStatus(i, 'done')" title="Marcar como hecho"><app-icon name="check" [size]="11" /></button>
          } @else {
            <button type="button" class="mini" (click)="ask(i, 'accepted-risk')" title="Aceptar el riesgo (con motivo)">Aceptar riesgo</button>
          }
          <button type="button" class="mini" (click)="ask(i, 'discarded')" title="Descartar (con motivo)"><app-icon name="x" [size]="11" /></button>
        }
        @if (!primary && (i.status === 'accepted-risk' || i.status === 'discarded' || (i.source === 'manual' && i.status === 'done'))) {
          <button type="button" class="mini" (click)="setStatus(i, 'pending')" title="Volver a pendiente">Reabrir</button>
        }
        @if (!primary) { <button type="button" class="mini" (click)="ask(i, 'note')" title="Añadir nota"><app-icon name="chat" [size]="11" /></button> }
      </span>
    </ng-template>
  `,
  styles: `
    :host { display: grid; gap: var(--space-6); max-width: 1180px; margin: 0 auto; }
    .head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: var(--space-4); }
    h1 { margin: 0; font-size: var(--font-xl); }
    h2 { margin: 0; font-size: var(--font-base); }
    .muted { color: var(--color-text-muted); }
    .small { font-size: var(--font-xs); }
    .pad { padding: var(--space-3) var(--space-4); margin: 0; }
    code { font: var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; }
    .head__actions { display: inline-flex; gap: var(--space-2); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 44px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-full); background: var(--color-primary); color: var(--color-primary-contrast); font: inherit; font-size: var(--font-sm); text-decoration: none; cursor: pointer; }
    .pill--ghost { background: var(--color-surface); color: var(--color-text); border: 1px solid var(--color-border); }
    .pill:disabled { opacity: 0.6; }

    .summary { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--space-4); }
    .card-xl, .card { border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); }
    .total { display: flex; align-items: center; gap: var(--space-6); padding: var(--space-6); }
    .total p { margin: var(--space-1) 0 0; }
    .ring {
      --p: 0;
      display: grid; place-items: center; flex: none; width: 112px; height: 112px; border-radius: var(--radius-full);
      background: conic-gradient(var(--color-success) calc(var(--p) * 1%), var(--color-surface-alt) 0);
    }
    .ring strong { display: grid; place-items: center; width: 88px; height: 88px; border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-xl); }
    .stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-3); }
    .stat { display: grid; align-content: center; gap: var(--space-1); padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); color: var(--color-text); font: inherit; text-align: left; cursor: pointer; }
    .stat strong { font-size: var(--font-xl); }
    .stat span { color: var(--color-text-muted); font-size: var(--font-sm); }
    .stat--done strong { color: var(--color-success); }
    .stat--pending strong { color: var(--color-warning); }
    .stat--run strong { color: var(--color-info); }
    .stat--blocked strong { color: var(--color-danger); }

    .cols { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: var(--space-4); align-items: start; }
    .main { display: grid; gap: var(--space-4); min-width: 0; }
    .card__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-3); padding: var(--space-4) var(--space-4) var(--space-3); }

    .step { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-4); border-top: 1px solid var(--color-border); }
    .step__n { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); font-size: var(--font-sm); font-weight: 600; }
    .step__body, .row__body { display: grid; gap: var(--space-1); flex: 1; min-width: 0; }
    .step__body strong, .row__body strong { font-size: var(--font-sm); }

    .tabs { display: inline-flex; gap: var(--space-1); padding: var(--space-1); border-radius: var(--radius-full); background: var(--color-surface-alt); }
    .tabs button { min-height: 36px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-text-muted); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .tabs button.is-on { background: var(--color-surface); color: var(--color-text); box-shadow: 0 1px 4px var(--color-shadow-soft); }
    .select select { min-height: 36px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }

    .add { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); margin: 0 var(--space-4) var(--space-3); padding: var(--space-2) var(--space-2) var(--space-2) var(--space-3); border: 1px dashed var(--color-border); border-radius: var(--radius-md); color: var(--color-text-muted); }
    .add input { flex: 1 1 200px; min-width: 0; min-height: 36px; border: 0; background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-sm); outline: none; }

    .list { margin: 0; padding: 0; list-style: none; }
    .row { display: flex; align-items: flex-start; gap: var(--space-3); padding: var(--space-3) var(--space-4); border-top: 1px solid var(--color-border); }
    .dot-ic { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); }
    .row--done .dot-ic { background: var(--color-success-soft); color: var(--color-success); }
    .row--pending .dot-ic { background: var(--color-warning-soft); color: var(--color-warning); }
    .row--in-progress .dot-ic { background: var(--color-info-soft); color: var(--color-info); }
    .row--blocked .dot-ic { background: var(--color-warning-soft); color: var(--color-danger); }
    .row--accepted-risk .dot-ic { background: var(--color-primary-soft); color: var(--color-primary); }
    .row--discarded { opacity: 0.6; }
    .files { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .files code { padding: 0 var(--space-1); border-radius: var(--radius-sm); background: var(--color-surface-alt); }
    .evidence { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-success); }
    .decide { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-1); }
    .decide input { flex: 1 1 200px; min-height: 32px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface-alt); color: var(--color-text); font: inherit; font-size: var(--font-sm); }

    .actions { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-1); flex: none; }
    .mini { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 32px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); text-decoration: none; white-space: nowrap; cursor: pointer; }
    .mini:hover { background: var(--color-surface-alt); }
    .mini--primary { border-color: var(--color-primary); background: var(--color-primary); color: var(--color-primary-contrast); }
    .mini--primary:hover { background: var(--color-primary-strong); }
    .mini:disabled { opacity: 0.6; }

    .log { position: sticky; top: var(--space-4); max-height: calc(100dvh - 2 * var(--space-8)); overflow: auto; }
    .timeline { margin: 0; padding: 0 var(--space-4) var(--space-4); list-style: none; }
    .tl { position: relative; display: grid; gap: var(--space-1); padding: var(--space-2) 0 var(--space-2) var(--space-6); font-size: var(--font-sm); }
    .tl__dot { position: absolute; left: var(--space-1); top: 14px; width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--color-text-muted); }
    .tl--done .tl__dot { background: var(--color-success); }
    .tl--new .tl__dot { background: var(--color-warning); }
    .tl--reopened .tl__dot { background: var(--color-danger); }
    .tl--status .tl__dot, .tl--note .tl__dot { background: var(--color-primary); }

    @media (max-width: 1023px) {
      .summary, .cols { grid-template-columns: 1fr; }
      .log { position: static; max-height: none; }
    }
    @media (max-width: 599px) {
      .total { flex-direction: column; align-items: flex-start; gap: var(--space-4); padding: var(--space-4); }
      .step, .row { flex-wrap: wrap; }
      .actions { justify-content: flex-start; width: 100%; padding-left: calc(28px + var(--space-3)); }
    }
  `,
})
export class Progreso {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);

  protected readonly data = signal<ProgressReportDto | undefined>(undefined);
  protected readonly loading = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly filter = signal<Filter>('open');
  protected readonly source = signal<Source>('all');
  protected readonly editing = signal<string | undefined>(undefined);
  protected readonly decision = signal<ProgressStatusDto | 'note'>('note');

  protected readonly openCount = computed(() => (this.data()?.items ?? []).filter((i) => OPEN.includes(i.status)).length);
  protected readonly visible = computed(() => {
    const f = this.filter();
    const s = this.source();
    const order: Record<ProgressStatusDto, number> = { blocked: 0, 'in-progress': 1, pending: 2, 'accepted-risk': 3, done: 4, discarded: 5 };
    return (this.data()?.items ?? [])
      .filter((i) => (f === 'all' ? true : f === 'open' ? OPEN.includes(i.status) : i.status === 'done' || i.status === 'accepted-risk'))
      .filter((i) => s === 'all' || i.source === s)
      .sort((a, b) => order[a.status] - order[b.status] || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 300);
  });
  /** Pasos que se pueden encadenar (tienen encargo y no esperan ya una aprobación). */
  protected readonly automatable = computed(() => (this.data()?.next ?? []).filter((i) => i.task && i.status !== 'in-progress').slice(0, 6));
  protected readonly recentLog = computed(() => [...(this.data()?.log ?? [])].reverse().slice(0, 40));

  constructor() {
    effect(() => {
      this.client.projectVersion();
      untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set('');
    try {
      this.data.set(await this.client.progress());
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected statusLabel(s: ProgressStatusDto): string {
    return STATUS[s].label;
  }
  protected statusIcon(s: ProgressStatusDto): string {
    return STATUS[s].icon;
  }
  protected sourceLabel(i: ProgressItemDto): string {
    return SOURCE[i.source];
  }
  protected isOpen(i: ProgressItemDto): boolean {
    return OPEN.includes(i.status);
  }

  /** Abre Nueva tarea con el encargo y la marca que vincula la tarea a este pendiente. */
  protected continue(i: ProgressItemDto): void {
    if (!i.task) return;
    const task = i.source === 'task' ? i.task : `${i.task.trim()}\n\n[progreso:${i.id}]`;
    void this.router.navigate(['/nueva'], { queryParams: { tarea: task } });
  }

  protected async automate(): Promise<void> {
    const items = this.automatable();
    if (!items.length) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.client.automationCreate({ fromProgress: items.map((i) => i.id), title: `Siguientes pasos: ${items[0]!.title}${items.length > 1 ? ` y ${items.length - 1} más` : ''}`.slice(0, 140) });
      void this.router.navigate(['/automatizacion']);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected ask(i: ProgressItemDto, what: ProgressStatusDto | 'note'): void {
    this.decision.set(what);
    this.editing.set(i.id);
  }

  protected async decide(i: ProgressItemDto, what: ProgressStatusDto | 'note', note: string): Promise<void> {
    await this.save(() => this.client.progressUpdate({ id: i.id, status: what === 'note' ? undefined : what, note: note.trim() || undefined }));
    if (!this.error()) this.editing.set(undefined);
  }

  protected setStatus(i: ProgressItemDto, status: ProgressStatusDto): Promise<void> {
    return this.save(() => this.client.progressUpdate({ id: i.id, status }));
  }

  protected async add(title: HTMLInputElement, detail: HTMLInputElement): Promise<void> {
    if (title.value.trim().length < 3) {
      this.error.set('El pendiente necesita un título de al menos 3 caracteres.');
      return;
    }
    await this.save(() => this.client.progressAdd({ title: title.value.trim(), detail: detail.value.trim() || undefined }));
    if (!this.error()) {
      title.value = '';
      detail.value = '';
    }
  }

  private async save(fn: () => Promise<ProgressReportDto>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      this.data.set(await fn());
    } catch (e) {
      this.error.set(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
    } finally {
      this.busy.set(false);
    }
  }
}
