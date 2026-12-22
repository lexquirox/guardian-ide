import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, input, output, signal, untracked } from '@angular/core';

/** Tabla normalizada para el diagrama (viene del código de Drizzle o de la base de datos real). */
export interface ErTable {
  name: string;
  /** Archivo:línea (código) o esquema (base de datos). */
  source?: string;
  columns: { name: string; type: string; pk: boolean; notNull: boolean; unique?: boolean; ref?: { table: string; column: string; onDelete?: string; onUpdate?: string } }[];
  /** Claves foráneas (también compuestas). Si falta, se usan las ref de las columnas. */
  links?: { columns: string[]; table: string; toColumns: string[]; onDelete?: string }[];
  /** Distintivos cortos: RLS, particionada… */
  badges?: { label: string; tone?: 'ok' | 'warn' | 'bad' | 'info' }[];
  /** Hay hallazgos de la revisión en esta tabla. */
  warn?: boolean;
}

const COL_W = 264;
const GAP_X = 96;
const GAP_Y = 28;
const PACK_GAP = 72;
const HEAD = 48;
const ROW = 24;

interface Box {
  t: ErTable;
  cols: ErTable['columns'];
  hidden: number;
  x: number;
  y: number;
  h: number;
}

/** Relación seleccionada en el inspector. */
export interface ErEdge {
  from: string;
  columns: string[];
  table: string;
  toColumns: string[];
  onDelete?: string;
  onUpdate?: string;
  /** 1:1 si la FK es única o llave primaria; si no, N:1. */
  cardinality: '1:1' | 'N:1';
}

/** Columna que representa una FK compuesta: la que no es tenant_id. */
const mainIndex = (cols: string[]) => Math.max(0, cols.findIndex((c) => !/^tenant_?id$/i.test(c)));

/**
 * Diagrama entidad-relación. Agrupa las tablas por relaciones (cada grupo con las tablas
 * referenciadas a la izquierda) y reparte los grupos a lo ancho; las tablas sueltas van al
 * final en cuadrícula. Zoom, modo «solo claves» y selección con clic.
 */
