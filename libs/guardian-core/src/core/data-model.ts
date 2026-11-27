import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { ArchitectureConfig } from './architecture.js';
import { coverage, detectEndpoints, extractTestCalls, isTestFile, type HttpMethod } from './endpoints.js';
import { normalizePath } from './paths.js';
import { parseSqlMigrations, type SqlSchema } from './sql-schema.js';

/**
 * Lo que Guardian sabe del backend leyendo el código (sin ejecutar nada):
 * - el modelo de datos de Drizzle (tablas, columnas, relaciones, índices, enums),
 * - los módulos de la API y sus endpoints con su estado de pruebas.
 */

export interface DataColumn {
  /** Nombre en la base de datos. */
  name: string;
  /** Propiedad en el código (camelCase). */
  prop: string;
  type: string;
  pk: boolean;
  notNull: boolean;
  unique: boolean;
  default?: string;
  /** Clave generada por la base (identity o serial). */
  identity?: boolean;
  references?: { table: string; column: string; onDelete?: string };
}

export interface DataIndex {
  name: string;
  /** Columnas o expresiones (p. ej. lower(email)). */
  columns: string[];
  unique: boolean;
  /** Índice parcial: condición WHERE. */
  where?: string;
  method?: string;
  source?: 'drizzle' | 'sql';
}

export interface DataForeignKey {
  name?: string;
  columns: string[];
  table: string;
  toColumns: string[];
  onDelete?: string;
}

export interface DataPolicy {
  name: string;
  command: string;
  roles?: string;
  permissive: boolean;
  using?: string;
  withCheck?: string;
  file: string;
  line: number;
}

export interface DataTrigger {
  name: string;
  table: string;
  timing: string;
  events: string[];
  level: 'row' | 'statement';
  fn: string;
  when?: string;
  file: string;
  line: number;
}

export interface DataTable {
  name: string;
  /** Constante exportada en el código (p. ej. users). Vacío si la tabla solo existe en SQL. */
  symbol: string;
  file: string;
  line: number;
  columns: DataColumn[];
  indexes: DataIndex[];
  foreignKeys?: DataForeignKey[];
  checks?: { name?: string; expr: string }[];
  /** Row Level Security (de las migraciones o de .enableRLS()). */
  rls?: { enabled: boolean; forced: boolean };
  policies?: DataPolicy[];
  triggers?: DataTrigger[];
  /** Tabla particionada (RANGE (fecha)) y sus particiones. */
  partitionBy?: string;
  partitions?: string[];
  comment?: string;
  /** Dónde está definida: en el esquema de Drizzle, en las migraciones SQL o en ambos. */
  defined?: ('drizzle' | 'sql')[];
  /** Archivo y línea de la migración que la crea. */
  sqlSource?: string;
  /** Otras definiciones de la misma tabla en Drizzle (archivo:línea): dos fuentes de verdad. */
  duplicates?: string[];
}

export interface DataView {
  name: string;
  materialized: boolean;
  columns: string[];
  sql: string;
  file: string;
  line: number;
  dependsOn: string[];
  defined: 'drizzle' | 'sql';
}

export interface DataRoutine {
  name: string;
  kind: 'function' | 'procedure';
  args: string;
  returns?: string;
  language?: string;
  security: 'definer' | 'invoker';
  volatility?: 'immutable' | 'stable' | 'volatile';
  searchPath?: string;
  body: string;
  file: string;
  line: number;
  /** Triggers que la ejecutan. */
  usedBy: string[];
}

export interface DataModel {
  tables: DataTable[];
  enums: { name: string; values: string[]; file: string }[];
  /** Relaciones derivadas de las llaves foráneas (simples o compuestas). */
  relations: { from: string; column: string; to: string; toColumn: string; onDelete?: string; columns?: string[]; toColumns?: string[]; name?: string }[];
  files: string[];
  views?: DataView[];
  routines?: DataRoutine[];
  triggers?: DataTrigger[];
  policies?: (DataPolicy & { table: string })[];
  roles?: { name: string; login: boolean; bypassRls: boolean; superuser: boolean; file: string }[];
  extensions?: string[];
  /** Migraciones SQL leídas, en orden. */
  migrations?: string[];
}

export interface BackendModule {
  /** Facción (cliente, negocio, admin) o «común». */
  faccion?: string;
  name: string;
  path: string;
  endpoints: { method: HttpMethod; path: string; protected: boolean; tested: boolean; authTested: boolean; file: string; line: number }[];
}

export interface BackendOverview {
  api?: string;
  globalPrefix?: string;
  modules: BackendModule[];
  totals: { modules: number; endpoints: number; tested: number; protected: number };
}

