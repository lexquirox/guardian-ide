import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { BuildNextDto, BuildProgressDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { resourceError } from '../core/safe-resource';
import { TerminalSession } from '../core/terminal-session';
import { Icon } from './icon';

/**
 * Construcción de la app nueva paso a paso: fase actual («Creando el backend»),
 * los estándares de Guardian que sigue, lo hecho y el siguiente paso con un botón.
 * Solo aparece mientras la base de una app nueva no está completa.
 * Diseño: tarjeta de dashboard con lista e icono circular (.guardian/design/dashboard/).
 */
@Component({
  selector: 'app-build-progress',
  imports: [Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (b(); as p) {
      <section class="card" aria-label="Construcción de la app">
        <header class="head">
          <span class="ring" [style.--p]="p.percent" aria-hidden="true"><strong>{{ p.percent }}%</strong></span>
          <div class="head__text">
            <span class="muted small">Construyendo tu app paso a paso</span>
            <strong class="now">{{ p.action }}</strong>
            @if (p.appPercent !== undefined) {
              <span class="split small">
                <span><strong>{{ p.appPercent }}%</strong> app funcionando <span class="muted">(cuentas, módulos y pantallas que se ven)</span></span>
                <span><strong>{{ p.basePercent }}%</strong> base técnica <span class="muted">(estructura, configuración, compila)</span></span>
              </span>
            }
            @if (currentPhase(); as c) { <span class="muted small">Estándar de Guardian: {{ c.standards }}</span> }
          </div>
          @if (p.next; as n) {
            <button class="pill" type="button" (click)="go(n)">
              <app-icon [name]="n.kind === 'terminal' ? 'terminal' : 'spark'" [size]="16" />
              {{ n.kind === 'terminal' ? 'Abrir el comando' : 'Siguiente paso' }}
            </button>
          }
        </header>

        @if (p.run; as r) {
          <div class="run">
            <app-icon name="play" [size]="16" />
            <span>Para ver cómo luce: <code>npm run {{ r.script }}</code>@if (r.webs?.length) { @for (w of r.webs; track w.url) { · {{ w.name }} <code>{{ w.url }}</code> } } @else if (r.web) { · app <code>{{ r.web }}</code> }@if (r.api) { · API <code>{{ r.api }}</code> }</span>
            <a class="btn btn-sm" routerLink="/ejecutar">Ejecutar y ver</a>
            <a class="btn btn-sm" routerLink="/diseno">Diseño</a>
          </div>
        }

        @if (p.compile; as c) {
          <div class="compile" [class.is-bad]="hasErrors(c)" aria-live="polite">
            <div class="compile__head">
              <app-icon [name]="hasErrors(c) ? 'alert' : 'shield'" [size]="16" />
              <strong>Verificación real: ¿compila?</strong>
              <span class="muted small">{{ c.running || verifying() ? 'Compilando…' : c.at ? 'Última: ' + time(c.at) : 'Aún sin verificar' }}</span>
              <button type="button" class="btn btn-sm" [disabled]="c.running || verifying()" (click)="verify()">{{ c.running || verifying() ? 'Compilando…' : 'Verificar ahora' }}</button>
            </div>
            @if (verifyError()) { <p class="load-error" role="alert">No se pudo verificar: {{ verifyError() }}</p> }
            <ul class="parts">
              @for (x of c.parts; track x.path) {
                <li [class]="'part part--' + x.status">
                  <app-icon [name]="x.status === 'ok' ? 'check' : x.status === 'error' ? 'alert' : 'clock'" [size]="12" />
                  <code>{{ x.path }}</code>
                  <span>{{ x.status === 'ok' ? 'compila' : x.status === 'error' ? x.errorCount + ' error(es)' : x.status === 'skipped' ? (x.reason ?? 'no se pudo verificar') : 'sin verificar' }}{{ x.stale && x.status !== 'sin-verificar' ? ' · cambió desde entonces' : '' }}</span>
                </li>
              }
            </ul>
            @if (hasErrors(c)) {
              <details class="errs">
                <summary class="small">Ver los errores del compilador</summary>
                @for (x of c.parts; track x.path) {
                  @if (x.errors.length) {
                    <p class="small"><strong>{{ x.path }}</strong> ({{ x.tool }})</p>
                    <ul>@for (e of x.errors; track $index) { <li><code>{{ e.file }}:{{ e.line }}</code> {{ e.code }} {{ e.message }}</li> }</ul>
                  }
                }
              </details>
              <p class="small muted">Lo que no compila no cuenta como avance. Guardian también deshace cualquier cambio que agregue errores nuevos.</p>
            }
          </div>
        }

        <ol class="phases">
          @for (ph of p.phases; track ph.id; let i = $index) {
            <li class="phase" [class]="'phase--' + ph.status">
              <span class="dot" aria-hidden="true">
                @if (ph.status === 'hecho') { <app-icon name="check" [size]="14" /> } @else { {{ i + 1 }} }
              </span>
              <div class="phase__body">
                <div class="phase__top">
                  <strong>{{ ph.title }}</strong>
                  <span class="muted small">{{ ph.done }}/{{ ph.total }}</span>
                </div>
                @if (ph.status === 'en-curso') {
                  <ul class="items">
                    @for (it of ph.items; track it.title) {
                      <li [class.is-done]="it.done"><app-icon [name]="it.done ? 'check' : it.waiting ? 'clock' : 'alert'" [size]="12" /> {{ it.title }}</li>
                    }
                  </ul>
                  @if (ph.next; as n) { <span class="small next">Siguiente: {{ n.title }}</span> }
                }
                @if (ph.validated.length) {
                  <details class="val" [open]="ph.status === 'en-curso'">
                    <summary class="small">Validado por Guardian · {{ ph.validated.length }} cambio(s)</summary>
                    <ul>
                      @for (v of ph.validated; track v.taskId) {
                        <li>
                          <a [routerLink]="['/propuestas', v.taskId]"><strong>{{ v.title }}</strong></a>
                          <span class="muted">{{ outcome(v.outcome) }} · {{ v.controlsOk }}/{{ v.controlsTotal }} controles cumplen{{ v.retries ? ' · ' + v.retries + ' corrección(es) pedidas por Guardian' : '' }}</span>
                          <span class="files">@for (f of v.files; track f) { <code>{{ f }}</code> }</span>
                          @if (v.designRefs.length) { <span class="muted">Diseño seguido: {{ v.designRefs.join(', ') }}</span> }
                        </li>
                      }
                    </ul>
                  </details>
                }
              </div>
            </li>
          }
        </ol>
        <p class="muted small foot">Cada paso pasa por Guardian (arquitectura, seguridad y diseño) y por tu aprobación. Los controles de producción se revisan cuando la base esté lista. <a routerLink="/arquitectura">Ver el plan</a></p>
      </section>
    }
  `,
  styles: `
    :host { display: block; }
    .card { display: grid; gap: var(--space-4); padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    .head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-4); }
    .head__text { flex: 1; min-width: 220px; display: grid; gap: var(--space-1); }
    .now { font-size: var(--font-xl); font-weight: 500; }
    .small { font-size: var(--font-xs); }
    .ring { display: grid; place-items: center; flex: none; width: 72px; height: 72px; border-radius: var(--radius-full); background: conic-gradient(var(--color-primary) calc(var(--p) * 1%), var(--color-surface-alt) 0); }
    .ring strong { display: grid; place-items: center; width: 54px; height: 54px; border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-sm); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 44px; padding: 0 var(--space-6); border: 0; border-radius: var(--radius-full); background: var(--color-navy); color: var(--color-primary-contrast); font-size: var(--font-sm); cursor: pointer; }
    .phases { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .phase { display: flex; gap: var(--space-3); align-items: flex-start; padding: var(--space-3); border-radius: var(--radius-md); }
    .phase--en-curso { background: var(--color-primary-soft); }
    .phase--pendiente { opacity: 0.6; }
    .dot { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); font-weight: 600; }
    .phase--hecho .dot { background: var(--color-success-soft); color: var(--color-success); }
    .phase--en-curso .dot { background: var(--color-primary); color: var(--color-primary-contrast); }
    .phase__body { flex: 1; min-width: 0; display: grid; gap: var(--space-1); }
    .phase__top { display: flex; justify-content: space-between; gap: var(--space-2); font-size: var(--font-sm); }
    .items { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-1); font-size: var(--font-xs); color: var(--color-text-muted); }
    .items li { display: flex; gap: var(--space-1); align-items: center; }
    .items li.is-done { color: var(--color-success); }
    .next { color: var(--color-primary); font-weight: 600; }
    .foot { margin: 0; }
    .run { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-info-soft); font-size: var(--font-sm); }
    .run > span { flex: 1; min-width: 200px; }
    .btn-sm { min-height: 34px; padding: 0 var(--space-3); font-size: var(--font-sm); text-decoration: none; }
    code { font-size: var(--font-xs); }
    .val { font-size: var(--font-xs); }
    .val summary { cursor: pointer; color: var(--color-success); font-weight: 600; }
    .val ul { list-style: none; margin: var(--space-2) 0 0; padding: 0; display: grid; gap: var(--space-2); }
    .val li { display: grid; gap: var(--space-1); padding: var(--space-2); border-radius: var(--radius-sm); background: var(--color-surface); }
    .val a { color: var(--color-text); text-decoration: none; }
    .val .muted { font-size: var(--font-xs); }
    .files { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .files code { padding: 0 var(--space-1); border-radius: var(--radius-sm); background: var(--color-surface-alt); }
    .foot a { color: var(--color-primary); }
    .split { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-4); }
    .compile { display: grid; gap: var(--space-2); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-success-soft); font-size: var(--font-sm); }
    .compile.is-bad { background: var(--color-warning-soft); }
    .compile__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    .compile__head .btn { margin-left: auto; }
    .parts { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .part { display: inline-flex; align-items: center; gap: var(--space-1); padding: var(--space-1) var(--space-2); border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-xs); }
    .part--ok { color: var(--color-success); }
    .part--error { color: var(--color-danger); }
    .errs summary { cursor: pointer; color: var(--color-danger); font-weight: 600; }
    .errs ul { margin: 0 0 var(--space-2); padding-left: var(--space-4); display: grid; gap: var(--space-1); font-size: var(--font-xs); max-height: 280px; overflow: auto; }
    .errs p { margin: var(--space-2) 0 var(--space-1); }
  `,
})
export class BuildProgress {
  private readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  private readonly term = inject(TerminalSession);
  protected readonly b = signal<BuildProgressDto | undefined>(undefined);
  protected readonly currentPhase = () => this.b()?.phases.find((p) => p.id === this.b()?.current);

  constructor() {
    const load = () =>
      this.client
        .pipelineStatus()
        .then((s) => this.b.set(s.build?.active ? s.build : undefined))
        .catch(() => undefined);
    void load();
    const t = setInterval(load, 20_000);
    inject(DestroyRef).onDestroy(() => clearInterval(t));
  }

  protected readonly verifying = signal(false);
  protected readonly verifyError = signal('');
  protected hasErrors(c: NonNullable<BuildProgressDto['compile']>): boolean {
    return c.parts.some((x) => x.status === 'error');
  }
  protected time(iso: string): string {
    return new Date(iso).toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  protected async verify(): Promise<void> {
    this.verifying.set(true);
    this.verifyError.set('');
    try {
      await this.client.verifyCompile();
      const s = await this.client.pipelineStatus();
      this.b.set(s.build?.active ? s.build : undefined);
    } catch (e) {
      this.verifyError.set(resourceError({ error: () => e }));
    } finally {
      this.verifying.set(false);
    }
  }

  protected outcome(o: string): string {
    return o === 'applied' ? 'Aplicado' : o === 'approved' ? 'Aprobado, falta aplicar' : o === 'pending' ? 'Esperando tu decisión' : o;
  }

  protected go(n: BuildNextDto): void {
    if (n.kind === 'terminal' && n.command) {
      if (!this.client.isDesktop) return void this.router.navigate(['/arquitectura']);
      this.term.suggest(n.command);
      void this.router.navigate(['/archivos']);
      return;
    }
    void this.router.navigate(['/nueva'], { queryParams: { tarea: n.task } });
  }
}
