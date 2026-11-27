import { ChangeDetectionStrategy, Component, computed, input, model, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  COMPONENT_PATTERNS,
  COLOR_PRESETS,
  derivePalette,
  FONT_OPTIONS,
  SCREEN_CATALOG,
  SHAPE_RADII,
  type DesignComponentInput,
  type DesignScreenInput,
  type DesignSetupDto,
} from '@guardian/contracts';
import { Icon } from './icon';
import { StyleGuide } from './style-guide';

const MAX_IMAGE = 3_500_000;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error(`No se pudo leer ${file.name}.`));
    r.readAsDataURL(file);
  });
}

/**
 * Diseño de la app: marca, colores (la paleta completa sale del color principal),
 * temas, forma, tipografía, reglas propias y las pantallas (login, registro…) con
 * notas e imágenes de referencia. Se usa en «Crear una app nueva» y en «Diseño».
 * Vista previa en vivo de un login con lo elegido.
 */
@Component({
  selector: 'app-design-form',
  imports: [FormsModule, Icon, StyleGuide],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="layout">
      <div class="col">
        <section class="card">
          <h2>Marca</h2>
          <div class="row">
            <label class="field grow">Nombre visible
              <input [ngModel]="value().name ?? ''" (ngModelChange)="patch({ name: $event })" name="brand" maxlength="60" placeholder="Mi app" />
            </label>
            <div class="field">
              <span>Logo</span>
              <label class="logo">
                @if (logoUrl()) { <img [src]="logoUrl()" alt="Logo" /> } @else if (existingLogo()) { <span class="muted small">{{ existingLogo() }}</span> } @else { <app-icon name="image" [size]="20" /> }
                <input type="file" accept="image/png,image/jpeg,image/webp" (change)="pickLogo($event)" />
              </label>
            </div>
          </div>
        </section>

        <section class="card">
          <h2>Colores</h2>
          <div class="row">
            <label class="field">Principal
              <span class="color"><input type="color" [ngModel]="value().primary" (ngModelChange)="patch({ primary: $event.toUpperCase() })" name="primary" /><code>{{ value().primary }}</code></span>
            </label>
            <label class="field">Acento
              <span class="color"><input type="color" [ngModel]="value().accent ?? palette().light['accent']" (ngModelChange)="patch({ accent: $event.toUpperCase() })" name="accent" /><code>{{ value().accent ?? 'automático' }}</code></span>
            </label>
          </div>
          <div class="presets" role="list" aria-label="Colores sugeridos">
            @for (c of presets; track c.hex) {
              <button type="button" role="listitem" class="swatch" [class.is-on]="value().primary === c.hex" [style.--sw]="c.hex" [title]="c.name" [attr.aria-label]="c.name" (click)="patch({ primary: c.hex })"></button>
            }
          </div>
          <div class="field">Grises
            <div class="seg" role="radiogroup" aria-label="Tono de los grises">
              @for (n of neutrals; track n.id) {
                <button type="button" role="radio" [attr.aria-checked]="(value().neutral ?? 'neutro') === n.id" [class.is-on]="(value().neutral ?? 'neutro') === n.id" (click)="patch({ neutral: n.id })">{{ n.label }}</button>
              }
            </div>
          </div>
          <div class="field">Temas
            <div class="seg" role="radiogroup" aria-label="Temas">
              @for (t of themeOptions; track t.id) {
                <button type="button" role="radio" [attr.aria-checked]="(value().themes ?? 'ambos') === t.id" [class.is-on]="(value().themes ?? 'ambos') === t.id" (click)="patch({ themes: t.id })">{{ t.label }}</button>
              }
            </div>
          </div>
        </section>

        <section class="card">
          <h2>Forma y tipografía</h2>
          <div class="field">Esquinas
            <div class="seg" role="radiogroup" aria-label="Esquinas">
              @for (s of shapes; track s.id) {
                <button type="button" role="radio" [attr.aria-checked]="(value().shape ?? 'redondeado') === s.id" [class.is-on]="(value().shape ?? 'redondeado') === s.id" (click)="patch({ shape: s.id })">{{ s.label }}</button>
              }
            </div>
          </div>
          <div class="row">
            <label class="field grow">Texto
              <select [ngModel]="value().font ?? 'sistema'" (ngModelChange)="patch({ font: $event })" name="font">
                @for (f of fonts; track f.id) { <option [value]="f.id">{{ f.label }}</option> }
              </select>
            </label>
            <label class="field grow">Títulos
              <select [ngModel]="value().headingFont ?? value().font ?? 'sistema'" (ngModelChange)="patch({ headingFont: $event })" name="heading">
                @for (f of fonts; track f.id) { <option [value]="f.id">{{ f.label }}</option> }
              </select>
            </label>
          </div>
          <label class="field">Reglas propias (una por línea)
            <textarea rows="3" [ngModel]="value().notes ?? ''" (ngModelChange)="patch({ notes: $event })" name="notes" placeholder="Iconos de trazo fino&#10;Botones con el texto en mayúscula inicial"></textarea>
          </label>
        </section>

        <section class="card">
          <h2>Pantallas</h2>
          <p class="muted small">Elige las pantallas de la app. Para cada una puedes describir cómo debe verse y subir capturas o mockups: la IA las recibe cuando trabaja en esa pantalla y Guardian exige que las siga.</p>
          <div class="screens">
            @for (s of catalog; track s.id) {
              <button type="button" class="screen" [class.is-on]="selected(s.id)" [attr.aria-pressed]="selected(s.id)" (click)="toggle(s.id)">
                <strong>{{ s.title }}</strong><span class="muted small">{{ s.summary }}</span>
              </button>
            }
          </div>
          <div class="row">
            <label class="field grow">Otra pantalla
              <input [ngModel]="custom()" (ngModelChange)="custom.set($event)" name="custom" placeholder="Ej.: Panel del residente" maxlength="60" (keydown.enter)="$event.preventDefault(); addCustom()" />
            </label>
            <button type="button" class="btn add" [disabled]="!custom().trim()" (click)="addCustom()"><app-icon name="plus" [size]="16" /> Agregar</button>
          </div>

          @for (s of value().screens ?? []; track s.id; let i = $index) {
            <div class="detail">
              <div class="detail__head">
                <strong>{{ titleOf(s) }}</strong>
                <button type="button" class="icon-btn" (click)="remove(i)" [attr.aria-label]="'Quitar ' + titleOf(s)"><app-icon name="x" [size]="16" /></button>
              </div>
              <textarea rows="2" [ngModel]="s.notes ?? ''" (ngModelChange)="patchScreen(i, { notes: $event })" [name]="'notes-' + s.id" placeholder="Cómo debe verse: distribución, textos, comportamiento…"></textarea>
              <div class="thumbs">
                @for (img of s.images ?? []; track img.name; let j = $index) {
                  <span class="thumb"><img [src]="img.base64" [alt]="img.name" /><button type="button" (click)="removeImage(i, j)" aria-label="Quitar imagen"><app-icon name="x" [size]="12" /></button></span>
                }
                <label class="thumb thumb--add" [title]="'Agregar imágenes a ' + titleOf(s)">
                  <app-icon name="image" [size]="18" /><span class="small">Imagen</span>
                  <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple (change)="addImages(i, $event)" />
                </label>
              </div>
            </div>
          }
          @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
        </section>

        <section class="card">
          <h2>Componentes</h2>
          <p class="muted small">Cada componente ya viene con la técnica recomendada por Guardian (abajo). Agrega tus indicaciones o ejemplos (capturas de botones, campos, tarjetas…) y tendrán prioridad.</p>
          @for (p of patterns; track p.kind) {
            <details class="comp">
              <summary>
                <strong>{{ p.title }}</strong>
                <span class="muted small">{{ p.summary }}</span>
                @if (customized(p.kind)) { <span class="tag">Personalizado</span> }
              </summary>
              <ul class="tech">@for (t of p.technique; track t) { <li>{{ t }}</li> }</ul>
              <p class="small"><strong>Móvil:</strong> {{ p.mobile }} · <strong>Escritorio:</strong> {{ p.desktop }}</p>
              <textarea rows="2" [ngModel]="comp(p.kind)?.notes ?? ''" (ngModelChange)="patchComp(p.kind, { notes: $event })" [name]="'cn-' + p.kind" placeholder="Indicaciones propias (opcional)"></textarea>
              <div class="thumbs">
                @for (img of comp(p.kind)?.images ?? []; track img.name; let j = $index) {
                  <span class="thumb"><img [src]="img.base64" [alt]="img.name" /><button type="button" (click)="removeCompImage(p.kind, j)" aria-label="Quitar imagen"><app-icon name="x" [size]="12" /></button></span>
                }
                <label class="thumb thumb--add" [title]="'Agregar ejemplo de ' + p.title">
                  <app-icon name="image" [size]="18" /><span class="small">Ejemplo</span>
                  <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple (change)="addCompImages(p.kind, $event)" />
                </label>
              </div>
            </details>
          }
        </section>
      </div>

      @if (preview()) {
        <aside class="pv-wrap" aria-label="Vista previa">
          <div class="pv-bar">
            <div class="seg">
              <button type="button" [class.is-on]="pvTab() === 'login'" (click)="pvTab.set('login')">Login</button>
              <button type="button" [class.is-on]="pvTab() === 'componentes'" (click)="pvTab.set('componentes')">Componentes</button>
            </div>
            <div class="seg">
              <button type="button" [class.is-on]="!darkPreview()" (click)="darkPreview.set(false)" [disabled]="value().themes === 'oscuro'">Claro</button>
              <button type="button" [class.is-on]="darkPreview() || value().themes === 'oscuro'" (click)="darkPreview.set(true)" [disabled]="value().themes === 'claro'">Oscuro</button>
            </div>
          </div>
          @if (pvTab() === 'componentes') {
            <app-style-guide view="movil" [colors]="pv()" [radii]="radii()" [font]="bodyFont()" [headingFont]="headingFont()" [logo]="logoUrl()" [name]="value().name" />
          } @else {
          <div class="pv" [style.--pv-primary]="pv()['primary']" [style.--pv-on]="pv()['primary-contrast']" [style.--pv-soft]="pv()['primary-soft']" [style.--pv-strong]="pv()['primary-strong']"
            [style.--pv-accent]="pv()['accent']" [style.--pv-accent-soft]="pv()['accent-soft']" [style.--pv-surface]="pv()['surface']" [style.--pv-alt]="pv()['surface-alt']" [style.--pv-text]="pv()['text']"
            [style.--pv-muted]="pv()['text-muted']" [style.--pv-border]="pv()['border']" [style.--pv-shadow]="pv()['shadow-soft']" [style.--pv-r]="radius()" [style.--pv-rb]="radiusBtn()"
            [style.font-family]="bodyFont()">
            <div class="pv__phone">
              <span class="pv__island" aria-hidden="true"></span>
              @if (logoUrl()) { <img class="pv__logo" [src]="logoUrl()" alt="" /> } @else { <span class="pv__mark">{{ (value().name || 'A').slice(0, 1) }}</span> }
              <strong class="pv__title" [style.font-family]="headingFont()"><span>Bienvenido a</span> {{ value().name || 'Mi app' }}</strong>
              <span class="pv__muted">Inicia sesión para continuar</span>
              <span class="pv__input"><small>Correo</small>tu&#64;correo.com</span>
              <span class="pv__input pv__input--focus"><small>Contraseña</small>••••••••</span>
              <span class="pv__btn">Entrar</span>
              <span class="pv__btn pv__btn--light">Entrar con código</span>
              <span class="pv__link">¿Olvidaste tu contraseña? <b>Recupérala</b></span>
            </div>
          </div>
          }
          <p class="muted small">Paleta completa generada desde el color principal, con contraste AA en el texto.</p>
        </aside>
      }
    </div>
  `,
  styles: `
    :host { display: block; }
    .layout { display: grid; gap: var(--space-4); }
    .col { display: grid; gap: var(--space-4); min-width: 0; }
    .card { display: grid; gap: var(--space-3); padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    h2 { margin: 0; font-size: var(--font-lg); font-weight: 500; }
    .row { display: flex; flex-wrap: wrap; gap: var(--space-3); align-items: flex-end; }
    .grow { flex: 1; min-width: 180px; }
    .field { display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .small { font-size: var(--font-xs); }
    .muted { color: var(--color-text-muted); }
    .color { display: inline-flex; align-items: center; gap: var(--space-2); }
    .color input { width: 44px; height: 36px; min-height: 0; padding: 0; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: none; cursor: pointer; }
    .presets { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .swatch { width: 28px; height: 28px; border: 2px solid var(--color-surface); border-radius: var(--radius-full); background: var(--sw); box-shadow: 0 0 0 1px var(--color-border); cursor: pointer; }
    .swatch.is-on { box-shadow: 0 0 0 2px var(--color-text); }
    .seg { display: flex; flex-wrap: wrap; gap: var(--space-1); padding: var(--space-1); border-radius: var(--radius-full); background: var(--color-surface-alt); width: fit-content; }
    .seg button { min-height: 34px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-text-muted); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .seg button.is-on { background: var(--color-surface); color: var(--color-text); box-shadow: 0 2px 8px var(--color-shadow-soft); }
    .seg button[disabled] { opacity: 0.4; cursor: default; }
    .logo { position: relative; display: grid; place-items: center; width: 64px; height: 44px; border: 1px dashed var(--color-border); border-radius: var(--radius-md); color: var(--color-text-muted); cursor: pointer; overflow: hidden; }
    .logo img { max-width: 100%; max-height: 100%; }
    .logo input, .thumb--add input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
    .screens { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: var(--space-2); }
    .screen { display: grid; gap: var(--space-1); align-content: start; padding: var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); text-align: left; cursor: pointer; }
    .screen.is-on { border-color: var(--color-primary); background: var(--color-primary-soft); }
    .screen:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .add { display: inline-flex; align-items: center; gap: var(--space-1); }
    .detail { display: grid; gap: var(--space-2); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .detail__head { display: flex; justify-content: space-between; align-items: center; font-size: var(--font-sm); }
    .icon-btn { display: grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .thumbs { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .thumb { position: relative; display: grid; place-items: center; width: 72px; height: 72px; border-radius: var(--radius-sm); background: var(--color-surface); overflow: hidden; }
    .thumb img { width: 100%; height: 100%; object-fit: cover; }
    .thumb button { position: absolute; top: 2px; right: 2px; display: grid; place-items: center; width: 20px; height: 20px; border: 0; border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); cursor: pointer; }
    .thumb--add { gap: 0; border: 1px dashed var(--color-border); color: var(--color-text-muted); cursor: pointer; }
    .err { margin: 0; color: var(--color-danger); font-size: var(--font-sm); }

    .pv-wrap { display: grid; gap: var(--space-2); align-content: start; }
    .pv-bar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--space-2); }
    .comp { padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .comp summary { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-2); cursor: pointer; font-size: var(--font-sm); }
    .comp[open] { display: grid; gap: var(--space-2); }
    .tech { margin: var(--space-2) 0 0; padding-left: var(--space-6); font-size: var(--font-xs); color: var(--color-text-muted); display: grid; gap: var(--space-1); }
    .tag { padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-success-soft); color: var(--color-success); font-size: var(--font-xs); }
    .pv { display: grid; place-items: center; padding: var(--space-6) var(--space-4); border-radius: var(--radius-xl); background: radial-gradient(circle at 15% 85%, var(--pv-accent-soft), transparent 45%), radial-gradient(circle at 90% 10%, var(--pv-soft), transparent 50%), var(--pv-alt); }
    .pv__phone { position: relative; display: grid; gap: var(--space-2); width: 100%; max-width: 290px; padding: calc(var(--space-8) + var(--space-2)) var(--space-6) var(--space-6); border: 8px solid var(--pv-text); border-radius: calc(var(--pv-r) + 22px); background: color-mix(in srgb, var(--pv-surface) 88%, transparent); color: var(--pv-text); box-shadow: 0 24px 50px var(--pv-shadow); }
    .pv__island { position: absolute; top: var(--space-2); left: 50%; width: 76px; height: 20px; margin-left: -38px; border-radius: var(--radius-full); background: var(--pv-text); }
    .pv__logo { max-height: 36px; justify-self: start; }
    .pv__mark { display: grid; place-items: center; width: 44px; height: 44px; border-radius: var(--pv-r); background: var(--pv-primary); color: var(--pv-on); font-weight: 800; }
    .pv__title { font-size: var(--font-xl); line-height: 1.15; letter-spacing: -0.02em; }
    .pv__title span { display: block; color: var(--pv-muted); font-weight: 600; }
    .pv__muted { color: var(--pv-muted); font-size: var(--font-xs); }
    .pv__input { display: grid; padding: var(--space-2) var(--space-4); border: 2px solid transparent; border-radius: var(--pv-rb); background: var(--pv-alt); font-size: var(--font-sm); }
    .pv__input small { color: var(--pv-muted); font-size: var(--font-xs); }
    .pv__input--focus { border-color: var(--pv-primary); background: var(--pv-surface); box-shadow: 0 0 0 4px var(--pv-soft); }
    .pv__btn { margin-top: var(--space-1); padding: var(--space-3); border-radius: var(--radius-full); background: var(--pv-primary); color: var(--pv-on); text-align: center; font-size: var(--font-sm); font-weight: 800; box-shadow: 0 4px 0 var(--pv-strong); }
    .pv__btn--light { margin-top: 0; background: var(--pv-surface); color: var(--pv-text); box-shadow: 0 4px 14px var(--pv-shadow); font-weight: 700; }
    .pv__link { color: var(--pv-muted); font-size: var(--font-xs); text-align: center; }
    .pv__link b { color: var(--pv-text); }

    @media (min-width: 1024px) {
      .layout { grid-template-columns: minmax(0, 1fr) 320px; align-items: start; }
      .pv-wrap { position: sticky; top: var(--space-4); }
    }
  `,
})
export class DesignForm {
  readonly value = model.required<DesignSetupDto>();
  /** Mostrar la vista previa del login. */
  readonly preview = input(true);
  /** Logo ya guardado en el proyecto (al editar). */
  readonly existingLogo = input<string | undefined>(undefined);

  protected readonly presets = COLOR_PRESETS;
  protected readonly fonts = FONT_OPTIONS;
  protected readonly catalog = SCREEN_CATALOG;
  protected readonly neutrals = [
    { id: 'frio' as const, label: 'Fríos' },
    { id: 'neutro' as const, label: 'Neutros' },
    { id: 'calido' as const, label: 'Cálidos' },
  ];
  protected readonly themeOptions = [
    { id: 'claro' as const, label: 'Solo claro' },
    { id: 'oscuro' as const, label: 'Solo oscuro' },
    { id: 'ambos' as const, label: 'Claro y oscuro' },
  ];
  protected readonly shapes = [
    { id: 'recto' as const, label: 'Rectas' },
    { id: 'suave' as const, label: 'Suaves' },
    { id: 'redondeado' as const, label: 'Redondeadas' },
  ];
  protected readonly custom = signal('');
  protected readonly error = signal('');
  protected readonly darkPreview = signal(false);
  protected readonly pvTab = signal<'login' | 'componentes'>('login');
  protected readonly patterns = COMPONENT_PATTERNS;
  protected readonly radii = computed(() => SHAPE_RADII[this.value().shape ?? 'redondeado']);

  protected readonly palette = computed(() => derivePalette(this.value().primary, this.value().accent, this.value().neutral ?? 'neutro'));
  protected readonly pv = computed(() => {
    const t = this.value().themes ?? 'ambos';
    const dark = t === 'oscuro' || (t === 'ambos' && this.darkPreview());
    return dark ? this.palette().dark : this.palette().light;
  });
  protected readonly radius = computed(() => SHAPE_RADII[this.value().shape ?? 'redondeado']['lg']);
  protected readonly radiusBtn = computed(() => SHAPE_RADII[this.value().shape ?? 'redondeado']['md']);
  protected readonly bodyFont = computed(() => (FONT_OPTIONS.find((f) => f.id === this.value().font) ?? FONT_OPTIONS[0]!).stack);
  protected readonly headingFont = computed(() => (FONT_OPTIONS.find((f) => f.id === (this.value().headingFont ?? this.value().font)) ?? FONT_OPTIONS[0]!).stack);
  protected readonly logoUrl = computed(() => this.value().logo?.base64);

  protected patch(p: Partial<DesignSetupDto>): void {
    this.value.update((v) => ({ ...v, ...p }));
  }

  protected selected(id: string): boolean {
    return (this.value().screens ?? []).some((s) => s.id === id);
  }

  protected titleOf(s: DesignScreenInput): string {
    return SCREEN_CATALOG.find((c) => c.id === s.id)?.title ?? s.title ?? s.id;
  }

  protected toggle(id: string): void {
    const list = this.value().screens ?? [];
    this.patch({ screens: this.selected(id) ? list.filter((s) => s.id !== id) : [...list, { id }] });
  }

  protected addCustom(): void {
    const title = this.custom().trim();
    if (!title) return;
    const id = title.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    if (!id || this.selected(id)) return this.custom.set('');
    this.patch({ screens: [...(this.value().screens ?? []), { id, title }] });
    this.custom.set('');
  }

  protected remove(i: number): void {
    this.patch({ screens: (this.value().screens ?? []).filter((_, k) => k !== i) });
  }

  protected patchScreen(i: number, p: Partial<DesignScreenInput>): void {
    this.patch({ screens: (this.value().screens ?? []).map((s, k) => (k === i ? { ...s, ...p } : s)) });
  }

  protected async addImages(i: number, ev: Event): Promise<void> {
    const el = ev.target as HTMLInputElement;
    const files = [...(el.files ?? [])];
    el.value = '';
    this.error.set('');
    const current = this.value().screens?.[i]?.images ?? [];
    const out = [...current];
    for (const f of files) {
      if (out.length >= 8) {
        this.error.set('Máximo 8 imágenes por pantalla.');
        break;
      }
      if (f.size > MAX_IMAGE) {
        this.error.set(`«${f.name}» supera 3,5 MB.`);
        continue;
      }
      out.push({ name: f.name, base64: await readAsDataUrl(f) });
    }
    this.patchScreen(i, { images: out });
  }

  protected removeImage(i: number, j: number): void {
    this.patchScreen(i, { images: (this.value().screens?.[i]?.images ?? []).filter((_, k) => k !== j) });
  }

  protected comp(kind: string): DesignComponentInput | undefined {
    return (this.value().components ?? []).find((c) => c.kind === kind);
  }

  protected customized(kind: string): boolean {
    const c = this.comp(kind);
    return !!(c?.notes?.trim() || c?.images?.length);
  }

  protected patchComp(kind: string, p: Partial<DesignComponentInput>): void {
    const list = this.value().components ?? [];
    const exists = list.some((c) => c.kind === kind);
    this.patch({ components: exists ? list.map((c) => (c.kind === kind ? { ...c, ...p } : c)) : [...list, { kind, ...p }] });
  }

  protected async addCompImages(kind: string, ev: Event): Promise<void> {
    const el = ev.target as HTMLInputElement;
    const files = [...(el.files ?? [])];
    el.value = '';
    this.error.set('');
    const out = [...(this.comp(kind)?.images ?? [])];
    for (const f of files) {
      if (out.length >= 8) break;
      if (f.size > MAX_IMAGE) {
        this.error.set(`«${f.name}» supera 3,5 MB.`);
        continue;
      }
      out.push({ name: f.name, base64: await readAsDataUrl(f) });
    }
    this.patchComp(kind, { images: out });
  }

  protected removeCompImage(kind: string, j: number): void {
    this.patchComp(kind, { images: (this.comp(kind)?.images ?? []).filter((_, k) => k !== j) });
  }

  protected async pickLogo(ev: Event): Promise<void> {
    const el = ev.target as HTMLInputElement;
    const f = el.files?.[0];
    el.value = '';
    if (!f) return;
    if (f.size > MAX_IMAGE) return this.error.set('El logo supera 3,5 MB.');
    this.patch({ logo: { name: f.name, base64: await readAsDataUrl(f) } });
  }
}