const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage', '.git', '.angular', '.next']);

export function listSources(root: string, dir: string, max = 1500): { file: string; content: string }[] {
  const out: { file: string; content: string }[] = [];
  const walk = (d: string): void => {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      if (out.length >= max) return;
      if (SKIP.has(n) || n.startsWith('.')) continue;
      const full = join(d, n);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full);
      else if (/\.[cm]?ts$/.test(n) && !n.endsWith('.d.ts') && st.size < 400_000) out.push({ file: normalizePath(relative(root, full)), content: readFileSync(full, 'utf8') });
    }
  };
  walk(join(root, dir));
  return out;
}

/** Desde `start` (un paréntesis o llave de apertura), devuelve el contenido balanceado. */
function balanced(src: string, start: number): { inner: string; end: number } | undefined {
  const open = src[start]!;
  const close = open === '(' ? ')' : open === '{' ? '}' : ']';
  let depth = 0;
  let quote = '';
  for (let i = start; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') {
      depth--;
      if (depth === 0) return c === close ? { inner: src.slice(start + 1, i), end: i } : undefined;
    }
  }
  return undefined;
}

/** Divide por comas de nivel superior (fuera de paréntesis, llaves, corchetes y cadenas). */
function splitTop(src: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      cur += c;
      if (c === '\\') cur += src[++i] ?? '';
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    if ('({['.includes(c)) depth++;
    if (')}]'.includes(c)) depth--;
    if (c === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

const lineOf = (src: string, idx: number) => src.slice(0, idx).split('\n').length;

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/.*$/gm, (m, p: string) => p + ' '.repeat(m.length - p.length));
}

// ── Funciones auxiliares de columnas ─────────────────────────────────────
// Esquemas reales declaran columnas con funciones propias: const idInterno = () => bigint('id')…
// Se expanden antes de leer la columna para conocer su tipo y restricciones reales.

interface Helper {
  params: string[];
  body: string;
}

/** Desde `from`, la expresión hasta el «;» (o el final de la sentencia) de nivel superior. */
function exprUntilEnd(src: string, from: number): string {
  let depth = 0;
  let quote = '';
  for (let i = from; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if ('({['.includes(c)) depth++;
    else if (')}]'.includes(c)) {
      if (depth === 0) return src.slice(from, i);
      depth--;
    } else if (depth === 0 && (c === ';' || (c === '\n' && !/^\s*[.?]/.test(src.slice(i + 1, i + 40))))) return src.slice(from, i);
  }
  return src.slice(from);
}

