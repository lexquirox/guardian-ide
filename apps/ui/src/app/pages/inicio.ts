import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { safeResource } from '../core/safe-resource';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { GuardianClient } from '../core/guardian-client';
import { TEMPLATES } from '../core/templates.generated';
import { BuildProgress } from '../shared/build-progress';
import { Icon } from '../shared/icon';
import { ActivityFeed } from '../shared/activity-feed';
import { RecentProjects } from '../shared/recent-projects';

interface Bar {
  label: string;
  value: number;
  pct: number;
  tone: 'surface' | 'success' | 'info' | 'warning';
}

/**
 * Inicio en formato dashboard.
 * Referencias: .guardian/design/dashboard/dashboard-tarjetas.jpg y dashboard.md
 */
import { PhoneCard } from '../shared/phone-card';
import { ReadinessCard } from '../shared/readiness-card';
@Component({
  selector: 'app-inicio',
  imports: [FormsModule, RouterLink, Icon, ActivityFeed, BuildProgress, RecentProjects, PhoneCard, ReadinessCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (loadErrors(); as errs) {
      <p class="load-error" role="alert">
        <app-icon name="alert" [size]="16" /> No se pudo cargar {{ errs }}.
        <button type="button" class="load-error__retry" (click)="reloadAll()"><app-icon name="refresh" [size]="14" /> Reintentar</button>
      </p>
    }
    <div class="dash">
      <div class="dash-main">
        <nav class="crumbs" aria-label="Ruta">
          <span>Inicio</span><app-icon name="chevron" [size]="14" />
          <span>{{ client.project().name ?? 'Proyecto' }}</span><app-icon name="chevron" [size]="14" />
          <span class="muted">Resumen</span>
        </nav>

        <!-- App nueva en construcción: fase actual y siguiente paso (oculta cuando la base está lista) -->
        <app-build-progress />

        <!-- ¿Está lista la app? (resumen; el detalle está en Progreso) -->
        @if (client.project().ready) { <app-readiness-card [compact]="true" /> }

        <!-- Control desde el teléfono: estado y vínculo con QR -->
        @defer (on idle) { <app-phone-card /> }

        <div class="row row--top">
          <!-- Banner -->
          <section class="dash-card banner">
            <div class="banner__body">
              <span class="brand"><app-icon name="shield" [size]="20" /> Guardian</span>
              <h1 class="banner__title">Tu proyecto, <span class="hl">bajo control</span></h1>
              <p class="muted">Seguridad, negocio y diseño validados antes de tocar tu código.</p>
              <span class="banner__actions">
                <a class="pill pill--navy" routerLink="/nueva">Nueva tarea</a>
                <a class="pill pill--ghost" routerLink="/adecuacion">Diagnóstico</a>
              </span>
            </div>
            <div class="stack-art" aria-hidden="true">
              <span class="art-card art-card--green"><b>SEC</b> {{ policy.value()?.securityControls?.length ?? '' }}</span>
              <span class="art-card art-card--blue"><b>BR</b> {{ policy.value()?.rules?.length ?? '' }}</span>
              <span class="art-card art-card--navy"><b>DES</b> {{ policy.value()?.design?.references ?? '' }}</span>
            </div>
          </section>

          <!-- Balance -->
          <section class="balance">
            <header class="head">
              <h2>Verificaciones</h2>
              <a class="more" routerLink="/historial">Detalle <app-icon name="chevron" [size]="14" /></a>
            </header>
            <div class="dash-card balance__box">
              <span class="balance__label">Tasa de aprobación</span>
              <strong class="balance__value">{{ rate().int }}<span class="dec">.{{ rate().dec }}%</span></strong>
              <div class="mini-bars" aria-hidden="true">
                @for (b of miniBars(); track $index) {
                  <span class="mini-bar" [class]="'tone-' + b.tone" [style.height.%]="b.pct"></span>
                }
                <span class="trend"><app-icon name="up" [size]="12" /> {{ totals()?.tasks ?? 0 }} tareas</span>
              </div>
            </div>
          </section>
        </div>

        <div class="row row--mid">
          <!-- Tarea rápida -->
          <section class="block">
            <h2>Tarea rápida</h2>
            <form class="dash-card quick" (submit)="$event.preventDefault(); quick()">
              <span class="quick__label"><app-icon name="spark" [size]="16" /> Pide un cambio a la IA</span>
              <div class="quick__row">
                <input [(ngModel)]="quickText" name="quick" placeholder="Ej.: agrega paginación a pedidos" aria-label="Tarea rápida" />
                <button class="pill pill--blue" type="submit"><app-icon name="up" [size]="16" /> Enviar</button>
              </div>
              <span class="quick__label">Plantillas de negocio</span>
              <div class="avatars">
                @for (t of templates.slice(0, 5); track t.id) {
                  <a class="avatar" [class]="'avatar--' + ($index % 5)" [routerLink]="['/nueva']" [queryParams]="{ plantilla: t.id }" [title]="t.title">
                    <app-icon [name]="t.icon" [size]="18" />
                  </a>
                }
                <a class="avatar avatar--add" routerLink="/nueva" title="Ver todas"><app-icon name="plus" [size]="18" /></a>
              </div>
            </form>
          </section>

          <!-- Overview -->
          <section class="block">
            <header class="head">
              <h2>Resultados</h2>
              <app-icon name="chart" [size]="18" />
            </header>
            <div class="dash-card overview">
              @for (b of bars(); track b.label) {
                <div class="col">
                  @if (b.value === maxBar()) {
                    <span class="bubble-tip">{{ b.value }} · {{ b.pct }}%</span>
                  }
                  <span class="bar" [class]="'tone-' + b.tone" [style.height.%]="b.pct < 18 ? 18 : b.pct">
                    <span class="bar__pct">{{ b.pct }}%</span>
                  </span>
                  <span class="col__label" [class.is-max]="b.value === maxBar()">{{ b.label }}</span>
                </div>
              }
            </div>
          </section>
        </div>

        <!-- Progreso: lo hecho y lo que falta -->
        <section class="block">
          <header class="head">
            <h2>Progreso @if (progress.value(); as pr) { <span class="count">{{ pr.summary.percent }}%</span> }</h2>
            <a class="more" routerLink="/progreso">Ver todo <app-icon name="chevron" [size]="14" /></a>
          </header>
          <ul class="dash-card list">
            @if (progress.value(); as pr) {
              <li class="progress-line" aria-hidden="true"><span [style.width.%]="pr.summary.percent"></span></li>
              @for (i of pr.next.slice(0, 3); track i.id) {
                <li>
                  <a class="tx" routerLink="/progreso">
                    <span class="tx__icon"><app-icon [name]="i.status === 'blocked' ? 'alert' : i.status === 'in-progress' ? 'spark' : 'flag'" [size]="18" /></span>
                    <span class="tx__text">
                      <strong>{{ i.title }}</strong>
                      <span class="muted">{{ i.detail ?? '' }}</span>
                    </span>
                    <span class="badge" [class.badge-warn]="i.status === 'blocked'">{{ i.status === 'blocked' ? 'Bloqueado' : i.status === 'in-progress' ? 'En curso' : 'Falta' }}</span>
                  </a>
                </li>
              } @empty {
                <li class="empty muted">Nada pendiente: {{ pr.summary.done }} hecho(s).</li>
              }
            } @else {
              <li class="empty muted">Revisando el progreso…</li>
            }
          </ul>
        </section>

        <!-- Propuestas -->
        <section class="block">
          <header class="head">
            <h2>Propuestas <span class="count">{{ pending.value()?.length ?? 0 }}</span></h2>
            <a class="more" routerLink="/propuestas">Ver todas <app-icon name="chevron" [size]="14" /></a>
          </header>
          <ul class="dash-card list">
            @for (p of latest(); track p.taskId) {
              <li>
                <a class="tx" [routerLink]="['/propuestas', p.taskId]">
                  <span class="tx__icon"><app-icon name="inbox" [size]="18" /></span>
                  <span class="tx__text">
                    <strong>{{ p.proposal.plan }}</strong>
                    <span class="muted">{{ p.proposal.rulesAffected.join(', ') || 'Sin reglas de negocio' }}</span>
                  </span>
                  <span class="badge" [class.badge-warn]="p.approvalLevel === 'elevated'">{{ p.approvalLevel === 'elevated' ? 'Reforzada' : 'Estándar' }}</span>
                </a>
              </li>
            } @empty {
              <li class="empty muted">No hay propuestas esperando tu aprobación.</li>
            }
          </ul>
        </section>

        <!-- Actividad acumulada -->
        <app-activity-feed />
      </div>

      <!-- Columna derecha -->
      <aside class="dash-side">
        <app-recent-projects />
        <header class="head">
          <h2>Tus controles <span class="count">{{ controlsTotal() }}</span></h2>
        </header>
        <div class="wallet">
          <a class="wcard wcard--yellow" routerLink="/historial">
            <span>Seguridad</span>
            <strong>{{ policy.value()?.securityControls?.length ?? '…' }} controles</strong>
            <span class="wcard__icon"><app-icon name="shield" [size]="16" /></span>
          </a>
          <a class="wcard wcard--blue" routerLink="/historial">
            <span>Negocio</span>
            <strong>{{ policy.value()?.rules?.length ?? '…' }} reglas</strong>
            <span class="wcard__icon"><app-icon name="layers" [size]="16" /></span>
          </a>
          <div class="wcard wcard--navy">
            <span>Diseño</span>
            <strong>{{ policy.value()?.design?.references ?? 0 }} referencias</strong>
            <span class="wcard__foot">
              <span class="muted-light">{{ policy.value()?.design?.components ?? 0 }} componentes</span>
              <strong>{{ client.project().name ?? 'Proyecto' }}</strong>
            </span>
          </div>
        </div>

        <header class="head">
          <h2>Riesgos aceptados <span class="count">{{ risks().length }}</span></h2>
          <a class="more" routerLink="/historial">Gestionar <app-icon name="chevron" [size]="14" /></a>
        </header>
        <ul class="side-list">
          @for (r of risks(); track r.id) {
            <li class="side-item">
              <span class="side-item__icon"><app-icon name="alert" [size]="16" /></span>
              <span class="side-item__text"><strong>{{ r.id }}</strong><span class="muted">{{ r.title || 'Control de seguridad' }}</span></span>
              <strong>{{ r.riesgoAceptado }}</strong>
            </li>
          } @empty {
            <li class="side-item muted">Ningún riesgo pendiente.</li>
          }
        </ul>

        <header class="head">
          <h2>Zonas sin reglas <span class="count">{{ zones().length }}</span></h2>
        </header>
        <ul class="side-list">
          @for (z of zones().slice(0, 4); track z.folder) {
            <li class="side-item">
              <span class="side-item__icon side-item__icon--info"><app-icon name="folder" [size]="16" /></span>
              <span class="side-item__text"><strong>{{ z.folder }}/</strong><span class="muted">Sugerencia: crear una regla BR</span></span>
              <strong>{{ z.tasks }}</strong>
            </li>
          } @empty {
            <li class="side-item muted">Todo lo cambiado está cubierto.</li>
          }
        </ul>
      </aside>
    </div>
  `,
  styles: `
    :host { display: block; max-width: 1280px; margin: 0 auto; }
    .dash { display: grid; gap: var(--space-6); grid-template-columns: 1fr; }
    .dash-main { display: grid; gap: var(--space-6); min-width: 0; }
    .dash-card { border-radius: var(--radius-xl); background: var(--color-surface); }
    h2 { font-size: var(--font-lg); font-weight: 500; margin: 0; }
    .head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); margin-bottom: var(--space-3); }
    .more { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-text-muted); font-size: var(--font-sm); text-decoration: none; }
    .count { font-size: var(--font-sm); color: var(--color-success); margin-left: var(--space-1); }
    .crumbs { display: flex; align-items: center; gap: var(--space-2); font-size: var(--font-sm); }

    .row { display: grid; gap: var(--space-4); grid-template-columns: 1fr; }

    /* Banner */
    .banner { position: relative; overflow: hidden; display: flex; min-height: 200px; padding: var(--space-6); }
    .banner__body { position: relative; z-index: 1; display: grid; align-content: center; justify-items: start; gap: var(--space-2); max-width: 60%; }
    .brand { display: inline-flex; align-items: center; gap: var(--space-2); color: var(--color-ink); font-weight: 700; }
    .banner__title { font-size: var(--font-xl); font-weight: 500; margin: 0; }
    .hl { color: var(--color-info); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 44px; padding: 0 var(--space-6); border: 0; border-radius: var(--radius-full); color: var(--color-primary-contrast); font-size: var(--font-sm); text-decoration: none; cursor: pointer; transition: transform var(--dur-fast) var(--ease-standard); }
    .pill:active { transform: scale(0.97); }
    .pill--navy { background: var(--color-navy); }
    .pill--blue { background: var(--color-info); }
    .pill--ghost { background: var(--color-surface-alt); color: var(--color-ink); }
    .banner__actions { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-2); }
    .stack-art { position: absolute; right: calc(var(--space-6) * -1); top: var(--space-4); bottom: calc(var(--space-6) * -1); width: 45%; }
    .art-card {
      position: absolute;
      right: 0;
      width: 220px;
      height: 130px;
      padding: var(--space-3) var(--space-4);
      border-radius: var(--radius-md);
      color: var(--color-primary-contrast);
      font-size: var(--font-sm);
      text-align: right;
      transform: rotate(-12deg);
      box-shadow: 0 8px 24px var(--color-shadow-soft);
    }
    .art-card b { font-size: var(--font-lg); margin-right: var(--space-1); }
    .art-card--green { top: 0; right: var(--space-8); background: var(--color-success); }
    .art-card--blue { top: var(--space-8); right: var(--space-4); background: var(--color-info); }
    .art-card--navy { top: var(--space-16, 64px); right: 0; background: var(--color-navy); }

    /* Balance */
    .balance__box { display: grid; justify-items: center; gap: var(--space-2); padding: var(--space-4); border: 1px solid var(--color-border); }
    .balance__label { font-size: var(--font-sm); }
    .balance__value { font-size: var(--font-3xl); font-weight: 400; color: var(--color-text-muted); }
    .balance__value { color: var(--color-text); }
    .dec { color: var(--color-text-muted); }
    .mini-bars { display: flex; align-items: flex-end; gap: var(--space-2); height: 48px; width: 100%; justify-content: center; }
    .mini-bar { width: 12px; min-height: 8px; border-radius: var(--radius-sm); }
    .trend { align-self: center; display: inline-flex; align-items: center; gap: var(--space-1); margin-left: var(--space-3); font-size: var(--font-xs); color: var(--color-success); }
    .tone-warning { background: var(--color-warning); }
    .tone-success { background: var(--color-success); }
    .tone-info { background: var(--color-info); }
    .tone-surface { background: var(--color-surface); }

    .progress-line { height: 6px; margin: var(--space-3) var(--space-4) var(--space-1); padding: 0; border-radius: var(--radius-full); background: var(--color-surface-alt); overflow: hidden; }
    .progress-line span { display: block; height: 100%; border-radius: var(--radius-full); background: var(--color-success); }

    /* Tarea rápida */
    .block { min-width: 0; }
    .block > h2 { margin-bottom: var(--space-3); }
    .quick { display: grid; gap: var(--space-3); padding: var(--space-4); border: 1px solid var(--color-border); }
    .quick__label { display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--font-sm); }
    .quick__row { display: flex; gap: var(--space-2); padding-bottom: var(--space-3); border-bottom: 1px solid var(--color-border); }
    .quick__row input { flex: 1; min-width: 0; border-radius: var(--radius-full); }
    .avatars { display: flex; align-items: center; }
    .avatar {
      display: grid;
      place-items: center;
      width: 44px;
      height: 44px;
      margin-right: calc(var(--space-2) * -1);
      border: 2px solid var(--color-surface);
      border-radius: var(--radius-full);
      text-decoration: none;
      transition: transform var(--dur-fast) var(--ease-standard);
    }
    .avatar:hover { transform: translateY(-4px); }
    .avatar--0 { background: var(--color-warning-soft); color: var(--color-warning); }
    .avatar--1 { background: var(--color-success-soft); color: var(--color-success); }
    .avatar--2 { background: var(--color-info-soft); color: var(--color-info); }
    .avatar--3 { background: var(--color-accent-soft); color: var(--color-accent); }
    .avatar--4 { background: var(--color-primary-soft); color: var(--color-primary); }
    .avatar--add { margin-left: auto; margin-right: 0; background: var(--color-surface-alt); color: var(--color-text-muted); }

    /* Overview */
    .overview { display: grid; grid-template-columns: repeat(4, 1fr); gap: var(--space-3); align-items: end; height: 220px; padding: var(--space-4); background: var(--color-surface-alt); border: 1px solid var(--color-border); }
    .col { position: relative; display: grid; grid-template-rows: 1fr auto; justify-items: center; height: 100%; gap: var(--space-2); }
    .bar { align-self: end; display: grid; place-items: center; width: 100%; max-width: 56px; border-radius: var(--radius-md); }
    .bar__pct { font-size: var(--font-xs); font-weight: 600; color: var(--color-text); }
    .bar.tone-info .bar__pct, .bar.tone-success .bar__pct { color: var(--color-primary-contrast); }
    .col__label { font-size: var(--font-xs); color: var(--color-text-muted); }
    .col__label.is-max { color: var(--color-text); font-weight: 600; }
    .bubble-tip {
      position: absolute;
      top: calc(var(--space-2) * -1);
      z-index: 1;
      padding: var(--space-1) var(--space-2);
      border-radius: var(--radius-sm);
      background: var(--color-surface);
      font-size: var(--font-xs);
      font-weight: 600;
      white-space: nowrap;
      box-shadow: 0 8px 24px var(--color-shadow-soft);
    }

    /* Propuestas */
    .list { list-style: none; margin: 0; padding: var(--space-2); }
    .tx { display: flex; align-items: center; gap: var(--space-3); min-height: 56px; padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); color: var(--color-text); text-decoration: none; transition: background var(--dur-fast) var(--ease-standard); }
    .tx:hover { background: var(--color-surface-alt); }
    .tx__icon { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: var(--radius-full); background: var(--color-surface-alt); }
    .tx__text { display: grid; flex: 1; min-width: 0; }
    .tx__text strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .badge-warn { background: var(--color-warning-soft); color: var(--color-text); }
    .empty { padding: var(--space-4); }

    /* Columna derecha */
    .dash-side { display: grid; align-content: start; gap: var(--space-3); padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    .wallet { display: grid; margin-bottom: var(--space-6); }
    .wcard {
      position: relative;
      display: grid;
      gap: var(--space-1);
      padding: var(--space-4);
      border-radius: var(--radius-lg);
      color: var(--color-primary-contrast);
      text-decoration: none;
      font-size: var(--font-sm);
      transition: transform var(--dur-base) var(--ease-standard);
    }
    .wcard--yellow, .wcard--blue { min-height: 112px; align-content: start; }
    .wcard + .wcard { margin-top: calc(var(--space-8) * -1); }
    a.wcard:hover { transform: translateY(-4px); }
    .wcard strong { font-size: var(--font-lg); }
    .wcard--yellow { background: var(--color-warning); color: var(--color-navy); }
    .wcard--blue { background: var(--color-info); }
    .wcard--navy { min-height: 150px; background: var(--color-navy); }
    .wcard__icon { position: absolute; top: var(--space-3); right: var(--space-3); display: grid; place-items: center; width: 32px; height: 32px; border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-ink); }
    .wcard--navy { align-content: space-between; }
    .wcard__foot { display: grid; padding-top: var(--space-4); }
    .dash-side h2 { font-size: var(--font-base); font-weight: 600; }
    .muted-light { opacity: 0.75; font-size: var(--font-xs); }
    .side-list { list-style: none; margin: 0 0 var(--space-4); padding: 0; display: grid; gap: var(--space-2); }
    .side-item { display: flex; align-items: center; gap: var(--space-3); min-height: 56px; padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .side-item__icon { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: var(--radius-full); background: var(--color-warning-soft); color: var(--color-warning); }
    .side-item__icon--info { background: var(--color-info-soft); color: var(--color-info); }
    .side-item__text { display: grid; flex: 1; min-width: 0; font-size: var(--font-sm); }

    @media (min-width: 720px) {
      .row--top { grid-template-columns: 3fr 2fr; }
      .row--mid { grid-template-columns: 1fr 1fr; }
      .banner__title { font-size: var(--font-2xl); }
    }
    @media (max-width: 719px) {
      .stack-art { display: none; }
      .banner__body { max-width: 100%; }
    }
    @media (min-width: 1200px) {
      .dash { grid-template-columns: 1fr 320px; }
      .dash-side { position: sticky; top: 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      a.wcard:hover, .avatar:hover { transform: none; }
    }
  `,
})
export class Inicio {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  protected readonly templates = TEMPLATES;
  protected readonly quickText = signal('');

  protected readonly pending = safeResource({ loader: () => this.client.listPending() });
  protected readonly progress = safeResource({ loader: () => this.client.progress() });
  protected readonly report = safeResource({ loader: () => this.client.historyReport() });
  protected readonly policy = safeResource({ loader: () => this.client.policy() });

  /** Qué partes del inicio fallaron al cargar (las demás se muestran igual). */
  protected readonly loadErrors = computed(() => {
    const failed = [
      this.pending.error() && 'las propuestas',
      this.progress.error() && 'el progreso',
      this.report.error() && 'el resumen',
      this.policy.error() && 'las reglas',
    ].filter(Boolean);
    return failed.length ? failed.join(', ') : '';
  });

  protected reloadAll(): void {
    for (const r of [this.pending, this.progress, this.report, this.policy]) if (r.error()) r.reload();
  }

  protected readonly totals = computed(() => this.report.value()?.totals);
  protected readonly latest = computed(() => (this.pending.value() ?? []).slice(-5).reverse());
  protected readonly risks = computed(() => (this.report.value()?.byControl ?? []).filter((c) => c.riesgoAceptado > 0));
  protected readonly zones = computed(() => this.report.value()?.uncoveredZones ?? []);
  protected readonly controlsTotal = computed(() => {
    const p = this.policy.value();
    return p ? p.securityControls.length + p.rules.length : 0;
  });

  /** % de tareas aprobadas sobre las decididas (aprobadas + rechazadas). */
  protected readonly rate = computed(() => {
    const t = this.totals();
    const decided = t ? t.approved + t.rejectedByHuman + t.rejectedByGuardian : 0;
    const r = decided ? (t!.approved / decided) * 100 : 0;
    const [int, dec = '0'] = r.toFixed(1).split('.');
    return { int, dec };
  });

  protected readonly bars = computed<Bar[]>(() => {
    const t = this.totals();
    const items: Omit<Bar, 'pct'>[] = [
      { label: 'Aplicadas', value: t?.applied ?? 0, tone: 'surface' },
      { label: 'Aprobadas', value: Math.max(0, (t?.approved ?? 0) - (t?.applied ?? 0)), tone: 'success' },
      { label: 'Bloqueadas', value: t?.rejectedByGuardian ?? 0, tone: 'surface' },
      { label: 'Pendientes', value: t?.pending ?? 0, tone: 'info' },
    ];
    const total = items.reduce((n, b) => n + b.value, 0) || 1;
    return items.map((b) => ({ ...b, pct: Math.round((b.value / total) * 100) }));
  });
  protected readonly maxBar = computed(() => Math.max(...this.bars().map((b) => b.value)));

  protected readonly miniBars = computed(() => {
    const t = this.totals();
    const vals: { v: number; tone: Bar['tone'] }[] = [
      { v: t?.applied ?? 0, tone: 'warning' },
      { v: t?.approved ?? 0, tone: 'success' },
      { v: t?.pending ?? 0, tone: 'info' },
      { v: t?.rejectedByGuardian ?? 0, tone: 'success' },
      { v: t?.rejectedByHuman ?? 0, tone: 'warning' },
    ];
    const max = Math.max(1, ...vals.map((x) => x.v));
    return vals.map((x) => ({ tone: x.tone, pct: Math.max(16, Math.round((x.v / max) * 100)) }));
  });

  quick(): void {
    const t = this.quickText().trim();
    void this.router.navigate(['/nueva'], { queryParams: t ? { tarea: t } : {} });
  }
}
