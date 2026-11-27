import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { resourceError, safeResource } from '../core/safe-resource';
import { Router } from '@angular/router';
import type { SkillStatusDto, SkillStepStatusDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';

const STATUS: Record<SkillStepStatusDto['status'], string> = { hecho: 'Hecho', 'en-curso': 'En curso', pendiente: 'Pendiente' };

/**
 * Skills de desarrollo: funcionalidades completas (cuenta, pagos, comunicación, operación)
 * divididas en pasos por facción. Cada paso se construye con contexto acotado y Guardian
 * lo verifica en el código. Diseño según .guardian/design/dashboard/ (tarjetas y listas).
 */
@Component({
  selector: 'app-skills',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <div>
        <h1>Skills</h1>
        <p class="muted">Funcionalidades completas divididas en pasos pequeños. En cada paso la IA recibe solo lo necesario (endpoints, pantallas, datos, seguridad y pruebas) y Guardian rechaza lo que se salga del paso y verifica en el código lo que se construyó.</p>
      </div>
    </header>

    @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }
    @if (notice()) { <p class="badge badge-success" role="status">{{ notice() }}</p> }

    @if (ov(); as o) {
      @if (o.facciones.length) {
        <section class="facs" aria-label="Facciones">
          @for (f of o.facciones; track f.id) {
            <span class="fac"><strong>{{ f.title }}</strong><code>/api/{{ f.id }}</code>@if (f.web) { <code>{{ f.web }}</code> }</span>
          }
        </section>
      } @else {
        <p class="muted small">Este proyecto no está dividido en facciones: los pasos se construyen en su única web y API. Para separar clientes, negocios y administración, elige «Webs por facción + API» en Arquitectura.</p>
      }

      <div class="skills">
        @for (s of o.skills; track s.id) {
          <article class="skill" [class.skill--off]="!s.installed">
            <header class="skill__head">
              <span class="bubble"><app-icon [name]="s.icon" [size]="20" /></span>
              <div class="skill__t">
                <h2>{{ s.title }} @if (s.custom) { <span class="badge">Editado por el equipo</span> }</h2>
                <p class="muted small">{{ s.summary }}</p>
              </div>
              @if (s.installed) {
                <span class="meter" [style.--p]="pct(s)" [attr.aria-label]="s.done + ' de ' + s.total + ' pasos'"><strong>{{ s.done }}/{{ s.total }}</strong></span>
              }
            </header>

            @if (s.installed) {
              <ol class="steps">
                @for (st of s.steps; track st.id; let i = $index) {
                  <li class="step" [class]="'step step--' + st.status">
                    <button type="button" class="step__row" (click)="toggle(s.id + '/' + st.id)" [attr.aria-expanded]="open() === s.id + '/' + st.id">
                      <span class="dot">@if (st.status === 'hecho') { <app-icon name="check" [size]="12" /> } @else { {{ i + 1 }} }</span>
                      <span class="step__t"><strong>{{ st.title }}</strong><span class="muted small">{{ st.summary }}</span></span>
                      <span class="chips">
                        @for (f of st.facciones; track f.id) { <span class="chip" [class.chip--ok]="f.done" [title]="f.done ? 'Verificado en el código' : 'Falta: ' + f.missing.join(', ')">{{ f.id === '_' ? 'API' : f.id }}</span> }
                      </span>
                      <span class="state">{{ label(st.status) }}</span>
                    </button>
                    @if (open() === s.id + '/' + st.id) {
                      <div class="step__body">
                        @for (f of st.facciones; track f.id) {
                          @if (!f.done) { <p class="small"><strong>{{ f.id === '_' ? 'API común' : f.id }}:</strong> falta {{ f.missing.join(' · ') }}</p> }
                        }
                        <p class="muted small">La IA solo puede tocar:</p>
                        <ul class="scope">@for (g of st.scope; track g) { <li><code>{{ g }}</code></li> }</ul>
                        <div class="row">
                          <button type="button" class="pill" (click)="build(st)" [disabled]="st.status === 'hecho'"><app-icon name="spark" [size]="16" /> {{ st.status === 'en-curso' ? 'Completar este paso' : 'Construir este paso' }}</button>
                        </div>
                      </div>
                    }
                  </li>
                }
              </ol>
              <footer class="skill__foot">
                @if (s.done < s.total) {
                  <button type="button" class="pill" [disabled]="busy()" (click)="automate(s)"><app-icon name="bolt" [size]="16" /> Automatizar los {{ s.total - s.done }} pasos que faltan</button>
                } @else { <span class="badge badge-success">Completo y verificado</span> }
                <button type="button" class="link small" [disabled]="busy()" (click)="remove(s)">Quitar del proyecto</button>
              </footer>
            } @else {
              <ul class="preview">@for (st of s.steps; track st.id) { <li>{{ st.title }}</li> }</ul>
              <footer class="skill__foot">
                <button type="button" class="pill" [disabled]="busy() || !client.isDesktop && !client.connected()" (click)="install(s)"><app-icon name="plus" [size]="16" /> Agregar al proyecto</button>
              </footer>
            }
          </article>
        }
      </div>
    } @else if (overview.error()) {
      <p class="load-error" role="alert">
        <app-icon name="alert" [size]="16" /> No se pudo cargar los skills: {{ errorText(overview) }}
        <button type="button" class="load-error__retry" (click)="overview.reload()"><app-icon name="refresh" [size]="14" /> Reintentar</button>
      </p>
    } @else if (overview.isLoading()) {
      <p class="muted">Cargando los skills…</p>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-6); max-width: 1180px; margin: 0 auto; }
    .head h1 { margin-bottom: var(--space-1); }
    .head p { margin: 0; max-width: 820px; }
    .small { font-size: var(--font-xs); }
    .facs { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .fac { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-sm); }
    .fac code { font-size: var(--font-xs); color: var(--color-text-muted); }
    .skills { display: grid; gap: var(--space-4); }
    .skill { display: grid; gap: var(--space-3); padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    .skill--off { opacity: 0.9; }
    .skill__head { display: flex; gap: var(--space-3); align-items: center; }
    .skill__t { flex: 1; min-width: 0; }
    .skill__t h2 { margin: 0; font-size: var(--font-lg); font-weight: 500; display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; }
    .skill__t p { margin: var(--space-1) 0 0; }
    .bubble { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .meter { --p: 0; display: grid; place-items: center; flex: none; width: 52px; height: 52px; border-radius: var(--radius-full); background: conic-gradient(var(--color-success) calc(var(--p) * 1%), var(--color-surface-alt) 0); }
    .meter strong { display: grid; place-items: center; width: 40px; height: 40px; border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-xs); }
    .steps { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-1); }
    .step { border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .step__row { display: flex; align-items: center; gap: var(--space-3); width: 100%; padding: var(--space-2) var(--space-3); border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .step__row:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; border-radius: var(--radius-md); }
    .dot { display: grid; place-items: center; flex: none; width: 24px; height: 24px; border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-xs); }
    .step--hecho .dot { background: var(--color-success-soft); color: var(--color-success); }
    .step--en-curso .dot { background: var(--color-primary-soft); color: var(--color-primary); }
    .step__t { flex: 1; min-width: 0; display: grid; gap: 2px; font-size: var(--font-sm); }
    .chips { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .chip { padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text-muted); font-size: var(--font-xs); }
    .chip--ok { background: var(--color-success-soft); color: var(--color-success); }
    .state { flex: none; min-width: 72px; text-align: right; font-size: var(--font-xs); color: var(--color-text-muted); }
    .step__body { display: grid; gap: var(--space-2); padding: 0 var(--space-3) var(--space-3) calc(var(--space-3) * 2 + 24px); }
    .step__body p { margin: 0; }
    .step__body p { overflow-wrap: anywhere; }
    .scope { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .scope li { min-width: 0; max-width: 100%; }
    .scope code { display: inline-block; max-width: 100%; padding: 0 var(--space-2); border-radius: var(--radius-sm); background: var(--color-surface); font-size: var(--font-xs); overflow-wrap: anywhere; }
    .row, .skill__foot { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
    .skill__foot { justify-content: space-between; }
    .preview { margin: 0; padding-left: var(--space-6); columns: 2; font-size: var(--font-sm); color: var(--color-text-muted); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 40px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-full); background: var(--color-navy); color: var(--color-primary-contrast); font-size: var(--font-sm); cursor: pointer; }
    .pill[disabled] { opacity: 0.6; cursor: default; }
    .link { border: 0; background: none; color: var(--color-text-muted); text-decoration: underline; font: inherit; cursor: pointer; }
    @media (max-width: 720px) { .chips, .state { display: none; } .preview { columns: 1; } }
  `,
})
export class Skills {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  protected readonly overview = safeResource({ params: () => this.client.projectVersion(), loader: () => this.client.skillsOverview() });
  protected readonly ov = computed(() => this.overview.value());
  protected readonly errorText = resourceError;
  protected readonly open = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly notice = signal('');

  protected label(s: SkillStepStatusDto['status']): string {
    return STATUS[s];
  }
  protected pct(s: SkillStatusDto): number {
    return s.total ? Math.round((s.done / s.total) * 100) : 0;
  }
  protected toggle(key: string): void {
    this.open.update((o) => (o === key ? '' : key));
  }
  protected build(st: SkillStepStatusDto): void {
    void this.router.navigate(['/nueva'], { queryParams: { tarea: st.task } });
  }

  private async run(fn: () => Promise<unknown>, ok: string): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      await fn();
      this.notice.set(ok);
      this.overview.reload();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
  protected install(s: SkillStatusDto): Promise<void> {
    return this.run(() => this.client.skillInstall(s.id), `«${s.title}» agregado: sus pasos ya están en el plan de construcción.`);
  }
  protected remove(s: SkillStatusDto): Promise<void> {
    return this.run(() => this.client.skillRemove(s.id), `«${s.title}» quitado (se conserva una copia en .guardian/skills).`);
  }
  protected automate(s: SkillStatusDto): Promise<void> {
    return this.run(() => this.client.automationCreate({ fromSkill: s.id }), `Automatización creada: Guardian prepara un paso de «${s.title}» a la vez y espera tu aprobación en cada uno.`);
  }
}
