import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, OnInit, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { DbConnectionDto, DbQueryResultDto, DbRowsDto, DbTableInfoDto, DbTestDto, DbTraceDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { ErDiagram, type ErEdge, type ErTable } from './er-diagram';
import { Icon } from './icon';

type Engine = 'postgres' | 'mysql' | 'mariadb';
type Draft = Partial<DbConnectionDto> & { password?: string; sshSecret?: string };

export const ENGINES: { id: Engine; label: string; port: number; scheme: string }[] = [
  { id: 'postgres', label: 'PostgreSQL', port: 5432, scheme: 'postgresql' },
  { id: 'mysql', label: 'MySQL', port: 3306, scheme: 'mysql' },
  { id: 'mariadb', label: 'MariaDB', port: 3306, scheme: 'mariadb' },
];

interface Tab {
  id: string;
  kind: 'table' | 'console' | 'diagram';
  conn: string;
  db?: string;
  schema?: string;
  table?: string;
  title: string;
  /** Pestaña de tabla */
  where?: string;
  order?: string;
  offset?: number;
  rows?: DbRowsDto;
  /** Consola */
  sql?: string;
  result?: DbQueryResultDto;
  /** Resultados de la última ejecución (una pestaña por sentencia, como DataGrip). */
  results?: { sql: string; result?: DbQueryResultDto; error?: string; write: boolean }[];
  shown?: number;
  /** Diagrama: tabla seleccionada, panel inferior y recorrido. */
  pick?: string;
  dock?: 'datos' | 'trace' | 'mensajes';
  dockH?: number;
  sample?: DbRowsDto;
  traceKey?: string;
  trace?: DbTraceDto;
  traceTable?: string;
  log?: { at: string; text: string; bad?: boolean }[];
}

/** URL tipo DataGrip/JDBC → campos. La contraseña nunca se queda en la URL. */
export function parseDbUrl(raw: string): Draft | undefined {
  const s = raw.trim().replace(/^jdbc:/i, '');
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return undefined;
  }
  const scheme = u.protocol.replace(':', '').toLowerCase();
  const engine: Engine | undefined = /^postgres/.test(scheme) ? 'postgres' : scheme === 'mariadb' ? 'mariadb' : scheme === 'mysql' ? 'mysql' : undefined;
  if (!engine) return undefined;
  const def = ENGINES.find((e) => e.id === engine)!;
  return {
    engine,
    host: u.hostname.replace(/^\[|\]$/g, '') || 'localhost',
    port: u.port ? Number(u.port) : def.port,
    user: decodeURIComponent(u.username || ''),
    password: u.password ? decodeURIComponent(u.password) : undefined,
    database: decodeURIComponent(u.pathname.replace(/^\//, '').split('/')[0] ?? ''),
    ssl: /sslmode=(require|verify)|ssl=true|useSSL=true/i.test(u.search),
  };
}

function buildUrl(d: Draft): string {
  const e = ENGINES.find((x) => x.id === (d.engine ?? 'postgres'))!;
  const user = d.user ? `${encodeURIComponent(d.user)}@` : '';
  return `${e.scheme}://${user}${d.host || 'localhost'}:${d.port || e.port}${d.database ? `/${d.database}` : ''}`;
}

/** (Compatibilidad) sentencia que contiene el cursor. */
export function statementAt(text: string, pos: number): string {
  let start = 0;
  let q: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === q) q = undefined;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') q = ch;
    else if (ch === '-' && text[i + 1] === '-') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl;
    } else if (ch === ';') {
      if (pos <= i) return text.slice(start, i).trim();
      start = i + 1;
    }
  }
  return text.slice(start).trim();
}

/** Sentencias por separado (respeta comillas y comentarios «--»). */
export function splitStatements(text: string): { sql: string; start: number; end: number }[] {
  const out: { sql: string; start: number; end: number }[] = [];
  let start = 0;
  let q: string | undefined;
  const push = (end: number) => {
    const raw = text.slice(start, end);
    const sql = raw.trim();
    if (sql && !/^(--[^\n]*\s*)+$/.test(sql)) out.push({ sql, start: start + raw.indexOf(sql), end });
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === q) q = undefined;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') q = ch;
    else if (ch === '-' && text[i + 1] === '-') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl;
    } else if (ch === ';') {
      push(i);
      start = i + 1;
    }
  }
  push(text.length);
  return out;
}

/** ¿La sentencia cambia datos o estructura? Entonces va por «Ejecutar cambio» (con confirmación). */
export function isWrite(sql: string): boolean {
  const s = sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').trim().toLowerCase();
  if (/^with\b/.test(s)) return /\b(insert|update|delete|merge)\b/.test(s.replace(/'(?:[^']|'')*'/g, "''"));
  return /^(insert|update|delete|merge|create|alter|drop|truncate|grant|revoke|rename|comment|vacuum|reindex|cluster|replace|call|do|lock|refresh|analyze|load|optimize|repair)\b/.test(s);
}

const stamp = () => new Date().toLocaleTimeString('es-DO', { hour12: false });

