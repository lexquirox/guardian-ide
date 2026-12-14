import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { safeResource } from '../core/safe-resource';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import type { AssessmentDto } from '@guardian/contracts';
import { WorkState, workBusy } from '../shared/work-state';
import { CodeChanges } from '../core/code-changes';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';

/**
 * Adecuación de un proyecto existente al concepto de Guardian:
 * diagnóstico de todo el código, mejoras sugeridas como tareas y versiones de su .guardian.
 * Diseño según .guardian/design/dashboard/dashboard.md (tarjetas, listas con icono circular).
 */
@Component({
  selector: 'app-adecuacion',
  imports: [FormsModule, Icon, RouterLink, WorkState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <div>
        <h1>Adecuación del proyecto</h1>
        <p class="muted">
          {{ client.project().name ?? 'Proyecto' }}{{ stack() ? ' · ' + stack() : '' }} ·
          Guardian v{{ versions.value()?.current ?? '—' }}
          @if (auto()) {
            <span class="auto" role="status">· {{ running() ? 'Actualizando con los cambios aplicados…' : 'Actualizado con los cambios aplicados' }}</span>
          }
        </p>
      </div>
      <button class="pill" type="button" (click)="run()" [disabled]="running()">
        <app-icon name="shield" [size]="18" /> {{ running() ? 'Analizando…' : (result() ? 'Analizar de nuevo' : 'Analizar proyecto') }}
      </button>
    </header>

    @if (client.project().initialized) {
      <p class="notice"><app-icon name="check" [size]="18" /> Guardian se preparó en este proyecto (versión 1.0.0). Tu código no se modificó.</p>
    }

    @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }

    @if (result(); as a) {
      <section class="summary">
        <article class="card-xl score" [class]="'score--' + level()">
          <span class="ring" [style.--p]="a.score" aria-hidden="true"><strong>{{ a.score }}</strong></span>
          <div>
            <span class="muted">Puntuación de adecuación</span>
            <strong class="score__title">{{ level() === 'ok' ? 'Muy bien alineado' : level() === 'warn' ? 'Necesita ajustes' : 'Requiere adecuación' }}</strong>
            <span class="muted">{{ a.createdAt.slice(0, 16).replace('T', ' ') }}{{ a.truncated ? ' · análisis parcial' : '' }}</span>
          </div>
        </article>
        <article class="card-xl stat"><span class="bubble tone-info"><app-icon name="layers" [size]="20" /></span><strong>{{ a.filesScanned }}</strong><span class="muted">archivos analizados</span></article>
        <article class="card-xl stat"><span class="bubble tone-warning"><app-icon name="alert" [size]="20" /></span><strong>{{ a.filesWithIssues }}</strong><span class="muted">con hallazgos</span></article>
        <article class="card-xl stat"><span class="bubble tone-accent"><app-icon name="chart" [size]="20" /></span><strong>{{ a.findings }}</strong><span class="muted">hallazgos</span></article>
      </section>

      <div class="grid">
        <section class="card-xl">
          <h2>Mejoras sugeridas <span class="count">{{ a.groups.length }}</span></h2>
          <ul class="list">
            @for (g of a.groups; track g.code) {
              <li class="item">
                <span class="bubble" [class]="g.code.startsWith('design:') ? 'tone-accent' : 'tone-warning'"><app-icon [name]="g.code.startsWith('design:') ? 'eye' : 'shield'" [size]="18" /></span>
                <details class="item__body">
                  <summary><strong>{{ g.label }}</strong><span class="muted">{{ g.count }} en {{ g.files.length }} archivo(s)</span></summary>
                  <ul class="files">@for (f of g.files.slice(0, 20); track f) { <li><code>{{ f }}</code></li> }</ul>
                </details>
                <span class="item__act">
                  <app-work-state [status]="work()[g.task]" />
                  @if (!busy(work()[g.task])) { <button class="btn btn-sm" type="button" (click)="createTask(g.task)">{{ work()[g.task] ? 'Encargar de nuevo' : 'Crear tarea' }} <app-icon name="arrow" [size]="16" /></button> }
                </span>
              </li>
            } @empty {
              <li class="empty"><span class="bubble tone-success"><app-icon name="check" [size]="18" /></span> Sin hallazgos: el código ya cumple tus reglas.</li>
            }
          </ul>
        </section>

        <div class="side">
          <section class="card-xl">
            <h2>Archivos con más hallazgos</h2>
            <ul class="rows">
              @for (f of a.topFiles; track f.file) {
                <li><code>{{ f.file }}</code><span class="badge">{{ f.count }}</span></li>
              } @empty { <li class="muted">Ninguno.</li> }
            </ul>
          </section>

          @if (a.integrity; as it) {
            <section class="card-xl">
              <h2>Conexión del app</h2>
              <p class="muted">
                @if (it.clients.length) { App que llama a esta API: <code>{{ it.clients.join(', ') }}</code>. }
                @else { No encontré un app cliente junto al proyecto: las cabeceras y llamadas del cliente no se pudieron cruzar. }
              </p>
              @if (it.blocking) { <p class="integrity__warn"><app-icon name="alert" [size]="14" /> {{ it.blocking }} hallazgo(s) impiden arrancar o usar el app: la puntuación queda limitada hasta corregirlos.</p> }
              <ul class="rows">
                @for (f of it.findings.slice(0, 10); track f.code + f.file + (f.line ?? 0)) {
                  <li>
                    @if (f.file.startsWith('../')) { <code>{{ f.file }}{{ f.line ? ':' + f.line : '' }}</code> }
                    @else { <a [routerLink]="['/archivos']" [queryParams]="{ ruta: f.file }"><code>{{ f.file }}{{ f.line ? ':' + f.line : '' }}</code></a> }
                    <span class="muted">{{ f.message }}</span>
                  </li>
                } @empty { <li class="muted">Rutas, módulos, paquetes y CORS coherentes con el resto del app.</li> }
              </ul>
            </section>
          }

          @if (a.endpoints; as ep) {
            <section class="card-xl">
              <h2>Endpoints probados</h2>
              <p class="muted">{{ ep.tested }} de {{ ep.total }} endpoints tienen una prueba que los llama.</p>
              <ul class="rows">
                @for (u of ep.untested.slice(0, 8); track u.endpoint + u.file) {
                  <li><a [routerLink]="['/archivos']" [queryParams]="{ ruta: u.file }"><code>{{ u.endpoint }}</code></a><span class="badge badge-danger">sin prueba</span></li>
                }
                @for (u of ep.missingAuthTests.slice(0, 5); track u.endpoint + u.file) {
                  <li><a [routerLink]="['/archivos']" [queryParams]="{ ruta: u.file }"><code>{{ u.endpoint }}</code></a><span class="badge">sin 401/403</span></li>
                }
                @if (!ep.untested.length && !ep.missingAuthTests.length) { <li class="muted">Todos los endpoints tienen pruebas.</li> }
              </ul>
            </section>
          }

          <section class="card-xl">
            <h2>Sin reglas de negocio</h2>
            <p class="muted">Carpetas con código que ninguna regla BR cubre. Créalas en Archivos → sección Guardian → Reglas de negocio (+), o en <code>.guardian/rules/</code>.</p>
            <div class="chips">
              @for (z of a.uncoveredFolders; track z.folder) { <span class="chip">{{ z.folder }} · {{ z.files }}</span> }
            </div>
          </section>
        </div>
      </div>
    } @else if (!running()) {
      <section class="card-xl intro">
        <span class="bubble tone-info big"><app-icon name="shield" [size]="28" /></span>
        <h2>Diagnostica tu código existente</h2>
        <p class="muted">Guardian revisa todo el proyecto con tus mismas reglas (seguridad, secretos, patrones inseguros y diseño), sin modificar nada, y convierte cada hallazgo en una tarea de mejora.</p>
      </section>
    }

    <section class="card-xl versions">
      <header class="versions__head">
        <div>
          <h2>Versiones de Guardian</h2>
          <p class="muted">Cada versión guarda la política, las reglas, el diseño y las plantillas de este proyecto. Cada tarea y cada commit quedan ligados a su versión.</p>
        </div>
        <span class="badge" [class.badge-warn]="versions.value()?.pendingChanges">{{ versions.value()?.pendingChanges ? 'Cambios sin guardar' : 'Al día' }}</span>
      </header>
      <form class="save" (submit)="$event.preventDefault(); save()">
        <input [(ngModel)]="note" name="note" placeholder="Nota de la versión (ej.: reglas de pagos y diseño del catálogo)" aria-label="Nota de la versión" />
        <button class="pill" type="submit" [disabled]="saving()">{{ saving() ? 'Guardando…' : 'Guardar versión' }}</button>
      </form>
      @if (saveMsg()) { <p class="muted">{{ saveMsg() }}</p> }
      <ol class="timeline">
        @for (v of timeline(); track v.version) {
          <li>
            <span class="dot" [class.dot--current]="v.version === versions.value()?.current"></span>
            <strong>v{{ v.version }}</strong>
            <span class="muted">{{ v.createdAt.slice(0, 16).replace('T', ' ') }} · {{ v.note }} · {{ v.files.length }} archivos</span>
          </li>
        }
      </ol>
    </section>
  `,
  styles: `
    .item__act { display: inline-flex; flex-direction: column; align-items: flex-end; gap: var(--space-1); }
    .integrity__warn { display: flex; align-items: center; gap: var(--space-2); margin: 0 0 var(--space-2); color: var(--color-danger); font-size: var(--font-sm); }
    .auto { color: var(--color-success); }
    :host { display: grid; gap: var(--space-6); max-width: 1180px; margin: 0 auto; }
    .head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: var(--space-4); }
    .head h1 { margin-bottom: var(--space-1); }
    .head p { margin: 0; }
    h2 { font-size: var(--font-lg); font-weight: 500; margin: 0 0 var(--space-3); }
    .count { font-size: var(--font-sm); color: var(--color-success); }
    .card-xl { padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 44px; padding: 0 var(--space-6); border: 0; border-radius: var(--radius-full); background: var(--color-navy); color: var(--color-primary-contrast); font-size: var(--font-sm); cursor: pointer; text-decoration: none; transition: transform var(--dur-fast) var(--ease-standard); }
    .pill:active:not([disabled]) { transform: scale(0.97); }
    .pill[disabled] { opacity: 0.6; cursor: wait; }
    .notice { display: flex; align-items: center; gap: var(--space-2); margin: 0; padding: var(--space-3) var(--space-4); border-radius: var(--radius-md); background: var(--color-success-soft); color: var(--color-success); }

    .summary { display: grid; gap: var(--space-3); grid-template-columns: repeat(3, 1fr); }
    .score { grid-column: 1 / -1; display: flex; align-items: center; gap: var(--space-6); }
    .score > div { display: grid; gap: var(--space-1); }
    .score__title { font-size: var(--font-xl); font-weight: 500; }
    .ring {
      --c: var(--color-success);
      display: grid;
      place-items: center;
      flex: none;
      width: 112px;
      height: 112px;
      border-radius: var(--radius-full);
      background: conic-gradient(var(--c) calc(var(--p) * 1%), var(--color-surface-alt) 0);
    }
    .ring strong { display: grid; place-items: center; width: 84px; height: 84px; border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-2xl); font-weight: 500; }
    .score--warn .ring { --c: var(--color-warning); }
    .score--bad .ring { --c: var(--color-danger); }
    .stat { display: grid; gap: var(--space-1); justify-items: start; }
    .stat { padding: var(--space-4); }
    .stat strong { font-size: var(--font-xl); font-weight: 500; }

    .bubble { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: var(--radius-full); }
    .bubble.big { width: 64px; height: 64px; }
    .tone-info { background: var(--color-info-soft); color: var(--color-info); }
    .tone-warning { background: var(--color-warning-soft); color: var(--color-warning); }
    .tone-accent { background: var(--color-accent-soft); color: var(--color-accent); }
    .tone-success { background: var(--color-success-soft); color: var(--color-success); }

    .grid { display: grid; gap: var(--space-4); }
    .side { display: grid; gap: var(--space-4); align-content: start; }
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .item { display: flex; align-items: flex-start; gap: var(--space-3); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .item__body { flex: 1; min-width: 0; }
    .item__body summary { display: grid; gap: var(--space-1); cursor: pointer; list-style: none; }
    .item__body summary::-webkit-details-marker { display: none; }
    .files { margin: var(--space-2) 0 0; padding-left: var(--space-4); font-size: var(--font-xs); }
    .btn-sm { min-height: 36px; padding: 0 var(--space-3); font-size: var(--font-sm); flex: none; }
    .empty { display: flex; align-items: center; gap: var(--space-3); }
    .rows { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .rows li { display: flex; justify-content: space-between; gap: var(--space-2); align-items: center; font-size: var(--font-sm); }
    .rows code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chips { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .chip { padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--color-info-soft); color: var(--color-info); font-size: var(--font-xs); }
    .intro { display: grid; justify-items: center; gap: var(--space-2); text-align: center; }
    .intro p { max-width: 560px; }
    code { font-size: var(--font-xs); }

    .versions { display: grid; gap: var(--space-4); }
    .versions__head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--space-3); }
    .versions__head p { margin: 0; max-width: 640px; }
    .badge-warn { background: var(--color-warning-soft); color: var(--color-text); }
    .save { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .save input { flex: 1 1 280px; border-radius: var(--radius-full); }
    .timeline { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-3); }
    .timeline li { display: grid; grid-template-columns: auto auto 1fr; align-items: center; gap: var(--space-3); font-size: var(--font-sm); }
    .dot { width: 12px; height: 12px; border-radius: var(--radius-full); background: var(--color-border); }
    .dot--current { background: var(--color-success); }

    @media (min-width: 720px) {
      .summary { grid-template-columns: 2fr 1fr 1fr 1fr; gap: var(--space-4); }
      .score { grid-column: auto; }
      .stat { padding: var(--space-6); }
      .stat strong { font-size: var(--font-2xl); }
    }
    @media (min-width: 1100px) {
      .grid { grid-template-columns: 3fr 2fr; }
    }
  `,
})
export class Adecuacion {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);

  protected readonly result = signal<AssessmentDto | undefined>(undefined);
  /** Trabajo ya encargado para cada sugerencia (desde aquí u otra sección). */
  private readonly workRes = safeResource({
    params: () => ({ tasks: (this.result()?.groups ?? []).map((g) => g.task), v: this.client.codeVersion() }),
    loader: ({ params }) => this.client.workStatus(params.tasks),
  });
  protected readonly work = computed(() => this.workRes.value() ?? {});
  protected readonly busy = workBusy;
  protected readonly running = signal(false);
  protected readonly error = signal('');
  protected readonly versions = safeResource({ loader: () => this.client.guardianVersions() });
  protected readonly note = signal('');
  protected readonly saving = signal(false);
  protected readonly saveMsg = signal('');

  protected readonly stack = computed(() => (this.client.project().stack ?? []).join(', '));
  protected readonly level = computed(() => {
    const s = this.result()?.score ?? 0;
    return s >= 80 ? 'ok' : s >= 50 ? 'warn' : 'bad';
  });
  protected readonly timeline = computed(() => [...(this.versions.value()?.versions ?? [])].reverse().slice(0, 12));

  /** El último análisis lo disparó un cambio aplicado (no el botón). */
  protected readonly auto = signal(false);
  private again = false;

  constructor() {
    // Al llegar recién preparado, el diagnóstico corre solo.
    if (this.client.project().initialized) void this.run();
    // Cada propuesta aplicada o revertida (aquí, en el chat o en una cadena) vuelve a analizar.
    inject(CodeChanges).watch(inject(DestroyRef));
    let first = true;
    effect(() => {
      this.client.codeVersion();
      if (first) {
        first = false;
        return;
      }
      untracked(() => {
        if (this.client.project().initialized) void this.run(true);
      });
    });
  }

  async run(auto = false): Promise<void> {
    // Si ya está analizando, se repite al terminar para incluir el cambio más reciente.
    if (this.running()) {
      this.again = true;
      return;
    }
    this.running.set(true);
    this.auto.set(auto);
    this.error.set('');
    try {
      this.result.set(await this.client.assessProject());
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.running.set(false);
    }
    if (this.again) {
      this.again = false;
      void this.run(true);
    }
  }

  createTask(task: string): void {
    void this.router.navigate(['/nueva'], { queryParams: { tarea: task } });
  }

  async save(): Promise<void> {
    this.saving.set(true);
    try {
      const r = await this.client.saveGuardianVersion(this.note().trim() || undefined);
      this.saveMsg.set(r.changed ? `Guardada la versión ${r.version}.` : `Sin cambios desde la versión ${r.version}.`);
      this.note.set('');
      this.versions.reload();
    } catch (e) {
      this.saveMsg.set((e as Error).message);
    } finally {
      this.saving.set(false);
    }
  }
}
