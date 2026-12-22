import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { CodeChanges } from '../core/code-changes';
import { safeResource } from '../core/safe-resource';
import { Router, RouterLink } from '@angular/router';
import { GuardianClient } from '../core/guardian-client';
import { ApiDocs } from '../shared/api-docs';
import { ApiLinkPanel } from '../shared/api-link-panel';
import { DbAdminView } from '../shared/db-admin-view';
import { DbModelView } from '../shared/db-model-view';
import { Icon } from '../shared/icon';

type Tab = 'modelo' | 'backend' | 'api' | 'base';
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'modelo', label: 'Modelo de datos', icon: 'layers' },
  { id: 'backend', label: 'Backend', icon: 'server' },
  { id: 'api', label: 'API y webhooks', icon: 'globe' },
  { id: 'base', label: 'Base de datos', icon: 'code' },
];

/**
 * Datos y API: el diseño de la base de datos (desde el esquema de Drizzle), la arquitectura
 * del backend (módulos y endpoints con su estado de pruebas), la documentación OpenAPI tipo
 * Swagger con webhooks y el administrador de la base (local o externa por SSH).
 */
@Component({
  selector: 'app-datos',
  imports: [ApiDocs, ApiLinkPanel, DbAdminView, DbModelView, Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="page">
      <header class="head">
        <div>
          <h1>Datos y API</h1>
          <p class="muted">Diseño de la base de datos, arquitectura del backend, documentación de la API y administración de la base.</p>
        </div>
        @if (skill(); as s) {
          @if (!s.installed) {
            <a class="cta" routerLink="/skills"><app-icon name="spark" [size]="16" /> Instala el skill «API e integraciones»: Swagger, llaves de API y webhooks</a>
          } @else {
            <span class="badge badge-success">Skill API e integraciones · {{ s.done }}/{{ s.total }}</span>
          }
        }
      </header>

      <nav class="tabs" role="tablist" aria-label="Secciones">
        @for (t of tabs; track t.id) {
          <button type="button" role="tab" [class.is-on]="tab() === t.id" [attr.aria-selected]="tab() === t.id" (click)="go(t.id)"><app-icon [name]="t.icon" [size]="16" /> {{ t.label }}</button>
        }
      </nav>

      @switch (tab()) {
        @case ('modelo') {
          @if (model.value(); as m) {
            @if (m.tables.length || m.migrations?.length) {
              <app-db-model-view [model]="m" (openSource)="openSource($event)" (changed)="model.reload()" />
            } @else {
              <div class="empty">
                <app-icon name="layers" [size]="32" />
                <p><strong>Todavía no hay esquema de datos.</strong></p>
                <p class="muted">Guardian lee las tablas de Drizzle (<code>pgTable</code>) y las migraciones SQL de la API. Se crean en la fase «Base de datos» del Progreso o con los skills instalados.</p>
                <a class="btn" routerLink="/progreso">Ver el progreso</a>
              </div>
            }
          } @else if (model.error()) { <p class="note">{{ err(model.error()) }}</p> } @else { <p class="muted">Leyendo el esquema…</p> }
        }
        @case ('backend') {
          <app-api-link-panel (openFile)="openSource($event)" />
          @if (backend.value(); as b) {
            @if (b.modules.length) {
            <h2>Endpoints de la API del proyecto</h2>
            <div class="stats">
              <span><strong>{{ b.totals.modules }}</strong> módulos</span>
              <span><strong>{{ b.totals.endpoints }}</strong> endpoints</span>
              <span><strong>{{ b.totals.protected }}</strong> protegidos</span>
              <span [class.warn]="b.totals.tested < b.totals.endpoints"><strong>{{ b.totals.tested }}</strong> con prueba</span>
              @if (b.globalPrefix) { <span class="muted">Prefijo global /{{ b.globalPrefix }}</span> }
            </div>
            <div class="mods">
              @for (m of b.modules; track m.path + m.name) {
                <section class="mod">
                  <header><strong>{{ m.name }}</strong>@if (m.faccion) { <span class="badge badge-info">{{ m.faccion }}</span> }<span class="muted mono">{{ m.path }}</span></header>
                  <ul>
                    @for (e of m.endpoints; track e.method + e.path) {
                      <li>
                        <span class="method" [attr.data-method]="e.method">{{ e.method }}</span>
                        <button type="button" class="ep" (click)="openSource(e.file + ':' + e.line)">{{ e.path }}</button>
                        @if (e.protected) { <app-icon name="lock" [size]="13" class="muted" /> }
                        <span class="st" [class.st--ok]="e.tested && (!e.protected || e.authTested)">{{ e.tested ? (e.protected && !e.authTested ? 'falta 401/403' : 'probado') : 'sin prueba' }}</span>
                      </li>
                    }
                  </ul>
                </section>
              }
            </div>
            }
          } @else if (backend.error()) { <p class="note">{{ err(backend.error()) }}</p> } @else { <p class="muted">Leyendo la API…</p> }
        }
        @case ('api') {
          @if (api.value(); as d) { <app-api-docs [doc]="d" (openFile)="openSource($event)" /> }
          @else if (api.error()) { <p class="note">{{ err(api.error()) }}</p> } @else { <p class="muted">Generando la documentación…</p> }
        }
        @case ('base') {
          @if (client.isDesktop) { <app-db-admin [popConn]="diagrama()" [popDb]="db()" /> } @else { <p class="note">La base de datos se administra desde la app de escritorio (las credenciales viven en el Llavero de tu computadora).</p> }
        }
      }
    </section>
  `,
  styles: `
    :host { display: block; }
    .page { display: grid; gap: var(--space-4); padding: var(--space-6); max-width: 1400px; margin: 0 auto; }
    .head { display: flex; justify-content: space-between; gap: var(--space-4); align-items: flex-start; flex-wrap: wrap; }
    h1 { margin: 0; font-size: var(--font-2xl); }
    h2 { margin: var(--space-4) 0 var(--space-2); font-size: var(--font-lg); }
    .head p { margin: var(--space-1) 0 0; }
    .cta { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); font-size: var(--font-sm); text-decoration: none; }
    .tabs { display: flex; gap: var(--space-1); flex-wrap: wrap; border-bottom: 1px solid var(--color-border); }
    .tabs button { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border: 0; border-bottom: 2px solid transparent; background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .tabs button.is-on { color: var(--color-primary); border-bottom-color: var(--color-primary); }
    .tabs button:focus-visible { outline: 2px solid var(--color-primary); outline-offset: -2px; }
    .stats { display: flex; flex-wrap: wrap; gap: var(--space-4); align-items: center; font-size: var(--font-sm); }
    .stats .warn strong { color: var(--color-warning); }
    code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-xs); }
    .empty { display: grid; justify-items: center; gap: var(--space-2); padding: var(--space-8); text-align: center; border-radius: var(--radius-lg); background: var(--color-surface-alt); }
    .empty p { margin: 0; max-width: 520px; }
    .note { margin: 0; padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-warning-soft); font-size: var(--font-sm); }
    .mods { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 360px), 1fr)); gap: var(--space-3); }
    .mod { padding: var(--space-3); border-radius: var(--radius-lg); background: var(--color-surface-alt); display: grid; gap: var(--space-2); align-content: start; }
    .mod header { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    .mod header .mono { width: 100%; }
    .mod ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-1); }
    .mod li { display: flex; align-items: center; gap: var(--space-2); font-size: var(--font-sm); }
    .method { flex: none; min-width: 56px; text-align: center; padding: 0 var(--space-1); border-radius: var(--radius-sm); font-size: var(--font-xs); font-weight: 700; background: var(--color-info-soft); color: var(--color-info); }
    .method[data-method='POST'] { background: var(--color-success-soft); color: var(--color-success); }
    .method[data-method='PUT'], .method[data-method='PATCH'] { background: var(--color-warning-soft); color: var(--color-warning); }
    .method[data-method='DELETE'] { background: var(--color-accent-soft); color: var(--color-danger); }
    .ep { flex: 1; min-width: 0; border: 0; background: none; padding: 0; color: var(--color-text); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-xs); text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ep:hover { color: var(--color-primary); }
    .st { flex: none; font-size: var(--font-xs); color: var(--color-warning); }
    .st--ok { color: var(--color-success); }
  `,
})
export class Datos {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  /** /datos?seccion=api */
  readonly seccion = input<string>('');
  /** Ventana independiente del diagrama: id de la conexión y base (nunca credenciales). */
  readonly diagrama = input<string>('');
  readonly db = input<string>('');
  protected readonly tabs = TABS;
  private readonly picked = signal<Tab | undefined>(undefined);
  protected readonly tab = computed<Tab>(() => this.picked() ?? (TABS.some((t) => t.id === this.seccion()) ? (this.seccion() as Tab) : 'modelo'));

  // Se recalcula cuando se aplica o revierte una propuesta (aquí, en el chat o en una cadena).
  protected readonly model = safeResource({ params: () => this.client.codeVersion(), loader: () => this.client.dataModel() });
  protected readonly backend = safeResource({ loader: () => this.client.backendOverview() });
  protected readonly api = safeResource({ loader: () => this.client.openApi() });
  private readonly skills = safeResource({ loader: () => this.client.skillsOverview() });
  protected readonly skill = computed(() => {
    const s = this.skills.value()?.skills.find((x) => x.id === 'api-integraciones');
    return s ? { installed: s.installed, done: s.done, total: s.total } : undefined;
  });

  constructor() {
    inject(CodeChanges).watch(inject(DestroyRef));
  }

  protected go(t: Tab): void {
    this.picked.set(t);
    void this.router.navigate([], { queryParams: { seccion: t }, replaceUrl: true });
  }

  protected openSource(src?: string): void {
    if (!src) return;
    const file = src.replace(/:\d+$/, '');
    void this.router.navigate(['/archivos'], { queryParams: { ruta: file } });
  }

  protected err(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
  }
}