/** Pestañas abiertas: sobreviven al cambiar de sección (se pierden al cerrar la app). */
const TABS_KEY = 'guardian.db.tabs';
function restoreTabs(): { tabs: Tab[]; active: string } {
  try {
    const v = JSON.parse(localStorage.getItem(TABS_KEY) ?? 'null') as { tabs?: Tab[]; active?: string } | null;
    return { tabs: (v?.tabs ?? []).filter((t) => t && t.id && t.conn), active: v?.active ?? '' };
  } catch {
    return { tabs: [], active: '' };
  }
}
const memory: { tabs: Tab[]; active: string } = restoreTabs();
/** Solo lo que se puede volver a leer: sin filas ni resultados (pueden ser datos personales). */
const slim = (t: Tab): Tab => ({ id: t.id, kind: t.kind, conn: t.conn, db: t.db, schema: t.schema, table: t.table, title: t.title, where: t.where, order: t.order, sql: t.sql, pick: t.pick, dock: t.dock, dockH: t.dockH, traceKey: t.traceKey, traceTable: t.traceTable });

/**
 * Base de datos al estilo DataGrip: explorador (conexión → bases → tablas → columnas),
 * pestañas de tablas con WHERE / ORDER BY y consolas SQL. PostgreSQL, MySQL y MariaDB,
 * directa o por túnel SSH. Lo de solo lectura corre en transacciones READ ONLY; los
 * cambios los confirma un diálogo de la computadora y quedan en la auditoría.
 */
@Component({
  selector: 'app-db-admin',
  imports: [FormsModule, Icon, ErDiagram],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './db-admin-view.html',
  styleUrl: './db-admin-view.css',
})
export class DbAdminView implements OnInit {
  /** Ventana independiente: abre solo el diagrama de esta conexión/base. */
  readonly popConn = input('');
  readonly popDb = input('');
  private readonly client = inject(GuardianClient);
  protected readonly engines = ENGINES;
  /** LIMIT que se añade a los SELECT sin LIMIT (guardrail para tablas grandes). */
  protected readonly autoLimit = signal<number>(Number(globalThis.localStorage?.getItem('guardian.db.limit')) || 500);
  protected readonly latency = signal<Record<string, number>>({});
  protected readonly conns = signal<DbConnectionDto[]>([]);
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  // ── Explorador ──
  protected readonly open = signal<Record<string, boolean>>({});
  protected readonly dbs = signal<Record<string, string[]>>({});
  protected readonly tablesOf = signal<Record<string, DbTableInfoDto[]>>({});
  protected readonly loadingNode = signal('');
  protected readonly addMenu = signal(false);
  protected readonly search = signal('');

  /** Aviso visual: conexión con cambios habilitados fuera de esta computadora (posible producción). */
  protected isRisky(c: DbConnectionDto): boolean {
    const local = !c.host || /^(localhost|127\.|::1)/.test(c.host) || c.fromProject;
    return !!c.allowWrite && (!local || /prod/i.test(`${c.name} ${c.database}`));
  }

  private q(c: DbConnectionDto | undefined, s: string): string {
    return c && (c.engine === 'mysql' || c.engine === 'mariadb') ? `\`${s}\`` : `"${s}"`;
  }

  private fullName(c: DbConnectionDto | undefined, t: { schema: string; name: string }, db?: string): string {
    const my = c && (c.engine === 'mysql' || c.engine === 'mariadb');
    return my || t.schema === 'public' || t.schema === db ? this.q(c, t.name) : `${this.q(c, t.schema)}.${this.q(c, t.name)}`;
  }

  protected selectSql(c: DbConnectionDto, db: string, t: DbTableInfoDto): string {
    return `SELECT t.*\nFROM ${this.fullName(c, t, db)} t\nLIMIT ${this.autoLimit()};`;
  }

  /** SELECT con JOIN a todas las tablas a las que apunta (sus FK). */
  protected joinSql(c: DbConnectionDto, db: string, t: DbTableInfoDto): string {
    const all = this.tablesOf()[`${c.id}|${db}`] ?? [];
    const fks = t.columns.filter((x) => x.fk);
    const lines = fks.map((x, i) => {
      const target = all.find((y) => y.name === x.fk!.table) ?? { schema: t.schema, name: x.fk!.table };
      return `LEFT JOIN ${this.fullName(c, target, db)} j${i + 1} ON j${i + 1}.${this.q(c, x.fk!.column)} = t.${this.q(c, x.name)}`;
    });
    return `SELECT t.*${fks.map((_, i) => `, j${i + 1}.*`).join('')}\nFROM ${this.fullName(c, t, db)} t${lines.length ? `\n${lines.join('\n')}` : ''}\nLIMIT ${this.autoLimit()};`;
  }

  protected edgeJoin(t: Tab, e: ErEdge): void {
    const c = this.connOf(t);
    if (!c || !t.db) return;
    const all = this.tablesOf()[`${t.conn}|${t.db}`] ?? [];
    const a = all.find((x) => x.name === e.from) ?? { schema: '', name: e.from };
    const b = all.find((x) => x.name === e.table) ?? { schema: '', name: e.table };
    const on = e.columns.map((col, i) => `a.${this.q(c, col)} = b.${this.q(c, e.toColumns[i] ?? e.toColumns[0]!)}`).join(' AND ');
    this.openConsole(c, t.db, `SELECT a.*, b.*\nFROM ${this.fullName(c, a, t.db)} a\nJOIN ${this.fullName(c, b, t.db)} b ON ${on}\nLIMIT ${this.autoLimit()};`);
  }

