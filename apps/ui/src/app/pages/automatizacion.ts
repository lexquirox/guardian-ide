import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import type { AutomationListDto, ChainActionDto, ChainDto, ChainStepStatusDto, FollowUpCheckDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { ConfigLink } from '../shared/config-link';
import { ReadinessCard } from '../shared/readiness-card';

const STEP: Record<ChainStepStatusDto, { label: string; icon: string }> = {
  waiting: { label: 'En espera', icon: 'clock' },
  running: { label: 'La IA lo prepara', icon: 'spark' },
  proposed: { label: 'Esperando tu aprobación', icon: 'inbox' },
  approved: { label: 'Aprobado: falta aplicar', icon: 'check' },
  applied: { label: 'Aplicado · Guardian comprueba el resultado', icon: 'refresh' },
  done: { label: 'Completado', icon: 'check' },
  blocked: { label: 'Rechazado por Guardian', icon: 'alert' },
  rejected: { label: 'Rechazado o deshecho', icon: 'x' },
  skipped: { label: 'Saltado', icon: 'chevron' },
};
const INTERVALS = [1, 5, 15, 30, 60, 240, 1440];

/**
 * Automatización: cadenas de solicitudes que Guardian ejecuta una a una.
 * Revisión periódica SIN IA (¿el paso está aplicado y sus comprobaciones pasan?);
 * la IA solo prepara el siguiente paso cuando el anterior está completado. Cada
 * propuesta espera tu aprobación. Diseño según .guardian/design/dashboard/dashboard.md.
 */
@Component({
  selector: 'app-automatizacion',
  imports: [DatePipe, Icon, NgTemplateOutlet, RouterLink, ConfigLink, ReadinessCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <div>
        <h1>Automatización</h1>
        <p class="muted">Cadenas de solicitudes que avanzan solas, con la IA solo cuando un paso está completado.</p>
      </div>
      <div class="head__side">
        <span class="muted small" aria-live="polite">
          @if (loading()) { Actualizando… } @else if (loadedAt()) { Actualizado hace {{ ago(loadedAt()!) }} }
        </span>
        <button type="button" class="pill pill--ghost" (click)="load()" [disabled]="loading()" [attr.aria-busy]="loading()">
          <span class="spin" [class.is-on]="loading()"><app-icon name="refresh" [size]="16" /></span> {{ loading() ? 'Actualizando…' : 'Actualizar' }}
        </button>
      </div>
    </header>

    <!-- En qué va la app: lo que las cadenas trabajan, lo que te espera y lo que falta. -->
    <app-readiness-card class="readiness" />

    @if (data()?.ai; as ai) {
      <section class="quota" [class.is-full]="ai.used >= ai.limit" aria-live="polite">
        <app-icon name="spark" [size]="16" />
        <span>Llamadas a la IA en la última hora: <strong>{{ ai.used }}/{{ ai.limit }}</strong> (entre todas las cadenas)</span>
        @if (ai.freeAt && left(ai.freeAt) > 0) { <span class="quota__wait">· se libera un cupo en <strong class="num">{{ clock(left(ai.freeAt)) }}</strong></span> }
        <div class="quota__bar" aria-hidden="true"><span [style.width.%]="Math.min(100, (ai.used / ai.limit) * 100)"></span></div>
      </section>
    }

    <section class="how">
      <div class="how__step"><span class="how__n">1</span><div><strong>La IA planifica</strong><span class="muted">En su propuesta deja las solicitudes siguientes y cómo comprobar cada una.</span></div></div>
      <div class="how__step"><span class="how__n">2</span><div><strong>Guardian revisa sin IA</strong><span class="muted">Cada {{ config()?.everyMinutes ?? 5 }} min y al aplicar: ¿el paso está aplicado y sus comprobaciones pasan?</span></div></div>
      <div class="how__step"><span class="how__n">3</span><div><strong>Solo entonces, la IA</strong><span class="muted">Prepara el siguiente paso y vuelve a pasar por Guardian. Con «Aprobar y aplicar solo lo que cumple todo», avanza sin ti mientras no haya nada que revisar. Máx. {{ config()?.maxAiCallsPerHour ?? 6 }} llamadas/hora.</span></div></div>
    </section>

    @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }
    @if (config()?.enabled === false) { <p class="badge badge-warn">La automatización está desactivada en <app-config-link path=".guardian/guardian.config.yaml" key="automation.enabled" label=".guardian/guardian.config.yaml" /> (automation.enabled).</p> }

    @if (openChains().length) {
      <section class="queue" aria-label="Fila de cadenas">
        <app-icon name="layers" [size]="16" />
        <span>
          <strong>Fila:</strong>
          {{ countBy('en-curso') }} en curso · {{ countBy('en-fila') }} esperando turno · {{ countBy('pausada') }} en pausa.
          <span class="muted">Solo {{ (config()?.maxActiveChains ?? 1) === 1 ? 'la primera cadena activa avanza' : 'las primeras ' + (config()?.maxActiveChains ?? 1) + ' cadenas activas avanzan' }} con la IA; las demás esperan sin gastar llamadas. Usa ↑ ↓ o «Priorizar» para cambiar el orden.</span>
        </span>
      </section>
    }

    @for (c of openChains(); track c.id) {
      <ng-container *ngTemplateOutlet="chainTpl; context: { $implicit: c }" />
    } @empty {
      @if (!loading() && !closedChains().length) {
        <section class="card empty">
          <app-icon name="bolt" [size]="28" />
          <h2>No hay cadenas todavía</h2>
          <p class="muted">Se crean solas cuando una propuesta trae solicitudes siguientes, o desde <a routerLink="/progreso">Progreso → Automatizar siguientes pasos</a>.</p>
        </section>
      }
    }

    @if (closedChains().length) {
      <details class="closed">
        <summary>Terminadas y canceladas ({{ closedChains().length }})</summary>
        @for (c of closedChains(); track c.id) {
          <ng-container *ngTemplateOutlet="chainTpl; context: { $implicit: c }" />
        }
      </details>
    }

    <ng-template #chainTpl let-c>
      <article [attr.id]="'cadena-' + c.id" [class.is-target]="id() === c.id" class="card chain" [class]="'card chain chain--' + c.status + (c.queue?.state === 'en-fila' ? ' chain--queued' : '')">
        <header class="chain__head">
          <span class="chain__icon"><app-icon name="bolt" [size]="18" /></span>
          <div class="chain__title">
            <strong>{{ c.title }}</strong>
            <span class="muted small">
              {{ doneCount(c) }}/{{ c.steps.length }} pasos ·
              @if (c.status === 'active') { próxima revisión {{ c.nextCheckAt | date: 'HH:mm' }} } @else { {{ c.reason ?? statusLabel(c.status) }} }
              · {{ aiLastHour(c) }} llamada(s) a la IA en la última hora
            </span>
          </div>
          @if (c.queue?.position) {
            <span class="turn" [class]="'turn turn--' + c.queue.state" [title]="turnTitle(c)">#{{ c.queue.position }} · {{ turnLabel(c) }}</span>
          }
          @if (c.checking) { <span class="status status--live"><span class="pulse" aria-hidden="true"></span> Revisando</span> }
          @if (c.autoApprove && c.status === 'active') { <span class="status status--auto" title="Aprueba y aplica sola lo que cumple todos los controles">Automática</span> }
          @if (!(c.queue?.position && turnLabel(c) === statusLabel(c.status))) {
            <span class="status" [class]="'status status--' + c.status">{{ statusLabel(c.status) }}</span>
          }
        </header>

        <p class="where muted small">
          Paso <strong>{{ Math.min(doneCount(c) + 1, c.steps.length) }}</strong> de {{ c.steps.length }} ·
          {{ doneCount(c) }} hecho(s) · {{ c.steps.length - doneCount(c) }} por hacer · creada hace {{ ago(c.createdAt) }}
        </p>
        <div class="progress" aria-hidden="true"><span [style.width.%]="(doneCount(c) / c.steps.length) * 100"></span></div>

        @if (c.status === 'active' || c.checking) {
          <div class="live" [class.is-on]="c.checking || current(c)?.status === 'running'" role="status" aria-live="polite">
            <span class="live__dot" aria-hidden="true"></span>
            @if (current(c)?.status === 'running') {
              <span>La IA prepara «{{ current(c)!.title }}» · lleva <strong class="num">{{ clock(since(current(c)!.startedAt)) }}</strong></span>
            } @else if (c.checking) {
              <span>Guardian está revisando la cadena ahora…</span>
            } @else if (current(c)?.waitUntil && left(current(c)!.waitUntil!) > 0) {
              <span>Esperando cupo de la IA · se reintenta en <strong class="num">{{ clock(left(current(c)!.waitUntil!)) }}</strong></span>
            } @else if (left(c.nextCheckAt) > 0) {
              <span>Próxima revisión en <strong class="num">{{ clock(left(c.nextCheckAt)) }}</strong> ({{ c.nextCheckAt | date: 'HH:mm' }})</span>
            } @else {
              <span>Revisión pendiente: Guardian la hará en unos segundos…</span>
            }
            @if (c.lastCheckAt) { <span class="muted small live__last">Última revisión hace {{ ago(c.lastCheckAt) }}</span> }
          </div>
        }
        @if (c.queue?.state === 'en-fila') {
          <p class="waiting-turn" role="status"><app-icon name="clock" [size]="14" /> Esperando turno: empieza cuando termine o pauses «{{ c.queue.after }}», o si la priorizas.</p>
        }
        @if (flash()[c.id]; as f) { <p class="flash" role="status">{{ f }}</p> }

        <ol class="steps">
          @for (s of c.steps; track s.id; let i = $index) {
            <li class="step" [class]="'step step--' + s.status" [class.is-current]="s.id === current(c)?.id">
              <span class="step__dot" [title]="stepLabel(s.status)"><app-icon [name]="stepIcon(s.status)" [size]="13" /></span>
              <div class="step__body">
                <strong>{{ s.title }}</strong>
                <span class="muted small">{{ stepLabel(s.status) }}@if (s.startedAt) { · <span class="num">{{ s.doneAt ? 'tardó ' + clock(span(s.startedAt, s.doneAt)) : (s.id === current(c)?.id ? 'lleva ' + clock(since(s.startedAt)) : '') }}</span> }{{ s.note ? ' · ' + s.note : '' }}</span>
                @if (s.checks.length) {
                  <span class="checks">@for (k of s.checks; track $index) { <span class="check">{{ checkLabel(k) }}</span> }</span>
                }
              </div>
              @if (s.taskId && (s.status === 'proposed' || s.status === 'approved')) {
                <a class="mini mini--primary" [routerLink]="['/propuestas', s.taskId]">Revisar</a>
              }
            </li>
          }
        </ol>

        @if (c.status !== 'cancelled' && c.status !== 'done') {
          <footer class="chain__actions">
            <span class="order" role="group" aria-label="Orden en la fila">
              <button type="button" class="mini mini--icon" [disabled]="busy() === c.id || c.queue?.position === 1" (click)="act(c, 'priority-up')" title="Subir en la fila" aria-label="Subir en la fila">↑</button>
              <button type="button" class="mini mini--icon" [disabled]="busy() === c.id || c.queue?.position === openChains().length" (click)="act(c, 'priority-down')" title="Bajar en la fila" aria-label="Bajar en la fila">↓</button>
              @if (c.queue?.position !== 1) {
                <button type="button" class="mini" [disabled]="busy() === c.id" (click)="act(c, 'priority-first')" title="Ponerla primero: será la siguiente en avanzar">Priorizar</button>
              }
            </span>
            <button type="button" class="mini" [disabled]="busy() === c.id || c.checking" [attr.aria-busy]="busy() === c.id || c.checking" (click)="act(c, 'check-now')" title="Revisa ahora (sin IA salvo que el paso esté completado)">
              <span class="spin" [class.is-on]="busy() === c.id || c.checking"><app-icon name="refresh" [size]="12" /></span> {{ busy() === c.id || c.checking ? 'Comprobando…' : 'Comprobar ahora' }}
            </button>
            @if (c.status === 'active') {
              <button type="button" class="mini" [disabled]="busy() === c.id" (click)="act(c, 'pause')"><app-icon name="stop" [size]="12" /> Pausar</button>
            } @else {
              <button type="button" class="mini mini--primary" [disabled]="busy() === c.id" (click)="act(c, 'resume')"><app-icon name="play" [size]="12" /> Reanudar</button>
            }
            <button type="button" class="mini" [disabled]="busy() === c.id" (click)="act(c, 'skip-step')" title="Saltar el paso actual">Saltar paso</button>
            <label class="every">
              <span>Revisar cada</span>
              <select (change)="setInterval(c, +$any($event.target).value)" aria-label="Intervalo de revisión">
                @for (m of intervals; track m) { <option [value]="m" [selected]="m === c.everyMinutes">{{ m < 60 ? m + ' min' : m / 60 + ' h' }}</option> }
                @if (!intervals.includes(c.everyMinutes)) { <option [value]="c.everyMinutes" selected>{{ c.everyMinutes }} min</option> }
              </select>
            </label>
            <button type="button" class="chip-toggle" role="switch" [attr.aria-checked]="!!c.autoApprove" [class.is-on]="!!c.autoApprove" [disabled]="busy() === c.id" (click)="act(c, c.autoApprove ? 'auto-off' : 'auto-on')" title="Si Guardian valida la propuesta sin bloqueos (nivel estándar, sin borrar archivos, endpoints con prueba), la aprueba y la aplica sola. Lo demás espera tu aprobación.">
              <span class="chip-toggle__dot" aria-hidden="true">@if (c.autoApprove) { <app-icon name="check" [size]="12" /> }</span>
              Aprobar y aplicar solo lo que cumple todo
            </button>
            <span class="spacer"></span>
            @if (confirming() === c.id) {
              <span class="confirm" role="alert">
                ¿Cancelar «{{ c.title }}»{{ hasOpenProposal(c) ? ' y su propuesta pendiente' : '' }}?
                <button type="button" class="mini mini--danger-solid" [disabled]="busy() === c.id" (click)="act(c, 'cancel')">Sí, cancelar</button>
                <button type="button" class="mini" (click)="confirming.set(undefined)">No</button>
              </span>
            } @else {
              <button type="button" class="mini mini--danger" [disabled]="busy() === c.id" (click)="confirming.set(c.id)">Cancelar cadena</button>
            }
          </footer>
        }

        <details class="log">
          <summary>Bitácora ({{ c.log.length }})</summary>
          <ol>@for (l of c.log.slice().reverse().slice(0, 30); track $index) { <li><time class="muted small">{{ l.at | date: 'd MMM, HH:mm' }}</time> {{ l.text }}</li> }</ol>
        </details>
      </article>
    </ng-template>
  `,
  styles: `
    .chain.is-target { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    :host { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); max-width: 1000px; margin: 0 auto; min-width: 0; }
    .head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: var(--space-4); }
    h1 { margin: 0; font-size: var(--font-xl); }
    h2 { margin: 0; font-size: var(--font-base); }
    .muted { color: var(--color-text-muted); }
    .small { font-size: var(--font-xs); }
    code { font: var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; }
    .head__side { display: flex; align-items: center; gap: var(--space-3); }
    .num { font-variant-numeric: tabular-nums; }
    .spin { display: inline-grid; }
    .spin.is-on { animation: spin calc(var(--dur-slow) * 3) var(--ease-standard) infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .quota { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-3) var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); font-size: var(--font-sm); }
    .quota.is-full { border-color: var(--color-warning); }
    .quota__wait { color: var(--color-warning); }
    .quota__bar { flex-basis: 100%; height: 4px; border-radius: var(--radius-full); background: var(--color-surface-alt); overflow: hidden; }
    .quota__bar span { display: block; height: 100%; background: var(--color-primary); }
    .quota.is-full .quota__bar span { background: var(--color-warning); }
    .live { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); font-size: var(--font-sm); }
    .live__dot { width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--color-text-muted); }
    .live.is-on .live__dot, .pulse { background: var(--color-info); animation: pulse calc(var(--dur-slow) * 3) var(--ease-standard) infinite; }
    .pulse { display: inline-block; width: 6px; height: 6px; border-radius: var(--radius-full); }
    @keyframes pulse { 50% { opacity: 0.3; transform: scale(0.7); } }
    .live__last { margin-left: auto; }
    .status--live { display: inline-flex; align-items: center; gap: var(--space-1); background: var(--color-info-soft); color: var(--color-info); }
    .flash { margin: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-primary-soft); color: var(--color-text); font-size: var(--font-sm); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 44px; padding: 0 var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }

    .how { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-3); }
    .how__step { display: flex; gap: var(--space-3); padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); font-size: var(--font-sm); }
    .how__step div { display: grid; gap: var(--space-1); }
    .how__step .muted { font-size: var(--font-xs); }
    .how__n { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); font-weight: 600; }

    .card { border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); }
    .chain { display: grid; gap: var(--space-3); padding: var(--space-4); }
    .chain--cancelled, .chain--done { opacity: 0.8; }
    .chain__head { display: flex; align-items: center; gap: var(--space-3); }
    .chain__icon { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .chain__title { display: grid; gap: var(--space-1); flex: 1; min-width: 0; }
    .status { flex: none; padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--color-surface-alt); font-size: var(--font-xs); }
    .status--active { background: var(--color-success-soft); color: var(--color-success); }
    .status--paused { background: var(--color-warning-soft); color: var(--color-warning); }
    .status--done { background: var(--color-info-soft); color: var(--color-info); }
    .progress { height: 6px; border-radius: var(--radius-full); background: var(--color-surface-alt); overflow: hidden; }
    .progress span { display: block; height: 100%; background: var(--color-success); transition: width var(--dur-slow) var(--ease-standard); }

    .steps { position: relative; display: grid; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
    .step { position: relative; display: flex; align-items: flex-start; gap: var(--space-3); padding: var(--space-2) var(--space-2) var(--space-2) 0; border-radius: var(--radius-md); }
    .step:not(:last-child)::before { content: ''; position: absolute; left: 13px; top: 34px; bottom: -6px; width: 2px; background: var(--color-border); }
    .step.is-current { background: var(--color-surface-alt); }
    .step__dot { position: relative; z-index: 1; display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); border: 2px solid var(--color-surface); }
    .step--done .step__dot { background: var(--color-success-soft); color: var(--color-success); }
    .step--proposed .step__dot, .step--approved .step__dot { background: var(--color-primary-soft); color: var(--color-primary); }
    .step--running .step__dot, .step--applied .step__dot { background: var(--color-info-soft); color: var(--color-info); }
    .step--blocked .step__dot, .step--rejected .step__dot { background: var(--color-warning-soft); color: var(--color-danger); }
    .step--skipped { opacity: 0.6; }
    .step__body { display: grid; gap: var(--space-1); flex: 1; min-width: 0; font-size: var(--font-sm); }
    .checks { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .check { padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font: var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; }

    .chain__actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding-top: var(--space-3); border-top: 1px solid var(--color-border); }
    .spacer { flex: 1; }
    .mini { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 32px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); text-decoration: none; white-space: nowrap; cursor: pointer; }
    .mini:hover { background: var(--color-surface-alt); }
    .mini--primary { border-color: var(--color-primary); background: var(--color-primary); color: var(--color-primary-contrast); }
    .mini--danger { color: var(--color-danger); }
    .mini:disabled { opacity: 0.6; }
    .where { margin: 0; }
    .num { font-variant-numeric: tabular-nums; }
    .chip-toggle { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 32px; max-width: 100%; padding: var(--space-1) var(--space-3) var(--space-1) var(--space-1); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); text-align: left; cursor: pointer; }
    .chip-toggle__dot { display: grid; place-items: center; flex: none; width: 22px; height: 22px; border-radius: var(--radius-full); border: 1px solid var(--color-border); background: var(--color-surface-alt); color: var(--color-primary-contrast); }
    .chip-toggle.is-on { border-color: var(--color-primary); background: var(--color-primary-soft); color: var(--color-primary); }
    .chip-toggle.is-on .chip-toggle__dot { border-color: var(--color-primary); background: var(--color-primary); }
    .chip-toggle:disabled { opacity: 0.6; }
    .status--auto { background: var(--color-primary-soft); color: var(--color-primary); }
    .every { display: inline-flex; align-items: center; gap: var(--space-2); color: var(--color-text-muted); font-size: var(--font-xs); white-space: nowrap; }
    .every select { min-height: 32px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); }

    .queue { display: flex; align-items: flex-start; gap: var(--space-2); padding: var(--space-3) var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); font-size: var(--font-sm); }
    .queue .muted { display: block; font-size: var(--font-xs); }
    .turn { flex: none; padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--color-surface-alt); font-size: var(--font-xs); font-weight: 600; font-variant-numeric: tabular-nums; }
    .turn--en-curso { background: var(--color-primary-soft); color: var(--color-primary); }
    .turn--en-fila { color: var(--color-text-muted); }
    .turn--pausada { background: var(--color-warning-soft); color: var(--color-warning); }
    .chain--queued { opacity: 0.85; }
    .waiting-turn { display: flex; align-items: center; gap: var(--space-2); margin: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-sm); }
    .order { display: inline-flex; gap: var(--space-1); }
    .mini--icon { justify-content: center; min-width: 32px; padding: 0; }
    .mini--danger-solid { border-color: var(--color-danger); background: var(--color-danger); color: var(--color-primary-contrast); }
    .confirm { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); font-size: var(--font-xs); }
    .closed { display: grid; gap: var(--space-3); }
    .closed > summary { color: var(--color-text-muted); font-size: var(--font-sm); cursor: pointer; }
    .log summary { color: var(--color-text-muted); font-size: var(--font-xs); cursor: pointer; }
    .log ol { display: grid; gap: var(--space-1); margin: var(--space-2) 0 0; padding: 0; list-style: none; font-size: var(--font-sm); }
    .empty { display: grid; justify-items: center; gap: var(--space-2); padding: var(--space-8) var(--space-4); text-align: center; color: var(--color-text-muted); }
    .empty p { margin: 0; }

    @media (max-width: 767px) {
      .how { grid-template-columns: 1fr; }
      .chain__head, .head__side, .queue, .waiting-turn, .live { flex-wrap: wrap; }
      .chain__head { align-items: flex-start; }
      .chain__head .chain__title { flex: 1 1 calc(100% - 56px); }
      .chain__head .turn, .chain__head .status { margin-left: 52px; }
      .chain__head .turn ~ .status, .chain__head .status ~ .status { margin-left: 0; }
      .chain__actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .chain__actions > .order, .chain__actions > .every, .chain__actions > .chip-toggle, .chain__actions > .confirm { grid-column: 1 / -1; }
      .chain__actions > .mini { justify-content: center; }
      .chain__actions > .spacer { display: none; }
      .every select { flex: 1; }
      .chain, .queue { padding: var(--space-3); }
      .mini, .every { white-space: normal; text-align: left; }
      .every { flex-wrap: wrap; }
      .check { overflow-wrap: anywhere; white-space: normal; }
      .step { padding-right: 0; }
    }
    @media (prefers-reduced-motion: reduce) { .progress span { transition: none; } .spin.is-on, .live.is-on .live__dot, .pulse { animation: none; } }
  `,
})
export class Automatizacion {
  private readonly client = inject(GuardianClient);
  /** ?id=… : la cadena que se quiere ver (desde la ventana de un agente). */
  readonly id = input('');
  protected readonly data = signal<AutomationListDto | undefined>(undefined);
  private readonly scrollTo = effect(() => {
    const id = this.id();
    if (!id || !this.data()) return;
    queueMicrotask(() => document.getElementById(`cadena-${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  });
  /** En el orden de la fila: activas y en pausa por prioridad; luego terminadas y canceladas. */
  protected readonly chains = computed(() => {
    const order = { active: 0, paused: 1, done: 2, cancelled: 3 } as const;
    const open = (c: ChainDto) => c.status === 'active' || c.status === 'paused';
    return [...(this.data()?.chains ?? [])].sort((a, b) => {
      if (open(a) && open(b)) return (a.queue?.position ?? 999) - (b.queue?.position ?? 999);
      return order[a.status] - order[b.status] || b.updatedAt.localeCompare(a.updatedAt);
    });
  });
  protected readonly openChains = computed(() => this.chains().filter((c) => c.status === 'active' || c.status === 'paused'));
  protected readonly closedChains = computed(() => this.chains().filter((c) => c.status === 'done' || c.status === 'cancelled'));
  /** Cadena cuya cancelación espera confirmación. */
  protected readonly confirming = signal<string | undefined>(undefined);
  protected readonly config = computed(() => this.data()?.config);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly busy = signal<string | undefined>(undefined);
  protected readonly intervals = INTERVALS;
  protected readonly Math = Math;
  /** Reloj para los contadores (cada segundo). */
  protected readonly now = signal(Date.now());
  protected readonly loadedAt = signal<string | undefined>(undefined);
  /** Resultado breve de «Comprobar ahora» por cadena. */
  protected readonly flash = signal<Record<string, string>>({});
  /** Hay algo en marcha: se consulta más seguido. */
  private readonly live = computed(() => this.chains().some((c) => c.checking || c.steps.some((s) => s.status === 'running')));

  constructor() {
    effect(() => {
      this.client.projectVersion();
      untracked(() => void this.load());
    });
    // Contadores cada segundo; refresco ligero (lee disco, no llama a la IA): cada 3 s si algo
    // está en marcha o le toca la revisión, si no cada 10 s.
    let last = 0;
    const timer = setInterval(() => {
      const t = Date.now();
      this.now.set(t);
      const due = this.chains().some((c) => c.status === 'active' && Date.parse(c.nextCheckAt) <= t);
      if (t - last >= (this.live() || due ? 3_000 : 10_000)) {
        last = t;
        void this.load(true);
      }
    }, 1_000);
    // En el teléfono el sistema congela los temporizadores en segundo plano: al volver, se refresca ya.
    const wake = () => document.visibilityState === 'visible' && void this.load(true);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    });
  }

  /** Segundos que faltan hasta `iso` (0 si ya pasó). */
  protected left(iso: string): number {
    return Math.max(0, Math.round((Date.parse(iso) - this.now()) / 1000));
  }
  protected since(iso?: string): number {
    return iso ? Math.max(0, Math.round((this.now() - Date.parse(iso)) / 1000)) : 0;
  }
  protected span(from: string, to: string): number {
    return Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  }

  protected clock(sec: number): string {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }
  protected ago(iso: string): string {
    const s = this.since(iso);
    return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h`;
  }

  protected async load(quiet = false): Promise<void> {
    if (!quiet) this.loading.set(true);
    try {
      this.data.set(await this.client.automationList());
      this.loadedAt.set(new Date().toISOString());
      if (!quiet) this.error.set('');
    } catch (e) {
      if (!quiet) this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected current(c: ChainDto) {
    return c.steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
  }
  protected doneCount(c: ChainDto): number {
    return c.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  }
  protected aiLastHour(c: ChainDto): number {
    const hourAgo = Date.now() - 3_600_000;
    return c.aiCalls.filter((t) => Date.parse(t) > hourAgo).length;
  }
  protected countBy(state: NonNullable<ChainDto['queue']>['state']): number {
    return this.openChains().filter((c) => c.queue?.state === state).length;
  }
  protected turnLabel(c: ChainDto): string {
    return { 'en-curso': 'En curso', 'en-fila': 'En fila', pausada: 'En pausa', terminada: 'Terminada', cancelada: 'Cancelada' }[c.queue?.state ?? 'en-fila'];
  }
  protected turnTitle(c: ChainDto): string {
    return c.queue?.state === 'en-curso'
      ? 'Esta cadena tiene el turno: es la que avanza con la IA.'
      : c.queue?.state === 'en-fila'
        ? 'Espera su turno: no llama a la IA hasta que las de arriba terminen o se pausen.'
        : 'En pausa: conserva su lugar; al reanudarla vuelve a la fila.';
  }
  protected hasOpenProposal(c: ChainDto): boolean {
    return c.steps.some((s) => !!s.taskId && (s.status === 'proposed' || s.status === 'approved'));
  }
  protected statusLabel(s: ChainDto['status']): string {
    return { active: 'Activa', paused: 'En pausa', done: 'Terminada', cancelled: 'Cancelada' }[s];
  }
  protected stepLabel(s: ChainStepStatusDto): string {
    return STEP[s].label;
  }
  protected stepIcon(s: ChainStepStatusDto): string {
    return STEP[s].icon;
  }
  protected checkLabel(c: FollowUpCheckDto): string {
    return c.kind === 'file-exists' ? `existe ${c.path}` : c.kind === 'endpoint-tested' ? `${c.endpoint} con prueba` : c.kind === 'skill-step' ? `paso «${c.step}» verificado en el código` : 'se cierra cuando el re-escaneo ya no lo encuentra';
  }

  protected async act(c: ChainDto, action: ChainActionDto): Promise<void> {
    await this.run(c, () => this.client.automationUpdate({ id: c.id, action }));
    // Reordenar, cancelar, pausar o reanudar cambia el turno de las demás cadenas.
    if (['priority-up', 'priority-down', 'priority-first', 'cancel', 'pause', 'resume'].includes(action)) {
      this.confirming.set(undefined);
      await this.load(true);
    }
    if (action !== 'check-now') return;
    const u = this.chains().find((x) => x.id === c.id);
    if (!u) return;
    const step = this.current(u);
    const text = u.checking
      ? 'Revisión iniciada: la IA está preparando el siguiente paso. Verás el contador aquí.'
      : `Revisado a las ${new Date().toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}: ${
          step ? `«${step.title}» → ${this.stepLabel(step.status).toLowerCase()}${step.note ? ` (${step.note})` : ''}` : 'todos los pasos completados'
        }.`;
    this.flash.update((f) => ({ ...f, [c.id]: text }));
    setTimeout(() => this.flash.update(({ [c.id]: _, ...rest }) => rest), 10_000);
  }

  protected async setInterval(c: ChainDto, minutes: number): Promise<void> {
    await this.run(c, () => this.client.automationUpdate({ id: c.id, action: 'interval', everyMinutes: minutes }));
  }

  private async run(c: ChainDto, fn: () => Promise<ChainDto>): Promise<void> {
    this.busy.set(c.id);
    this.error.set('');
    try {
      const updated = await fn();
      this.data.update((d) => (d ? { ...d, chains: d.chains.map((x) => (x.id === updated.id ? updated : x)) } : d));
    } catch (e) {
      this.error.set(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
    } finally {
      this.busy.set(undefined);
    }
  }
}
