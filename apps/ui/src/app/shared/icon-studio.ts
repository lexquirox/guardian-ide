import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, output, signal, viewChild } from '@angular/core';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

interface Target {
  path: string;
  size: number;
  kind: 'any' | 'maskable' | 'opaque' | 'foreground' | 'background' | 'splash';
  /** Ancho y alto si no es cuadrado (splash). */
  w?: number;
  h?: number;
}

const MAX_LOGO_BYTES = 4_000_000;

/**
 * Estudio de íconos: a partir del logo genera el set para instalar la app en
 * dispositivos (PWA, iPhone/iPad, Android/iOS con Capacitor y escritorio) y el
 * manifest. Todo se dibuja aquí (canvas, sin servicios externos) y Guardian guarda
 * cada archivo validado y auditado. Cumple PROD-PWA-MANIFEST y PROD-APP-ICONS.
 */
@Component({
  selector: 'app-icon-studio',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="studio">
      <div class="col">
        <label class="drop" [class.has]="logo()" (dragover)="$event.preventDefault()" (drop)="onDrop($event)">
          @if (logo(); as l) { <img [src]="l" alt="Logo" /> } @else { <app-icon name="image" [size]="28" /><span>Arrastra tu logo (PNG, SVG, WebP o JPG)<br /><small>Cuadrado y de 1024 px o más, idealmente</small></span> }
          <input type="file" accept="image/png,image/svg+xml,image/webp,image/jpeg" (change)="onFile($event)" aria-label="Elegir logo" />
        </label>

        <div class="grid2">
          <label class="field"><span>Nombre de la app</span><input type="text" maxlength="45" [value]="name()" (input)="name.set(val($event))" /></label>
          <label class="field"><span>Nombre corto</span><input type="text" maxlength="12" [value]="shortName()" (input)="shortName.set(val($event))" /></label>
          <label class="field"><span>Color de fondo del ícono</span><span class="color"><input type="color" [value]="bg()" (input)="bg.set(val($event))" /><code>{{ bg() }}</code></span></label>
          <label class="field"><span>Color del tema</span><span class="color"><input type="color" [value]="theme()" (input)="theme.set(val($event))" /><code>{{ theme() }}</code></span></label>
          <label class="field field--wide"><span>Margen del logo ({{ padding() }}%)</span><input type="range" min="0" max="30" [value]="padding()" (input)="padding.set(+val($event))" /></label>
        </div>

        <fieldset class="targets">
          <legend>Dónde guardar (rutas del proyecto)</legend>
          <label class="field"><span>Carpeta pública de la web</span><input type="text" [value]="publicDir()" (input)="publicDir.set(val($event))" placeholder="public" /></label>
          <label class="field"><span>index.html (añade los enlaces que falten)</span><input type="text" [value]="indexHtml()" (input)="indexHtml.set(val($event))" placeholder="src/index.html" /></label>
          <label class="check"><input type="checkbox" [checked]="capacitor()" (change)="capacitor.set(!capacitor())" /> Android/iOS con Capacitor</label>
          @if (capacitor()) { <label class="field"><span>Carpeta de Capacitor</span><input type="text" [value]="capacitorDir()" (input)="capacitorDir.set(val($event))" placeholder="apps/mobile" /></label> }
          <label class="check"><input type="checkbox" [checked]="electron()" (change)="electron.set(!electron())" /> Escritorio (Electron)</label>
          @if (electron()) { <label class="field"><span>Carpeta de electron-builder</span><input type="text" [value]="electronDir()" (input)="electronDir.set(val($event))" placeholder="apps/desktop" /></label> }
        </fieldset>
      </div>

      <div class="col">
        <h3>Vista previa</h3>
        <div class="previews">
          <figure><canvas #pAndroid width="192" height="192" class="pv pv--round"></canvas><figcaption>Android (maskable)</figcaption></figure>
          <figure><canvas #pIos width="180" height="180" class="pv pv--ios"></canvas><figcaption>iPhone / iPad</figcaption></figure>
          <figure><canvas #pAny width="192" height="192" class="pv"></canvas><figcaption>PWA</figcaption></figure>
          <figure><canvas #pFav width="32" height="32" class="pv pv--fav"></canvas><figcaption>Favicon</figcaption></figure>
        </div>
        <p class="muted small">Se generarán {{ targets().length }} archivos y {{ indexHtml() ? 'se actualizarán' : 'se creará' }} el manifest{{ indexHtml() ? ' y el index.html' : '' }}:</p>
        <ul class="files">@for (t of targets(); track t.path) { <li><code>{{ t.path }}</code><span class="muted dim">{{ t.w ?? t.size }}×{{ t.h ?? t.size }}</span></li> }<li><code>{{ manifestPath() }}</code></li></ul>
        <button type="button" class="go" [disabled]="!logo() || busy()" (click)="generate()"><app-icon name="check" [size]="14" /> {{ busy() ? 'Generando…' : 'Generar e instalar en el proyecto' }}</button>
        @if (message(); as m) { <p class="msg" [class.msg--bad]="m.bad" role="status">{{ m.text }}</p> }
      </div>
    </section>
  `,
  styles: `
    .studio { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--space-6); }
    .col { display: grid; gap: var(--space-4); align-content: start; min-width: 0; }
    h3 { margin: 0; font-size: var(--font-sm); }
    .muted { color: var(--color-text-muted); }
    .small { font-size: var(--font-xs); }
    .drop { position: relative; display: grid; place-items: center; gap: var(--space-2); min-height: 180px; padding: var(--space-4); border: 2px dashed var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-sm); text-align: center; cursor: pointer; }
    .drop.has { border-style: solid; }
    .drop img { max-width: 160px; max-height: 160px; object-fit: contain; }
    .drop input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3); }
    .field { display: grid; gap: var(--space-1); font-size: var(--font-xs); color: var(--color-text-muted); }
    .field--wide { grid-column: 1 / -1; }
    .field input[type='text'] { min-height: 40px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); }
    .color { display: inline-flex; align-items: center; gap: var(--space-2); color: var(--color-text); }
    .color input { width: 44px; height: 32px; padding: 0; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: none; }
    .targets { display: grid; gap: var(--space-3); margin: 0; padding: var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
    .targets legend { padding: 0 var(--space-1); font-size: var(--font-xs); color: var(--color-text-muted); }
    .check { display: flex; align-items: center; justify-content: flex-start; gap: var(--space-2); min-height: 32px; font-size: var(--font-sm); }
    .check input { flex: none; width: 18px; height: 18px; min-height: 0; margin: 0; padding: 0; accent-color: var(--color-primary); }
    .previews { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--space-3); align-items: end; padding: var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface-alt); }
    figure { display: grid; justify-items: center; gap: var(--space-2); margin: 0; }
    figcaption { color: var(--color-text-muted); font-size: var(--font-xs); text-align: center; }
    .pv { width: 72px; height: 72px; box-shadow: 0 6px 16px var(--color-shadow-soft); }
    .pv--round { border-radius: var(--radius-full); }
    .pv--ios { border-radius: 22%; }
    .pv--fav { width: 32px; height: 32px; box-shadow: none; image-rendering: auto; }
    .files { display: grid; gap: var(--space-1); max-height: 180px; margin: 0; padding: 0; overflow: auto; list-style: none; font-size: var(--font-xs); }
    .files code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .files .dim { margin-left: var(--space-2); }
    .go { display: inline-flex; align-items: center; justify-content: center; gap: var(--space-2); min-height: 44px; border: 0; border-radius: var(--radius-full); background: var(--color-primary); color: var(--color-primary-contrast); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .go:disabled { opacity: 0.5; cursor: default; }
    .msg { margin: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--color-success-soft); font-size: var(--font-sm); }
    .msg--bad { background: var(--color-warning-soft); }
    @media (max-width: 899px) { .studio { grid-template-columns: 1fr; } }
  `,
})
export class IconStudio {
  private readonly client = inject(GuardianClient);
  readonly generated = output<void>();

  protected readonly logo = signal<string | undefined>(undefined);
  private image: HTMLImageElement | undefined;
  protected readonly name = signal(this.client.project().name ?? 'Mi app');
  protected readonly shortName = signal((this.client.project().name ?? 'App').slice(0, 12));
  protected readonly bg = signal('#1E1B4B');
  protected readonly theme = signal('#4F46E5');
  protected readonly padding = signal(12);
  protected readonly publicDir = signal('public');
  protected readonly indexHtml = signal('src/index.html');
  protected readonly capacitor = signal(false);
  protected readonly capacitorDir = signal('apps/mobile');
  protected readonly electron = signal(false);
  protected readonly electronDir = signal('apps/desktop');
  protected readonly busy = signal(false);
  protected readonly message = signal<{ text: string; bad?: boolean } | undefined>(undefined);

  private readonly pAndroid = viewChild<ElementRef<HTMLCanvasElement>>('pAndroid');
  private readonly pIos = viewChild<ElementRef<HTMLCanvasElement>>('pIos');
  private readonly pAny = viewChild<ElementRef<HTMLCanvasElement>>('pAny');
  private readonly pFav = viewChild<ElementRef<HTMLCanvasElement>>('pFav');

  protected readonly manifestPath = computed(() => `${this.dir(this.publicDir())}manifest.webmanifest`);
  protected readonly targets = computed<Target[]>(() => {
    const pub = this.dir(this.publicDir());
    const t: Target[] = [
      { path: `${pub}icons/icon-192.png`, size: 192, kind: 'any' },
      { path: `${pub}icons/icon-512.png`, size: 512, kind: 'any' },
      { path: `${pub}icons/icon-maskable-512.png`, size: 512, kind: 'maskable' },
      { path: `${pub}icons/apple-touch-icon.png`, size: 180, kind: 'opaque' },
      { path: `${pub}favicon-32.png`, size: 32, kind: 'any' },
      { path: `${pub}favicon-16.png`, size: 16, kind: 'any' },
    ];
    if (this.capacitor()) {
      const c = this.dir(this.capacitorDir());
      t.push(
        { path: `${c}assets/icon-only.png`, size: 1024, kind: 'opaque' },
        { path: `${c}assets/icon-foreground.png`, size: 1024, kind: 'foreground' },
        { path: `${c}assets/icon-background.png`, size: 1024, kind: 'background' },
        { path: `${c}assets/splash.png`, size: 2732, kind: 'splash' },
        { path: `${c}assets/splash-dark.png`, size: 2732, kind: 'splash' },
      );
    }
    if (this.electron()) t.push({ path: `${this.dir(this.electronDir())}build/icon.png`, size: 1024, kind: 'opaque' });
    return t;
  });

  protected val(e: Event): string {
    const v = (e.target as HTMLInputElement).value;
    queueMicrotask(() => this.preview());
    return v;
  }

  private dir(d: string): string {
    const clean = d.trim().replace(/^\.?\/+/, '').replace(/\/+$/, '');
    return clean ? `${clean}/` : '';
  }

  protected onDrop(e: DragEvent): void {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) void this.load(f);
  }

  protected onFile(e: Event): void {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) void this.load(f);
  }

  private async load(file: File): Promise<void> {
    this.message.set(undefined);
    if (!/^image\/(png|svg\+xml|webp|jpeg)$/.test(file.type) || file.size > MAX_LOGO_BYTES) {
      this.message.set({ text: 'Usa una imagen PNG, SVG, WebP o JPG de menos de 4 MB.', bad: true });
      return;
    }
    const url = await new Promise<string>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.onerror = () => rej(r.error);
      r.readAsDataURL(file);
    });
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    this.image = img;
    this.logo.set(url);
    // Color de fondo sugerido: el píxel de la esquina si el logo no es transparente.
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 8;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0, 8, 8);
      const [r, gg, b, a] = g.getImageData(0, 0, 1, 1).data;
      if ((a ?? 0) > 200) this.bg.set(`#${[r, gg, b].map((x) => (x ?? 0).toString(16).padStart(2, '0')).join('')}`);
    } catch {
      /* SVG sin acceso a píxeles */
    }
    queueMicrotask(() => this.preview());
  }

  /** Versión oscura del color de fondo (splash en modo oscuro), sin colores fijos. */
  private darken(hex: string, f: number): string {
    const n = parseInt(hex.replace('#', ''), 16);
    if (Number.isNaN(n)) return hex;
    const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * f));
    return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  }

  /** Dibuja un ícono. maskable/foreground respetan la zona segura (80 % central). */
  private draw(t: Target, dark = false): HTMLCanvasElement {
    const w = t.w ?? t.size;
    const h = t.h ?? t.size;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    const img = this.image;
    if (t.kind !== 'any' && t.kind !== 'foreground') {
      g.fillStyle = t.kind === 'splash' && dark ? this.darken(this.bg(), 0.35) : this.bg();
      g.fillRect(0, 0, w, h);
    }
    if (!img || t.kind === 'background') return c;
    const pad = this.padding() / 100;
    const box = t.kind === 'maskable' || t.kind === 'foreground' ? Math.min(w, h) * (0.62 - pad / 2) : t.kind === 'splash' ? Math.min(w, h) * 0.28 : Math.min(w, h) * (1 - pad * 2);
    const ratio = img.naturalWidth / img.naturalHeight || 1;
    const dw = ratio >= 1 ? box : box * ratio;
    const dh = ratio >= 1 ? box / ratio : box;
    g.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return c;
  }

  private preview(): void {
    const paint = (ref: ElementRef<HTMLCanvasElement> | undefined, t: Target) => {
      const el = ref?.nativeElement;
      if (!el) return;
      const g = el.getContext('2d')!;
      g.clearRect(0, 0, el.width, el.height);
      g.drawImage(this.draw(t), 0, 0, el.width, el.height);
    };
    paint(this.pAndroid(), { path: '', size: 192, kind: 'maskable' });
    paint(this.pIos(), { path: '', size: 180, kind: 'opaque' });
    paint(this.pAny(), { path: '', size: 192, kind: 'any' });
    paint(this.pFav(), { path: '', size: 32, kind: 'any' });
  }

  private async toBase64(c: HTMLCanvasElement): Promise<string> {
    const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('No se pudo generar la imagen.'))), 'image/png'));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  protected async generate(): Promise<void> {
    if (!this.image) return;
    this.busy.set(true);
    this.message.set(undefined);
    const ws = this.client.workspace;
    try {
      for (const t of this.targets()) {
        await ws.writeAsset(t.path, await this.toBase64(this.draw(t, t.path.endsWith('splash-dark.png'))));
      }
      await this.writeManifest();
      const htmlNote = this.indexHtml().trim() ? await this.patchIndex() : '';
      this.message.set({ text: `Listo: ${this.targets().length} íconos y el manifest guardados por Guardian.${htmlNote}${this.capacitor() ? ' En Capacitor ejecuta: npx @capacitor/assets generate.' : ''}` });
      this.generated.emit();
    } catch (e) {
      this.message.set({ text: e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e), bad: true });
    } finally {
      this.busy.set(false);
    }
  }

  private async writeManifest(): Promise<void> {
    const ws = this.client.workspace;
    const path = this.manifestPath();
    let current: Record<string, unknown> = {};
    try {
      current = JSON.parse((await ws.read(path)).content) as Record<string, unknown>;
    } catch {
      /* nuevo manifest */
    }
    const icons = [
      { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ];
    const manifest = {
      name: this.name().trim() || 'Mi app',
      short_name: this.shortName().trim() || 'App',
      description: (current['description'] as string) ?? `${this.name().trim()}`,
      lang: (current['lang'] as string) ?? 'es',
      start_url: (current['start_url'] as string) ?? '/',
      scope: (current['scope'] as string) ?? '/',
      display: 'standalone',
      orientation: (current['orientation'] as string) ?? 'portrait',
      theme_color: this.theme(),
      background_color: (current['background_color'] as string) ?? '#FFFFFF',
      ...Object.fromEntries(Object.entries(current).filter(([k]) => !['icons', 'name', 'short_name', 'display', 'theme_color'].includes(k))),
      icons,
    };
    const r = await ws.write(path, `${JSON.stringify(manifest, null, 2)}\n`);
    if (!r.saved) throw new Error(r.blocked ?? 'Guardian no guardó el manifest.');
  }

  /** Añade a index.html los enlaces que falten (manifest, favicon, apple-touch-icon, theme-color). */
  private async patchIndex(): Promise<string> {
    const ws = this.client.workspace;
    const path = this.indexHtml().trim();
    let file;
    try {
      file = await ws.read(path);
    } catch {
      return ` No encontré ${path}: añade los enlaces a mano.`;
    }
    const html = file.content;
    const tags: string[] = [];
    if (!/rel=["']manifest["']/i.test(html)) tags.push('<link rel="manifest" href="manifest.webmanifest">');
    if (!/rel=["'](shortcut )?icon["']/i.test(html)) tags.push('<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">', '<link rel="icon" type="image/png" sizes="16x16" href="favicon-16.png">');
    if (!/rel=["']apple-touch-icon["']/i.test(html)) tags.push('<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">');
    if (!/name=["']theme-color["']/i.test(html)) tags.push(`<meta name="theme-color" content="${this.theme()}">`);
    if (!tags.length) return ' index.html ya tenía los enlaces.';
    if (!/<\/head>/i.test(html)) return ` ${path} no tiene </head>: añade los enlaces a mano.`;
    const next = html.replace(/<\/head>/i, `  ${tags.join('\n  ')}\n</head>`);
    const r = await ws.write(path, next, file.hash);
    return r.saved ? ` index.html actualizado (${tags.length} enlace(s)).` : ` index.html: ${r.blocked}`;
  }
}
