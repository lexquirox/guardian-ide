import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, signal } from '@angular/core';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import type { ReadinessDto, ReadinessItemDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

const STATE: Record<ReadinessDto['state'], { label: string; icon: string }> = {
  lista: { label: 'Lista', icon: 'check' },
  'en-curso': { label: 'En proceso', icon: 'refresh' },
  'esperando-ti': { label: 'Te espera', icon: 'inbox' },
  falta: { label: 'Faltan cosas', icon: 'alert' },
};
const STAGE: Record<ReadinessDto['stages'][number]['status'], string> = { hecho: 'Hecho', 'en-curso': 'En proceso', esperando: 'Te espera', pendiente: 'Pendiente', 'sin-datos': 'Sin datos' };

/** Texto de un error (sin el prefijo técnico del puente de Electron). */
function message(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

/**
 * «¿En qué va mi app?»: la misma respuesta en Inicio, Progreso y Automatización.
 * Lo que una cadena trabaja no aparece también como «falta»; lo que se resolvió en otra
 * ventana se da por hecho en cuanto Guardian lo comprueba al re-escanear el código.
 */
@Component({
  selector: 'app-readiness-card',
  imports: [DatePipe, Icon, NgTemplateOutlet, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (data(); as r) {
      <section class="ready" [class]="'ready ready--' + r.state" aria-labelledby="ready-title">
        <header class="ready__head">
          <span class="ready__icon"><app-icon [name]="state[r.state].icon" [size]="20" /></span>
          <div class="ready__text">
            <span class="ready__state">{{ state[r.state].label }} · {{ r.percent }}%</span>
            <h2 id="ready-title">{{ r.headline }}</h2>
            <p class="muted">{{ r.detail }}</p>
          </div>
          <div class="ready__side">
            <button type="button" class="pill" [disabled]="checking()" [attr.aria-busy]="checking()" (click)="recheck()" title="Re-escanea el código sin IA y cierra lo que ya está resuelto">
              <span class="spin" [class.is-on]="checking()"><app-icon name="refresh" [size]="14" /></span> {{ checking() ? 'Comprobando…' : 'Comprobar ahora' }}
            </button>
            <span class="muted small">
              @if (r.checkedAt) { Código revisado {{ r.checkedAt | date: 'd MMM, HH:mm' }} } @else { Código sin revisar }
              @if (r.stale) { · <strong class="warn">conviene comprobar</strong> }
            </span>
          </div>
        </header>

        <div class="bar" aria-hidden="true"><span [style.width.%]="r.percent"></span></div>

        <ol class="stages" aria-label="Etapas">
          @for (s of r.stages; track s.id; let i = $index) {
            <li class="stage" [class]="'stage stage--' + s.status">
              <span class="stage__n">{{ s.status === 'hecho' ? '✓' : s.status === 'sin-datos' ? '–' : i + 1 }}</span>
              <div>
                <strong>{{ s.label }}</strong>
                <span class="muted small">{{ stageLabel[s.status] }} · {{ s.detail }}</span>
              </div>
            </li>
          }
        </ol>

        @if (!compact()) {
          <div class="cols">
            @if (r.waitingYou.length) {
              <div class="col col--you">
                <h3><app-icon name="inbox" [size]="14" /> Te espera ({{ r.waitingYou.length }})</h3>
                <ul>@for (i of r.waitingYou; track i.id) { <ng-container *ngTemplateOutlet="row; context: { $implicit: i }" /> }</ul>
              </div>
            }
            @if (r.inProgress.length) {
              <div class="col col--run">
                <h3><app-icon name="bolt" [size]="14" /> En proceso ({{ r.inProgress.length }})</h3>
                <ul>@for (i of r.inProgress; track i.id) { <ng-container *ngTemplateOutlet="row; context: { $implicit: i }" /> }</ul>
              </div>
            }
            @if (r.missing.length) {
              <div class="col col--miss">
                <h3><app-icon name="flag" [size]="14" /> Falta y nadie lo trabaja ({{ r.missing.length }})</h3>
                <ul>@for (i of r.missing; track i.id) { <ng-container *ngTemplateOutlet="row; context: { $implicit: i }" /> }</ul>
              </div>
            }
          </div>
          @if (r.recentDone.length) {
            <details class="done">
              <summary>Hecho y comprobado recientemente ({{ r.recentDone.length }})</summary>
              <ul>
                @for (d of r.recentDone; track d.title + d.at) {
                  <li><app-icon name="check" [size]="12" /> <strong>{{ d.title }}</strong> <span class="muted small">{{ d.at | date: 'd MMM, HH:mm' }}@if (d.how) { · {{ d.how }} }</span></li>
                }
              </ul>
            </details>
          }
        } @else {
          <p class="counts muted small">
            {{ r.waitingYou.length }} te esperan · {{ r.inProgress.length }} en proceso · {{ r.missing.length }} sin trabajar ·
            <a routerLink="/progreso">Ver detalle</a>
          </p>
        }
        @if (error()) { <p class="note" role="alert">{{ error() }}</p> }
      </section>

      <ng-template #row let-i>
        <li class="item">
          <div class="item__text">
            <strong>{{ i.title }}</strong>
            @if (i.chain) { <span class="muted small">Cadena «{{ i.chain.title }}» · {{ i.chain.position }}</span> }
            @if (i.detail) { <span class="muted small clamp">{{ i.detail }}</span> }
          </div>
          <button type="button" class="go" (click)="go(i)">{{ i.whereLabel }} <app-icon name="arrow" [size]="12" /></button>
        </li>
      </ng-template>
    } @else if (error()) {
      <p class="note" role="alert">{{ error() }}</p>
    } @else {
      <p class="muted">Calculando en qué va la app…</p>
    }
  `,
  styles: `
    :host { display: block; }
    .ready { display: grid; gap: var(--space-3); padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); min-width: 0; }
    .ready--lista { border-color: var(--color-success); }
    .ready--esperando-ti { border-color: var(--color-warning); }
    .ready__head { display: flex; gap: var(--space-3); align-items: flex-start; flex-wrap: wrap; }
    .ready__icon { display: grid; place-items: center; width: 40px; height: 40px; flex: none; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .ready--lista .ready__icon { background: var(--color-success-soft); color: var(--color-success); }
    .ready--esperando-ti .ready__icon, .ready--falta .ready__icon { background: var(--color-warning-soft); color: var(--color-warning); }
    .ready__text { flex: 1 1 min(100%, 320px); min-width: 0; display: grid; gap: var(--space-1); }
    .ready__state { font-size: var(--font-xs); font-weight: 700; text-transform: uppercase; color: var(--color-text-muted); }
    h2 { margin: 0; font-size: var(--font-lg); }
    p { margin: 0; }
    .ready__side { display: grid; gap: var(--space-1); justify-items: end; }
    .small { font-size: var(--font-xs); }
    .warn { color: var(--color-warning); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 36px; padding: 0 var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .pill[disabled] { opacity: 0.6; cursor: progress; }
    .spin { display: inline-flex; }
    .spin.is-on { animation: spin 1s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spin.is-on { animation: none; } }
    .bar { height: 6px; border-radius: var(--radius-full); background: var(--color-surface-alt); overflow: hidden; }
    .bar span { display: block; height: 100%; background: var(--color-primary); }
    .ready--lista .bar span { background: var(--color-success); }
    .stages { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); gap: var(--space-2); }
    .stage { display: flex; gap: var(--space-2); align-items: flex-start; padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .stage div { display: grid; gap: var(--space-1); min-width: 0; font-size: var(--font-sm); }
    .stage__n { display: grid; place-items: center; width: 22px; height: 22px; flex: none; border-radius: var(--radius-full); background: var(--color-border); font-size: var(--font-xs); font-weight: 700; }
    .stage--hecho .stage__n { background: var(--color-success-soft); color: var(--color-success); }
    .stage--en-curso .stage__n { background: var(--color-primary-soft); color: var(--color-primary); }
    .stage--esperando .stage__n { background: var(--color-warning-soft); color: var(--color-warning); }
    .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: var(--space-3); }
    .col { display: grid; gap: var(--space-2); align-content: start; min-width: 0; }
    h3 { display: flex; align-items: center; gap: var(--space-1); margin: 0; font-size: var(--font-sm); }
    .col--you h3 { color: var(--color-warning); }
    .col--run h3 { color: var(--color-primary); }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .item { display: flex; gap: var(--space-2); align-items: flex-start; padding: var(--space-2); border-radius: var(--radius-md); background: var(--color-surface-alt); min-width: 0; }
    .item__text { flex: 1; min-width: 0; display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .clamp { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .go { display: inline-flex; align-items: center; gap: var(--space-1); flex: none; min-height: 28px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-primary); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .done summary { cursor: pointer; font-size: var(--font-sm); color: var(--color-text-muted); }
    .done ul { margin-top: var(--space-2); }
    .done li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); font-size: var(--font-sm); color: var(--color-success); }
    .done li strong { color: var(--color-text); }
    .counts a { color: var(--color-primary); }
    .note { padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-warning-soft); font-size: var(--font-sm); }
  `,
})
export class ReadinessCard {
  private readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  /** Solo el resumen (Inicio). */
  readonly compact = input(false);

  protected readonly state = STATE;
  protected readonly stageLabel = STAGE;
  protected readonly data = signal<ReadinessDto | undefined>(undefined);
  protected readonly checking = signal(false);
  protected readonly error = signal('');

  constructor() {
    void this.load();
    // Se mantiene al día mientras la vista está abierta (las cadenas avanzan solas).
    const t = setInterval(() => void this.load(), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(t));
  }

  async load(): Promise<void> {
    try {
      this.data.set(await this.client.readiness());
      this.error.set('');
    } catch (e) {
      this.error.set(message(e));
    }
  }

  protected async recheck(): Promise<void> {
    this.checking.set(true);
    try {
      this.data.set(await this.client.readinessCheck());
      this.error.set('');
    } catch (e) {
      this.error.set(message(e));
    } finally {
      this.checking.set(false);
    }
  }

  protected go(i: ReadinessItemDto): void {
    const [path, query] = i.where.split('?');
    const queryParams = Object.fromEntries(new URLSearchParams(query ?? ''));
    void this.router.navigate([path], { queryParams });
  }
}
