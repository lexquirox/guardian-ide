import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { resourceError, safeResource } from '../core/safe-resource';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { COLOR_PRESETS, type DesignOverviewDto, type DesignRefDto, type DesignSetupDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { DesignForm } from '../shared/design-form';
import { DesignReferences } from '../shared/design-references';
import { Icon } from '../shared/icon';
import { StyleGuide } from '../shared/style-guide';

const MAIN_COLORS = ['primary', 'primary-soft', 'primary-strong', 'accent', 'surface', 'surface-alt', 'text', 'text-muted', 'border', 'success', 'warning', 'danger'];

/**
 * Diseño del proyecto: marca, colores, forma, tipografía y pantallas con sus referencias.
 * Para proyectos nuevos o existentes; todo queda en .guardian/design/ y Guardian lo exige.
 * Diseño de la página según .guardian/design/dashboard/ (tarjetas y listas).
 */
@Component({
  selector: 'app-diseno',
  imports: [DesignForm, DesignReferences, FormsModule, Icon, StyleGuide],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <div>
        <h1>Diseño</h1>
        <p class="muted">Marca, colores, tipografía y pantallas que la IA debe seguir. Lo que no siga este diseño, Guardian lo rechaza.</p>
      </div>
      <div class="head__actions">
        @if (ov()?.exists && !editing()) {
          <button class="btn" type="button" (click)="edit()"><app-icon name="settings" [size]="16" /> Editar marca y pantallas</button>
          <button class="pill" type="button" (click)="apply()"><app-icon name="spark" [size]="18" /> Pedir a la IA que lo aplique</button>
        }
      </div>
    </header>

    @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }

    @if (!editing() && !overview.isLoading()) {
      <app-design-references [overview]="ov()" (changed)="overview.reload()" />
    }

    @if (editing()) {
      <app-design-form [(value)]="form" [existingLogo]="ov()?.brand?.logo" />
      <footer class="actions">
        @if (ov()?.exists) { <button class="btn" type="button" (click)="editing.set(false)">Cancelar</button> }
        <button class="pill" type="button" [disabled]="busy()" (click)="save()">{{ busy() ? 'Guardando…' : 'Guardar diseño' }}</button>
      </footer>
    } @else if (ov(); as o) {
      @if (!o.exists) {
        <section class="card-xl intro">
          <span class="bubble tone-accent big"><app-icon name="spark" [size]="28" /></span>
          <h2>Define la marca, los colores y las pantallas</h2>
          <p class="muted">Define la marca, los colores y las pantallas (login, registro, dashboard…). La IA las recibe en cada tarea y Guardian bloquea colores, tamaños o pantallas que no sigan el diseño.</p>
          <button class="pill" type="button" (click)="start()">Definir el diseño</button>
        </section>
      } @else {
        <section class="card-xl">
          <div class="brand">
            <div>
              <h2>{{ o.brand?.name ?? 'Marca' }}</h2>
              <p class="muted small">
                {{ o.brand?.themes === 'ambos' ? 'Claro y oscuro' : o.brand?.themes === 'oscuro' ? 'Solo oscuro' : 'Solo claro' }} · esquinas {{ o.brand?.shape ?? 'suaves' }}
                · texto {{ o.brand?.font ?? 'del sistema' }}
              </p>
            </div>
            @if (logo(); as l) { <img class="logo" [src]="l" alt="Logo" /> }
          </div>
          <div class="swatches">
            @for (c of mainColors(); track c.key) {
              <div class="sw"><span class="sw__dot" [style.--sw]="c.value"></span><span class="small">{{ c.key }}</span><code class="small">{{ c.value }}</code></div>
            }
          </div>
          @if (ownRules().length) {
            <h3>Reglas del equipo</h3>
            <ul class="rules">@for (r of ownRules(); track r) { <li>{{ r }}</li> }</ul>
          }
        </section>

        <section class="card-xl">
          <div class="guide-head">
            <h2>Cómo luce</h2>
            <div class="seg" role="radiogroup" aria-label="Vista">
              <button type="button" role="radio" [attr.aria-checked]="view() === 'ambas'" [class.is-on]="view() === 'ambas'" (click)="view.set('ambas')">Móvil y escritorio</button>
              <button type="button" role="radio" [attr.aria-checked]="view() === 'movil'" [class.is-on]="view() === 'movil'" (click)="view.set('movil')">Móvil</button>
              <button type="button" role="radio" [attr.aria-checked]="view() === 'escritorio'" [class.is-on]="view() === 'escritorio'" (click)="view.set('escritorio')">Escritorio</button>
            </div>
            @if (o.dark) {
              <div class="seg" role="radiogroup" aria-label="Tema">
                <button type="button" role="radio" [attr.aria-checked]="!dark()" [class.is-on]="!dark()" (click)="dark.set(false)">Claro</button>
                <button type="button" role="radio" [attr.aria-checked]="dark()" [class.is-on]="dark()" (click)="dark.set(true)">Oscuro</button>
              </div>
            }
          </div>
          <p class="muted small">Vista previa que dibuja Guardian con los tokens del proyecto y su patrón recomendado: es la referencia que siguen la IA y las revisiones, no tu app. Tu app se ve así cuando la IA construye sus pantallas.</p>
          @if (o.appPlaceholder) {
            <div class="gap" role="status">
              <app-icon name="alert" [size]="18" />
              <div>
                <strong>Tu app todavía muestra la página de ejemplo de Angular</strong>
                <p class="small">Por eso al ejecutarla ves «Hello, web» y no este diseño: hasta ahora solo se aplicaron los colores y los tokens. Pide a la IA que construya la estructura, los componentes y la pantalla principal con este diseño y tus referencias.</p>
              </div>
              <button class="pill" type="button" (click)="apply()"><app-icon name="spark" [size]="16" /> Construir la app con este diseño</button>
            </div>
          }
          <div class="guide" [class.guide--both]="view() === 'ambas'">
            @if (view() !== 'escritorio') { <app-style-guide view="movil" [colors]="guideColors()" [radii]="o.radii" [font]="o.fonts['body'] ?? 'system-ui, sans-serif'" [headingFont]="o.fonts['heading']" [logo]="logo()" [name]="o.brand?.name" /> }
            @if (view() !== 'movil') { <app-style-guide view="escritorio" [colors]="guideColors()" [radii]="o.radii" [font]="o.fonts['body'] ?? 'system-ui, sans-serif'" [headingFont]="o.fonts['heading']" [logo]="logo()" [name]="o.brand?.name" /> }
          </div>
        </section>

        <section class="card-xl">
          <h2>Pantallas <span class="count">{{ o.screens.length }}</span></h2>
          <div class="screens">
            @for (s of o.screens; track s.kind) {
              <article class="screen">
                <header class="screen__head">
                  <strong>{{ s.title }}</strong>
                  <span class="badge" [class.badge-success]="images(s.refs).length" [class.badge-warn]="!images(s.refs).length">{{ images(s.refs).length ? images(s.refs).length + ' imagen(es)' : 'Solo descripción' }}</span>
                </header>
                @if (s.summary) { <p class="muted small">{{ s.summary }}</p> }
                <div class="thumbs">
                  @for (r of images(s.refs); track r.path) {
                    <span class="thumb">
                      @if (thumbs()[r.path]; as src) { <img [src]="src" [alt]="r.path" /> } @else { <app-icon name="image" [size]="18" /> }
                      <button type="button" (click)="removeRef(r)" aria-label="Quitar imagen"><app-icon name="x" [size]="12" /></button>
                    </span>
                  }
                  <label class="thumb thumb--add" [title]="'Agregar imagen a ' + s.title">
                    <app-icon name="image" [size]="18" /><span class="small">Agregar</span>
                    <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple (change)="upload(s.folder, $event)" />
                  </label>
                </div>
                <ul class="notes">
                  @for (r of texts(s.refs); track r.path) {
                    <li><app-icon name="file" [size]="14" /> <code class="small">{{ r.path }}</code>
                      @if (!r.path.endsWith('/descripcion.md')) { <button class="link small" type="button" (click)="removeRef(r)">Quitar</button> }
                    </li>
                  }
                </ul>
                @if (noteFor() === s.folder) {
                  <textarea rows="3" [ngModel]="noteText()" (ngModelChange)="noteText.set($event)" name="note" placeholder="Qué debe tener o evitar esta pantalla…"></textarea>
                  <div class="row"><button class="btn btn-sm" type="button" (click)="noteFor.set('')">Cancelar</button><button class="btn btn-sm" type="button" [disabled]="!noteText().trim()" (click)="saveNote(s.folder)">Guardar nota</button></div>
                } @else {
                  <div class="row">
                    <button class="btn btn-sm" type="button" (click)="noteFor.set(s.folder); noteText.set('')">Agregar nota</button>
                    <button class="btn btn-sm" type="button" (click)="buildScreen(s.title, s.folder)">Construir con la IA <app-icon name="arrow" [size]="14" /></button>
                  </div>
                }
              </article>
            } @empty {
              <p class="muted">Sin pantallas. Usa «Editar marca y pantallas» para elegirlas.</p>
            }
          </div>
        </section>

        @if (o.components.length) {
          <section class="card-xl">
            <h2>Componentes</h2>
            <ul class="comps">
              @for (c of o.components; track c.kind) {
                <li>
                  <span class="comp__t"><span>{{ c.title }} <code class="small muted">{{ c.folder }}/</code></span>@if (c.summary) { <span class="muted small">{{ c.summary }}</span> }</span>
                  <span class="row">
                    @if (c.pattern) { <span class="badge badge-success" title="patron-guardian.md">Patrón de Guardian</span> }
                    <span class="badge" [class.badge-warn]="!c.refs.length">{{ c.refs.length }} referencia(s)</span>
                    <button class="btn btn-sm" type="button" (click)="noteFor.set(c.folder); noteText.set('')">Nota</button>
                    <label class="btn btn-sm upload">Agregar<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple (change)="upload(c.folder, $event)" /></label>
                  </span>
                </li>
              }
            </ul>
            @if (noteFor() && componentFolders().includes(noteFor())) {
              <div class="comp-note">
                <textarea rows="3" [ngModel]="noteText()" (ngModelChange)="noteText.set($event)" name="cnote" placeholder="Cómo debe verse este componente en tu app…"></textarea>
                <div class="row"><button class="btn btn-sm" type="button" (click)="noteFor.set('')">Cancelar</button><button class="btn btn-sm" type="button" [disabled]="!noteText().trim()" (click)="saveNote(noteFor())">Guardar nota</button></div>
              </div>
            }
          </section>
        }
      }
    } @else if (overview.error()) {
      <p class="load-error" role="alert">
        <app-icon name="alert" [size]="16" /> No se pudo cargar el diseño: {{ errorText(overview) }}
        <button type="button" class="load-error__retry" (click)="overview.reload()"><app-icon name="refresh" [size]="14" /> Reintentar</button>
      </p>
    } @else if (overview.isLoading()) {
      <p class="muted">Cargando el diseño…</p>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-6); max-width: 1180px; margin: 0 auto; }
    .head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: var(--space-4); }
    .head h1 { margin-bottom: var(--space-1); }
    .head p { margin: 0; }
    .head__actions, .actions, .row { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
    .actions { justify-content: flex-end; }
    h2 { font-size: var(--font-lg); font-weight: 500; margin: 0 0 var(--space-3); }
    h3 { font-size: var(--font-sm); font-weight: 600; margin: var(--space-4) 0 var(--space-2); }
    .count { font-size: var(--font-sm); color: var(--color-text-muted); }
    .small { font-size: var(--font-xs); }
    .card-xl { padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 44px; padding: 0 var(--space-6); border: 0; border-radius: var(--radius-full); background: var(--color-navy); color: var(--color-primary-contrast); font-size: var(--font-sm); cursor: pointer; }
    .pill[disabled] { opacity: 0.6; cursor: wait; }
    .btn { display: inline-flex; align-items: center; gap: var(--space-2); }
    .btn-sm { min-height: 34px; padding: 0 var(--space-3); font-size: var(--font-sm); }
    .link { border: 0; background: none; color: var(--color-primary); text-decoration: underline; cursor: pointer; font: inherit; }
    .intro { display: grid; justify-items: center; gap: var(--space-3); text-align: center; }
    .intro p { max-width: 600px; margin: 0; }
    .bubble { display: grid; place-items: center; width: 40px; height: 40px; border-radius: var(--radius-full); }
    .bubble.big { width: 64px; height: 64px; }
    .tone-accent { background: var(--color-accent-soft); color: var(--color-accent); }
    .brand { display: flex; justify-content: space-between; gap: var(--space-4); align-items: flex-start; }
    .brand h2 { margin: 0; }
    .brand p { margin: var(--space-1) 0 0; }
    .logo { max-height: 48px; max-width: 160px; }
    .swatches { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: var(--space-2); margin-top: var(--space-4); }
    .sw { display: grid; grid-template-columns: auto 1fr; grid-template-rows: auto auto; column-gap: var(--space-2); align-items: center; padding: var(--space-2); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .sw__dot { grid-row: span 2; width: 32px; height: 32px; border-radius: var(--radius-sm); background: var(--sw); box-shadow: inset 0 0 0 1px var(--color-border); }
    .rules { margin: 0; padding-left: var(--space-6); font-size: var(--font-sm); }
    .screens { display: grid; gap: var(--space-3); grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); }
    .screen { display: grid; gap: var(--space-2); align-content: start; padding: var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface-alt); }
    .screen p { margin: 0; }
    .screen__head { display: flex; justify-content: space-between; gap: var(--space-2); align-items: center; }
    .thumbs { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .thumb { position: relative; display: grid; place-items: center; width: 84px; height: 84px; border-radius: var(--radius-sm); background: var(--color-surface); overflow: hidden; color: var(--color-text-muted); }
    .thumb img { width: 100%; height: 100%; object-fit: cover; }
    .thumb button { position: absolute; top: 2px; right: 2px; display: grid; place-items: center; width: 20px; height: 20px; border: 0; border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); cursor: pointer; }
    .thumb--add { border: 1px dashed var(--color-border); cursor: pointer; }
    .thumb--add input, .upload input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
    .upload { position: relative; }
    .notes { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-1); }
    .notes li { display: flex; align-items: center; gap: var(--space-2); }
    .guide-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
    .guide-head h2 { margin: 0; flex: 1; }
    .seg { display: flex; gap: var(--space-1); padding: var(--space-1); border-radius: var(--radius-full); background: var(--color-surface-alt); }
    .seg button { min-height: 32px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .seg button.is-on { background: var(--color-surface); color: var(--color-text); }
    .gap { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); margin-top: var(--space-3); padding: var(--space-4); border: 1px solid var(--color-warning); border-radius: var(--radius-lg); background: var(--color-warning-soft); }
    .gap > div { flex: 1; min-width: 240px; }
    .gap p { margin: var(--space-1) 0 0; }
    .gap app-icon { color: var(--color-warning); }
    .guide { display: grid; gap: var(--space-4); margin-top: var(--space-3); }
    .guide > * { min-width: 0; }
    .comp__t { display: grid; gap: var(--space-1); }
    .comp-note { display: grid; gap: var(--space-2); margin-top: var(--space-3); }
    @media (min-width: 1100px) { .guide--both { grid-template-columns: 360px 1fr; align-items: center; } }
    .comps { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .comps li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--space-2); align-items: center; padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); font-size: var(--font-sm); }
  `,
})
export class Diseno {
  private readonly client = inject(GuardianClient);
  private readonly router = inject(Router);

  protected readonly overview = safeResource({
    params: () => this.client.projectVersion(),
    loader: async () => {
      const o = await this.client.designOverview();
      void this.loadThumbs(o);
      return o;
    },
  });
  protected readonly ov = computed(() => this.overview.value());
  protected readonly errorText = resourceError;
  protected readonly editing = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly form = signal<DesignSetupDto>({ primary: COLOR_PRESETS[0]!.hex });
  protected readonly thumbs = signal<Record<string, string>>({});
  protected readonly noteFor = signal('');
  protected readonly view = signal<'ambas' | 'movil' | 'escritorio'>('ambas');
  protected readonly dark = signal(false);
  protected readonly guideColors = computed(() => (this.dark() && this.ov()?.dark ? { ...this.ov()!.colors, ...this.ov()!.dark } : this.ov()?.colors ?? {}));
  protected readonly componentFolders = computed(() => (this.ov()?.components ?? []).map((c) => c.folder));
  protected readonly noteText = signal('');

  protected readonly mainColors = computed(() => {
    const c = this.ov()?.colors ?? {};
    return MAIN_COLORS.filter((k) => c[k]).map((key) => ({ key, value: c[key]! }));
  });
  protected readonly ownRules = computed(() => (this.ov()?.rules ?? []).filter((r) => r.startsWith('[equipo] ')).map((r) => r.slice(9)));
  protected readonly logo = computed(() => {
    const l = this.ov()?.brand?.logo;
    return l ? this.thumbs()[l] : undefined;
  });

  protected images(refs: DesignRefDto[]): DesignRefDto[] {
    return refs.filter((r) => r.kind === 'image');
  }
  protected texts(refs: DesignRefDto[]): DesignRefDto[] {
    return refs.filter((r) => r.kind === 'text');
  }

  private async loadThumbs(o: DesignOverviewDto): Promise<void> {
    const paths = [...o.screens.flatMap((s) => this.images(s.refs).map((r) => r.path)), ...(o.brand?.logo ? [o.brand.logo] : [])];
    const next: Record<string, string> = {};
    for (const p of paths) {
      try {
        const img = await this.client.designReferenceImage(p);
        next[p] = `data:${img.mediaType};base64,${img.base64}`;
      } catch {
        /* se muestra el icono */
      }
    }
    this.thumbs.set(next);
  }

  protected start(): void {
    this.form.set({ primary: COLOR_PRESETS[0]!.hex, themes: 'ambos', shape: 'redondeado', font: 'sistema', screens: [{ id: 'login' }, { id: 'inicio' }] });
    this.editing.set(true);
  }

  protected async edit(): Promise<void> {
    this.error.set('');
    try {
      const v = await this.client.designSetupGet();
      this.form.set(v ?? { primary: COLOR_PRESETS[0]!.hex });
      this.editing.set(true);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  private async run(fn: () => Promise<unknown>): Promise<boolean> {
    this.busy.set(true);
    this.error.set('');
    try {
      await fn();
      return true;
    } catch (e) {
      this.error.set((e as Error).message);
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  protected async save(): Promise<void> {
    if (await this.run(() => this.client.designSetup(this.form()))) {
      this.editing.set(false);
      this.overview.reload();
    }
  }

  protected async upload(folder: string, ev: Event): Promise<void> {
    const el = ev.target as HTMLInputElement;
    const files = [...(el.files ?? [])];
    el.value = '';
    await this.run(async () => {
      for (const f of files) {
        if (f.size > 3_500_000) throw new Error(`«${f.name}» supera 3,5 MB.`);
        const base64 = await new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.onerror = () => reject(new Error(`No se pudo leer ${f.name}.`));
          r.readAsDataURL(f);
        });
        await this.client.designReferenceAdd({ folder, name: f.name, base64 });
      }
    });
    this.overview.reload();
  }

  protected async saveNote(folder: string): Promise<void> {
    if (await this.run(() => this.client.designReferenceAdd({ folder, name: 'nota', text: this.noteText() }))) {
      this.noteFor.set('');
      this.overview.reload();
    }
  }

  protected async removeRef(r: DesignRefDto): Promise<void> {
    if (await this.run(() => this.client.designReferenceRemove(r.path))) this.overview.reload();
  }

  protected apply(): void {
    void this.router.navigate(['/nueva'], { queryParams: { tarea: this.ov()?.applyTask } });
  }

  protected buildScreen(title: string, folder: string): void {
    const task = `# Pantalla: ${title}\n\nConstruye la pantalla «${title}» siguiendo .guardian/design/${folder}/ (descripción e imágenes) y los tokens del diseño. Responsive (móvil primero), accesible y con sus estados (cargando, vacío, error). Declara la referencia usada en designReferences.`;
    void this.router.navigate(['/nueva'], { queryParams: { tarea: task } });
  }
}
