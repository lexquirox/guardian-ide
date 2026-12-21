import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GuardianClient } from '../core/guardian-client';
import { PREVIEWS } from '../core/design.generated';
import { Icon } from '../shared/icon';

type Mode = 'web' | 'mobile' | 'both';
type Family = 'iphone' | 'android' | 'tablet';
/** Recorte de la pantalla: isla dinámica, muesca, cámara perforada o marco clásico con botón. */
type Cutout = 'island' | 'notch' | 'punch' | 'home' | 'none';

interface Device {
  id: string;
  name: string;
  family: Family;
  /** Viewport CSS (lo que ve la página), en vertical. */
  w: number;
  h: number;
  cutout: Cutout;
  /** Alto de la barra de estado (px CSS). */
  bar: number;
  radius: number;
}

/** Tamaños de viewport reales (CSS px) de cada equipo. */
const DEVICES: Device[] = [
  { id: 'iphone-se', name: 'iPhone SE', family: 'iphone', w: 375, h: 667, cutout: 'home', bar: 20, radius: 0 },
  { id: 'iphone-13-mini', name: 'iPhone 13 mini', family: 'iphone', w: 375, h: 812, cutout: 'notch', bar: 44, radius: 44 },
  { id: 'iphone-14', name: 'iPhone 14', family: 'iphone', w: 390, h: 844, cutout: 'notch', bar: 47, radius: 47 },
  { id: 'iphone-15', name: 'iPhone 15', family: 'iphone', w: 393, h: 852, cutout: 'island', bar: 54, radius: 55 },
  { id: 'iphone-15-pro-max', name: 'iPhone 15 Pro Max', family: 'iphone', w: 430, h: 932, cutout: 'island', bar: 54, radius: 55 },
  { id: 'iphone-16-pro', name: 'iPhone 16 Pro', family: 'iphone', w: 402, h: 874, cutout: 'island', bar: 54, radius: 55 },
  { id: 'iphone-17-pro-max', name: 'iPhone 17 Pro Max', family: 'iphone', w: 440, h: 956, cutout: 'island', bar: 54, radius: 55 },
  { id: 'galaxy-s24', name: 'Galaxy S24', family: 'android', w: 360, h: 780, cutout: 'punch', bar: 28, radius: 36 },
  { id: 'galaxy-s24-ultra', name: 'Galaxy S24 Ultra', family: 'android', w: 384, h: 824, cutout: 'punch', bar: 28, radius: 20 },
  { id: 'galaxy-a15', name: 'Galaxy A15', family: 'android', w: 384, h: 854, cutout: 'notch', bar: 28, radius: 30 },
  { id: 'pixel-8', name: 'Pixel 8', family: 'android', w: 412, h: 915, cutout: 'punch', bar: 28, radius: 40 },
  { id: 'pixel-9-pro-xl', name: 'Pixel 9 Pro XL', family: 'android', w: 448, h: 998, cutout: 'punch', bar: 28, radius: 44 },
  { id: 'xiaomi-14', name: 'Xiaomi 14', family: 'android', w: 393, h: 873, cutout: 'punch', bar: 28, radius: 38 },
  { id: 'ipad-mini', name: 'iPad mini', family: 'tablet', w: 744, h: 1133, cutout: 'none', bar: 24, radius: 22 },
  { id: 'ipad-air', name: 'iPad Air', family: 'tablet', w: 820, h: 1180, cutout: 'none', bar: 24, radius: 18 },
  { id: 'ipad-pro-11', name: 'iPad Pro 11"', family: 'tablet', w: 834, h: 1194, cutout: 'none', bar: 24, radius: 18 },
  { id: 'galaxy-tab-s9', name: 'Galaxy Tab S9', family: 'tablet', w: 800, h: 1280, cutout: 'none', bar: 24, radius: 18 },
];

