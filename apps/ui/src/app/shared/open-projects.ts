import { ProjectActions } from './project-actions';
import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { safeResource } from '../core/safe-resource';
import type { ProjectCardDto, RecentProjectDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { WorkMode, type WorkModeId } from '../core/work-mode';
import { Icon } from './icon';

type Stage = ProjectCardDto['stage'];

const LANES: { id: Stage; title: string; hint: string }[] = [
  { id: 'desarrollo', title: 'En desarrollo', hint: 'Todavía les falta para producción' },
  { id: 'lista', title: 'Listas para producción', hint: 'Pasan las comprobaciones de producción' },
  { id: 'publicada', title: 'Publicadas', hint: 'Ya se desplegaron con Guardian' },
];

const STAGE_LABEL: Record<Stage, string> = { desarrollo: 'En desarrollo', lista: 'Lista para publicar', publicada: 'Publicada' };

/**
 * "Continuar con un proyecto" en la bienvenida: tus proyectos recientes como tarjetas,
 * separados por etapa (en desarrollo, listos, publicados). Cada tarjeta muestra el camino a
 * producción y cuánto tiempo de revisión le falta (estimado), y se abre en modo Desarrollo o
 * Auditoría.
 */
@Component({
  selector: 'app-open-projects',
  imports: [Icon, ProjectActions],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (list.value()?.length) {
      <section class="projects" aria-label="Proyectos abiertos recientemente">
        <header class="head">
          <h2>Continuar con un proyecto</h2>
          <span class="muted">Se carga con su política, reglas, diseño, conversaciones y archivos abiertos. El tiempo es un estimado de lo que falta revisar antes de producción.</span>
        </header>
        <div class="lanes">
          @for (lane of lanes(); track lane.id) {
            <div class="lane" [attr.aria-label]="lane.title">
              <header class="lane__head" [class]="'lane__head lane--' + lane.id" [title]="lane.hint">
                <span>{{ lane.title }} <span class="count">{{ lane.items.length }}</span></span>
                @if (lane.items.length > 3) {
                  <span class="lane__nav">
                    <button type="button" class="nav-btn" (click)="strip.scrollBy({ left: -strip.clientWidth, behavior: 'smooth' })" [attr.aria-label]="'Anteriores en ' + lane.title"><app-icon name="back" [size]="14" /></button>
                    <button type="button" class="nav-btn" (click)="strip.scrollBy({ left: strip.clientWidth, behavior: 'smooth' })" [attr.aria-label]="'Siguientes en ' + lane.title"><app-icon name="arrow" [size]="14" /></button>
                  </span>
                } @else {
                  <span class="lane__hint">{{ lane.hint }}</span>
                }
              </header>
              <div class="lane__cards" #strip>
                @for (p of lane.items; track p.path) {
                  @let s = p.summary;
                  <article class="card" [class.card--off]="!p.available" [class.card--last]="p.path === lastPath()">
                    <header class="card__top">
                      <span class="state"><span class="dots" [class]="'dots dots--' + (s?.stage ?? 'desarrollo')" aria-hidden="true"><i></i><i></i><i></i><i></i></span>{{ p.available ? stageLabel(s?.stage) : 'No disponible' }}</span>
                      <span class="chips">
                        @if (p.path === lastPath()) { <span class="chip chip--last">Último</span> }
                        @if (s?.lastActivity) { <span class="chip" [title]="'Última actividad: ' + s!.lastActivity"><app-icon name="clock" [size]="11" /> {{ ago(s!.lastActivity!) }}</span> }
                      </span>
                    </header>

                    <button type="button" class="card__main" [disabled]="!p.available || busy()" (click)="open(p)" [title]="p.path">
                      <strong>{{ p.name }}</strong>
                      <span class="path">{{ p.available ? p.path : 'Ya no existe o no tiene .guardian/' }}</span>
                    </button>

                    @if (s && p.available) {
                      <div class="bar-row"><span>Camino a producción</span><strong>{{ s.progress.pct }}%</strong></div>
                      <div class="bar" role="progressbar" [attr.aria-valuenow]="s.progress.pct" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="'Camino a producción: ' + s.progress.pct + '%'">
                        <span [class]="'bar__fill ' + tone(s.progress.pct)" [style.width.%]="s.progress.pct"></span>
                      </div>
                      <div class="facts">
                        <span class="fact" [class.fact--ok]="!s.remainingMinutes && hasData(s)" title="Tiempo estimado de revisión y correcciones pendientes antes de producción">
                          <app-icon name="clock" [size]="13" /> {{ remaining(s) }}
                        </span>
                        @if (s.progress.total) { <span class="fact" title="Pendientes del Progreso cerrados"><app-icon name="flag" [size]="13" /> {{ s.progress.closed }}/{{ s.progress.total }}</span> }
                        @if (s.audit) { <span class="fact" [class]="'fact ' + tone(s.audit.score)" title="Auditoría del código"><app-icon name="chart" [size]="13" /> {{ s.audit.score }}</span> }
                        @if (s.pentest) { <span class="fact" [class]="'fact ' + tone(s.pentest.score)" title="Pen testing"><app-icon name="lock" [size]="13" /> {{ s.pentest.score }}</span> }
                        @if (s.production) { <span class="fact" [class]="'fact ' + (s.production.ready ? 'ok' : tone(s.production.score))" title="Pase a producción"><app-icon name="rocket" [size]="13" /> {{ s.production.ready ? 'Lista' : s.production.failing + ' fallan' }}</span> }
                      </div>
                      @if (s.published) { <p class="pub"><app-icon name="globe" [size]="12" /> {{ s.published.target }} · {{ ago(s.published.at) }}</p> }
                    }

                    <footer class="card__acts">
                      <button type="button" class="act act--main" [disabled]="!p.available || busy()" (click)="open(p, 'desarrollo')"><app-icon name="code" [size]="14" /> Desarrollar</button>
                      <button type="button" class="act" [disabled]="!p.available || busy()" (click)="open(p, 'auditoria')" title="Auditar: código, pen testing y producción"><app-icon name="shield" [size]="14" /> Auditar</button>
                    </footer>
                    <div class="card__more"><app-project-actions [path]="p.path" [name]="p.name" [available]="p.available" (changed)="list.reload()" /></div>
                  </article>
                }
              </div>
            </div>
          }
        </div>
        @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
      </section>
    }
  `,
  styles: `
    .projects { display: grid; gap: var(--space-3); }
    .head h2 { margin: 0 0 var(--space-1); font-size: var(--font-lg); }
    .muted { color: var(--color-text-muted); font-size: var(--font-sm); }
    /* Una sección por fila; dentro, las tarjetas van en una tira horizontal (sin crecer hacia abajo). */
    .lanes { display: grid; gap: var(--space-6); }
    .lane { display: grid; gap: var(--space-3); min-width: 0; }
    .lane__head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); padding-top: var(--space-2); border-top: 3px solid var(--color-border); font-size: var(--font-xs); font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: var(--color-text-muted); }
    .lane__head > span:first-child { display: inline-flex; align-items: center; gap: var(--space-2); }
    .lane__hint { font-weight: 500; letter-spacing: 0; text-transform: none; }
    .lane__nav { display: inline-flex; gap: var(--space-1); }
    .nav-btn { display: grid; place-items: center; width: 30px; height: 30px; border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); cursor: pointer; }
    .nav-btn:hover { border-color: var(--color-primary); color: var(--color-primary); }
    .nav-btn:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .lane--desarrollo { border-top-color: var(--color-warning); }
    .lane--lista { border-top-color: var(--color-primary); }
    .lane--publicada { border-top-color: var(--color-success); }
    .count { display: inline-grid; place-items: center; min-width: 22px; height: 22px; border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-xs); }
    .lane__cards {
      display: grid; grid-auto-flow: column; grid-auto-columns: calc((100% - 2 * var(--space-3)) / 3); gap: var(--space-3);
      overflow-x: auto; overscroll-behavior-x: contain; scroll-snap-type: x mandatory;
      padding: var(--space-1) var(--space-1) var(--space-4); margin: 0 calc(-1 * var(--space-1));
    }
    .lane__cards > .card { scroll-snap-align: start; }
    @media (max-width: 860px) { .lane__cards { grid-auto-columns: minmax(260px, 80%); } }
    .card { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-3) var(--space-4) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-xl); background: var(--color-surface); box-shadow: 0 8px 24px var(--color-shadow-soft); transition: transform var(--dur-base) var(--ease-standard); }
    .card:hover:not(.card--off) { transform: translateY(-2px); }
    .card__more { display: flex; justify-content: flex-end; }
    .card--last { border-color: var(--color-primary); }
    .card--off { opacity: 0.55; }
    .card__top { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); padding-bottom: var(--space-2); border-bottom: 1px solid var(--color-border); font-size: var(--font-sm); font-weight: 600; }
    .state { display: inline-flex; align-items: center; gap: var(--space-2); min-width: 0; white-space: nowrap; }
    .dots { display: grid; grid-template-columns: repeat(2, 5px); gap: 2px; flex: none; }
    .dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--color-warning); }
    .dots--lista i { background: var(--color-primary); }
    .dots--publicada i { background: var(--color-success); }
    .dots i:nth-child(2), .dots i:nth-child(3) { opacity: 0.55; }
    .chips { display: inline-flex; gap: var(--space-1); flex-wrap: wrap; justify-content: flex-end; }
    .chip { display: inline-flex; align-items: center; gap: 3px; padding: 1px var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); font-weight: 500; white-space: nowrap; }
    .chip--last { background: var(--color-primary); color: var(--color-primary-contrast); }
    .card__main { display: grid; gap: 2px; padding: 0; border: 0; background: none; color: var(--color-text); font: inherit; text-align: left; cursor: pointer; }
    .card__main strong { font-size: var(--font-base); line-height: 1.3; }
    .card__main[disabled] { cursor: not-allowed; }
    .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-text-muted); font-size: var(--font-xs); }
    .bar-row { display: flex; justify-content: space-between; font-size: var(--font-xs); }
    .bar { height: 8px; border-radius: var(--radius-full); background: var(--color-surface-alt); overflow: hidden; }
    .bar__fill { display: block; height: 100%; border-radius: inherit; background: var(--color-success); transition: width var(--dur-base) var(--ease-standard); }
    .bar__fill.bad { background: var(--color-danger); }
    .bar__fill.warn { background: var(--color-warning); }
    .facts { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-3); color: var(--color-text-muted); font-size: var(--font-xs); }
    .fact { display: inline-flex; align-items: center; gap: 4px; }
    .fact.ok, .fact--ok { color: var(--color-success); }
    .fact.warn { color: var(--color-warning); }
    .fact.bad { color: var(--color-danger); }
    .pub { display: flex; align-items: center; gap: 4px; margin: 0; color: var(--color-success); font-size: var(--font-xs); }
    .card__acts { margin-top: auto; display: grid; grid-template-columns: 1fr auto; gap: var(--space-2); padding-top: var(--space-2); border-top: 1px solid var(--color-border); }
    .act { display: inline-flex; align-items: center; justify-content: center; gap: var(--space-1); min-height: 34px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text); font: inherit; font-size: var(--font-xs); font-weight: 600; cursor: pointer; }
    .act--main { background: var(--color-primary-soft); color: var(--color-primary-strong); }
    .act[disabled] { opacity: 0.5; cursor: not-allowed; }
    .act:focus-visible, .card__main:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .err { margin: 0; color: var(--color-danger); font-size: var(--font-sm); }
    @media (prefers-reduced-motion: reduce) { .card, .bar__fill { transition: none; } }
  `,
})
export class OpenProjects {
  private readonly client = inject(GuardianClient);
  private readonly workMode = inject(WorkMode);
  readonly opened = output<{ initialized?: boolean; mode: WorkModeId }>();
  protected readonly list = safeResource({ loader: () => this.client.recentProjects() });
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly lastPath = computed(() => this.list.value()?.find((p) => p.available)?.path);

  /** Columnas por etapa; solo se muestran las que tienen proyectos. */
  protected readonly lanes = computed(() => {
    const items = (this.list.value() ?? []).slice(0, 24);
    return LANES.map((l) => ({ ...l, items: items.filter((p) => (p.summary?.stage ?? 'desarrollo') === l.id) })).filter((l) => l.items.length);
  });

  protected stageLabel(s?: Stage): string {
    return STAGE_LABEL[s ?? 'desarrollo'];
  }

  protected tone(n: number): 'ok' | 'warn' | 'bad' {
    return n >= 80 ? 'ok' : n >= 40 ? 'warn' : 'bad';
  }

  protected hasData(s: ProjectCardDto): boolean {
    return !!(s.progress.total || s.audit || s.production || s.pentest);
  }

  /** «≈ 3 h 30 min por revisar», «Nada pendiente» o «Sin revisar todavía». */
  protected remaining(s: ProjectCardDto): string {
    if (!this.hasData(s)) return 'Sin revisar todavía';
    const m = s.remainingMinutes;
    if (!m) return 'Nada pendiente';
    const h = Math.floor(m / 60);
    const min = m % 60;
    const t = h ? `${h} h${min ? ` ${min} min` : ''}` : `${min} min`;
    return `≈ ${t} por revisar · ${s.remainingItems} pendiente${s.remainingItems === 1 ? '' : 's'}`;
  }

  protected ago(iso: string): string {
    const d = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(d)) return '';
    const min = Math.round(d / 60_000);
    if (min < 1) return 'ahora';
    if (min < 60) return `hace ${min} min`;
    const h = Math.round(min / 60);
    if (h < 24) return `hace ${h} h`;
    const days = Math.round(h / 24);
    if (days < 31) return `hace ${days} día${days === 1 ? '' : 's'}`;
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  /** Abre el proyecto en el modo indicado (o en el que usaste la última vez con él). */
  protected async open(p: RecentProjectDto, mode?: WorkModeId): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      if (mode) this.workMode.prepare(mode);
      const s = await this.client.openRecentProject(p.path);
      if (s.ready) {
        const m = mode ?? this.workMode.mode();
        if (mode) this.workMode.set(mode);
        this.opened.emit({ initialized: s.initialized, mode: m });
      } else {
        this.workMode.clearPending();
        this.error.set(s.error ?? 'No se pudo abrir el proyecto.');
      }
    } catch (e) {
      this.workMode.clearPending();
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