  protected async copy(text: string, what: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.toast(`${what} copiado.`);
    } catch {
      this.toast('No se pudo copiar.');
    }
  }

  protected setAutoLimit(n: number): void {
    this.autoLimit.set(n);
    try {
      localStorage.setItem('guardian.db.limit', String(n));
    } catch {
      /* sin almacenamiento */
    }
  }

  // ── Diagrama: tabla elegida, panel inferior (Datos · Recorrido · Mensajes) ──
  protected showInDiagram(c: DbConnectionDto, db: string, t: DbTableInfoDto): void {
    this.openDiagram(c, db);
    const tab = this.tab();
    if (tab?.kind === 'diagram') {
      this.patchTab(tab.id, { pick: t.name });
      void this.sample(t.name);
    }
  }

  protected async pickInDiagram(name: string): Promise<void> {
    const t = this.tab();
    if (!t || t.kind !== 'diagram') return;
    this.patchTab(t.id, { pick: name || undefined, traceTable: name || t.traceTable });
    if (name && (t.dock ?? 'datos') === 'datos') await this.sample(name);
  }

  protected async sample(name: string): Promise<void> {
    const t = this.tab();
    if (!t || t.kind !== 'diagram' || !t.db) return;
    const info = (this.tablesOf()[`${t.conn}|${t.db}`] ?? []).find((x) => x.name === name);
    if (!info) return;
    const rows = await this.run(() => this.client.db.rows(t.conn, t.db, info.schema, info.name, { limit: Math.min(100, this.autoLimit()) }));
    if (rows) this.patchTab(t.id, { sample: rows, dock: t.dock ?? 'datos', log: [...(t.log ?? []), { at: stamp(), text: `SELECT * FROM ${info.name} LIMIT ${Math.min(100, this.autoLimit())} · ${rows.rows.length} fila(s) de ${rows.total}` }].slice(-120) });
  }

  protected setDock(d: Tab['dock']): void {
    const t = this.tab();
    if (!t) return;
    this.patchTab(t.id, { dock: d });
    if (d === 'datos' && t.pick && !t.sample) void this.sample(t.pick);
  }

  protected setTraceKey(v: string): void {
    const t = this.tab();
    if (t) this.patchTab(t.id, { traceKey: v });
  }

  /** Recorre un registro real: padres (sus FK) e hijos (quién lo referencia), en un paso. */
  protected async runTrace(table?: string, key?: Record<string, unknown>): Promise<void> {
    const t = this.tab();
    if (!t || t.kind !== 'diagram' || !t.db) return;
    const name = table ?? t.traceTable ?? t.pick;
    const info = (this.tablesOf()[`${t.conn}|${t.db}`] ?? []).find((x) => x.name === name);
    if (!info) return this.error.set('Elige una tabla en el diagrama.');
    const pk = info.columns.filter((c) => c.pk).map((c) => c.name);
    let k = key;
    if (!k) {
      const raw = (t.traceKey ?? '').trim();
      if (!raw) return this.error.set(`Escribe el valor de ${pk.join(', ') || 'la llave'} a recorrer.`);
      const parts = raw.split(',').map((x) => x.trim());
      k = Object.fromEntries(pk.map((col, i) => [col, parts[i] ?? parts[0]]));
    }
    const r = await this.run(() => this.client.db.trace(t.conn, t.db, info.schema, info.name, k!));
    if (r) {
      this.patchTab(t.id, {
        trace: r,
        dock: 'trace',
        pick: info.name,
        traceTable: info.name,
        traceKey: pk.map((c) => String(k![c])).join(', '),
        log: [...(t.log ?? []), { at: stamp(), text: `Recorrido ${info.name} ${JSON.stringify(k)} · ${r.parents.length} padre(s), ${r.children.reduce((n, c) => n + c.total, 0)} hijo(s) · ${r.ms} ms` }].slice(-120),
      });
    }
  }

  protected traceFrom(table: string, row: Record<string, unknown> | null, pk?: string[]): void {
    if (!row) return;
    const t = this.tab();
    const info = (this.tablesOf()[`${t?.conn}|${t?.db}`] ?? []).find((x) => x.name === table);
    const keys = pk ?? info?.columns.filter((c) => c.pk).map((c) => c.name) ?? [];
    if (!keys.length) return;
    void this.runTrace(table, Object.fromEntries(keys.map((k) => [k, row[k]])));
  }

  protected pkOf(t: Tab, table: string): string[] {
    return (this.tablesOf()[`${t.conn}|${t.db}`] ?? []).find((x) => x.name === table)?.columns.filter((c) => c.pk).map((c) => c.name) ?? [];
  }

  protected brief(row: Record<string, unknown> | null): string {
    if (!row) return '(sin registro)';
    return Object.entries(row)
      .slice(0, 5)
      .map(([k, v]) => `${k}: ${this.cell(v)}`)
      .join(' · ');
  }

  protected keysOf(row: Record<string, unknown>): string[] {
    return Object.keys(row);
  }

  /** Arrastrar el borde del panel inferior. */
  protected dockResize(ev: PointerEvent): void {
    const t = this.tab();
    if (!t) return;
    const y0 = ev.clientY;
    const h0 = t.dockH ?? 280;
    const move = (e: PointerEvent) => this.patchTab(t.id, { dockH: Math.min(window.innerHeight * 0.8, Math.max(140, h0 + (y0 - e.clientY))) });
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  protected popOut(t: Tab): void {
    void this.client.openDiagram(t.conn, t.db);
  }

  protected openTableByName(t: Tab, name: string): void {
    const c = this.connOf(t);
    const info = (this.tablesOf()[`${t.conn}|${t.db}`] ?? []).find((x) => x.name === name);
    if (c && t.db && info) void this.openTable(c, t.db, info);
  }

  // ── Pestañas ──
  protected readonly tabs = signal<Tab[]>(memory.tabs);
  protected readonly active = signal(memory.active);
  protected readonly running = signal<{ started: number; now: number; label: string } | undefined>(undefined);
  protected readonly cursorPos = signal(0);
  protected readonly selection = signal('');
  /** La sentencia que se ejecutará con ⌘⏎ (la selección o la del cursor). */
  protected readonly target = computed(() => {
    const t = this.tab();
    if (!t || t.kind !== 'console') return undefined;
    const sel = this.selection();
    if (sel) return { sql: sel, sel: true };
    const pos = this.cursorPos();
    const parts = splitStatements(t.sql ?? '');
    const hit = parts.find((p) => pos >= p.start && pos <= p.end + 1) ?? parts.filter((p) => p.start <= pos).at(-1) ?? parts[0];
    return hit ? { sql: hit.sql, sel: false } : undefined;
  });
  protected readonly statementCount = computed(() => splitStatements(this.tab()?.sql ?? '').length);
  protected readonly isWrite = isWrite;
  protected readonly tab = computed(() => this.tabs().find((t) => t.id === this.active()));
  protected readonly edit = signal<{ mode: 'update' | 'insert'; key?: Record<string, unknown>; values: Record<string, string> } | undefined>(undefined);

  // ── Diálogo de conexión ──
  private readonly dlg = viewChild<ElementRef<HTMLDialogElement>>('dlg');
  protected readonly draft = signal<Draft | undefined>(undefined);
  protected readonly dlgTab = signal<'general' | 'ssh'>('general');
  protected readonly urlText = signal('');
  protected readonly testing = signal(false);
  protected readonly testResult = signal<{ ok: boolean; text: string; databases?: string[] } | undefined>(undefined);

  constructor() {
    effect(() => {
      memory.tabs = this.tabs();
      memory.active = this.active();
      if (this.popConn()) return;
      try {
        localStorage.setItem(TABS_KEY, JSON.stringify({ tabs: memory.tabs.map(slim), active: memory.active }));
      } catch {
        /* sin almacenamiento */
      }
    });
  }

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  private async run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    this.busy.set(true);
    this.error.set('');
    try {
      return await fn();
    } catch (e) {
      this.error.set((e as Error).message);
      return undefined;
    } finally {
      this.busy.set(false);
    }
  }

  private async load(): Promise<void> {
    const list = await this.run(() => this.client.db.list());
    if (!list) return;
    this.conns.set(list);
    const pc = this.popConn();
    if (pc) {
      const c = list.find((x) => x.id === pc);
      if (!c) return;
      const db = this.popDb() || c.database || undefined;
      if (db) {
        await this.loadTables(c.id, db);
        this.tabs.set([]);
        this.openDiagram(c, db);
      }
      return;
    }
    if (list.length === 1 && !this.open()[list[0]!.id]) await this.toggleConn(list[0]!);
  }

  protected engineLabel(c: { engine?: string }): string {
    return ENGINES.find((e) => e.id === (c.engine ?? 'postgres'))?.label ?? 'PostgreSQL';
  }

  protected where(c: DbConnectionDto): string {
    if (c.fromProject) return 'DATABASE_URL del proyecto';
    return c.kind === 'ssh' ? `${c.ssh?.host} · SSH → ${c.host}:${c.port}` : `${c.host}:${c.port}`;
  }

  // ── Árbol ──
  protected isOpen(key: string): boolean {
    return !!this.open()[key];
  }
  protected toggleNode(key: string): void {
    this.setOpen(key, !this.isOpen(key));
  }
  private setOpen(key: string, v: boolean): void {
    this.open.update((o) => ({ ...o, [key]: v }));
  }

  protected async toggleConn(c: DbConnectionDto): Promise<void> {
    const k = c.id;
    if (this.isOpen(k)) return this.setOpen(k, false);
    this.setOpen(k, true);
    if (this.dbs()[k]) return;
    this.loadingNode.set(k);
    const t0 = performance.now();
    const list = await this.run(() => this.client.db.databases(c.id));
    if (list) this.latency.update((m) => ({ ...m, [c.id]: Math.round(performance.now() - t0) }));
    this.loadingNode.set('');
    if (!list) return this.setOpen(k, false);
    // La base configurada primero; si es la única, se abre sola.
    const sorted = c.database ? [c.database, ...list.filter((d) => d !== c.database)] : list;
    this.dbs.update((m) => ({ ...m, [k]: sorted }));
    if (sorted.length === 1) await this.toggleDb(c, sorted[0]!);
  }

  protected async toggleDb(c: DbConnectionDto, db: string): Promise<void> {
    const k = `${c.id}|${db}`;
    if (this.isOpen(k)) return this.setOpen(k, false);
    this.setOpen(k, true);
    if (!this.tablesOf()[k]) await this.loadTables(c.id, db);
  }

  protected async loadTables(id: string, db: string): Promise<void> {
    const k = `${id}|${db}`;
    this.loadingNode.set(k);
    const t = await this.run(() => this.client.db.tables(id, db));
    this.loadingNode.set('');
    if (t) this.tablesOf.update((m) => ({ ...m, [k]: t }));
  }

  protected tablesFor(id: string, db: string): DbTableInfoDto[] {
    const q = this.search().trim().toLowerCase();
    const list = this.tablesOf()[`${id}|${db}`] ?? [];
    return q ? list.filter((t) => t.name.toLowerCase().includes(q)) : list;
  }

  protected async refreshConn(c: DbConnectionDto): Promise<void> {
    this.dbs.update((m) => ({ ...m, [c.id]: undefined as never }));
    this.tablesOf.update((m) => Object.fromEntries(Object.entries(m).filter(([k]) => !k.startsWith(`${c.id}|`))));
    this.setOpen(c.id, false);
    await this.toggleConn(c);
  }

  protected async testConn(c: DbConnectionDto): Promise<void> {
    const r = await this.run(() => this.client.db.test(c.id));
    if (r) this.toast(`«${c.name}»: conectado · ${r.version} · ${r.ms} ms`);
  }

  protected readonly note = signal('');
  private toast(t: string): void {
    this.note.set(t);
    setTimeout(() => this.note() === t && this.note.set(''), 5000);
  }

  // ── Pestañas ──
  private addTab(t: Tab): void {
    const same = this.tabs().find((x) => x.kind === t.kind && x.conn === t.conn && x.db === t.db && x.table === t.table && t.kind !== 'console');
    if (same) {
      this.active.set(same.id);
      return;
    }
    this.tabs.update((l) => [...l, t]);
    this.active.set(t.id);
  }

  protected patchTabPublic(id: string, p: Partial<Tab>): void {
    this.patchTab(id, p);
  }

  protected readonly Math = Math;

  private patchTab(id: string, p: Partial<Tab>): void {
    this.tabs.update((l) => l.map((t) => (t.id === id ? { ...t, ...p } : t)));
  }

  protected closeTab(id: string, ev?: Event): void {
    ev?.stopPropagation();
    const rest = this.tabs().filter((t) => t.id !== id);
    this.tabs.set(rest);
    if (this.active() === id) this.active.set(rest.at(-1)?.id ?? '');
    this.edit.set(undefined);
  }

  protected selectTab(id: string): void {
    this.active.set(id);
    this.edit.set(undefined);
  }

  protected connOf(t: Tab): DbConnectionDto | undefined {
    return this.conns().find((c) => c.id === t.conn);
  }

  protected async openTable(c: DbConnectionDto, db: string, t: DbTableInfoDto): Promise<void> {
    const id = `t-${c.id}-${db}-${t.schema}-${t.name}`;
    this.addTab({ id, kind: 'table', conn: c.id, db, schema: t.schema, table: t.name, title: t.name, offset: 0 });
    if (!this.tab()?.rows) await this.reloadTable();
  }

  protected openConsole(c: DbConnectionDto, db?: string, preset?: string): void {
    const n = this.tabs().filter((t) => t.kind === 'console').length + 1;
    const first = this.tablesOf()[`${c.id}|${db}`]?.[0];
    const sql = preset ?? (first && db ? this.selectSql(c, db, first) : 'SELECT 1;');
    this.addTab({ id: `c-${Date.now().toString(36)}`, kind: 'console', conn: c.id, db, title: `console${n > 1 ? ` ${n}` : ''} · ${db ?? c.name}`, sql, log: [] });
    this.addMenu.set(false);
  }

  protected openDiagram(c: DbConnectionDto, db: string): void {
    this.addTab({ id: `d-${c.id}-${db}`, kind: 'diagram', conn: c.id, db, title: `Diagrama · ${db}`, dock: 'datos', dockH: 280 });
    if (!this.tablesOf()[`${c.id}|${db}`]) void this.loadTables(c.id, db);
  }

  protected erOf(t: Tab): ErTable[] {
    return (this.tablesOf()[`${t.conn}|${t.db}`] ?? []).map((x) => ({
      name: x.name,
      source: x.schema === 'public' ? undefined : x.schema,
      columns: x.columns.map((c) => ({ name: c.name, type: c.type, pk: c.pk, unique: c.unique, notNull: !c.nullable, ref: c.fk ? { table: c.fk.table, column: c.fk.column, onDelete: c.fk.onDelete, onUpdate: c.fk.onUpdate } : undefined })),
    }));
  }

  // ── Pestaña de tabla ──
  protected async reloadTable(offset?: number): Promise<void> {
    const t = this.tab();
    if (!t || t.kind !== 'table') return;
    const off = offset ?? t.offset ?? 0;
    const rows = await this.run(() => this.client.db.rows(t.conn, t.db, t.schema!, t.table!, { offset: off, limit: 100, where: t.where, order: t.order }));
    if (rows) this.patchTab(t.id, { rows, offset: off });
  }

  protected setWhere(v: string): void {
    const t = this.tab();
    if (t) this.patchTab(t.id, { where: v });
  }
  protected setOrder(v: string): void {
    const t = this.tab();
    if (t) this.patchTab(t.id, { order: v });
  }

  protected sortBy(col: string): void {
    const t = this.tab();
    if (!t) return;
    const isMy = ['mysql', 'mariadb'].includes(this.connOf(t)?.engine ?? '');
    const q = isMy ? `\`${col}\`` : `"${col}"`;
    const next = t.order === `${q} ASC` ? `${q} DESC` : `${q} ASC`;
    this.patchTab(t.id, { order: next });
    void this.reloadTable(0);
  }

  protected page(dir: -1 | 1): void {
    const r = this.tab()?.rows;
    if (r) void this.reloadTable(Math.max(0, r.offset + dir * r.limit));
  }

  protected colsOf(t: Tab): DbTableInfoDto['columns'] {
    return this.tablesOf()[`${t.conn}|${t.db}`]?.find((x) => x.schema === t.schema && x.name === t.table)?.columns ?? [];
  }

  protected cell(v: unknown): string {
    if (v === null || v === undefined) return '<null>';
    if (typeof v === 'object') return JSON.stringify(v);
    const s = String(v);
    return s.length > 200 ? `${s.slice(0, 200)}…` : s;
  }

  protected editRow(row: Record<string, unknown>): void {
    const t = this.tab();
    if (!t || !this.connOf(t)?.allowWrite || !t.rows) return;
    const key = Object.fromEntries(t.rows.pk.map((k) => [k, row[k]]));
    this.edit.set({ mode: 'update', key, values: Object.fromEntries(t.rows.columns.map((c) => [c, row[c] === null || row[c] === undefined ? '' : typeof row[c] === 'object' ? JSON.stringify(row[c]) : String(row[c])])) });
  }

  protected newRow(): void {
    this.edit.set({ mode: 'insert', values: {} });
  }

  protected setVal(col: string, v: string): void {
    this.edit.update((e) => (e ? { ...e, values: { ...e.values, [col]: v } } : e));
  }

  /** Diferencias de la edición: campo, antes y después (se revisan antes de aplicar). */
  protected readonly diff = computed(() => {
    const e = this.edit();
    const t = this.tab();
    if (!e || e.mode !== 'update' || !t?.rows || !e.key) return [];
    const orig = t.rows.rows.find((r) => t.rows!.pk.every((k) => r[k] === e.key![k]));
    if (!orig) return [];
    const show = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
    return Object.entries(e.values)
      .filter(([k, v]) => show(orig[k]) !== v)
      .map(([k, v]) => ({ col: k, before: orig[k] === null ? 'NULL' : show(orig[k]), after: v === '' ? 'NULL' : v }));
  });

  protected async saveRow(): Promise<void> {
    const t = this.tab();
    const e = this.edit();
    if (!t || !e) return;
    // Solo se envían los campos que cambiaron (así un trigger o contador no se pisa sin querer).
    const changed = e.mode === 'update' ? Object.fromEntries(this.diff().map((d) => [d.col, e.values[d.col]])) : e.values;
    if (e.mode === 'update' && !Object.keys(changed).length) return this.toast('No hay cambios que aplicar.');
    const ok = await this.run(() => this.client.db.mutate(t.conn, t.db, t.schema!, t.table!, e.mode, e.key, changed));
    if (ok) {
      this.edit.set(undefined);
      await this.reloadTable();
    }
  }

  protected async deleteRow(): Promise<void> {
    const t = this.tab();
    const e = this.edit();
    if (!t || !e?.key) return;
    const ok = await this.run(() => this.client.db.mutate(t.conn, t.db, t.schema!, t.table!, 'delete', e.key));
    if (ok) {
      this.edit.set(undefined);
      await this.reloadTable();
    }
  }

  // ── Consola ──
  protected setSql(v: string): void {
    const t = this.tab();
    if (t) this.patchTab(t.id, { sql: v });
  }

  protected setConsoleDb(v: string): void {
    const t = this.tab();
    if (t) this.patchTab(t.id, { db: v || undefined, title: `${t.title.split(' · ')[0]} · ${v || this.connOf(t)?.name}` });
  }

  /** Lee cursor y selección del editor (para saber qué se ejecutará). */
  protected track(area: HTMLTextAreaElement): void {
    this.cursorPos.set(area.selectionStart);
    this.selection.set(area.selectionStart !== area.selectionEnd ? area.value.slice(area.selectionStart, area.selectionEnd).trim() : '');
  }

  /**
   * «current» = la selección o la sentencia del cursor; «all» = todas, en orden.
   * Cada sentencia corre según lo que es: consultas en solo lectura; cambios (DROP, INSERT…)
   * con el diálogo de confirmación, si la conexión los permite.
   */
  protected async runSql(area: HTMLTextAreaElement | undefined, scope: 'current' | 'all' = 'current'): Promise<void> {
    const t = this.tab();
    if (!t || t.kind !== 'console' || this.running()) return;
    if (area) this.track(area);
    const list = scope === 'all' ? splitStatements(t.sql ?? '').map((p) => p.sql) : this.target() ? [this.target()!.sql] : [];
    if (!list.length) return;
    const conn = this.connOf(t);
    const writes = list.filter(isWrite);
    if (writes.length && !conn?.allowWrite) {
      const log = [...(t.log ?? []), { at: stamp(), text: `«${conn?.name}» está en solo lectura: la sentencia cambia datos.`, bad: true }];
      this.patchTab(t.id, { log, results: [{ sql: writes[0]!, error: 'Esta conexión es de solo lectura. Para ejecutar cambios (DROP, INSERT, UPDATE…), edita la conexión (⚙ en el explorador) y marca «Permitir cambios».', write: true }], shown: 0, result: undefined });
      return;
    }
    const results: NonNullable<Tab['results']> = [];
    let log = [...(t.log ?? [])];
    const started = Date.now();
    this.running.set({ started, now: started, label: list.length > 1 ? `1 de ${list.length}` : '' });
    const tick = setInterval(() => this.running.update((r) => (r ? { ...r, now: Date.now() } : r)), 200);
    this.error.set('');
    try {
      for (const [i, sql] of list.entries()) {
        const write = isWrite(sql);
        this.running.update((r) => (r ? { ...r, label: list.length > 1 ? `${i + 1} de ${list.length}` : '' } : r));
        log = [...log, { at: stamp(), text: sql.length > 300 ? `${sql.slice(0, 300)}…` : sql }];
        this.patchTab(t.id, { log });
        try {
          let run = sql;
          // Guardrail: SELECT sin LIMIT recibe el LIMIT configurado.
          if (!write && /^\s*select\b/i.test(sql) && !/\blimit\s+\d+/i.test(sql.replace(/'(?:[^']|'')*'/g, "''")) && !/\bfetch\s+first\b/i.test(sql)) {
            run = `${sql.replace(/;\s*$/, '')}\nLIMIT ${this.autoLimit()}`;
            log = [...log, { at: stamp(), text: `(se añadió LIMIT ${this.autoLimit()})` }];
          }
          // Cambio de filas: primero se simula (transacción revertida) para saber cuántas afectaría.
          let preview: number | undefined;
          if (write && /^\s*(insert|update|delete)\b/i.test(sql)) {
            try {
              preview = (await this.client.db.dryRun(t.conn, t.db, sql)).rowCount;
              log = [...log, { at: stamp(), text: `Simulación (revertida): afectaría ${preview} fila(s).` }];
              this.patchTab(t.id, { log });
            } catch {
              /* si no se puede simular, se confirma igual */
            }
          }
          const r = write ? await this.client.db.exec(t.conn, t.db, run, preview) : await this.client.db.query(t.conn, t.db, run);
          results.push({ sql, result: r, write });
          log = [...log, { at: stamp(), text: r.columns.length ? `${r.rows.length} fila(s) en ${r.ms} ms${r.truncated ? ' · se muestran las primeras 1000' : ''}` : `${r.command || 'OK'} · ${r.rowCount} fila(s) afectada(s) en ${r.ms} ms` }];
        } catch (e) {
          const msg = (e as Error).message;
          results.push({ sql, error: msg, write });
          log = [...log, { at: stamp(), text: msg, bad: true }];
          break;
        }
      }
    } finally {
      clearInterval(tick);
      this.running.set(undefined);
    }
    const bad = results.findIndex((r) => r.error);
    const shown = bad >= 0 ? bad : Math.max(0, results.map((r) => !!r.result?.columns.length).lastIndexOf(true));
    this.patchTab(t.id, { results, shown, result: results[shown]?.result, log: log.slice(-120) });
    if (results.some((r) => r.write && r.result) && t.db) await this.loadTables(t.conn, t.db);
  }

  protected showResult(i: number): void {
    const t = this.tab();
    if (t) this.patchTab(t.id, { shown: i, result: t.results?.[i]?.result });
  }

  protected consoleKey(ev: KeyboardEvent, area: HTMLTextAreaElement): void {
    const mod = ev.metaKey || ev.ctrlKey;
    if (mod && (ev.key === 'Enter' || ev.code === 'Enter' || ev.code === 'NumpadEnter')) {
      ev.preventDefault();
      ev.stopPropagation();
      void this.runSql(area, ev.shiftKey ? 'all' : 'current');
      return;
    }
    if (ev.key === 'F5') {
      ev.preventDefault();
      void this.runSql(area, 'all');
      return;
    }
    // Tab inserta sangría en vez de salir del editor.
    if (ev.key === 'Tab' && !ev.shiftKey && !mod) {
      ev.preventDefault();
      const { selectionStart: a, selectionEnd: b, value } = area;
      area.value = `${value.slice(0, a)}  ${value.slice(b)}`;
      area.selectionStart = area.selectionEnd = a + 2;
      this.setSql(area.value);
    }
  }

  protected clearLog(): void {
    const t = this.tab();
    if (t) this.patchTab(t.id, { log: [] });
  }

  protected elapsed(): string {
    const r = this.running();
    return r ? `${((r.now - r.started) / 1000).toFixed(1)} s` : '';
  }

  // ── Diálogo de conexión (como «Data Sources and Drivers») ──
  protected newConn(engine: Engine): void {
    const e = ENGINES.find((x) => x.id === engine)!;
    this.openDialog({ engine, kind: 'local', name: '', host: 'localhost', port: e.port, database: '', user: '', ssl: false, allowWrite: false });
  }

  protected newFromUrl(): void {
    this.openDialog({ engine: 'postgres', kind: 'local', name: '', host: '', port: 5432, database: '', user: '', ssl: false, allowWrite: false });
    this.urlText.set('');
  }

  protected editConn(c: DbConnectionDto): void {
    this.openDialog({ ...c, engine: c.engine ?? 'postgres', ssh: c.ssh ? { ...c.ssh } : undefined });
  }

  private openDialog(d: Draft): void {
    this.addMenu.set(false);
    this.draft.set(d);
    this.dlgTab.set('general');
    this.testResult.set(undefined);
    this.urlText.set(d.host ? buildUrl(d) : '');
    queueMicrotask(() => this.dlg()?.nativeElement.showModal());
  }

  protected closeDialog(): void {
    this.dlg()?.nativeElement.close();
    this.draft.set(undefined);
  }

  protected patch(p: Partial<Draft>): void {
    this.draft.update((d) => ({ ...d!, ...p }));
    this.urlText.set(buildUrl(this.draft()!));
    this.testResult.set(undefined);
  }

  protected setEngine(engine: Engine): void {
    const d = this.draft()!;
    const old = ENGINES.find((e) => e.id === (d.engine ?? 'postgres'))!;
    const e = ENGINES.find((x) => x.id === engine)!;
    this.patch({ engine, port: !d.port || d.port === old.port ? e.port : d.port });
  }

  protected setSshOn(on: boolean): void {
    this.patch({ kind: on ? 'ssh' : 'local', ssh: on ? (this.draft()!.ssh ?? { host: '', port: 22, user: '', auth: 'llave' }) : this.draft()!.ssh, fromProject: on ? false : this.draft()!.fromProject });
  }

  protected patchSsh(p: Partial<NonNullable<DbConnectionDto['ssh']>>): void {
    this.draft.update((d) => ({ ...d!, ssh: { ...(d!.ssh ?? { host: '', port: 22, user: '', auth: 'llave' }), ...p } }));
    this.testResult.set(undefined);
  }

  /** Pegar una URL (postgresql://, mysql://, jdbc:mariadb://…) rellena los campos. */
  protected applyUrl(raw: string): void {
    this.urlText.set(raw);
    const p = parseDbUrl(raw);
    if (!p) return;
    const d = this.draft()!;
    this.draft.set({ ...d, ...p, password: p.password ?? d.password, name: d.name || `${p.host}` });
    this.testResult.set(undefined);
  }

  protected async testDraft(): Promise<void> {
    const d = this.draft();
    if (!d) return;
    const { password, sshSecret, ...conn } = d;
    this.testing.set(true);
    this.testResult.set(undefined);
    try {
      const r: DbTestDto = await this.client.db.testDraft({ ...conn, name: conn.name || 'Prueba' }, { password, sshSecret });
      this.testResult.set({ ok: true, text: `Conectado · ${r.version} · ${r.ms} ms`, databases: r.databases });
    } catch (e) {
      this.testResult.set({ ok: false, text: (e as Error).message });
    } finally {
      this.testing.set(false);
    }
  }

  protected async saveConn(): Promise<void> {
    const d = this.draft();
    if (!d) return;
    const { password, sshSecret, ...conn } = d;
    if (!conn.name) conn.name = conn.fromProject ? 'Local del proyecto' : `${conn.host}${conn.database ? `/${conn.database}` : ''}`;
    const saved = await this.run(() => this.client.db.save(conn, { password, sshSecret }));
    if (!saved) return;
    this.closeDialog();
    this.dbs.update((m) => ({ ...m, [saved.id]: undefined as never }));
    this.setOpen(saved.id, false);
    await this.load();
    const c = this.conns().find((x) => x.id === saved.id);
    if (c) await this.toggleConn(c);
  }

  protected async removeConn(c: DbConnectionDto): Promise<void> {
    if (!confirm(`¿Quitar la conexión «${c.name}»? Se borran también sus contraseñas guardadas.`)) return;
    const list = await this.run(() => this.client.db.remove(c.id));
    if (list) {
      this.conns.set(list);
      this.tabs.update((l) => l.filter((t) => t.conn !== c.id));
      if (!this.tab()) this.active.set(this.tabs().at(-1)?.id ?? '');
    }
  }
}