function collectHelpers(clean: string): Map<string, Helper> {
  const out = new Map<string, Helper>();
  const params = (raw: string) => raw.split(',').map((p) => p.trim().replace(/[?]?\s*:[\s\S]*$/, '').replace(/\s*=[\s\S]*$/, '').trim()).filter(Boolean);
  for (const m of clean.matchAll(/(?:export\s+)?const\s+(\w+)\s*=\s*\(([^)]*)\)\s*(?::\s*[^=;]+?)?=>\s*/g)) {
    const body = exprUntilEnd(clean, m.index! + m[0].length).trim();
    if (/^\w+(\.\w+)?\s*\(/.test(body)) out.set(m[1]!, { params: params(m[2]!), body });
  }
  for (const m of clean.matchAll(/function\s+(\w+)\s*\(([^)]*)\)\s*(?::\s*[^{]+)?\{\s*return\s+/g)) {
    const body = exprUntilEnd(clean, m.index! + m[0].length).trim();
    if (/^\w+(\.\w+)?\s*\(/.test(body)) out.set(m[1]!, { params: params(m[2]!), body });
  }
  return out;
}

function expandHelpers(expr: string, helpers: Map<string, Helper>): string {
  let e = expr.trim();
  for (let depth = 0; depth < 4; depth++) {
    // pgCore.timestamp( → timestamp(
    e = e.replace(/^(?:pgCore|pg|t|core)\.(\w+\s*\()/, '$1');
    const m = /^(\w+)\s*\(/.exec(e);
    if (!m || KNOWN_TYPES.has(m[1]!) || !helpers.has(m[1]!)) break;
    const call = balanced(e, m[0].length - 1);
    if (!call) break;
    const h = helpers.get(m[1]!)!;
    const args = splitTop(call.inner);
    let body = h.body;
    h.params.forEach((p, i) => {
      if (args[i] !== undefined) body = body.replace(new RegExp(`\\b${p}\\b`, 'g'), args[i]!);
    });
    e = body + e.slice(call.end + 1);
  }
  return e.replace(/^(?:pgCore|pg|core)\.(\w+\s*\()/, '$1');
}

/** sql`lower(${t.email})` → lower(email) usando los nombres reales de columna. */
function sqlText(expr: string, byProp: Map<string, string>): string {
  return expr
    .replace(/^sql\s*`|`$/g, '')
    .replace(/\$\{\s*\w+\.(\w+)\s*\}/g, (_m, prop: string) => byProp.get(prop) ?? prop)
    .replace(/\s+/g, ' ')
    .trim();
}

function columnRef(arg: string, byProp: Map<string, string>): string {
  const a = arg.trim();
  const prop = /^\w+\.(\w+)(?:\.\w+\(\))?$/.exec(a)?.[1];
  if (prop) return byProp.get(prop) ?? prop;
  if (/^sql\s*`/.test(a)) return sqlText(a, byProp);
  return a.replace(/\s+/g, ' ');
}

function parseColumn(prop: string, expr0: string, symbols: Map<string, string>, helpers: Map<string, Helper> = new Map()): DataColumn | undefined {
  const expr = expandHelpers(expr0, helpers).replace(/\s+/g, ' ');
  const head = /^(\w+)\s*\(\s*(?:(['"`])([^'"`]+)\2)?/.exec(expr);
  if (!head) return undefined;
  const fn = head[1]!;
  const call = balanced(expr, expr.indexOf('('));
  const typeArgs = call?.inner ?? '';
  const length = /length\s*:\s*(\d+)/.exec(typeArgs)?.[1];
  const precision = /precision\s*:\s*(\d+)/.exec(typeArgs)?.[1];
  const scale = /scale\s*:\s*(\d+)/.exec(typeArgs)?.[1];
  const enumRef = /^(\w+)Enum$/.test(fn) || !KNOWN_TYPES.has(fn);
  let type =
    fn === 'varchar' && length ? `varchar(${length})`
    : (fn === 'numeric' || fn === 'decimal') && precision ? `numeric(${precision}${scale ? `,${scale}` : ''})`
    : fn === 'timestamp' && /withTimezone\s*:\s*true/.test(typeArgs) ? 'timestamptz'
    : fn === 'time' && /withTimezone\s*:\s*true/.test(typeArgs) ? 'timetz'
    : fn === 'doublePrecision' ? 'double precision'
    : fn;
  if (enumRef && symbols.has(`enum:${fn}`)) type = `enum ${symbols.get(`enum:${fn}`)}`;
  if (fn === 'jsonb' || fn === 'json') type = fn;
  if (/\.array\(\)/.test(expr)) type += '[]';
  const ref = /\.references\s*\(\s*\(\s*\)\s*(?::\s*\w+\s*)?=>\s*(\w+)\.(\w+)\s*(?:,\s*\{([^}]*)\})?/.exec(expr);
  let references: DataColumn['references'];
  if (ref) {
    const target = symbols.get(ref[1]!) ?? ref[1]!;
    references = { table: target, column: ref[2]!, onDelete: /onDelete\s*:\s*['"](\w[\w ]*)['"]/.exec(ref[3] ?? '')?.[1] };
  }
  const identity = /\.generated(Always|ByDefault)AsIdentity\(/.test(expr) || /^(big|small)?serial$/.test(fn);
  const defCall = /\.default\s*\(/.exec(expr);
  const def = identity
    ? 'identity'
    : defCall
      ? (balanced(expr, defCall.index + defCall[0].length - 1)?.inner ?? '').trim()
      : /\.defaultNow\(\)/.test(expr) ? 'now()' : /\.defaultRandom\(\)/.test(expr) ? 'gen_random_uuid()' : /\.\$defaultFn\(/.test(expr) ? '(en la app)' : undefined;
  return {
    name: head[3] ?? prop,
    prop,
    type,
    pk: /\.primaryKey\(\)/.test(expr),
    notNull: /\.notNull\(\)/.test(expr) || /\.primaryKey\(\)/.test(expr),
    unique: /\.unique\(/.test(expr),
    default: def ? def.slice(0, 60) : undefined,
    identity: identity || undefined,
    references,
  };
}

const KNOWN_TYPES = new Set([
  'uuid', 'text', 'varchar', 'char', 'integer', 'smallint', 'bigint', 'serial', 'bigserial', 'smallserial', 'boolean', 'timestamp', 'date', 'time', 'interval',
  'numeric', 'decimal', 'real', 'doublePrecision', 'json', 'jsonb', 'inet', 'cidr', 'macaddr', 'bytea', 'customType', 'point', 'line', 'vector', 'geometry',
]);

/** Lo que va en el tercer argumento de pgTable: índices, FKs (también compuestas), CHECK, PK compuesta y políticas. */
function parseTableExtras(extra: string, file: string, baseLine: number, src: string, byProp: Map<string, string>, symbols: Map<string, string>) {
  const indexes: DataIndex[] = [];
  const foreignKeys: DataForeignKey[] = [];
  const checks: { name?: string; expr: string }[] = [];
  const policies: DataPolicy[] = [];
  let pk: string[] = [];
  const chain = (from: number, method: string): { inner: string; end: number } | undefined => {
    const re = new RegExp(`^\\s*\\.${method}\\s*\\(`);
    let i = from;
    // Recorre la cadena .a(...).b(...) buscando el método pedido.
    for (let guard = 0; guard < 8; guard++) {
      const rest = extra.slice(i);
      const hit = re.exec(rest);
      if (hit) return balanced(extra, i + hit[0].length - 1);
      const next = /^\s*\.\w+\s*\(/.exec(rest);
      if (!next) return undefined;
      const b = balanced(extra, i + next[0].length - 1);
      if (!b) return undefined;
      i = b.end + 1;
    }
    return undefined;
  };
  for (const m of extra.matchAll(/\b(uniqueIndex|index|unique)\s*\(/g)) {
    if (/\.\s*$/.test(extra.slice(Math.max(0, m.index! - 2), m.index!))) continue; // .unique() de una columna
    const head = balanced(extra, m.index! + m[0].length - 1);
    if (!head) continue;
    const on = chain(head.end + 1, 'on');
    if (!on) continue;
    const where = chain(head.end + 1, 'where');
    const using = chain(head.end + 1, 'using');
    const columns = (using ? splitTop(using.inner).slice(1) : splitTop(on.inner)).map((a) => columnRef(a, byProp));
    const name = /^\s*['"`]([\w$]+)['"`]/.exec(head.inner)?.[1];
    indexes.push({
      name: name ?? `${columns.join('_')}_idx`,
      columns,
      unique: m[1] !== 'index',
      where: where ? sqlText(where.inner.trim(), byProp).slice(0, 200) : undefined,
      method: using ? /['"`](\w+)['"`]/.exec(using.inner)?.[1] : undefined,
      source: 'drizzle',
    });
  }
  for (const m of extra.matchAll(/\bforeignKey\s*\(/g)) {
    const call = balanced(extra, m.index! + m[0].length - 1);
    if (!call) continue;
    const obj = call.inner;
    const colsA = /columns\s*:\s*\[([^\]]*)\]/.exec(obj)?.[1] ?? '';
    const forA = /foreignColumns\s*:\s*\[([^\]]*)\]/.exec(obj)?.[1] ?? '';
    const target = /(\w+)\.\w+/.exec(forA)?.[1];
    if (!target) continue;
    const onDel = chain(call.end + 1, 'onDelete');
    foreignKeys.push({
      name: /name\s*:\s*['"`]([\w$]+)['"`]/.exec(obj)?.[1],
      columns: [...colsA.matchAll(/\w+\.(\w+)/g)].map((c) => byProp.get(c[1]!) ?? c[1]!),
      table: symbols.get(target) ?? target,
      // Se traducen a nombres de columna cuando se conoce la tabla destino (al final).
      toColumns: [...forA.matchAll(/\w+\.(\w+)/g)].map((c) => c[1]!),
      onDelete: onDel ? /['"`]([\w ]+)['"`]/.exec(onDel.inner)?.[1] : undefined,
    });
  }
  for (const m of extra.matchAll(/\bcheck\s*\(/g)) {
    const call = balanced(extra, m.index! + m[0].length - 1);
    if (!call) continue;
    const [n, e] = splitTop(call.inner);
    checks.push({ name: /^['"`]([\w$]+)['"`]$/.exec(n ?? '')?.[1], expr: sqlText(e ?? '', byProp).slice(0, 240) });
  }
  const pkm = /primaryKey\s*\(\s*\{[^}]*columns\s*:\s*\[([^\]]*)\]/.exec(extra);
  if (pkm) pk = [...pkm[1]!.matchAll(/\w+\.(\w+)/g)].map((c) => c[1]!);
  for (const m of extra.matchAll(/\bpgPolicy\s*\(/g)) {
    const call = balanced(extra, m.index! + m[0].length - 1);
    if (!call) continue;
    const [n, o] = splitTop(call.inner);
    const obj = o ?? '';
    const field = (k: string) => {
      const r = new RegExp(`${k}\\s*:\\s*`).exec(obj);
      if (!r) return undefined;
      return sqlText(splitTop(obj.slice(r.index + r[0].length))[0] ?? '', byProp).replace(/^['"`]|['"`]$/g, '');
    };
    policies.push({
      name: /^['"`]([\w$]+)['"`]$/.exec(n ?? '')?.[1] ?? 'politica',
      command: (field('for') ?? 'all').toUpperCase(),
      roles: field('to'),
      permissive: field('as') !== 'restrictive',
      using: field('using'),
      withCheck: field('withCheck'),
      file,
      line: baseLine + lineOf(src, src.indexOf(m[0])) - 1,
    });
  }
  return { indexes, foreignKeys, checks, pk, policies };
}

/** Lee las tablas de Drizzle (pgTable/pgEnum), sus vistas (pgView) y políticas de un conjunto de archivos. */
export function parseDrizzleSchema(files: { file: string; content: string }[]): DataModel {
  const symbols = new Map<string, string>();
  const enums: DataModel['enums'] = [];
  const sources = files.filter((f) => /\bpg(Table|Enum|View|MaterializedView)\s*\(/.test(f.content)).map((f) => ({ ...f, clean: stripComments(f.content) }));
  // 1. Símbolos: const users = pgTable('users' …) y enums.
  for (const s of sources) {
    for (const m of s.clean.matchAll(/(?:export\s+)?const\s+(\w+)\s*=\s*pgTable\s*\(\s*['"`](\w+)['"`]/g)) symbols.set(m[1]!, m[2]!);
    for (const m of s.clean.matchAll(/(?:export\s+)?const\s+(\w+)\s*=\s*pgEnum\s*\(\s*['"`](\w+)['"`]\s*,\s*\[([^\]]*)\]/g)) {
      symbols.set(`enum:${m[1]!}`, m[2]!);
      enums.push({ name: m[2]!, values: [...m[3]!.matchAll(/['"`]([^'"`]+)['"`]/g)].map((x) => x[1]!), file: s.file });
    }
  }
  // 2. Tablas.
  const tables: DataTable[] = [];
  const views: DataView[] = [];
  for (const s of sources) {
    const helpers = collectHelpers(s.clean);
    for (const m of s.clean.matchAll(/(?:export\s+)?const\s+(\w+)\s*=\s*pgTable\s*\(/g)) {
      const open = m.index! + m[0].length - 1;
      const call = balanced(s.clean, open);
      if (!call) continue;
      const args = splitTop(call.inner);
      const name = /^['"`](\w+)['"`]$/.exec(args[0] ?? '')?.[1];
      const colsSrc = args[1];
      if (!name || !colsSrc?.startsWith('{')) continue;
      const colsObj = balanced(colsSrc, 0);
      const columns: DataColumn[] = [];
      for (const entry of splitTop(colsObj?.inner ?? '')) {
        const e = /^['"]?(\w+)['"]?\s*:\s*([\s\S]+)$/.exec(entry);
        if (!e) continue;
        const col = parseColumn(e[1]!, e[2]!, symbols, helpers);
        if (col) columns.push(col);
      }
      const byProp = new Map(columns.map((c) => [c.prop, c.name]));
      const line = lineOf(s.clean, m.index!);
      const extra = args.slice(2).join(',');
      const x = parseTableExtras(extra, s.file, line, s.clean.slice(m.index!), byProp, symbols);
      for (const p of x.pk) {
        const col = columns.find((c) => c.prop === p);
        if (col) (col.pk = true), (col.notNull = true);
      }
      // FK simple de una sola columna: también se marca en la columna (como .references()).
      for (const fk of x.foreignKeys) {
        if (fk.columns.length !== 1) continue;
        const col = columns.find((c) => c.name === fk.columns[0]);
        if (col && !col.references) col.references = { table: fk.table, column: fk.toColumns[0]!, onDelete: fk.onDelete };
      }
      const after = s.clean.slice(call.end + 1, call.end + 60);
      tables.push({
        name,
        symbol: m[1]!,
        file: s.file,
        line,
        columns,
        indexes: x.indexes,
        foreignKeys: x.foreignKeys,
        checks: x.checks,
        policies: x.policies,
        rls: /^\s*\.enableRLS\s*\(/.test(after) || x.policies.length ? { enabled: true, forced: false } : undefined,
        defined: ['drizzle'],
      });
    }
    // Vistas: const v = pgView('v_x').as((qb) => …) o pgMaterializedView('mv_x', {…}).as(sql`…`)
    for (const m of s.clean.matchAll(/(?:export\s+)?const\s+(\w+)\s*=\s*pg(Materialized)?View\s*\(\s*['"`](\w+)['"`]/g)) {
      const as = /\.as\s*\(/.exec(s.clean.slice(m.index!, m.index! + 4000));
      const body = as ? balanced(s.clean, m.index! + as.index + as[0].length - 1)?.inner ?? '' : '';
      const deps = [...body.matchAll(/\.(?:from|innerJoin|leftJoin|rightJoin|fullJoin)\s*\(\s*(\w+)/g)].map((d) => symbols.get(d[1]!) ?? d[1]!);
      views.push({ name: m[3]!, materialized: !!m[2], columns: [], sql: body.replace(/\s+/g, ' ').trim().slice(0, 3000), file: s.file, line: lineOf(s.clean, m.index!), dependsOn: [...new Set(deps)], defined: 'drizzle' });
    }
  }
  // La misma tabla definida en varios archivos: se queda la definición más completa y se anotan las demás.
  const weight = (t: DataTable) => t.columns.length * 2 + t.indexes.length + (t.foreignKeys?.length ?? 0) + (t.checks?.length ?? 0);
  const unique: DataTable[] = [];
  for (const t of tables) {
    const i = unique.findIndex((u) => u.name === t.name);
    if (i < 0) unique.push(t);
    else {
      const [keep, drop] = weight(t) > weight(unique[i]!) ? [t, unique[i]!] : [unique[i]!, t];
      keep.duplicates = [...(keep.duplicates ?? []), ...(drop.duplicates ?? []), `${drop.file}:${drop.line}`];
      unique[i] = keep;
    }
  }
  tables.length = 0;
  tables.push(...unique);
  // Las referencias usan la propiedad (users.id); se traducen al nombre de columna real.
  const byTable = new Map(tables.map((t) => [t.name, t]));
  for (const t of tables) {
    for (const c of t.columns) {
      if (!c.references) continue;
      const target = byTable.get(c.references.table);
      c.references.column = target?.columns.find((x) => x.prop === c.references!.column)?.name ?? c.references.column;
    }
    for (const fk of t.foreignKeys ?? []) {
      const target = byTable.get(fk.table);
      fk.toColumns = fk.toColumns.map((p) => target?.columns.find((x) => x.prop === p)?.name ?? p);
    }
  }
  return { tables, enums, relations: relationsOf(tables), files: [...new Set(sources.map((s) => s.file))], views };
}

/** Columna que representa una FK compuesta en el diagrama: la que no es tenant_id. */
function mainColumn(cols: string[]): number {
  const i = cols.findIndex((c) => !/^tenant_?id$/i.test(c));
  return i < 0 ? 0 : i;
}

function relationsOf(tables: DataTable[]): DataModel['relations'] {
  const out: DataModel['relations'] = [];
  const seen = new Set<string>();
  for (const t of tables) {
    for (const fk of t.foreignKeys ?? []) {
      const k = `${t.name}:${fk.columns.join(',')}>${fk.table}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const i = mainColumn(fk.columns);
      out.push({ from: t.name, column: fk.columns[i]!, to: fk.table, toColumn: fk.toColumns[i] ?? fk.toColumns[0] ?? 'id', onDelete: fk.onDelete, columns: fk.columns, toColumns: fk.toColumns, name: fk.name });
    }
    for (const c of t.columns) {
      if (!c.references) continue;
      const k = `${t.name}:${c.name}>${c.references.table}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ from: t.name, column: c.name, to: c.references.table, toColumn: c.references.column, onDelete: c.references.onDelete, columns: [c.name], toColumns: [c.references.column] });
    }
  }
  return out;
}

/** Migraciones SQL del proyecto (drizzle/, migrations/, src/database/migrations/, supabase/migrations/…). */
export function listSqlFiles(root: string, dir: string, max = 400): { file: string; content: string }[] {
  const out: { file: string; content: string }[] = [];
  const walk = (d: string, depth: number): void => {
    if (depth > 6) return;
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      if (out.length >= max) return;
      if (SKIP.has(n) || n.startsWith('.')) continue;
      const full = join(d, n);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full, depth + 1);
      else if (n.endsWith('.sql') && st.size < 2_000_000) out.push({ file: normalizePath(relative(root, full)), content: readFileSync(full, 'utf8') });
    }
  };
  walk(join(root, dir), 0);
  // Solo migraciones (no volcados de datos ni pruebas).
  return out.filter((f) => !/(^|\/)(test|tests|__tests__|fixtures?|seeds?)\//.test(f.file));
}

/**
 * Une el esquema de Drizzle con las migraciones SQL: lo que Drizzle no expresa (RLS, políticas,
 * triggers, funciones, vistas, particiones, FKs añadidas con ALTER) vive solo en la migración.
 */
export function mergeSqlSchema(model: DataModel, sql: SqlSchema): DataModel {
  if (!sql.files.length) return model;
  const tables = model.tables.map((t) => ({ ...t }));
  const byName = new Map(tables.map((t) => [t.name, t]));
  const partitions = sql.tables.filter((t) => t.partitionOf);
  for (const st of sql.tables) {
    if (st.partitionOf) continue;
    let t = byName.get(st.name);
    if (!t) {
      t = {
        name: st.name,
        symbol: '',
        file: st.file,
        line: st.line,
        columns: st.columns.map((c) => ({ name: c.name, prop: c.name, type: c.type, pk: c.pk || st.pk.includes(c.name), notNull: c.notNull || st.pk.includes(c.name), unique: c.unique, default: c.default, identity: c.identity || undefined, references: c.references?.column ? { table: c.references.table, column: c.references.column, onDelete: c.references.onDelete } : undefined })),
        indexes: st.uniques.map((u) => ({ name: u.name ?? `${st.name}_${u.columns.join('_')}_key`, columns: u.columns, unique: true, source: 'sql' as const })),
        foreignKeys: [],
        checks: st.checks,
        defined: ['sql'],
      };
      tables.push(t);
      byName.set(t.name, t);
    } else {
      t.defined = [...new Set([...(t.defined ?? ['drizzle']), 'sql' as const])];
      if (!t.checks?.length && st.checks.length) t.checks = st.checks;
      // Columnas que solo existen en la migración (p. ej. añadidas a mano): se muestran igual.
      for (const c of st.columns) if (!t.columns.some((x) => x.name === c.name)) t.columns.push({ name: c.name, prop: c.name, type: c.type, pk: c.pk, notNull: c.notNull, unique: c.unique, default: c.default, identity: c.identity || undefined });
      if (st.pk.length > 1) for (const c of t.columns) if (st.pk.includes(c.name)) (c.pk = true), (c.notNull = true);
    }
    t.sqlSource = `${st.file}:${st.line}`;
    if (st.partitionBy) t.partitionBy = st.partitionBy;
    for (const fk of st.fks) if (!(t.foreignKeys ?? []).some((x) => x.columns.join() === fk.columns.join() && x.table === fk.table)) (t.foreignKeys ??= []).push({ name: fk.name, columns: fk.columns, table: fk.table, toColumns: fk.toColumns, onDelete: fk.onDelete });
    for (const c of st.columns)
      if (c.references && !(t.foreignKeys ?? []).some((x) => x.columns.join() === c.name) && !t.columns.find((x) => x.name === c.name)?.references)
        (t.foreignKeys ??= []).push({ columns: [c.name], table: c.references.table, toColumns: [c.references.column ?? 'id'], onDelete: c.references.onDelete });
  }
  for (const { table, fk } of sql.foreignKeys) {
    const t = byName.get(table);
    if (t && !(t.foreignKeys ?? []).some((x) => x.columns.join() === fk.columns.join() && x.table === fk.table)) (t.foreignKeys ??= []).push({ name: fk.name, columns: fk.columns, table: fk.table, toColumns: fk.toColumns, onDelete: fk.onDelete });
  }
  for (const c of sql.checks) {
    const t = byName.get(c.table);
    if (t && !(t.checks ?? []).some((x) => x.name && x.name === c.name)) (t.checks ??= []).push({ name: c.name, expr: c.expr });
  }
  for (const ix of sql.indexes) {
    const t = byName.get(ix.table);
    if (t && !t.indexes.some((x) => x.name === ix.name)) t.indexes.push({ name: ix.name, columns: ix.columns, unique: ix.unique, where: ix.where, method: ix.method, source: 'sql' });
  }
  for (const [name, r] of sql.rls) {
    const t = byName.get(name);
    if (t) t.rls = { enabled: r.enabled || !!t.rls?.enabled, forced: r.forced };
  }
  const policies: NonNullable<DataModel['policies']> = [];
  for (const p of sql.policies) {
    const t = byName.get(p.table);
    const pol: DataPolicy = { name: p.name, command: p.command, roles: p.roles, permissive: p.permissive, using: p.using, withCheck: p.withCheck, file: p.file, line: p.line };
    if (t) t.policies = [...(t.policies ?? []).filter((x) => x.name !== p.name), pol];
    policies.push({ ...pol, table: p.table });
  }
  for (const t of tables) for (const p of t.policies ?? []) if (!policies.some((x) => x.table === t.name && x.name === p.name)) policies.push({ ...p, table: t.name });
  const triggers: DataTrigger[] = sql.triggers.map((tr) => ({ ...tr }));
  for (const tr of triggers) {
    const t = byName.get(tr.table);
    if (t) t.triggers = [...(t.triggers ?? []), tr];
  }
  for (const p of partitions) {
    const parent = byName.get(p.partitionOf!);
    if (parent) parent.partitions = [...(parent.partitions ?? []), p.name];
  }
  for (const [name, comment] of sql.comments) {
    const t = byName.get(name);
    if (t) t.comment = comment;
  }
  // Tablas borradas por una migración posterior.
  const kept = tables.filter((t) => !sql.dropped.has(t.name) || t.defined?.includes('drizzle'));
  const views = [...(model.views ?? [])];
  for (const v of sql.views) {
    const i = views.findIndex((x) => x.name === v.name);
    const dv: DataView = { ...v, defined: 'sql' };
    if (i >= 0) views[i] = dv;
    else views.push(dv);
  }
  const routines: DataRoutine[] = sql.routines.map((r) => ({ ...r, usedBy: triggers.filter((t) => t.fn === r.name).map((t) => `${t.table}.${t.name}`) }));
  const enums = [...model.enums];
  for (const e of sql.enums) if (!enums.some((x) => x.name === e.name)) enums.push(e);
  return {
    ...model,
    tables: kept,
    enums,
    relations: relationsOf(kept),
    views,
    routines,
    triggers,
    policies,
    roles: sql.roles,
    extensions: sql.extensions,
    migrations: sql.files,
  };
}

/** Modelo de datos del proyecto: esquemas de Drizzle y migraciones SQL de la API (o de todo el proyecto si no hay arquitectura). */
export function projectDataModel(root: string, cfg?: ArchitectureConfig): DataModel {
  const api = cfg?.parts.find((p) => p.kind === 'nestjs');
  const dirs = api ? [api.path, ...(cfg?.parts.filter((p) => p.kind === 'contracts').map((p) => p.path) ?? [])] : ['.'];
  const files = dirs.flatMap((d) => listSources(root, d)).filter((f) => !isTestFile(f.file));
  const sqlFiles = (api ? [api.path] : ['.']).flatMap((d) => listSqlFiles(root, d));
  return mergeSqlSchema(parseDrizzleSchema(files), parseSqlMigrations(sqlFiles));
}

/** Módulos y endpoints de la API, con su estado de pruebas. */
export function backendOverview(root: string, cfg?: ArchitectureConfig): BackendOverview {
  const api = cfg?.parts.find((p) => p.kind === 'nestjs');
  const base = api?.path ?? '.';
  const files = listSources(root, base);
  const endpoints = files.flatMap((f) => detectEndpoints(f.file, f.content));
  const calls = files.filter((f) => isTestFile(f.file)).flatMap((f) => extractTestCalls(f.file, f.content));
  const cov = coverage(endpoints, calls);
  const main = files.find((f) => /src\/main\.ts$/.test(f.file))?.content ?? '';
  const globalPrefix = /setGlobalPrefix\(\s*['"`]\/?([\w/-]+)['"`]/.exec(main)?.[1];
  const modules = new Map<string, BackendModule>();
  for (const c of cov) {
    const rel = c.endpoint.file.slice(base === '.' ? 0 : base.length + 1);
    const f = /^src\/facciones\/([\w-]+)\/([\w-]+)\//.exec(rel);
    const m = f ? undefined : /^src\/(?:modules|features|domain)\/([\w-]+)\//.exec(rel);
    const name = f ? f[2]! : m ? m[1]! : rel.split('/').slice(1, 2)[0]?.replace(/\.[\w.]+$/, '') || 'app';
    const faccion = f?.[1];
    const key = `${faccion ?? ''}/${name}`;
    const dir = f ? `${base}/src/facciones/${f[1]}/${f[2]}` : m ? `${base}/src/modules/${m[1]}` : `${base}/src`;
    if (!modules.has(key)) modules.set(key, { faccion, name, path: dir, endpoints: [] });
    modules.get(key)!.endpoints.push({ method: c.endpoint.method, path: c.endpoint.path, protected: c.endpoint.protected, tested: c.tested, authTested: c.authTested, file: c.endpoint.file, line: c.endpoint.line });
  }
  const list = [...modules.values()].sort((a, b) => (a.faccion ?? '').localeCompare(b.faccion ?? '') || a.name.localeCompare(b.name));
  for (const m of list) m.endpoints.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const all = list.flatMap((m) => m.endpoints);
  return {
    api: api?.path,
    globalPrefix,
    modules: list,
    totals: { modules: list.length, endpoints: all.length, tested: all.filter((e) => e.tested).length, protected: all.filter((e) => e.protected).length },
  };
}