const FAMILIES: { id: Family; label: string }[] = [
  { id: 'iphone', label: 'iPhone' },
  { id: 'android', label: 'Android' },
  { id: 'tablet', label: 'Tablet' },
];

const BEZEL = 12;
const STORE = 'guardian.preview.device';

/** Solo http(s). No usamos bypassSecurityTrust* (regla SEC-XSS): el src se asigna tras validar. */
function safeUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

function readStored(): { id: string; landscape: boolean } | undefined {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(STORE) ?? 'null') as { id?: unknown; landscape?: unknown } | null;
    return v && typeof v.id === 'string' ? { id: v.id, landscape: !!v.landscape } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Vista previa del proyecto en desarrollo. Primero eliges el equipo (iPhone, Android, tablet)
 * y se muestra dentro de su marco, a escala; opcionalmente junto a la vista de escritorio.
 */
@Component({
  selector: 'app-vista-previa',
  imports: [FormsModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Vista previa</h1>
    <form class="card toolbar" (submit)="$event.preventDefault(); load()">
      <input [(ngModel)]="draft" name="url" placeholder="http://localhost:4200" aria-label="URL a previsualizar" />
      <button class="btn btn-primary" type="submit">Cargar</button>
      <button class="btn" type="button" (click)="reload()" [disabled]="!src()" title="Recargar"><app-icon name="refresh" [size]="16" /></button>
      <button class="btn" type="button" (click)="popout()" [disabled]="!src()"><app-icon name="external" [size]="16" /> Ventana</button>
    </form>
    @if (invalid()) { <p class="badge badge-danger">URL no válida (solo http/https).</p> }

    <div class="layout">
      <aside class="card picker" aria-label="Equipo">
        <div class="seg" role="tablist" aria-label="Tipo de equipo">
          @for (f of families; track f.id) {
            <button type="button" role="tab" class="seg__btn" [class.is-on]="family() === f.id" [attr.aria-selected]="family() === f.id" (click)="family.set(f.id)">{{ f.label }}</button>
          }
        </div>
        <div class="devices">
          @for (d of familyDevices(); track d.id) {
            <button type="button" class="dev" [class.is-on]="device().id === d.id" [attr.aria-pressed]="device().id === d.id" (click)="pick(d)">
              <span class="dev__icon" [class.dev__icon--tab]="d.family === 'tablet'" aria-hidden="true"></span>
              <span class="dev__name">{{ d.name }}</span>
              <span class="dev__size">{{ d.w }}×{{ d.h }}</span>
            </button>
          }
        </div>
        <div class="opts">
          <button type="button" class="chip" [class.is-on]="landscape()" [attr.aria-pressed]="landscape()" (click)="toggleLandscape()">Horizontal</button>
          <button type="button" class="chip" [class.is-on]="withWeb()" [attr.aria-pressed]="withWeb()" (click)="withWeb.set(!withWeb())"><app-icon name="monitor" [size]="14" /> + Escritorio</button>
        </div>
      </aside>

      <div class="stage" #stage [class.stage--both]="withWeb()">
        @if (withWeb()) {
          <section class="frame-web" #webBox aria-label="Escritorio">
            <div class="frame-web__scaler" [style.width.px]="previews.web.width" [style.height.px]="previews.web.height" [style.transform]="'scale(' + webScale() + ')'">
              <iframe #webFrame title="Vista de escritorio" sandbox="allow-scripts allow-same-origin allow-forms" [style.width.px]="previews.web.width" [style.height.px]="previews.web.height"></iframe>
            </div>
          </section>
        }
        <section class="device-wrap" [style.width.px]="outerW() * scale()" [style.height.px]="outerH() * scale()" [attr.aria-label]="device().name">
          <div
            class="phone"
            [class]="'phone phone--' + device().cutout + ' phone--' + device().family"
            [class.phone--land]="landscape()"
            [style.width.px]="outerW()"
            [style.height.px]="outerH()"
            [style.border-radius.px]="device().radius ? device().radius + bezel : 36"
            [style.transform]="'scale(' + scale() + ')'"
          >
            <div class="phone__screen" [style.border-radius.px]="device().radius">
              @if (!landscape()) {
                <div class="bar" [style.height.px]="device().bar">
                  <span class="bar__time">{{ time() }}</span>
                  @if (device().cutout === 'island') { <span class="island" aria-hidden="true"></span> }
                  @if (device().cutout === 'notch') { <span class="notch" [class.notch--drop]="device().family === 'android'" aria-hidden="true"></span> }
                  @if (device().cutout === 'punch') { <span class="punch" aria-hidden="true"></span> }
                  <span class="bar__icons" aria-hidden="true"><i class="sig"></i><i class="wifi"></i><i class="bat"></i></span>
                </div>
              }
              <iframe #mobileFrame [title]="'Vista en ' + device().name" sandbox="allow-scripts allow-same-origin allow-forms" [style.width.px]="viewW()" [style.height.px]="viewH()"></iframe>
              @if (!landscape() && device().cutout !== 'home' && device().family !== 'tablet') { <span class="home-ind" aria-hidden="true"></span> }
            </div>
            @if (device().cutout === 'home') { <span class="home-btn" aria-hidden="true"></span> }
          </div>
        </section>
        <p class="muted caption">{{ device().name }} · {{ viewW() }}×{{ viewH() }} · {{ Math.round(scale() * 100) }}%</p>
      </div>
    </div>
  `,
  styles: `
    .toolbar { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; margin-bottom: var(--space-4); }
    .toolbar input { flex: 1 1 240px; }
    .layout { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: var(--space-4); align-items: start; }
    .picker { display: grid; gap: var(--space-3); padding: var(--space-3); position: sticky; top: var(--space-2); }
    .seg { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--space-1); padding: var(--space-1); border-radius: var(--radius-full); background: var(--color-surface-alt); }
    .seg__btn { min-height: 32px; border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .seg__btn.is-on { background: var(--color-surface); color: var(--color-text); font-weight: 600; }
    .devices { display: grid; grid-template-columns: repeat(2, 1fr); gap: var(--space-2); max-height: 52vh; overflow: auto; }
    .dev { display: grid; justify-items: center; gap: var(--space-1); padding: var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-text); font: inherit; cursor: pointer; text-align: center; }
    .dev:hover { background: var(--color-surface-alt); }
    .dev.is-on { border-color: var(--color-primary); background: var(--color-primary-soft); }
    .dev__icon { width: 14px; height: 24px; border: 2px solid currentColor; border-radius: 4px; opacity: 0.7; }
    .dev__icon--tab { width: 20px; height: 26px; }
    .dev__name { font-size: var(--font-xs); font-weight: 600; line-height: 1.2; }
    .dev__size { font-size: var(--font-xs); color: var(--color-text-muted); font-variant-numeric: tabular-nums; }
    .opts { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .chip { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 30px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .chip.is-on { border-color: var(--color-primary); background: var(--color-primary-soft); color: var(--color-primary); }

    .stage { display: grid; justify-items: center; align-content: start; gap: var(--space-2); min-height: 70vh; min-width: 0; }
    .stage--both { grid-template-columns: minmax(0, 1fr) auto; align-items: start; justify-items: stretch; }
    .stage--both .caption { grid-column: 2; justify-self: center; }
    .frame-web { overflow: hidden; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); }
    .frame-web__scaler { transform-origin: top left; }
    iframe { border: 0; display: block; background: var(--color-surface); }

    .device-wrap { position: relative; justify-self: center; }
    :host { --device-bezel: color-mix(in srgb, var(--color-navy) 22%, black); }
    .phone { position: absolute; top: 0; left: 0; box-sizing: border-box; padding: 12px; transform-origin: top left;
      background: var(--device-bezel);
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-text-muted) 45%, var(--device-bezel)), 0 24px 60px color-mix(in srgb, black 45%, transparent); }
    .phone--home { padding: 64px 14px; }
    .phone--home.phone--land { padding: 14px 64px; }
    .phone__screen { position: relative; display: grid; overflow: hidden; width: 100%; height: 100%; background: var(--color-surface); }
    .bar { position: relative; display: flex; align-items: center; justify-content: space-between; padding: 0 22px; background: var(--color-surface); color: var(--color-text); font-size: 13px; font-weight: 600; }
    .phone--android .bar { padding: 0 16px; font-size: 12px; }
    .bar__icons { display: inline-flex; align-items: center; gap: 5px; }
    .bar__icons i { display: block; background: currentColor; }
    .sig { width: 14px; height: 9px; clip-path: polygon(0 100%, 100% 0, 100% 100%); }
    .wifi { width: 12px; height: 9px; border-radius: 12px 12px 0 0; clip-path: polygon(50% 100%, 0 0, 100% 0); }
    .bat { width: 22px; height: 10px; border-radius: 3px; }
    .island { position: absolute; left: 50%; top: 11px; width: 120px; height: 34px; margin-left: -60px; border-radius: 20px; background: var(--device-bezel); }
    .notch { position: absolute; left: 50%; top: 0; width: 150px; height: 30px; margin-left: -75px; border-radius: 0 0 18px 18px; background: var(--device-bezel); }
    .notch--drop { width: 26px; height: 22px; margin-left: -13px; border-radius: 0 0 13px 13px; }
    .punch { position: absolute; left: 50%; top: 7px; width: 13px; height: 13px; margin-left: -6px; border-radius: 50%; background: var(--device-bezel); }
    .home-ind { position: absolute; left: 50%; bottom: 8px; width: 134px; height: 5px; margin-left: -67px; border-radius: 3px; background: color-mix(in srgb, var(--color-text) 70%, transparent); pointer-events: none; }
    .home-btn { position: absolute; left: 50%; bottom: 12px; width: 44px; height: 44px; margin-left: -22px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--color-text-muted) 60%, var(--device-bezel)); }
    .phone--land .home-btn { left: auto; right: 10px; bottom: 50%; margin: 0 0 -22px; }
    .caption { margin: 0; font-size: var(--font-xs); font-variant-numeric: tabular-nums; }

    @media (max-width: 1100px) { .stage--both { grid-template-columns: 1fr; } .stage--both .caption { grid-column: 1; } }
    @media (max-width: 767px) {
      .layout { grid-template-columns: 1fr; }
      .picker { position: static; }
      .devices { grid-template-columns: repeat(3, 1fr); max-height: none; }
    }
  `,
})
export class VistaPrevia {
  readonly url = input<string>('');
  readonly modo = input<Mode>('both');

  private readonly client = inject(GuardianClient);
  protected readonly previews = PREVIEWS;
  protected readonly families = FAMILIES;
  protected readonly bezel = BEZEL;
  protected readonly Math = Math;
  protected readonly draft = signal('');
  protected readonly src = signal<string | undefined>(undefined);
  protected readonly invalid = signal(false);

  private readonly stored = readStored();
  protected readonly device = signal<Device>(DEVICES.find((d) => d.id === this.stored?.id) ?? DEVICES[3]!);
  protected readonly family = signal<Family>(this.device().family);
  protected readonly landscape = signal(this.stored?.landscape ?? false);
  protected readonly withWeb = signal(false);
  protected readonly familyDevices = computed(() => DEVICES.filter((d) => d.family === this.family()));

  /** Viewport que recibe la página (sin la barra de estado en vertical). */
  protected readonly viewW = computed(() => (this.landscape() ? this.device().h : this.device().w));
  protected readonly viewH = computed(() => (this.landscape() ? this.device().w : this.device().h - this.device().bar));
  private readonly padX = computed(() => (this.device().cutout === 'home' ? (this.landscape() ? 64 : 14) : BEZEL));
  private readonly padY = computed(() => (this.device().cutout === 'home' ? (this.landscape() ? 14 : 64) : BEZEL));
  protected readonly outerW = computed(() => (this.landscape() ? this.device().h : this.device().w) + this.padX() * 2);
  protected readonly outerH = computed(() => (this.landscape() ? this.device().w : this.device().h) + this.padY() * 2);

  private readonly stageW = signal(0);
  private readonly stageH = signal(0);
  /** Cabe en el alto de la ventana (y en el ancho disponible). */
  protected readonly scale = computed(() => {
    const room = Math.max(320, (globalThis.innerHeight ?? 900) - (this.stageTop() + 56));
    const byH = room / this.outerH();
    const width = this.withWeb() && this.stageW() > 1100 ? this.stageW() * 0.42 : this.stageW();
    const byW = width ? width / this.outerW() : 1;
    return Math.max(0.3, Math.min(1, byH, byW));
  });
  private readonly stageTop = signal(160);

  protected readonly webWidth = signal(0);
  protected readonly webScale = computed(() => (this.webWidth() ? Math.min(1, this.webWidth() / this.previews.web.width) : 0.5));
  protected readonly time = signal(this.clock());

  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  private readonly webBox = viewChild<ElementRef<HTMLElement>>('webBox');
  private readonly webFrame = viewChild<ElementRef<HTMLIFrameElement>>('webFrame');
  private readonly mobileFrame = viewChild<ElementRef<HTMLIFrameElement>>('mobileFrame');

  constructor() {
    effect(() => {
      const fromQuery = this.url();
      if (fromQuery) {
        this.draft.set(fromQuery);
        this.load();
      }
      this.withWeb.set((this.modo() ?? 'mobile') !== 'mobile');
    });
    // El src se asigna en el DOM solo con URLs validadas.
    effect(() => {
      const s = this.src();
      for (const f of [this.webFrame(), this.mobileFrame()]) if (f && s && f.nativeElement.src !== s) f.nativeElement.src = s;
    });
    effect((onCleanup) => {
      const box = this.webBox()?.nativeElement;
      if (!box) return;
      const ro = new ResizeObserver(([e]) => this.webWidth.set(e?.contentRect.width ?? 0));
      ro.observe(box);
      onCleanup(() => ro.disconnect());
    });
    effect((onCleanup) => {
      const el = this.stage()?.nativeElement;
      if (!el) return;
      const measure = () => {
        this.stageW.set(el.clientWidth);
        this.stageH.set(el.clientHeight);
        this.stageTop.set(Math.max(0, el.getBoundingClientRect().top + (globalThis.scrollY ?? 0)));
      };
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      globalThis.addEventListener('resize', measure);
      measure();
      onCleanup(() => {
        ro.disconnect();
        globalThis.removeEventListener('resize', measure);
      });
    });
    const t = setInterval(() => this.time.set(this.clock()), 30_000);
    effect((onCleanup) => onCleanup(() => clearInterval(t)));
  }

  private clock(): string {
    const d = new Date();
    return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  private remember(): void {
    try {
      globalThis.localStorage?.setItem(STORE, JSON.stringify({ id: this.device().id, landscape: this.landscape() }));
    } catch {
      /* sin almacenamiento: no pasa nada */
    }
  }

  protected pick(d: Device): void {
    this.device.set(d);
    this.remember();
  }

  protected toggleLandscape(): void {
    this.landscape.set(!this.landscape());
    this.remember();
  }

  load() {
    const s = safeUrl(this.draft());
    this.invalid.set(!s);
    this.src.set(s);
  }

  reload() {
    const s = this.src();
    if (!s) return;
    for (const f of [this.webFrame(), this.mobileFrame()]) if (f) f.nativeElement.src = s;
  }

  popout() {
    const s = this.src();
    if (s) void this.client.openPreview(s, this.withWeb() ? 'both' : 'mobile');
  }
}