@Component({
  selector: 'app-er-diagram',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="bar">
      <div class="zoom" role="group" aria-label="Zoom">
        <button type="button" (click)="zoomBy(-0.1)" aria-label="Alejar">−</button>
        <button type="button" class="pct" (click)="scale.set(1)" title="Tamaño real">{{ round(scale() * 100) }}%</button>
        <button type="button" (click)="zoomBy(0.1)" aria-label="Acercar">+</button>
        <button type="button" (click)="fit()" title="Ajustar al ancho">Ajustar</button>
      </div>
      <span class="tools">
        <button type="button" class="tool" (click)="toggleFull()" [title]="full() ? 'Salir de pantalla completa (Esc)' : 'Pantalla completa'">{{ full() ? '⤡ Salir' : '⤢ Pantalla completa' }}</button>
        @if (canPopout()) { <button type="button" class="tool" (click)="popout.emit()" title="Abrir el diagrama en otra ventana (otro monitor)">⧉ Abrir en ventana</button> }
        @if (hasMoves()) { <button type="button" class="tool" (click)="resetLayout()" title="Volver a la distribución automática">↺ Reordenar</button> }
      </span>
      <button type="button" class="keys" role="switch" [attr.aria-checked]="keysOnly()" [class.is-on]="keysOnly()" (click)="keysOnly.set(!keysOnly())"><span class="sw" aria-hidden="true"></span> Solo claves</button>
      <span class="legend"><b class="k">PK</b> clave primaria · <b class="k k--fk">FK</b> clave foránea · <b class="k k--uq">UQ</b> única @if (active()) { · <b class="k k--out">→</b> apunta a · <b class="k k--in">←</b> la referencian }</span>
    </div>
    <div class="stage">
    <div class="viewport" #viewport>
      <div class="sizer" [style.width.px]="layout().width * scale()" [style.height.px]="layout().height * scale()">
        <div class="er" [style.width.px]="layout().width" [style.height.px]="layout().height" [style.transform]="'scale(' + scale() + ')'">
          <svg class="er__lines" [attr.width]="layout().width" [attr.height]="layout().height" aria-hidden="true">
            @for (l of layout().links; track l.key) {
              <path [attr.d]="l.d" class="er__link" [class.is-out]="active() !== '' && l.from === active()" [class.is-in]="active() !== '' && l.to === active() && l.from !== active()" [class.is-pick]="edge()?.key === l.key" [class.is-dim]="active() !== '' && !(l.from === active() || l.to === active())" />
              <circle [attr.cx]="l.x2" [attr.cy]="l.y2" r="3.5" class="er__dot" [class.is-on]="l.from === active() || l.to === active()" />
              <path [attr.d]="l.d" class="er__hit" (click)="pickEdge(l.key)"><title>{{ l.from }} → {{ l.to }} (clic para ver la relación)</title></path>
            }
          </svg>
          @for (b of layout().boxes; track b.t.name) {
            <section
              class="er__table"
              [class.is-on]="active() === b.t.name"
              [class.is-sel]="selected() === b.t.name"
              [class.is-dim]="active() !== '' && !hot().has(b.t.name)"
              [class.is-parent]="active() !== '' && parents().has(b.t.name)"
              [class.is-child]="active() !== '' && children().has(b.t.name)"
              [class.is-match]="matches().has(b.t.name)"
              [class.is-drag]="dragging() === b.t.name"
              [class.is-warn]="b.t.warn"
              [style.left.px]="b.x"
              [style.top.px]="b.y"
              [style.width.px]="colW"
              [attr.data-table]="b.t.name"
              (mouseenter)="hover.set(b.t.name)"
              (mouseleave)="hover.set('')"
              (click)="clickTable(b.t.name)"
              (dblclick)="openTable.emit(b.t.name)"
              (pointerdown)="dragStart($event, b.t.name)"
              (keydown.enter)="choose(b.t.name)"
              tabindex="0"
              role="button"
              [attr.aria-pressed]="selected() === b.t.name"
              [attr.aria-label]="'Tabla ' + b.t.name"
            >
              <header class="er__head">
                <div class="er__title">
                  <strong [title]="b.t.name">{{ b.t.name }}</strong>
                  <span class="er__badges">
                    @for (g of b.t.badges ?? []; track g.label) { <span class="badge" [attr.data-tone]="g.tone ?? 'info'">{{ g.label }}</span> }
                  </span>
                </div>
                @if (b.t.source) { <button type="button" class="er__src" (click)="$event.stopPropagation(); open.emit(b.t)" [title]="'Abrir ' + b.t.source">{{ short(b.t.source) }}</button> }
              </header>
              <ul>
                @for (c of b.cols; track c.name) {
                  <li [class.is-pk]="c.pk" [title]="c.ref ? 'Referencia a ' + c.ref.table + '.' + c.ref.column + (c.ref.onDelete ? ' · al borrar: ' + c.ref.onDelete : '') : c.name + ' · ' + c.type">
                    <span class="er__key" [class.k--fk]="!c.pk && fkCols(b.t).has(c.name)" [class.k--uq]="!c.pk && !fkCols(b.t).has(c.name) && c.unique">{{ c.pk ? 'PK' : fkCols(b.t).has(c.name) ? 'FK' : c.unique ? 'UQ' : '' }}</span>
                    <span class="er__name">{{ c.name }}</span>
                    <span class="er__type">{{ c.type }}{{ c.notNull || c.pk ? '' : '?' }}</span>
                  </li>
                }
                @if (b.hidden) { <li class="more">+ {{ b.hidden }} columna(s)</li> }
              </ul>
            </section>
          }
        </div>
      </div>
    </div>
    @if (edge(); as e) {
      <aside class="insp" aria-label="Relación">
        <header><strong>Relación</strong><button type="button" class="x" (click)="edgeKey.set('')" aria-label="Cerrar">×</button></header>
        <p class="mono"><b>{{ e.from }}</b>.{{ e.columns.join(', ') }}<br />→ <b>{{ e.table }}</b>.{{ e.toColumns.join(', ') }}</p>
        <dl>
          <dt>Cardinalidad</dt><dd>{{ e.cardinality === '1:1' ? '1:1 — cada ' + e.from + ' tiene como máximo un ' + e.table : 'N:1 — muchos ' + e.from + ' por cada ' + e.table }}</dd>
          <dt>ON DELETE</dt><dd>{{ e.onDelete || 'NO ACTION (por defecto)' }}</dd>
          <dt>ON UPDATE</dt><dd>{{ e.onUpdate || 'NO ACTION (por defecto)' }}</dd>
        </dl>
        @if (e.onDelete === 'CASCADE') { <p class="warn">Borrar un {{ e.table }} borra también sus {{ e.from }}.</p> }
        <div class="insp__acts">
          <button type="button" class="tool tool--primary" (click)="join.emit(e)">Generar JOIN</button>
          <button type="button" class="tool" (click)="select.emit(e.table); edgeKey.set('')">Ir a {{ e.table }}</button>
        </div>
      </aside>
    }
    </div>
  `,
  host: { '[class.is-full]': 'full()', '(document:keydown.escape)': 'full() && toggleFull()', '(document:fullscreenchange)': 'syncFull()' },
  styles: `
    :host { display: grid; gap: var(--space-2); }
    .bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); font-size: var(--font-xs); color: var(--color-text-muted); }
    .zoom { display: inline-flex; border: 1px solid var(--color-border); border-radius: var(--radius-full); overflow: hidden; }
    .zoom button { min-width: 32px; height: 28px; padding: 0 var(--space-2); border: 0; background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .zoom button + button { border-left: 1px solid var(--color-border); }
    .zoom button:hover { background: var(--color-surface-alt); }
    .zoom .pct { min-width: 52px; font-variant-numeric: tabular-nums; }
    .keys { display: inline-flex; align-items: center; gap: var(--space-2); padding: 0; border: 0; background: none; color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .sw { position: relative; width: 28px; height: 16px; border-radius: var(--radius-full); background: var(--color-border); transition: background var(--dur-fast) var(--ease-standard); }
    .sw::after { content: ''; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: var(--radius-full); background: var(--color-surface); transition: transform var(--dur-fast) var(--ease-standard); }
    .keys.is-on .sw { background: var(--color-primary); }
    .keys.is-on .sw::after { transform: translateX(12px); }
    .keys:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; border-radius: var(--radius-sm); }
    .legend { margin-left: auto; }
    :host(.is-full) { position: fixed; inset: 0; z-index: 1000; padding: var(--space-4); background: var(--color-bg, var(--color-surface)); grid-template-rows: auto minmax(0, 1fr); }
    :host(.is-full) .viewport { max-height: none; height: 100%; }
    :host(.is-full) .stage { min-height: 0; }
    .tools { display: inline-flex; gap: var(--space-1); }
    .tool { min-height: 28px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; white-space: nowrap; }
    .tool:hover { background: var(--color-surface-alt); }
    .tool--primary { border-color: var(--color-primary); background: var(--color-primary); color: var(--color-on-primary, var(--color-surface)); }
    .k--out { color: var(--color-success); }
    .k--in { color: var(--color-warning); }
    .stage { position: relative; }
    .er__hit { fill: none; stroke: transparent; stroke-width: 12; pointer-events: stroke; cursor: pointer; }
    .er__link.is-out { stroke: var(--color-success); stroke-opacity: 1; stroke-width: 2.2; }
    .er__link.is-in { stroke: var(--color-warning); stroke-opacity: 1; stroke-width: 2.2; }
    .er__link.is-pick { stroke: var(--color-primary); stroke-opacity: 1; stroke-width: 3; }
    .er__table.is-parent { border-color: var(--color-success); box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-success) 30%, transparent); }
    .er__table.is-child { border-color: var(--color-warning); box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-warning) 30%, transparent); }
    .er__table.is-match { box-shadow: 0 0 0 3px var(--color-primary); }
    .er__table.is-drag { z-index: 5; box-shadow: 0 16px 40px var(--color-shadow-soft); cursor: grabbing; }
    .er__head { cursor: grab; }
    .insp { position: absolute; top: var(--space-3); right: var(--space-3); z-index: 6; width: min(340px, 90%); display: grid; gap: var(--space-2); padding: var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); box-shadow: 0 12px 32px var(--color-shadow-soft); font-size: var(--font-xs); }
    .insp header { display: flex; align-items: center; justify-content: space-between; }
    .insp p { margin: 0; }
    .insp .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; line-height: 1.6; }
    .insp dl { display: grid; grid-template-columns: auto 1fr; gap: var(--space-1) var(--space-3); margin: 0; }
    .insp dt { color: var(--color-text-muted); }
    .insp dd { margin: 0; }
    .insp .warn { padding: var(--space-1) var(--space-2); border-radius: var(--radius-sm); background: var(--color-warning-soft); color: var(--color-warning); }
    .insp__acts { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .x { border: 0; background: none; color: var(--color-text-muted); font-size: 18px; cursor: pointer; }
    .k { color: var(--color-primary); font-weight: 700; }
    .k--fk { color: var(--color-info); }
    .k--uq { color: var(--color-success); }
    .viewport { overflow: auto; max-height: 78vh; border-radius: var(--radius-lg); background: var(--color-surface-alt); padding: var(--space-4); }
    .sizer { position: relative; }
    .er { position: absolute; top: 0; left: 0; transform-origin: 0 0; }
    .er__lines { position: absolute; inset: 0; pointer-events: none; overflow: visible; }
    .er__link { fill: none; stroke: var(--color-text-muted); stroke-opacity: 0.45; stroke-width: 1.5; transition: stroke var(--dur-fast) var(--ease-standard), stroke-opacity var(--dur-fast) var(--ease-standard); }
    .er__link.is-on { stroke: var(--color-primary); stroke-opacity: 1; stroke-width: 2; }
    .er__link.is-dim { stroke-opacity: 0.12; }
    .er__dot { fill: var(--color-text-muted); fill-opacity: 0.6; }
    .er__dot.is-on { fill: var(--color-primary); fill-opacity: 1; }
    .er__table { position: absolute; border-radius: var(--radius-md); background: var(--color-surface); box-shadow: 0 1px 2px var(--color-shadow-soft); border: 1px solid var(--color-border); overflow: hidden; cursor: pointer; transition: opacity var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard); outline: none; }
    .er__table.is-on, .er__table:focus-visible { border-color: var(--color-primary); }
    .er__table.is-sel { border-color: var(--color-primary); box-shadow: 0 0 0 2px var(--color-primary-soft), 0 8px 24px var(--color-shadow-soft); }
    .er__table.is-dim { opacity: 0.35; }
    .er__table.is-warn .er__head { box-shadow: inset 3px 0 0 var(--color-warning); }
    .er__head { display: grid; align-content: center; gap: 2px; height: 48px; padding: 0 var(--space-3); background: var(--color-primary-soft); }
    .er__title { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
    .er__head strong { font-size: var(--font-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .er__badges { display: inline-flex; gap: 2px; flex: none; }
    .badge { padding: 0 var(--space-1); border-radius: var(--radius-sm); font-size: var(--font-xs); font-weight: 600; line-height: 18px; background: var(--color-info-soft); color: var(--color-info); }
    .badge[data-tone='ok'] { background: var(--color-success-soft); color: var(--color-success); }
    .badge[data-tone='warn'] { background: var(--color-warning-soft); color: var(--color-warning); }
    .badge[data-tone='bad'] { background: var(--color-accent-soft); color: var(--color-danger); }
    .er__src { justify-self: start; max-width: 100%; padding: 0; border: 0; background: none; color: var(--color-primary); font: inherit; font-size: var(--font-xs); line-height: 1.2; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; opacity: 0.85; }
    .er__src:hover { opacity: 1; text-decoration: underline; }
    ul { list-style: none; margin: 0; padding: 0; }
    li { display: grid; grid-template-columns: 26px 1fr auto; align-items: center; gap: var(--space-1); height: 24px; padding: 0 var(--space-3) 0 var(--space-2); font-size: var(--font-xs); border-top: 1px solid var(--color-surface-alt); }
    li.is-pk .er__name { font-weight: 700; }
    li.more { display: block; color: var(--color-text-muted); font-style: italic; }
    .er__key { color: var(--color-primary); font-weight: 700; font-size: var(--font-xs); }
    .er__key.k--fk { color: var(--color-info); }
    .er__key.k--uq { color: var(--color-success); }
    .er__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .er__type { color: var(--color-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 120px; }
  `,
})
export class ErDiagram {
  readonly tables = input.required<readonly ErTable[]>();
  /** Tabla seleccionada (la controla quien usa el diagrama). */
  readonly selected = input('');
  /** Clave para recordar posiciones, zoom y «solo claves» (p. ej. conexión|base). */
  readonly storageKey = input('');
  readonly canPopout = input(false);
  /** Texto de búsqueda: resalta las tablas que coinciden y centra la primera. */
  readonly highlight = input('');
  readonly open = output<ErTable>();
  readonly select = output<string>();
  readonly openTable = output<string>();
  readonly popout = output<void>();
  readonly join = output<ErEdge>();
  protected readonly full = signal(false);
  protected readonly offsets = signal<Record<string, { x: number; y: number }>>({});
  protected readonly dragging = signal('');
  protected readonly edgeKey = signal('');
  protected readonly hasMoves = computed(() => Object.keys(this.offsets()).length > 0);
  private drag?: { name: string; x: number; y: number; ox: number; oy: number; moved: boolean };
  private justDragged = false;
  protected readonly colW = COL_W;
  protected readonly hover = signal('');
  protected readonly keysOnly = signal(false);
  protected readonly scale = signal(1);
  private readonly width = signal(1200);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly active = computed(() => this.hover() || this.selected());
  private readonly destroy = inject(DestroyRef);

  constructor() {
    // Posiciones, zoom y modo se recuerdan por conexión + base.
    effect(() => {
      const k = this.storageKey();
      if (!k) return;
      untracked(() => {
        try {
          const v = JSON.parse(localStorage.getItem(`guardian.er.${k}`) ?? 'null') as { o?: Record<string, { x: number; y: number }>; s?: number; k?: boolean } | null;
          this.offsets.set(v?.o ?? {});
          if (v?.s) this.scale.set(v.s);
          this.keysOnly.set(!!v?.k);
        } catch {
          /* sin almacenamiento */
        }
      });
    });
    effect(() => {
      const k = this.storageKey();
      const data = { o: this.offsets(), s: this.scale(), k: this.keysOnly() };
      if (!k || this.dragging()) return;
      try {
        localStorage.setItem(`guardian.er.${k}`, JSON.stringify(data));
      } catch {
        /* sin almacenamiento */
      }
    });
    // Búsqueda: centra la primera tabla que coincide.
    effect(() => {
      const first = [...this.matches()][0];
      if (first) queueMicrotask(() => this.focusTable(first));
    });
    // El ancho disponible decide cuántos grupos caben por fila.
    afterNextRender(() => {
      const el = this.host.nativeElement.querySelector('.viewport') as HTMLElement | null;
      if (!el || typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(() => this.width.set(Math.max(COL_W + 40, el.clientWidth - 32)));
      ro.observe(el);
      this.destroy.onDestroy(() => ro.disconnect());
    });
  }

  /** Enlaces normalizados (compuestos o de una columna). */
  private readonly edges = computed(() =>
    this.tables().flatMap((t) =>
      (t.links?.length ? t.links : t.columns.filter((c) => c.ref).map((c) => ({ columns: [c.name], table: c.ref!.table, toColumns: [c.ref!.column], onDelete: c.ref!.onDelete }))).map((l) => ({ from: t.name, ...l })),
    ),
  );

  private readonly fkByTable = computed(() => {
    const m = new Map<string, Set<string>>();
    for (const e of this.edges()) for (const c of e.columns) m.set(e.from, (m.get(e.from) ?? new Set()).add(c));
    return m;
  });

  protected fkCols(t: ErTable): Set<string> {
    return this.fkByTable().get(t.name) ?? new Set();
  }

  /** Tablas a las que apunta la activa (sus FK salientes). */
  protected readonly parents = computed(() => new Set(this.edges().filter((e) => e.from === this.active() && e.table !== e.from).map((e) => e.table)));
  /** Tablas que referencian a la activa (FK entrantes). */
  protected readonly children = computed(() => new Set(this.edges().filter((e) => e.table === this.active() && e.from !== e.table).map((e) => e.from)));
  protected readonly matches = computed(() => {
    const q = this.highlight().trim().toLowerCase();
    return new Set(q ? this.tables().filter((t) => t.name.toLowerCase().includes(q)).map((t) => t.name) : []);
  });

  /** Relación abierta en el inspector. */
  protected readonly edge = computed<(ErEdge & { key: string }) | undefined>(() => {
    const k = this.edgeKey();
    if (!k) return undefined;
    const e = this.edges().find((x) => `${x.from}.${x.columns.join(',')}>${x.table}` === k);
    if (!e) return undefined;
    const t = this.tables().find((x) => x.name === e.from);
    const cols = t?.columns.filter((c) => e.columns.includes(c.name)) ?? [];
    const one = cols.length > 0 && cols.every((c) => c.unique) || (cols.length > 0 && cols.every((c) => c.pk) && (t?.columns.filter((c) => c.pk).length ?? 0) === cols.length);
    const onUpdate = t?.columns.find((c) => c.name === e.columns[0])?.ref?.onUpdate;
    return { key: k, from: e.from, columns: e.columns, table: e.table, toColumns: e.toColumns, onDelete: e.onDelete, onUpdate, cardinality: one ? '1:1' : 'N:1' };
  });

  /** La tabla activa y sus vecinas directas. */
  protected readonly hot = computed(() => {
    const f = this.active();
    const out = new Set<string>(f ? [f] : []);
    for (const e of this.edges()) {
      if (e.from === f) out.add(e.table);
      if (e.table === f) out.add(e.from);
    }
    return out;
  });

  protected readonly layout = computed(() => {
    const tables = this.tables();
    const names = new Set(tables.map((t) => t.name));
    const edges = this.edges().filter((e) => names.has(e.table));
    const keys = this.keysOnly();
    const visible = (t: ErTable) => {
      const fk = this.fkByTable().get(t.name) ?? new Set<string>();
      if (!keys) return { cols: t.columns, hidden: 0 };
      const cols = t.columns.filter((c) => c.pk || c.unique || fk.has(c.name));
      return { cols, hidden: t.columns.length - cols.length };
    };
    // 1. Grupos conectados (unión-búsqueda).
    const parent = new Map(tables.map((t) => [t.name, t.name]));
    const root = (n: string): string => (parent.get(n) === n ? n : (parent.set(n, root(parent.get(n)!)), parent.get(n)!));
    for (const e of edges) parent.set(root(e.from), root(e.table));
    const groups = new Map<string, ErTable[]>();
    for (const t of tables) groups.set(root(t.name), [...(groups.get(root(t.name)) ?? []), t]);
    // 2. Dentro de cada grupo: nivel = camino más largo hacia las tablas referenciadas.
    const level = new Map<string, number>();
    const out = new Map<string, string[]>();
    for (const e of edges) if (e.from !== e.table) out.set(e.from, [...(out.get(e.from) ?? []), e.table]);
    const visit = (n: string, stack: Set<string>): number => {
      if (level.has(n)) return level.get(n)!;
      if (stack.has(n)) return 0;
      stack.add(n);
      const refs = out.get(n) ?? [];
      const d = refs.length ? 1 + Math.max(...refs.map((r) => visit(r, stack))) : 0;
      stack.delete(n);
      level.set(n, d);
      return d;
    };
    for (const t of tables) visit(t.name, new Set());
    // 3. Cada grupo es un bloque; se reparten a lo ancho y saltan de fila al no caber.
    type Block = { boxes: Box[]; w: number; h: number };
    const blocks: Block[] = [];
    const singles: ErTable[] = [];
    for (const list of groups.values()) {
      if (list.length === 1 && !edges.some((e) => e.from === list[0]!.name || e.table === list[0]!.name)) {
        singles.push(list[0]!);
        continue;
      }
      const cols = new Map<number, ErTable[]>();
      for (const t of list) cols.set(level.get(t.name)!, [...(cols.get(level.get(t.name)!) ?? []), t]);
      const boxes: Box[] = [];
      let h = 0;
      const levels = [...cols.keys()].sort((a, b) => a - b);
      levels.forEach((lv, ci) => {
        let y = 0;
        // Más referenciadas arriba: acorta las líneas.
        const ordered = cols.get(lv)!.sort((a, b) => edges.filter((e) => e.table === b.name).length - edges.filter((e) => e.table === a.name).length || a.name.localeCompare(b.name));
        for (const t of ordered) {
          const v = visible(t);
          const bh = HEAD + (v.cols.length + (v.hidden ? 1 : 0)) * ROW + 2;
          boxes.push({ t, cols: v.cols, hidden: v.hidden, x: ci * (COL_W + GAP_X), y, h: bh });
          y += bh + GAP_Y;
        }
        h = Math.max(h, y - GAP_Y);
      });
      blocks.push({ boxes, w: levels.length * (COL_W + GAP_X) - GAP_X, h });
    }
    blocks.sort((a, b) => b.boxes.length - a.boxes.length);
    // Las tablas sueltas forman un bloque en cuadrícula.
    if (singles.length) {
      const per = Math.max(1, Math.floor((this.width() + GAP_X) / (COL_W + GAP_X)));
      const boxes: Box[] = [];
      const colY = new Array<number>(per).fill(0);
      for (const t of singles.sort((a, b) => a.name.localeCompare(b.name))) {
        const ci = colY.indexOf(Math.min(...colY));
        const v = visible(t);
        const bh = HEAD + (v.cols.length + (v.hidden ? 1 : 0)) * ROW + 2;
        boxes.push({ t, cols: v.cols, hidden: v.hidden, x: ci * (COL_W + GAP_X), y: colY[ci]!, h: bh });
        colY[ci]! += bh + GAP_Y;
      }
      const used = colY.filter((y) => y > 0).length;
      blocks.push({ boxes, w: used * (COL_W + GAP_X) - GAP_X, h: Math.max(...colY) - GAP_Y });
    }
    const maxW = Math.max(this.width(), ...blocks.map((b) => b.w));
    const all: Box[] = [];
    let x = 0;
    let y = 0;
    let rowH = 0;
    for (const b of blocks) {
      if (x > 0 && x + b.w > maxW) {
        x = 0;
        y += rowH + PACK_GAP;
        rowH = 0;
      }
      for (const bx of b.boxes) all.push({ ...bx, x: bx.x + x, y: bx.y + y });
      x += b.w + PACK_GAP;
      rowH = Math.max(rowH, b.h);
    }
    // Posiciones movidas a mano.
    const off = this.offsets();
    for (const b of all) {
      const o = off[b.t.name];
      if (o) {
        b.x = Math.max(0, o.x);
        b.y = Math.max(0, o.y);
      }
    }
    // 4. Líneas: de la columna de la FK (la que no es tenant_id) a la columna destino.
    const pos = new Map(all.map((b) => [b.t.name, b]));
    const links: { key: string; d: string; from: string; to: string; x2: number; y2: number }[] = [];
    for (const e of edges) {
      const a = pos.get(e.from);
      const b = pos.get(e.table);
      if (!a || !b) continue;
      const mi = mainIndex(e.columns);
      const ai = Math.max(0, a.cols.findIndex((c) => c.name === e.columns[mi]));
      const bi = Math.max(0, b.cols.findIndex((c) => c.name === (e.toColumns[mi] ?? e.toColumns[0])));
      const y1 = a.y + HEAD + ai * ROW + ROW / 2;
      const y2 = b.y + HEAD + bi * ROW + ROW / 2;
      const self = a === b;
      const toRight = b.x > a.x + 1;
      const sameCol = Math.abs(b.x - a.x) < 1 && !self;
      const x1 = self || toRight || sameCol ? a.x + COL_W : a.x;
      const x2 = self || sameCol ? b.x + COL_W : toRight ? b.x : b.x + COL_W;
      const bend = self || sameCol ? 44 : Math.max(44, Math.abs(x2 - x1) / 2);
      const d =
        self || sameCol
          ? `M${x1},${y1} C${x1 + bend},${y1} ${x2 + bend},${y2} ${x2},${y2}`
          : `M${x1},${y1} C${x1 + (toRight ? bend : -bend)},${y1} ${x2 + (toRight ? -bend : bend)},${y2} ${x2},${y2}`;
      links.push({ key: `${e.from}.${e.columns.join(',')}>${e.table}`, d, from: e.from, to: e.table, x2, y2 });
    }
    const width = Math.max(COL_W, ...all.map((b) => b.x + COL_W)) + 60;
    const height = Math.max(80, ...all.map((b) => b.y + b.h)) + 20;
    return { boxes: all, links, width, height };
  });

  protected clickTable(name: string): void {
    if (this.justDragged) {
      this.justDragged = false;
      return;
    }
    this.choose(name);
  }

  protected pickEdge(key: string): void {
    this.edgeKey.set(this.edgeKey() === key ? '' : key);
  }

  /** Arrastrar una tabla por su cabecera. */
  protected dragStart(ev: PointerEvent, name: string): void {
    if (ev.button !== 0 || !(ev.target as HTMLElement).closest('.er__head') || (ev.target as HTMLElement).closest('button')) return;
    const b = this.layout().boxes.find((x) => x.t.name === name);
    if (!b) return;
    this.drag = { name, x: ev.clientX, y: ev.clientY, ox: b.x, oy: b.y, moved: false };
    const move = (e: PointerEvent) => {
      const d = this.drag;
      if (!d) return;
      const dx = (e.clientX - d.x) / this.scale();
      const dy = (e.clientY - d.y) / this.scale();
      if (!d.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      d.moved = true;
      this.dragging.set(d.name);
      this.offsets.update((o) => ({ ...o, [d.name]: { x: Math.round(d.ox + dx), y: Math.round(d.oy + dy) } }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (this.drag?.moved) this.justDragged = true;
      this.drag = undefined;
      this.dragging.set('');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  protected syncFull(): void {
    if (!document.fullscreenElement && this.full()) this.full.set(false);
  }

  protected resetLayout(): void {
    this.offsets.set({});
  }

  protected toggleFull(): void {
    const on = !this.full();
    this.full.set(on);
    const el = this.host.nativeElement;
    try {
      if (on && !document.fullscreenElement) void el.requestFullscreen?.().catch(() => undefined);
      if (!on && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    } catch {
      /* la capa fija basta */
    }
  }

  protected choose(name: string): void {
    this.select.emit(this.selected() === name ? '' : name);
  }

  protected zoomBy(d: number): void {
    this.scale.update((s) => Math.min(1.6, Math.max(0.3, Math.round((s + d) * 10) / 10)));
  }

  /** Ajusta el zoom para que el diagrama quepa a lo ancho. */
  protected fit(): void {
    const w = this.layout().width;
    this.scale.set(Math.min(1, Math.max(0.3, Math.floor((this.width() / w) * 100) / 100)));
  }

  /** Lleva la tabla a la vista (desde la búsqueda). */
  focusTable(name: string): void {
    const el = this.host.nativeElement.querySelector(`[data-table="${CSS.escape(name)}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  }

  protected round(n: number): number {
    return Math.round(n);
  }

  protected short(src: string): string {
    return src.split('/').pop() ?? src;
  }
}
