import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, inject, input, signal } from '@angular/core';
import { Icon } from './icon';
import { StyleGuideForm } from './style-guide-form';

/**
 * Guía visual viva («Cómo luce»): los componentes base con el estilo recomendado por
 * Guardian (tarjetas pastel de esquinas amplias, botones píldora con relieve, campos
 * rellenos con etiqueta flotante y halo al enfocar, control segmentado, chips, semana
 * tipo calendario y menú inferior en cápsula flotante), con los tokens del proyecto.
 * Los campos, interruptores, chips y pestañas son reales: se pueden probar.
 * Los colores llegan como datos (variables CSS en línea), nunca escritos en el código.
 */
@Component({
  selector: 'app-style-guide',
  imports: [Icon, StyleGuideForm],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="box" [style.height.px]="mobile() ? null : 800 * scale()">
    <div class="frame" [class.frame--mobile]="mobile()" [class.frame--desk]="!mobile()" [style]="vars()" [style.transform]="mobile() ? null : 'scale(' + scale() + ')'" [attr.aria-label]="'Vista ' + view()">
      @if (mobile()) {
        <div class="sg-status" aria-hidden="true"><span>9:41</span><span class="sg-island"></span><span class="sg-sig"><i></i><i></i><i></i></span></div>
      } @else {
        <div class="chrome" aria-hidden="true"><i></i><i></i><i></i><span class="url">{{ (name() || 'mi-app').toLowerCase().replace(' ', '') }}.app</span></div>
        <header class="sg-top">
          @if (logo()) { <img class="sg-logo" [src]="logo()" alt="" /> } @else { <span class="sg-mark">{{ initial() }}</span> }
          <strong class="sg-brand">{{ name() || 'Mi app' }}</strong>
          <nav class="sg-seg sg-seg--nav" aria-label="Secciones">
            @for (t of nav; track t) { <button type="button" [class.is-on]="tab() === t" (click)="tab.set(t)">{{ t }}</button> }
          </nav>
          <label class="sg-search"><app-icon name="search" [size]="14" /><input type="search" placeholder="Buscar servicios…" aria-label="Buscar" /></label>
          <span class="sg-round"><app-icon name="inbox" [size]="16" /><i class="sg-ping"></i></span>
          <span class="sg-avatar">AP</span>
        </header>
      }

      <div class="sg-body">
        <!-- Saludo (móvil) -->
        @if (mobile()) {
          <div class="sg-hello">
            <span class="sg-avatar sg-avatar--lg">AP</span>
            <span class="sg-hello__t"><small>Buenos días</small><strong>Ana Pérez</strong></span>
            <span class="sg-round"><app-icon name="search" [size]="16" /></span>
            <span class="sg-round"><app-icon name="inbox" [size]="16" /><i class="sg-ping"></i></span>
          </div>
        }

        <div class="sg-cols">
          <div class="sg-col">
            <!-- Tarjeta destacada -->
            <section class="sg-hero">
              <h3>Tu semana,<br />bajo control</h3>
              <div class="sg-hero__dark">
                <span><strong class="sg-big">3 servicios</strong><small>El próximo empieza en 40 min</small></span>
                <span class="sg-ring" aria-hidden="true"><span>68%</span></span>
              </div>
            </section>

            @if (!mobile()) {
              <div class="sg-stats">
                <article class="sg-stat sg-stat--accent"><small>Cobrado</small><strong>RD$ 48,250</strong><span class="sg-pill-chip"><app-icon name="up" [size]="12" /> 12%</span></article>
                <article class="sg-stat sg-stat--ok"><small>Clientes</small><strong>126</strong><span class="sg-pill-chip">8 nuevos</span></article>
                <article class="sg-stat sg-stat--warn"><small>Pendiente</small><strong>RD$ 9,800</strong><span class="sg-pill-chip">3 vencidos</span></article>
              </div>
            }

            <!-- Control segmentado -->
            <div class="sg-seg" role="tablist" aria-label="Estado">
              @for (t of segs; track t) { <button type="button" role="tab" [attr.aria-selected]="seg() === t" [class.is-on]="seg() === t" (click)="seg.set(t)">{{ t }}</button> }
            </div>

            <div class="sg-sec"><strong>Tus servicios</strong><span class="sg-link">Ver todo</span></div>

            @for (c of cards; track c.title) {
              <article class="sg-card" [class]="'sg-card sg-card--' + c.tone" tabindex="0">
                <div class="sg-card__top">
                  <span class="sg-tile"><app-icon [name]="c.icon" [size]="16" /></span>
                  <strong>{{ c.title }}</strong>
                  <span class="sg-round sg-round--sm"><app-icon name="arrow" [size]="14" /></span>
                </div>
                <div class="sg-card__chips">
                  <span class="sg-pill-chip"><app-icon name="clock" [size]="12" /> {{ c.state }}</span>
                  <span class="sg-pill-chip"><app-icon name="flag" [size]="12" /> {{ c.prio }}</span>
                </div>
                <span class="sg-bar" aria-hidden="true"><i [style.width.%]="c.pct"></i></span>
                <div class="sg-card__foot">
                  <span class="sg-faces" aria-hidden="true"><i>L</i><i>M</i><i>+3</i></span>
                  <span class="sg-pill-chip">{{ c.date }}</span>
                </div>
              </article>
            }
          </div>

          <div class="sg-col">
            <!-- Semana -->
            <section class="sg-panel">
              <div class="sg-sec"><strong>Noviembre</strong><span class="sg-round sg-round--sm"><app-icon name="chevron" [size]="14" /></span></div>
              <div class="sg-week">
                @for (d of days; track d.n) {
                  <button type="button" class="sg-day" [class.sg-day--mark]="d.mark" [class.is-on]="day() === d.n" (click)="day.set(d.n)"><small>{{ d.w }}</small><strong>{{ d.n }}</strong></button>
                }
              </div>
            </section>

            <app-style-guide-form />

            <div class="sg-toast" role="status"><span class="sg-toast__ic"><app-icon name="check" [size]="14" /></span> Solicitud enviada correctamente.</div>

            <!-- Botones -->
            <div class="sg-btns">
              <button type="button" class="sg-btn sg-btn--primary">Reservar ahora <app-icon name="arrow" [size]="16" /></button>
              <button type="button" class="sg-btn sg-btn--dark">Continuar <app-icon name="arrow" [size]="16" /></button>
              <button type="button" class="sg-btn sg-btn--light"><app-icon name="user" [size]="16" /> Continuar con correo</button>
              <div class="sg-btns__row">
                <button type="button" class="sg-btn sg-btn--danger sg-btn--sm">Cancelar cita</button>
                <span class="sg-text">¿Ya tienes cuenta? <span class="sg-link">Inicia sesión</span></span>
              </div>
            </div>
          </div>
        </div>
      </div>

      @if (mobile()) {
        <nav class="sg-dock" aria-label="Menú">
          <span class="sg-dock__bar">
            @for (n of dock; track n) { <button type="button" [class.is-on]="dockOn() === n" (click)="dockOn.set(n)" [attr.aria-label]="n"><app-icon [name]="n" [size]="16" /></button> }
          </span>
          <button type="button" class="sg-dock__add" aria-label="Crear"><app-icon name="plus" [size]="18" /></button>
        </nav>
      }
    </div>
    </div>
  `,
  styles: `
    :host { display: block; }
    .frame { position: relative; display: flex; flex-direction: column; color: var(--g-text); font-family: var(--g-font); overflow: hidden;
      background:
        radial-gradient(circle at 12% 0%, color-mix(in srgb, var(--g-accent-soft) 85%, transparent), transparent 42%),
        radial-gradient(circle at 100% 30%, color-mix(in srgb, var(--g-soft) 90%, transparent), transparent 45%),
        var(--g-alt); }
        .box { position: relative; min-width: 0; }
    /* Escritorio a tamaño real (1280×800) y escalado para caber: se ve como una pantalla de verdad. */
    .frame--desk { container-type: inline-size; position: absolute; top: 0; left: 0; width: 1280px; height: 800px; transform-origin: top left; border-radius: var(--g-rl); box-shadow: 0 0 0 1px var(--g-border), 0 24px 60px var(--g-shadow); }
    /* Proporción de un teléfono real (390×844): el contenido se desplaza dentro y el menú queda fijo. */
    .frame--mobile { width: 320px; height: 692px; flex: none; margin: 0 auto; border: 10px solid var(--g-text); border-radius: calc(var(--g-rx) + 22px); box-shadow: 0 30px 70px var(--g-shadow); }
    .chrome { display: flex; align-items: center; gap: 6px; padding: var(--space-2) var(--space-3); background: color-mix(in srgb, var(--g-surface) 70%, var(--g-alt)); border-bottom: 1px solid var(--g-border); }
    .chrome i { width: 10px; height: 10px; border-radius: var(--radius-full); background: var(--g-border); }
    .chrome .url { flex: 0 1 280px; margin: 0 auto; padding: 2px var(--space-3); border-radius: var(--radius-full); background: var(--g-surface); color: var(--g-muted); font-size: var(--font-xs); text-align: center; }
    button { font: inherit; color: inherit; cursor: pointer; }
    small { font-size: var(--font-xs); color: var(--g-muted); }

    .sg-status { display: flex; align-items: center; justify-content: space-between; padding: var(--space-2) calc(var(--space-4) + var(--space-1)) 0; font-size: var(--font-xs); font-weight: 700; }
    .sg-island { width: 86px; height: 24px; border-radius: var(--radius-full); background: var(--g-text); }
    .sg-sig { display: flex; gap: 2px; align-items: flex-end; }
    .sg-sig i { width: 3px; border-radius: 1px; background: var(--g-text); }
    .sg-sig i:nth-child(1) { height: 5px; } .sg-sig i:nth-child(2) { height: 8px; } .sg-sig i:nth-child(3) { height: 11px; }

    .sg-top { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-4) var(--space-6); }
    .sg-logo { max-height: 28px; }
    .sg-mark { display: grid; place-items: center; width: 34px; height: 34px; border-radius: var(--g-rm); background: var(--g-primary); color: var(--g-on); font-weight: 800; }
    .sg-brand { font-family: var(--g-hfont); font-size: var(--font-base); }
    .sg-search { display: flex; align-items: center; gap: var(--space-2); margin-left: auto; padding: 0 var(--space-4); height: 40px; border-radius: var(--radius-full); background: var(--g-surface); color: var(--g-muted); box-shadow: 0 4px 14px var(--g-shadow); }
    .sg-search input { width: 160px; border: 0; outline: 0; background: transparent; color: var(--g-text); font: inherit; font-size: var(--font-sm); }

    .sg-body { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none; display: grid; align-content: start; gap: var(--space-4); padding: var(--space-4); padding-bottom: calc(var(--space-4) + 76px); }
    .sg-body::-webkit-scrollbar { display: none; }
    .frame--desk .sg-body { padding: 0 var(--space-6) var(--space-6); }
    .sg-cols { display: grid; gap: var(--space-4); }
    .frame--desk .sg-cols { grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); align-items: start; }
    .sg-col { display: grid; gap: var(--space-3); align-content: start; min-width: 0; }

    .sg-hello { display: flex; align-items: center; gap: var(--space-2); }
    .sg-hello__t { flex: 1; display: grid; line-height: 1.2; }
    .sg-avatar { display: grid; place-items: center; flex: none; width: 34px; height: 34px; border-radius: var(--radius-full); background: var(--g-warn-soft); color: var(--g-text); font-size: var(--font-xs); font-weight: 800; }
    .sg-avatar--lg { width: 42px; height: 42px; background: var(--g-danger-soft); }
    .sg-round { position: relative; display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: var(--radius-full); background: var(--g-surface); box-shadow: 0 4px 14px var(--g-shadow); }
    .sg-round--sm { width: 30px; height: 30px; box-shadow: none; }
    .sg-ping { position: absolute; top: 9px; right: 10px; width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--g-danger); box-shadow: 0 0 0 2px var(--g-surface); }

    .sg-hero { position: relative; display: grid; gap: var(--space-4); padding: calc(var(--space-4) + var(--space-1)); border-radius: var(--g-rx); overflow: hidden;
      background: repeating-linear-gradient(0deg, transparent 0 34px, color-mix(in srgb, var(--g-primary) 7%, transparent) 34px 35px), repeating-linear-gradient(90deg, transparent 0 34px, color-mix(in srgb, var(--g-primary) 7%, transparent) 34px 35px), var(--g-soft); }
    .sg-hero h3 { margin: 0; font-family: var(--g-hfont); font-size: var(--font-xl); line-height: 1.15; letter-spacing: -0.02em; }
    .sg-hero__dark { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); padding: var(--space-4); border-radius: var(--g-rl); background: var(--g-text); color: var(--g-surface); }
    .sg-hero__dark span { display: grid; gap: 2px; }
    .sg-hero__dark small { color: color-mix(in srgb, var(--g-surface) 70%, transparent); }
    .sg-big { font-family: var(--g-hfont); font-size: var(--font-lg); }
    .sg-ring { display: grid; place-items: center; width: 52px; height: 52px; border-radius: var(--radius-full); background: conic-gradient(var(--g-warn) 68%, color-mix(in srgb, var(--g-surface) 20%, transparent) 0); }
    .sg-ring span { display: grid; place-items: center; width: 40px; height: 40px; border-radius: var(--radius-full); background: var(--g-text); font-size: var(--font-xs); font-weight: 700; }

    .sg-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-3); }
    .sg-stat { display: grid; gap: var(--space-1); padding: var(--space-4); border-radius: var(--g-rl); }
    .sg-stat strong { font-family: var(--g-hfont); font-size: var(--font-lg); }
    .sg-stat--accent { background: var(--g-accent-soft); } .sg-stat--ok { background: var(--g-ok-soft); } .sg-stat--warn { background: var(--g-warn-soft); }

    .sg-seg { display: flex; gap: var(--space-1); padding: var(--space-1); border-radius: var(--radius-full); background: var(--g-surface); box-shadow: inset 0 0 0 1px var(--g-border); }
    .sg-seg button { flex: 1; min-height: 38px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-full); background: transparent; color: var(--g-muted); font-size: var(--font-sm); font-weight: 600; transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard); }
    .sg-seg button.is-on { background: var(--g-alt); color: var(--g-text); box-shadow: 0 2px 8px var(--g-shadow); }
    .sg-seg--nav { margin-left: var(--space-4); }
    .sg-seg--nav button { flex: none; min-height: 34px; font-size: var(--font-xs); }

    .sg-sec { display: flex; align-items: center; justify-content: space-between; font-size: var(--font-sm); }
    .sg-sec strong { font-family: var(--g-hfont); font-size: var(--font-base); }
    .sg-link { color: var(--g-primary); font-weight: 700; font-size: var(--font-xs); cursor: pointer; }

    .sg-card { display: grid; gap: var(--space-3); padding: var(--space-4); border-radius: var(--g-rx); outline: 0; transition: transform var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard); }
    .sg-card:hover, .sg-card:focus-visible { transform: translateY(-2px); box-shadow: 0 12px 28px var(--g-shadow); }
    .sg-card:focus-visible { box-shadow: 0 0 0 3px var(--g-soft), 0 12px 28px var(--g-shadow); }
    .sg-card--accent { background: var(--g-accent-soft); } .sg-card--ok { background: var(--g-ok-soft); } .sg-card--info { background: var(--g-info-soft); }
    .sg-card__top { display: flex; align-items: center; gap: var(--space-2); }
    .sg-card__top strong { flex: 1; font-size: var(--font-sm); }
    .sg-tile { display: grid; place-items: center; width: 34px; height: 34px; border-radius: var(--g-rm); background: var(--g-surface); }
    .sg-card__chips, .sg-card__foot { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
    .sg-card__foot { justify-content: space-between; }
    .sg-pill-chip { display: inline-flex; align-items: center; gap: var(--space-1); padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--g-surface); font-size: var(--font-xs); font-weight: 600; }
    .sg-stat .sg-pill-chip { justify-self: start; }
    .sg-bar { height: 8px; border-radius: var(--radius-full); background: color-mix(in srgb, var(--g-surface) 75%, transparent); overflow: hidden; }
    .sg-bar i { display: block; height: 100%; border-radius: inherit; background: var(--g-surface); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--g-text) 8%, transparent); }
    .sg-faces { display: flex; }
    .sg-faces i { display: grid; place-items: center; width: 28px; height: 28px; margin-left: -8px; border: 2px solid var(--g-surface); border-radius: var(--radius-full); background: var(--g-warn-soft); font-size: var(--font-xs); font-style: normal; font-weight: 700; }
    .sg-faces i:first-child { margin-left: 0; background: var(--g-danger-soft); }
    .sg-faces i:last-child { background: var(--g-surface); }

    .sg-panel { display: grid; gap: var(--space-3); padding: var(--space-4); border-radius: var(--g-rx); background: var(--g-surface); box-shadow: 0 8px 24px var(--g-shadow); }
    .sg-week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: var(--space-1); }
    .sg-day { display: grid; justify-items: center; gap: 2px; padding: var(--space-2) 0; border: 0; border-radius: var(--g-rm); background: var(--g-alt); transition: background var(--dur-fast) var(--ease-standard), transform var(--dur-fast) var(--ease-standard); }
    .sg-day small { font-size: var(--font-xs); }
    .sg-day strong { font-size: var(--font-sm); }
    .sg-day--mark { background: var(--g-warn-soft); }
    .sg-day:hover { transform: translateY(-1px); }
    .sg-day.is-on { background: var(--g-text); color: var(--g-surface); }
    .sg-day.is-on small { color: inherit; }


    .sg-toast { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-3) var(--space-4); border-radius: var(--radius-full); background: var(--g-ok-soft); color: var(--g-ok); font-size: var(--font-xs); font-weight: 600; }
    .sg-toast__ic { display: grid; place-items: center; width: 22px; height: 22px; border-radius: var(--radius-full); background: var(--g-ok); color: var(--g-surface); }

    .sg-btns { display: grid; gap: var(--space-2); }
    .sg-btns__row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); flex-wrap: wrap; }
    .sg-btn { display: inline-flex; align-items: center; justify-content: center; gap: var(--space-2); min-height: 52px; padding: 0 var(--space-6); border: 0; border-radius: var(--radius-full); font-size: var(--font-sm); font-weight: 800; transition: transform var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard), filter var(--dur-fast) var(--ease-standard); }
    .sg-btn:hover { transform: translateY(-1px); filter: brightness(1.04); }
    .sg-btn:active { transform: translateY(2px) scale(0.98); }
    .sg-btn:focus-visible { outline: 0; box-shadow: 0 0 0 4px var(--g-soft); }
    .sg-btn--primary { background: var(--g-primary); color: var(--g-on); box-shadow: 0 4px 0 var(--g-strong); }
    .sg-btn--primary:active { box-shadow: 0 1px 0 var(--g-strong); }
    .sg-btn--dark { background: var(--g-text); color: var(--g-surface); }
    .sg-btn--light { background: var(--g-surface); color: var(--g-text); box-shadow: 0 4px 14px var(--g-shadow); }
    .sg-btn--danger { background: var(--g-danger-soft); color: var(--g-danger); }
    .sg-btn--sm { min-height: 40px; padding: 0 var(--space-4); font-size: var(--font-xs); }
    .sg-text { font-size: var(--font-xs); color: var(--g-muted); }

    .sg-dock { position: absolute; left: var(--space-3); right: var(--space-3); bottom: var(--space-3); display: flex; align-items: center; gap: var(--space-2); }
    .sg-dock__bar { flex: 1; display: flex; justify-content: space-around; gap: var(--space-1); padding: var(--space-2); border-radius: var(--radius-full); background: var(--g-text); box-shadow: 0 12px 30px var(--g-shadow); }
    .sg-dock__bar button { display: grid; place-items: center; width: 40px; height: 40px; border: 0; border-radius: var(--radius-full); background: color-mix(in srgb, var(--g-surface) 12%, transparent); color: var(--g-surface); transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard); }
    .sg-dock__bar button.is-on { background: var(--g-surface); color: var(--g-text); }
    .sg-dock__add { display: grid; place-items: center; flex: none; width: 56px; height: 56px; border: 0; border-radius: var(--radius-full); background: var(--g-text); color: var(--g-surface); box-shadow: 0 12px 30px var(--g-shadow); }

    /* Escritorio en poco espacio: una columna y sin buscador ni pestañas en la cabecera. */
    @container (max-width: 880px) { .sg-cols { grid-template-columns: 1fr !important; } .sg-search, .sg-seg--nav { display: none !important; } .sg-top > .sg-round { margin-left: auto; } }
    @container (max-width: 560px) { .sg-stats { grid-template-columns: 1fr 1fr; } }
    @media (prefers-reduced-motion: reduce) { .frame * { transition: none !important; } .sg-card:hover, .sg-btn:hover, .sg-day:hover { transform: none; } }
  `,
})
export class StyleGuide {
  readonly colors = input.required<Record<string, string>>();
  readonly radii = input<Record<string, string>>({});
  readonly font = input('system-ui, sans-serif');
  readonly headingFont = input<string | undefined>(undefined);
  readonly logo = input<string | undefined>(undefined);
  readonly name = input<string | undefined>(undefined);
  readonly view = input<'movil' | 'escritorio'>('movil');

  protected readonly mobile = computed(() => this.view() === 'movil');
  /** Escala de la vista de escritorio (1280 px de ancho real) al espacio disponible. */
  protected readonly scale = signal(0.5);

  constructor() {
    const host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
    const destroy = inject(DestroyRef);
    afterNextRender(() => {
      const fit = () => this.scale.set(Math.min(1, Math.max(0.3, host.clientWidth / 1280)));
      fit();
      const ro = new ResizeObserver(fit);
      ro.observe(host);
      destroy.onDestroy(() => ro.disconnect());
    });
  }
  protected readonly initial = computed(() => (this.name() || 'A').slice(0, 1).toUpperCase());

  protected readonly nav = ['Inicio', 'Servicios', 'Pagos', 'Mensajes'];
  protected readonly segs = ['Pendientes', 'Completados'];
  protected readonly dock = ['home', 'clock', 'chart', 'user'];
  protected readonly days = [
    { w: 'L', n: 17, mark: false },
    { w: 'M', n: 18, mark: true },
    { w: 'M', n: 19, mark: false },
    { w: 'J', n: 20, mark: true },
    { w: 'V', n: 21, mark: false },
    { w: 'S', n: 22, mark: false },
    { w: 'D', n: 23, mark: true },
  ];
  protected readonly cards = [
    { title: 'Limpieza profunda', icon: 'home', tone: 'accent', state: 'En curso', prio: 'Alta', pct: 64, date: '21 nov' },
    { title: 'Instalación de A/C', icon: 'bolt', tone: 'ok', state: 'Confirmado', prio: 'Media', pct: 30, date: '24 nov' },
    { title: 'Pintura de sala', icon: 'heart', tone: 'info', state: 'Cotizando', prio: 'Baja', pct: 12, date: '28 nov' },
  ];

  protected readonly tab = signal('Inicio');
  protected readonly seg = signal('Pendientes');
  protected readonly day = signal(19);
  protected readonly dockOn = signal('home');

  /** Variables de la vista previa (valores del proyecto). */
  protected readonly vars = computed(() => {
    const c = this.colors();
    const r = this.radii();
    const v: Record<string, string> = {
      '--g-primary': c['primary'] ?? '',
      '--g-strong': c['primary-strong'] ?? c['primary'] ?? '',
      '--g-on': c['primary-contrast'] ?? '',
      '--g-soft': c['primary-soft'] ?? '',
      '--g-accent': c['accent'] ?? '',
      '--g-accent-soft': c['accent-soft'] ?? '',
      '--g-surface': c['surface'] ?? '',
      '--g-alt': c['surface-alt'] ?? '',
      '--g-text': c['text'] ?? '',
      '--g-muted': c['text-muted'] ?? '',
      '--g-border': c['border'] ?? '',
      '--g-ok': c['success'] ?? '',
      '--g-ok-soft': c['success-soft'] ?? '',
      '--g-warn': c['warning'] ?? '',
      '--g-warn-soft': c['warning-soft'] ?? '',
      '--g-danger': c['danger'] ?? '',
      '--g-danger-soft': c['danger-soft'] ?? '',
      '--g-info-soft': c['info-soft'] ?? c['primary-soft'] ?? '',
      '--g-shadow': c['shadow-soft'] ?? '',
      '--g-rm': r['md'] ?? '14px',
      '--g-rl': r['lg'] ?? '22px',
      '--g-rx': r['xl'] ?? '28px',
      '--g-font': this.font(),
      '--g-hfont': this.headingFont() ?? this.font(),
    };
    return Object.entries(v)
      .filter(([, val]) => val)
      .map(([k, val]) => `${k}: ${val}`)
      .join('; ');
  });
}
