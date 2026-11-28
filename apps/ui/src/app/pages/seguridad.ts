import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { SecurityOptionsDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { ConfigLink } from '../shared/config-link';

const MODE_LABEL = { siempre: 'Siempre', ruta: 'Por carpeta', detectado: 'Al detectarse' } as const;

/**
 * Opciones de seguridad del proyecto: controles del catálogo y pruebas de endpoints.
 * Cada cambio exige un motivo, queda en la auditoría y crea una versión de Guardian.
 */
@Component({
  selector: 'app-seguridad',
  imports: [FormsModule, Icon, ConfigLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-head">
      <h1>Seguridad del desarrollo</h1>
      <p class="muted">Lo que Guardian exige a cada propuesta de la IA en este proyecto. Los cambios se guardan en <app-config-link path=".guardian/policies/security.yaml" /> y crean una nueva versión.</p>
    </header>

    @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }

    @if (draft(); as d) {
      <section class="panel">
        <header class="panel__head">
          <div>
            <h2><app-icon name="test" [size]="20" /> Pruebas de endpoints</h2>
            <p class="muted">Guardian detecta cada endpoint del código propuesto y rechaza la propuesta si no hay una prueba que lo llame de verdad.</p>
          </div>
        </header>
        <label class="row">
          <input type="checkbox" role="switch" [checked]="d.endpointTesting.enabled" (change)="setEndpoint('enabled', $any($event.target).checked)" />
          <span><strong>Cada endpoint necesita una prueba que lo llame</strong><span class="muted">Método + ruta reales (supertest, inject, fetch); declararlo no basta.</span></span>
        </label>
        <label class="row" [class.is-off]="!d.endpointTesting.enabled">
          <input type="checkbox" role="switch" [disabled]="!d.endpointTesting.enabled" [checked]="d.endpointTesting.requireAuthTests" (change)="setEndpoint('requireAuthTests', $any($event.target).checked)" />
          <span><strong>Endpoints protegidos: prueba 401/403</strong><span class="muted">Un caso sin credenciales que debe ser rechazado.</span></span>
        </label>
      </section>

      <section class="panel">
        <header class="panel__head">
          <div>
            <h2><app-icon name="shield" [size]="20" /> Controles de seguridad</h2>
            <p class="muted">{{ enabledCount() }} de {{ d.controls.length }} activos. Los marcados con candado no se pueden apagar.</p>
          </div>
          @if (client.isDesktop) {
            <button type="button" class="btn" (click)="creating.set(!creating())" [attr.aria-expanded]="creating()"><app-icon name="plus" [size]="16" /> Nuevo control</button>
          }
          <label class="find">
            <app-icon name="search" [size]="16" />
            <input type="search" placeholder="Buscar control…" aria-label="Buscar control" [ngModel]="filter()" (ngModelChange)="filter.set($event)" />
          </label>
        </header>

        @if (creating()) {
          <form class="new" (submit)="$event.preventDefault(); createControl()">
            <p class="muted small">Se crea con el mismo formato que los del catálogo (como SEC-XSS): Guardian inyecta los requisitos en cada tarea que aplique y bloquea las propuestas con código prohibido. Se guarda al final de la política y puedes editarlo después.</p>
            <div class="grid2">
              <label class="field"><span class="field__label">Título</span><input name="ctitle" [ngModel]="nc.title()" (ngModelChange)="nc.title.set($event)" maxlength="120" placeholder="Ej.: Montos de pago calculados en el servidor" required /></label>
              <label class="field"><span class="field__label">Id (opcional)</span><input name="cid" [ngModel]="nc.id()" (ngModelChange)="nc.id.set($event)" maxlength="34" placeholder="SEC-PAGOS" /></label>
            </div>
            <fieldset class="field">
              <legend class="field__label">Cuándo aplica</legend>
              <label class="row"><input type="checkbox" [checked]="nc.always()" (change)="nc.always.set($any($event.target).checked)" /> <span><strong>A todo el código</strong><span class="muted">Como SEC-INPUT: en cada archivo de código.</span></span></label>
              <div class="grid2">
                <label class="field"><span class="field__label">En estas rutas (una por línea)</span><textarea name="cpaths" rows="2" [ngModel]="nc.paths()" (ngModelChange)="nc.paths.set($event)" placeholder="src/payments/**"></textarea></label>
                <label class="field"><span class="field__label">Cuando aparezca (regex, una por línea)</span><textarea name="ctrig" rows="2" class="mono" [ngModel]="nc.triggers()" (ngModelChange)="nc.triggers.set($event)" placeholder="amount|monto|price"></textarea></label>
              </div>
            </fieldset>
            <label class="field"><span class="field__label">Qué debe cumplir el código (un requisito por línea)</span><textarea name="creq" rows="3" [ngModel]="nc.requirements()" (ngModelChange)="nc.requirements.set($event)" placeholder="El monto se calcula en el servidor; nunca se acepta del cliente." required></textarea></label>
            <fieldset class="field">
              <legend class="field__label">Código prohibido (bloquea la propuesta)</legend>
              @for (f of nc.forbid(); track $index) {
                <div class="pat">
                  <input class="mono" [name]="'fp' + $index" [ngModel]="f.pattern" (ngModelChange)="setForbid($index, 'pattern', $event)" placeholder="regex, p. ej. body\.amount" aria-label="Patrón prohibido" />
                  <input [name]="'fm' + $index" [ngModel]="f.message" (ngModelChange)="setForbid($index, 'message', $event)" placeholder="Mensaje: el monto no puede venir del body" aria-label="Mensaje" />
                  <button type="button" class="btn" (click)="removeForbid($index)" aria-label="Quitar patrón">✕</button>
                </div>
              }
              <button type="button" class="btn btn-ghost" (click)="addForbid()"><app-icon name="plus" [size]="14" /> Agregar patrón prohibido</button>
            </fieldset>
            @if (ncError()) { <p class="badge badge-danger" role="alert">{{ ncError() }}</p> }
            <div class="actions">
              <button type="button" class="btn" (click)="creating.set(false)">Cancelar</button>
              <button type="submit" class="btn btn-primary" [disabled]="busy() || nc.title().trim().length < 3 || !nc.requirements().trim()">Crear control</button>
            </div>
          </form>
        }
        @if (created(); as c) {
          <p class="badge badge-success" role="status">Control {{ c.id }} creado en <app-config-link [path]="c.path" [key]="c.id" />. Ya se aplica a las propuestas.</p>
        }

        <ul class="controls" role="list">
          @for (c of visible(); track c.id) {
            <li class="control" [class.is-off]="!c.enabled">
              <label class="control__head">
                <input type="checkbox" role="switch" [checked]="c.enabled" [disabled]="c.locked" (change)="setControl(c.id, $any($event.target).checked)" [attr.aria-label]="c.title" />
                <span class="control__title"><strong>{{ c.title }}</strong><span class="muted">{{ c.id }} · {{ mode[c.mode] }}</span></span>
                @if (c.locked) { <app-icon name="lock" [size]="16" /> }
              </label>
              <details>
                <summary class="muted">Qué exige</summary>
                <ul class="reqs">
                  @for (r of c.requirements; track $index) { <li>{{ r }}</li> }
                </ul>
              </details>
            </li>
          }
        </ul>
      </section>

      @if (dirty()) {
        <form class="panel save" (submit)="$event.preventDefault(); save()">
          <label class="field">
            <span class="field__label">Motivo del cambio (queda en la auditoría y en la versión)</span>
            <input name="reason" [ngModel]="reason()" (ngModelChange)="reason.set($event)" minlength="10" maxlength="500" placeholder="Ej.: este proyecto no recibe webhooks" required />
          </label>
          <div class="actions">
            <button type="button" class="btn" (click)="reset()">Descartar</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy() || reason().trim().length < 10">
              <app-icon name="save" [size]="18" /> Guardar y crear versión
            </button>
          </div>
        </form>
      }
      @if (saved()) { <p class="badge badge-success" role="status">Guardado. Versión de Guardian {{ saved() }}.</p> }
    } @else if (!error()) {
      <p class="muted">Cargando…</p>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-6); max-width: 960px; margin: 0 auto; }
    .page-head h1 { margin-bottom: var(--space-2); }
    .panel { display: grid; gap: var(--space-4); padding: var(--space-6); border-radius: var(--radius-lg); background: var(--color-surface); box-shadow: 0 8px 24px var(--color-shadow-soft); }
    .panel__head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--space-3); }
    .panel__head h2 { display: flex; align-items: center; gap: var(--space-2); margin-bottom: var(--space-1); }
    .panel__head p { margin: 0; }
    .row, .control__head { display: flex; align-items: center; gap: var(--space-3); min-height: 44px; cursor: pointer; }
    .row > span, .control__title { display: grid; flex: 1; }
    input[type='checkbox'] { flex: none; width: 20px; height: 20px; accent-color: var(--color-primary); }
    .is-off { opacity: 0.6; }
    .find { display: flex; align-items: center; gap: var(--space-2); padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-sm); color: var(--color-text-muted); }
    .find:focus-within { border-color: var(--color-primary); }
    .find input { min-height: 40px; border: 0; background: transparent; color: var(--color-text); font-size: var(--font-sm); }
    .find input:focus-visible { outline: none; }
    .controls { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: var(--space-3); margin: 0; padding: 0; list-style: none; }
    .control { display: grid; gap: var(--space-2); padding: var(--space-3) var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); }
    .control summary { cursor: pointer; }
    .reqs { margin: var(--space-2) 0 0; padding-left: var(--space-4); font-size: var(--font-sm); }
    .reqs li { margin-bottom: var(--space-1); }
    .save { position: sticky; bottom: var(--space-4); }
    .field { display: grid; gap: var(--space-2); }
    .field__label { font-size: var(--font-sm); color: var(--color-text-muted); }
    .field input { min-height: 44px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font-size: var(--font-base); }
    .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-2); }
    .new { display: grid; gap: var(--space-3); padding: var(--space-4); border: 1px dashed var(--color-primary); border-radius: var(--radius-md); background: var(--color-primary-soft); }
    .new fieldset { border: 0; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .new textarea { padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); resize: vertical; }
    .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: var(--space-3); }
    .pat { display: grid; grid-template-columns: 1fr 1.4fr auto; gap: var(--space-2); }
    .pat input { min-height: 40px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font-size: var(--font-sm); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .small { font-size: var(--font-xs); margin: 0; }
    @media (max-width: 600px) { .pat { grid-template-columns: 1fr; } }
  `,
})
export class Seguridad {
  protected readonly client = inject(GuardianClient);
  /** Formulario de control propio. */
  protected readonly creating = signal(false);
  protected readonly nc = {
    title: signal(''),
    id: signal(''),
    always: signal(false),
    paths: signal(''),
    triggers: signal(''),
    requirements: signal(''),
    forbid: signal<{ pattern: string; message: string }[]>([{ pattern: '', message: '' }]),
  };
  protected readonly ncError = signal('');
  protected readonly created = signal<{ id: string; path: string } | undefined>(undefined);
  protected readonly mode = MODE_LABEL;
  private readonly original = signal<SecurityOptionsDto | undefined>(undefined);
  protected readonly draft = signal<SecurityOptionsDto | undefined>(undefined);
  protected readonly filter = signal('');
  protected readonly reason = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly saved = signal('');

  protected readonly enabledCount = computed(() => this.draft()?.controls.filter((c) => c.enabled).length ?? 0);
  protected readonly visible = computed(() => {
    const q = this.filter().trim().toLowerCase();
    const list = this.draft()?.controls ?? [];
    return q ? list.filter((c) => `${c.id} ${c.title}`.toLowerCase().includes(q)) : list;
  });
  protected readonly dirty = computed(() => JSON.stringify(this.draft()) !== JSON.stringify(this.original()));

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const o = await this.client.securityOptions();
      this.original.set(o);
      this.draft.set(structuredClone(o));
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  private lines(v: string): string[] {
    return v.split('\n').map((x) => x.trim()).filter(Boolean);
  }
  protected setForbid(i: number, key: 'pattern' | 'message', value: string): void {
    this.nc.forbid.update((xs) => xs.map((x, j) => (j === i ? { ...x, [key]: value } : x)));
  }
  protected addForbid(): void {
    this.nc.forbid.update((xs) => [...xs, { pattern: '', message: '' }]);
  }
  protected removeForbid(i: number): void {
    this.nc.forbid.update((xs) => xs.filter((_, j) => j !== i));
  }

  /** Crea el control en la política (mismo formato que el catálogo) y recarga la lista. */
  protected async createControl(): Promise<void> {
    this.busy.set(true);
    this.ncError.set('');
    this.created.set(undefined);
    try {
      const r = await this.client.workspace.createControl({
        title: this.nc.title().trim(),
        id: this.nc.id().trim() || undefined,
        always: this.nc.always(),
        appliesToPaths: this.lines(this.nc.paths()),
        triggers: this.lines(this.nc.triggers()),
        requirements: this.lines(this.nc.requirements()),
        forbid: this.nc.forbid().filter((f) => f.pattern.trim()),
      });
      this.created.set({ id: r.id, path: r.path });
      this.creating.set(false);
      for (const k of ['title', 'id', 'paths', 'triggers', 'requirements'] as const) this.nc[k].set('');
      this.nc.always.set(false);
      this.nc.forbid.set([{ pattern: '', message: '' }]);
      await this.load();
    } catch (e) {
      this.ncError.set((e as Error).message.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
    } finally {
      this.busy.set(false);
    }
  }

  protected setControl(id: string, enabled: boolean): void {
    this.saved.set('');
    this.draft.update((d) => d && { ...d, controls: d.controls.map((c) => (c.id === id ? { ...c, enabled } : c)) });
  }

  protected setEndpoint(key: 'enabled' | 'requireAuthTests', value: boolean): void {
    this.saved.set('');
    this.draft.update((d) => d && { ...d, endpointTesting: { ...d.endpointTesting, [key]: value } });
  }

  protected reset(): void {
    const o = this.original();
    this.draft.set(o && structuredClone(o));
    this.reason.set('');
  }

  protected async save(): Promise<void> {
    const d = this.draft();
    if (!d) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const r = await this.client.setSecurityOptions({
        disabledControls: d.controls.filter((c) => !c.enabled).map((c) => c.id),
        endpointTesting: d.endpointTesting,
        reason: this.reason().trim(),
      });
      const { version, ...opts } = r;
      this.original.set(opts);
      this.draft.set(structuredClone(opts));
      this.reason.set('');
      this.saved.set(version);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
