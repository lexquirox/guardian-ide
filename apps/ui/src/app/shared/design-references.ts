import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { COMPONENT_PATTERNS, type DesignOverviewDto, type DesignRefDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';
import { paletteFromImages, type ReferencePalette } from './reference-palette';

const MAX_IMAGE = 3_500_000;
const ACCEPT = /^image\/(png|jpeg|webp|gif)$/;

interface Pending {
  key: number;
  name: string;
  dataUrl: string;
  folder: string;
  note: string;
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    r.readAsDataURL(file);
  });
}

/**
 * Referencias visuales del diseño: capturas de botones, campos, tarjetas, pantallas o
 * ideas generales. Se arrastran, se pegan (⌘V / Ctrl+V) o se eligen; cada una se asigna
 * a lo que muestra y puede llevar una nota de qué tomar de ella. La IA las recibe cuando
 * trabaja en ese componente o pantalla.
 */
@Component({
  selector: 'app-design-references',
  imports: [FormsModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card">
      <header class="head">
        <div>
          <h2>Referencias visuales</h2>
          <p class="muted small">Sube capturas (prints) de botones, campos, tarjetas, pantallas o ideas que te gusten. La IA las usa como modelo y Guardian exige que el código diga cuál siguió.</p>
        </div>
      </header>

      <label class="drop" [class.drop--over]="over()" (dragover)="$event.preventDefault(); over.set(true)" (dragleave)="over.set(false)" (drop)="onDrop($event)">
        <app-icon name="image" [size]="28" />
        <strong>Arrastra imágenes aquí, pégalas con {{ pasteKey }} o haz clic para elegirlas</strong>
        <span class="muted small">PNG, JPG, WEBP o GIF · hasta 3,5 MB cada una</span>
        <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple (change)="onPick($event)" />
      </label>

      @if (pending().length) {
        <div class="queue">
          <div class="queue__bar">
            <strong>{{ pending().length }} imagen(es) por guardar</strong>
            <label class="all">Todas son de
              <select [ngModel]="''" (ngModelChange)="setAll($event)" name="all">
                <option value="" disabled>elegir…</option>
                @for (o of options(); track o.folder) { <option [value]="o.folder">{{ o.label }}</option> }
              </select>
            </label>
          </div>
          @for (p of pending(); track p.key) {
            <div class="item">
              <img [src]="p.dataUrl" [alt]="p.name" />
              <div class="item__body">
                <span class="small ellipsis">{{ p.name }}</span>
                <label class="field">¿Qué muestra?
                  <select [ngModel]="p.folder" (ngModelChange)="patch(p.key, { folder: $event })" [name]="'f' + p.key">
                    @for (o of options(); track o.folder) { <option [value]="o.folder">{{ o.label }}</option> }
                  </select>
                </label>
                <label class="field">Qué tomar de ella (opcional)
                  <input [ngModel]="p.note" (ngModelChange)="patch(p.key, { note: $event })" [name]="'n' + p.key" placeholder="Ej.: el radio, la sombra y el color del botón principal" maxlength="500" />
                </label>
              </div>
              <button type="button" class="icon-btn" (click)="drop(p.key)" aria-label="Quitar"><app-icon name="x" [size]="16" /></button>
            </div>
          }
          <div class="queue__actions">
            <button type="button" class="btn" (click)="pending.set([])" [disabled]="busy()">Descartar</button>
            <button type="button" class="btn btn-primary" (click)="save()" [disabled]="busy()">{{ busy() ? 'Guardando…' : 'Guardar ' + pending().length + ' referencia(s)' }}</button>
          </div>
        </div>
      }
      @if (error()) { <p class="err" role="alert">{{ error() }}</p> }

      @if (palette(); as pal) {
        @if (pal.colors.length) {
          <div class="pal">
            <div class="pal__head">
              <strong class="small">Colores de tus referencias</strong>
              <span class="muted small">Elige el principal y el de acento: la paleta completa (claro y oscuro, con contraste accesible) se genera a partir de ellos.@if (pal.scheme === 'oscuro') { Tus capturas son mayormente oscuras. }</span>
            </div>
            <div class="pal__row">
              @for (c of pal.colors; track c) {
                <div class="pal__sw" [class.is-primary]="pick().primary === c" [class.is-accent]="pick().accent === c">
                  <span class="pal__dot" [style.--sw]="c"></span>
                  <code class="small">{{ c }}</code>
                  <span class="pal__btns">
                    <button type="button" (click)="choose('primary', c)" [attr.aria-pressed]="pick().primary === c">Principal</button>
                    <button type="button" (click)="choose('accent', c)" [attr.aria-pressed]="pick().accent === c">Acento</button>
                  </span>
                </div>
              }
            </div>
            <div class="pal__actions">
              @if (pal.scheme === 'oscuro') {
                <label class="small check"><input type="checkbox" [ngModel]="darkMain()" (ngModelChange)="darkMain.set($event)" name="darkMain" /> Usar el tema oscuro como principal</label>
              }
              <button type="button" class="btn btn-primary" (click)="applyColors()" [disabled]="busy() || !pick().primary || (pick().primary === currentPrimary() && pick().accent === currentAccent() && !darkMain())">
                {{ busy() ? 'Aplicando…' : 'Aplicar estos colores a la marca' }}
              </button>
            </div>
          </div>
        }
      }

      @if (gallery().length) {
        <div class="filters" role="tablist" aria-label="Filtrar referencias">
          <button type="button" role="tab" [attr.aria-selected]="filter() === ''" [class.is-on]="filter() === ''" (click)="filter.set('')">Todas <span>{{ gallery().length }}</span></button>
          @for (g of groups(); track g.folder) {
            <button type="button" role="tab" [attr.aria-selected]="filter() === g.folder" [class.is-on]="filter() === g.folder" (click)="filter.set(g.folder)">{{ g.label }} <span>{{ g.count }}</span></button>
          }
        </div>
        <div class="grid">
          @for (r of shown(); track r.path) {
            <figure class="ref">
              <button type="button" class="ref__img" (click)="zoom.set(r.path)" [attr.aria-label]="'Ver ' + r.path">
                @if (thumbs()[r.path]; as src) { <img [src]="src" [alt]="r.path" loading="lazy" /> } @else { <app-icon name="image" [size]="20" /> }
              </button>
              <figcaption>
                <span class="small ellipsis">{{ labelOf(r.folder) }}</span>
                <button type="button" class="link small" (click)="remove(r)">Quitar</button>
              </figcaption>
            </figure>
          }
        </div>
      } @else if (!pending().length) {
        <p class="muted small">Todavía no hay imágenes de referencia.</p>
      }
    </section>

    @if (zoom(); as z) {
      <div class="lightbox" role="dialog" aria-label="Referencia" (click)="zoom.set('')" (keydown.escape)="zoom.set('')" tabindex="-1">
        @if (thumbs()[z]; as src) { <img [src]="src" [alt]="z" /> }
        <span class="small">{{ z }}</span>
      </div>
    }
  `,
  styles: `
    .card { display: grid; gap: var(--space-4); padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    h2 { margin: 0 0 var(--space-1); font-size: var(--font-lg); font-weight: 500; }
    .head p { margin: 0; }
    .small { font-size: var(--font-xs); }
    .ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .drop { position: relative; display: grid; justify-items: center; gap: var(--space-2); padding: var(--space-8) var(--space-4); border: 2px dashed var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface-alt); color: var(--color-text-muted); text-align: center; cursor: pointer; transition: border-color var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard); }
    .drop strong { color: var(--color-text); font-size: var(--font-sm); }
    .drop--over, .drop:hover { border-color: var(--color-primary); background: var(--color-primary-soft); }
    .drop input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
    .drop:focus-within { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .queue { display: grid; gap: var(--space-2); padding: var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface-alt); }
    .queue__bar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-2); font-size: var(--font-sm); }
    .all { display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--font-xs); }
    .all select { width: auto; }
    .item { display: flex; gap: var(--space-3); align-items: flex-start; padding: var(--space-2); border-radius: var(--radius-md); background: var(--color-surface); }
    .item img { flex: none; width: 96px; height: 96px; object-fit: contain; background: var(--color-surface-alt); border-radius: var(--radius-sm); }
    .item__body { flex: 1; min-width: 0; display: grid; gap: var(--space-2); }
    .field { display: grid; gap: var(--space-1); font-size: var(--font-xs); }
    .icon-btn { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .queue__actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
    .err { margin: 0; color: var(--color-danger); font-size: var(--font-sm); }
    .filters { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .filters button { min-height: 32px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .filters button.is-on { border-color: var(--color-primary); background: var(--color-primary-soft); color: var(--color-primary); }
    .filters span { margin-left: var(--space-1); font-weight: 600; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: var(--space-3); }
    .ref { margin: 0; display: grid; grid-template-rows: auto auto; gap: var(--space-1); min-width: 0; }
    .ref__img { display: grid; place-items: center; width: 100%; min-width: 0; aspect-ratio: 4 / 3; padding: 0; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface-alt); color: var(--color-text-muted); overflow: hidden; cursor: zoom-in; }
    .ref__img img { display: block; width: 100%; height: 100%; min-width: 0; max-width: 100%; object-fit: contain; }
    .ref__img:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    figcaption { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); min-width: 0; }
    figcaption .ellipsis { flex: 1; min-width: 0; }
    figcaption .link { flex: none; }
    .pal { display: grid; gap: var(--space-3); padding: var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface-alt); }
    .pal__head { display: grid; gap: var(--space-1); }
    .pal__row { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: var(--space-2); }
    .pal__sw { display: grid; grid-template-columns: auto 1fr; align-items: center; gap: var(--space-1) var(--space-2); padding: var(--space-2); border: 2px solid transparent; border-radius: var(--radius-md); background: var(--color-surface); }
    .pal__sw.is-primary { border-color: var(--color-primary); }
    .pal__sw.is-accent { border-color: var(--color-accent); }
    .pal__dot { width: 32px; height: 32px; border-radius: var(--radius-sm); background: var(--sw); box-shadow: inset 0 0 0 1px var(--color-border); }
    .pal__btns { grid-column: 1 / -1; display: flex; gap: var(--space-1); }
    .pal__btns button { flex: 1; min-height: 28px; border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .pal__btns button[aria-pressed='true'] { border-color: var(--color-primary); background: var(--color-primary-soft); color: var(--color-primary); }
    .pal__actions { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: var(--space-3); }
    .check { display: inline-flex; align-items: center; gap: var(--space-2); }
    .link { border: 0; background: none; color: var(--color-danger); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .lightbox { position: fixed; inset: 0; z-index: 50; display: grid; place-items: center; gap: var(--space-2); padding: var(--space-6); background: color-mix(in srgb, var(--color-ink) 88%, transparent); color: var(--color-primary-contrast); cursor: zoom-out; }
    .lightbox img { max-width: 92vw; max-height: 82vh; border-radius: var(--radius-md); }
  `,
})
export class DesignReferences {
  private readonly client = inject(GuardianClient);
  readonly overview = input<DesignOverviewDto | undefined>(undefined);
  /** Se guardó o quitó algo: la página recarga el resumen. */
  readonly changed = output<void>();

  protected readonly pasteKey = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘V' : 'Ctrl+V';
  protected readonly pending = signal<Pending[]>([]);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly over = signal(false);
  protected readonly filter = signal('');
  protected readonly zoom = signal('');
  protected readonly thumbs = signal<Record<string, string>>({});
  private seq = 0;
  protected readonly palette = signal<ReferencePalette | undefined>(undefined);
  protected readonly pick = signal<{ primary?: string; accent?: string }>({});
  protected readonly darkMain = signal(false);
  protected readonly currentPrimary = computed(() => this.overview()?.brand?.primary?.toUpperCase());
  protected readonly currentAccent = computed(() => this.overview()?.brand?.accent?.toUpperCase());
  private paletteKey = '';

  /** Destinos: componentes base, pantallas del proyecto e ideas generales. */
  protected readonly options = computed(() => {
    const ov = this.overview();
    const comps = new Map<string, string>(COMPONENT_PATTERNS.map((p) => [p.folder, p.title]));
    for (const c of ov?.components ?? []) if (!comps.has(c.folder)) comps.set(c.folder, c.title);
    return [
      ...[...comps].map(([folder, label]) => ({ folder, label })),
      ...(ov?.screens ?? []).map((s) => ({ folder: s.folder, label: `Pantalla: ${s.title}` })),
      { folder: 'shared', label: 'General: ideas, logo y ejemplos' },
    ];
  });
  protected readonly gallery = computed<DesignRefDto[]>(() => {
    const ov = this.overview();
    if (!ov) return [];
    return [...ov.components.flatMap((c) => c.refs), ...ov.screens.flatMap((s) => s.refs), ...ov.shared].filter((r) => r.kind === 'image');
  });
  protected readonly groups = computed(() => {
    const counts = new Map<string, number>();
    for (const r of this.gallery()) counts.set(r.folder, (counts.get(r.folder) ?? 0) + 1);
    return [...counts].map(([folder, count]) => ({ folder, count, label: this.labelOf(folder) }));
  });
  protected readonly shown = computed(() => (this.filter() ? this.gallery().filter((r) => r.folder === this.filter()) : this.gallery()));

  constructor() {
    // Pegar una captura (⌘V / Ctrl+V) en cualquier parte de la página.
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => ACCEPT.test(f.type));
      if (!files.length) return;
      e.preventDefault();
      void this.add(files);
    };
    document.addEventListener('paste', onPaste);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('paste', onPaste));
    effect(() => {
      const list = this.gallery();
      untracked(() => void this.loadThumbs(list));
    });
    // Colores de las capturas: se recalculan cuando cambian las imágenes cargadas (sin el logo).
    effect(() => {
      const logo = this.overview()?.brand?.logo;
      const t = this.thumbs();
      const paths = this.gallery().map((r) => r.path).filter((p) => p !== logo && t[p]);
      const key = paths.join('|');
      if (!paths.length || key === this.paletteKey) return;
      this.paletteKey = key;
      untracked(() => void this.computePalette(paths.map((p) => t[p]!)));
    });
  }

  private async computePalette(sources: string[]): Promise<void> {
    const pal = await paletteFromImages(sources);
    this.palette.set(pal);
    this.pick.set({ primary: pal.colors[0], accent: pal.colors[1] });
  }

  protected choose(kind: 'primary' | 'accent', color: string): void {
    this.pick.update((p) => {
      const next = { ...p, [kind]: color };
      // El mismo color no puede ser principal y acento a la vez.
      if (kind === 'primary' && next.accent === color) next.accent = undefined;
      if (kind === 'accent' && next.primary === color) next.primary = undefined;
      return next;
    });
  }

  protected async applyColors(): Promise<void> {
    const { primary, accent } = this.pick();
    if (!primary) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const cur = await this.client.designSetupGet();
      await this.client.designSetup({ ...(cur ?? {}), primary, accent, ...(this.darkMain() ? { themes: 'oscuro' as const } : {}) });
      this.changed.emit();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected labelOf(folder: string): string {
    return this.options().find((o) => o.folder === folder)?.label ?? folder;
  }

  private async loadThumbs(list: DesignRefDto[]): Promise<void> {
    for (const r of list) {
      if (this.thumbs()[r.path]) continue;
      try {
        const img = await this.client.designReferenceImage(r.path);
        this.thumbs.update((t) => ({ ...t, [r.path]: `data:${img.mediaType};base64,${img.base64}` }));
      } catch {
        /* se muestra el icono */
      }
    }
  }

  protected onPick(ev: Event): void {
    const el = ev.target as HTMLInputElement;
    const files = [...(el.files ?? [])];
    el.value = '';
    void this.add(files);
  }

  protected onDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.over.set(false);
    void this.add([...(ev.dataTransfer?.files ?? [])]);
  }

  private async add(files: File[]): Promise<void> {
    this.error.set('');
    const def = this.filter() || this.pending().at(-1)?.folder || COMPONENT_PATTERNS[0]!.folder;
    for (const f of files) {
      if (!ACCEPT.test(f.type)) {
        this.error.set(`«${f.name}» no es una imagen PNG, JPG, WEBP o GIF.`);
        continue;
      }
      if (f.size > MAX_IMAGE) {
        this.error.set(`«${f.name}» supera 3,5 MB.`);
        continue;
      }
      const name = f.name && f.name !== 'image.png' ? f.name : `captura-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`;
      const dataUrl = await readAsDataUrl(f);
      this.pending.update((l) => [...l, { key: ++this.seq, name, dataUrl, folder: def, note: '' }]);
    }
  }

  protected patch(key: number, p: Partial<Pending>): void {
    this.pending.update((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  }

  protected setAll(folder: string): void {
    if (folder) this.pending.update((l) => l.map((x) => ({ ...x, folder })));
  }

  protected drop(key: number): void {
    this.pending.update((l) => l.filter((x) => x.key !== key));
  }

  protected async save(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    const done: number[] = [];
    try {
      for (const p of this.pending()) {
        await this.client.designReferenceAdd({ folder: p.folder, name: p.name, base64: p.dataUrl, note: p.note || undefined });
        done.push(p.key);
      }
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.pending.update((l) => l.filter((x) => !done.includes(x.key)));
      this.busy.set(false);
      if (done.length) this.changed.emit();
    }
  }

  protected async remove(r: DesignRefDto): Promise<void> {
    try {
      await this.client.designReferenceRemove(r.path);
      this.changed.emit();
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }
}
