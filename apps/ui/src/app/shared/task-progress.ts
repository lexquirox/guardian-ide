import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { TaskJobDto, TaskProgressDto } from '@guardian/contracts';
import { Icon } from './icon';
import { Mascot } from './mascot';
import { modelKb } from './model-kb';

type Ev<S extends TaskProgressDto['stage']> = Extract<TaskProgressDto, { stage: S }>;

/**
 * Lo que la IA y Guardian están haciendo con una tarea, en vivo:
 * contexto preparado, controles que aplican, cada intento de la IA (tiempo, tamaño,
 * controles que cumplió y lo que Guardian rechazó) y el resultado.
 */
@Component({
  selector: 'app-task-progress',
  imports: [Icon, Mascot, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let j = job();
    <section class="tp" [class.tp--done]="j.status !== 'running' && j.status !== 'queued'" aria-live="polite">
      <header class="tp__head">
        <app-mascot [size]="44" [busy]="j.status === 'running'" [glow]="j.status === 'running'" />
        <div class="tp__title">
          <strong>{{ j.title }}</strong>
          <span class="muted">{{ headline() }} · {{ elapsed() }}</span>
        </div>
        @if (j.status === 'queued') { <span class="pill pill--queue"><app-icon name="layers" [size]="12" /> En cola{{ j.position ? ' · puesto ' + j.position : '' }}</span> }
        @else if (j.status === 'running') { <span class="pill pill--run"><span class="spin" aria-hidden="true"></span> En segundo plano</span> }
        @else if (j.result?.status === 'pending_approval') { <span class="pill pill--ok"><app-icon name="check" [size]="12" /> Propuesta lista</span> }
        @else { <span class="pill pill--bad"><app-icon name="alert" [size]="12" /> {{ j.status === 'error' ? 'Error' : 'Rechazada por Guardian' }}</span> }
      </header>

      <ol class="steps">
        @if (j.status === 'queued') {
          <li class="step step--queue">
            <span class="dot"><app-icon name="layers" [size]="13" /></span>
            <div class="step__body">
              <strong>Esperando su turno{{ j.position ? ' · puesto ' + j.position + ' en la cola' : '' }}</strong>
              <span class="muted">La IA trabaja una tarea a la vez: cada una pasa completa por contexto → IA → revisión de Guardian antes de empezar la siguiente.</span>
              @if (j.waitingFor) { <span class="note">Ahora mismo: {{ j.waitingFor }}</span> }
              <span class="actions"><button type="button" class="btn-s" (click)="cancel.emit()"><app-icon name="x" [size]="13" /> Quitar de la cola</button></span>
            </div>
          </li>
        } @else {
        <!-- 1. Contexto -->
        @if (ctx(); as c) {
          <li class="step step--ok">
            <span class="dot"><app-icon name="files" [size]="13" /></span>
            <div class="step__body">
              <strong>Contexto preparado <span class="muted">· {{ c.ms }} ms</span></strong>
              <span class="muted">{{ c.files }} archivo(s) para la IA · {{ c.promptKb }} KB de instrucciones{{ c.redactions ? ' · ' + c.redactions + ' secreto(s) ocultado(s)' : '' }}{{ c.removed ? ' · ' + c.removed + ' archivo(s) prohibido(s) retirados' : '' }}</span>
              @if (c.skipped.length) { <span class="note">{{ c.skipped.length }} archivo(s) quedan para solicitudes siguientes (respuesta más rápida y completa).</span> }
            </div>
          </li>
        } @else {
          <li class="step step--run"><span class="dot"><span class="spin"></span></span><div class="step__body"><strong>Preparando el contexto…</strong></div></li>
        }

        <!-- 2. Controles -->
        @if (controls(); as k) {
          <li class="step step--ok">
            <span class="dot"><app-icon name="shield" [size]="13" /></span>
            <div class="step__body">
              <strong>Controles que debe cumplir</strong>
              <span class="chips">
                @for (id of k.controls; track id) { <span class="chip">{{ id }}</span> }
                @for (id of k.rules; track id) { <span class="chip chip--br">{{ id }}</span> }
                @if (k.production) { <span class="chip chip--prod">Pase a producción</span> }
                @if (k.designRefs) { <span class="chip chip--muted">{{ k.designRefs }} referencia(s) de diseño</span> }
              </span>
            </div>
          </li>
        }

        <!-- 3. Intentos -->
        @for (a of attempts(); track a.attempt) {
          <li class="step" [class.step--run]="!a.result && live()" [class.step--ok]="a.result?.ok" [class.step--bad]="(a.result && !a.result.ok) || (!a.result && !live())">
            <span class="dot">
              @if (!a.result && live()) { <span class="spin"></span> } @else if (!a.result) { <app-icon name="x" [size]="13" /> } @else if (a.result.ok) { <app-icon name="check" [size]="13" /> } @else { <app-icon name="x" [size]="13" /> }
            </span>
            <div class="step__body">
              <strong>
                Intento {{ a.attempt }} de {{ a.of }} ·
                @if (!a.result && !live()) { la IA no entregó respuesta <span class="muted">· {{ until(a.at) }}</span> }
                @else if (!a.result) { {{ modelPhase(a) }} <span class="muted">{{ since(a.at) }}</span> }
                @else if (a.result.ok) { Guardian lo validó <span class="muted">· IA {{ secs(a.result.ms) }} · {{ a.result.responseKb }} KB</span> }
                @else { Guardian lo devolvió a la IA <span class="muted">· IA {{ secs(a.result.ms) }} · {{ a.result.responseKb }} KB</span> }
              </strong>
              @if (a.result?.controls?.length) {
                <span class="chips">
                  @for (c of a.result!.controls; track c.id) {
                    <span class="chip" [class.chip--ok]="c.status === 'cumple'" [class.chip--warn]="c.status === 'riesgo-aceptado'" [class.chip--muted]="c.status === 'no-aplica'" [title]="c.status ?? 'sin declarar'">{{ c.id }}{{ c.status === 'cumple' ? ' ✓' : c.status === 'riesgo-aceptado' ? ' !' : '' }}</span>
                  }
                </span>
              }
              @if (a.result && !a.result.ok) {
                <ul class="viol">@for (v of a.result.violations.slice(0, 6); track $index) { <li><code>{{ v.code }}</code> {{ v.file ? v.file + ': ' : '' }}{{ v.message }}</li> }</ul>
                @if (a.result.violations.length > 6) { <span class="muted small">… y {{ a.result.violations.length - 6 }} más</span> }
              }
            </div>
          </li>
        }

        <!-- 4. Resultado -->
        @if (j.status === 'done' && j.result; as r) {
          <li class="step" [class.step--ok]="r.status === 'pending_approval'" [class.step--bad]="r.status !== 'pending_approval'">
            <span class="dot"><app-icon [name]="r.status === 'pending_approval' ? 'inbox' : 'alert'" [size]="13" /></span>
            <div class="step__body">
              @if (r.status === 'pending_approval') {
                <strong>Propuesta lista para tu aprobación <span class="muted">· {{ r.attempts }} intento(s), {{ elapsed() }}</span></strong>
                @if (r.followUps) { <span class="note">Trae {{ r.followUps }} solicitud(es) siguiente(s): Guardian creó la cadena en Automatización.</span> }
                <span class="actions"><a class="btn-p" [routerLink]="['/propuestas', r.taskId]"><app-icon name="check" [size]="13" /> Revisar y aprobar</a></span>
              } @else {
                <strong>Guardian rechazó la respuesta de la IA tras {{ r.attempts }} intento(s)</strong>
                <span class="muted">Nada se escribió en tu código. Ajusta el encargo (más concreto o con menos archivos) y vuelve a enviarlo.</span>
                <span class="actions"><button type="button" class="btn-p" (click)="retry.emit()"><app-icon name="refresh" [size]="13" /> Editar y reintentar</button></span>
              }
            </div>
          </li>
        }
        }
        @if (j.status === 'error') {
          <li class="step step--bad"><span class="dot"><app-icon name="alert" [size]="13" /></span><div class="step__body"><strong>No se pudo completar</strong><span class="muted">{{ j.error }}</span>
            <span class="actions"><button type="button" class="btn-p" (click)="retry.emit()"><app-icon name="refresh" [size]="13" /> Editar y reintentar</button></span></div></li>
        }
      </ol>

      <footer class="tp__foot">
        <button type="button" class="link" (click)="showTask.set(!showTask())">{{ showTask() ? 'Ocultar el encargo' : 'Ver el encargo' }}</button>
        <span class="spacer"></span>
        @if (j.status === 'running' || j.status === 'queued') { <span class="muted small">Puedes cambiar de sección: la tarea sigue y la verás aquí y en la barra lateral.</span> }
        <button type="button" class="btn-s" (click)="close.emit()"><app-icon name="plus" [size]="13" /> Nueva tarea</button>
      </footer>
      @if (showTask() && task()) { <pre class="task">{{ task() }}</pre> }
    </section>
  `,
  styles: `
    .tp { display: grid; gap: var(--space-4); padding: var(--space-4) var(--space-4) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); box-shadow: 0 8px 32px var(--color-shadow-primary); }
    .pill--queue { background: var(--color-surface-alt); color: var(--color-text-muted); }
    .step--queue .dot { background: var(--color-surface-alt); color: var(--color-text-muted); }
    .tp--done { box-shadow: 0 8px 24px var(--color-shadow-soft); }
    .tp__head { display: flex; align-items: center; gap: var(--space-3); }
    .tp__title { display: grid; gap: var(--space-1); flex: 1; min-width: 0; }
    .tp__title strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .muted { color: var(--color-text-muted); font-size: var(--font-xs); font-weight: 400; }
    .small { font-size: var(--font-xs); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-1); flex: none; padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); font-size: var(--font-xs); font-weight: 600; }
    .pill--run { background: var(--color-info-soft); color: var(--color-info); }
    .pill--ok { background: var(--color-success-soft); color: var(--color-success); }
    .pill--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .steps { display: grid; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
    .step { position: relative; display: flex; gap: var(--space-3); padding: var(--space-2) 0; }
    .step:not(:last-child)::before { content: ''; position: absolute; left: 13px; top: 36px; bottom: -6px; width: 2px; background: var(--color-border); }
    .dot { position: relative; z-index: 1; display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); }
    .step--ok .dot { background: var(--color-success-soft); color: var(--color-success); }
    .step--bad .dot { background: var(--color-warning-soft); color: var(--color-danger); }
    .step--run .dot { background: var(--color-info-soft); color: var(--color-info); }
    .step__body { display: grid; gap: var(--space-1); min-width: 0; font-size: var(--font-sm); }
    .note { padding: var(--space-1) var(--space-2); border-radius: var(--radius-sm); background: var(--color-info-soft); color: var(--color-text); font-size: var(--font-xs); }
    .chips { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .chip { padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); font: 600 var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; }
    .chip--ok { background: var(--color-success-soft); color: var(--color-success); }
    .chip--warn { background: var(--color-warning-soft); color: var(--color-warning); }
    .chip--muted { background: var(--color-surface-alt); color: var(--color-text-muted); }
    .chip--br { background: var(--color-info-soft); color: var(--color-info); }
    .chip--prod { background: var(--color-accent-soft); color: var(--color-accent); }
    .viol { display: grid; gap: var(--space-1); margin: 0; padding-left: var(--space-4); font-size: var(--font-xs); }
    .viol code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--color-danger); }
    .actions { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-1); }
    .btn-p { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 36px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-full); background: var(--color-primary); color: var(--color-primary-contrast); font: inherit; font-size: var(--font-sm); text-decoration: none; cursor: pointer; }
    .btn-s { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 36px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .link { padding: 0; border: 0; background: none; color: var(--color-primary); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .tp__foot { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding-top: var(--space-3); border-top: 1px solid var(--color-border); }
    .spacer { flex: 1; }
    .task { max-height: 260px; margin: 0; padding: var(--space-3); overflow: auto; border-radius: var(--radius-md); background: var(--color-surface-alt); font: var(--font-xs) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; }
    .spin { width: 12px; height: 12px; border: 2px solid var(--color-info-soft); border-top-color: var(--color-info); border-radius: var(--radius-full); animation: tps calc(var(--dur-slow) * 2) var(--ease-standard) infinite; }
    @keyframes tps { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
  `,
})
export class TaskProgress {
  readonly job = input.required<TaskJobDto>();
  readonly task = input<string | undefined>(undefined);
  readonly close = output<void>();
  readonly retry = output<void>();
  readonly cancel = output<void>();
  protected readonly showTask = signal(false);
  private readonly now = signal(Date.now());

  constructor() {
    const t = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(t));
  }

  protected readonly ctx = computed(() => this.find('context'));
  protected readonly controls = computed(() => this.find('controls'));
  protected readonly attempts = computed(() => {
    const ev = this.job().events;
    return ev
      .filter((e): e is Ev<'model'> => e.stage === 'model')
      .map((m) => ({ ...m, result: ev.find((e): e is Ev<'validated'> => e.stage === 'validated' && e.attempt === m.attempt) }));
  });
  protected readonly headline = computed(() => {
    const j = this.job();
    if (j.status === 'error') return 'Se detuvo';
    if (j.status === 'queued') return 'En cola';
    if (j.status === 'done') return j.result?.status === 'pending_approval' ? 'Terminado' : 'Rechazado';
    const last = j.events.at(-1);
    if (!last) return 'Preparando';
    if (last.stage === 'model') return `La IA trabaja (intento ${last.attempt})`;
    if (last.stage === 'validated') return last.ok ? 'Guardian validó la respuesta' : 'Guardian pidió correcciones';
    return 'Revisando controles';
  });
  protected readonly elapsed = computed(() => {
    const j = this.job();
    const end = j.finishedAt ? Date.parse(j.finishedAt) : this.now();
    return this.fmt(end - Date.parse(j.startedAt));
  });

  private find<S extends TaskProgressDto['stage']>(stage: S): Ev<S> | undefined {
    return this.job().events.find((e): e is Ev<S> => e.stage === stage);
  }

  /** El trabajo sigue en marcha (si terminó o falló, ningún intento puede seguir «trabajando»). */
  protected readonly live = computed(() => this.job().status === 'running' || this.job().status === 'queued');
  protected modelPhase(a: { phase?: string; chars?: number }): string {
    if (a.phase === 'escribiendo') return `la IA escribe la respuesta · ${modelKb(a.chars)} ·`;
    if (a.phase === 'pensando') return 'la IA está pensando…';
    if (a.phase === 'esperando') return 'esperando a la IA…';
    return 'la IA está trabajando…';
  }
  /** Duración de un intento hasta que el trabajo terminó. */
  protected until(at: string): string {
    const j = this.job();
    return this.fmt((j.finishedAt ? Date.parse(j.finishedAt) : this.now()) - Date.parse(at));
  }
  protected since(at: string): string {
    return this.fmt(this.now() - Date.parse(at));
  }

  protected secs(ms: number): string {
    return this.fmt(ms);
  }

  private fmt(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
  }
}
