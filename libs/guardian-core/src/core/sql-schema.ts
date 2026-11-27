/**
 * Lector de migraciones SQL de PostgreSQL (sin ejecutar nada): tablas, claves foráneas, índices,
 * vistas, funciones y procedimientos, triggers, RLS y políticas, enums, extensiones y particiones.
 *
 * No es un parser completo de SQL: reconoce las sentencias DDL habituales en migraciones
 * versionadas. Lo que no reconoce lo ignora (nunca falla por una sentencia rara).
 */

export interface SqlColumn {
  name: string;
  type: string;
  notNull: boolean;
  pk: boolean;
  unique: boolean;
  default?: string;
  identity: boolean;
  references?: { table: string; column?: string; onDelete?: string };
}

export interface SqlForeignKey {
  name?: string;
  columns: string[];
  table: string;
  toColumns: string[];
  onDelete?: string;
  onUpdate?: string;
}

export interface SqlIndex {
  name: string;
  table: string;
  columns: string[];
  unique: boolean;
  method?: string;
  where?: string;
  include?: string[];
}

export interface SqlTable {
  name: string;
  file: string;
  line: number;
  columns: SqlColumn[];
  pk: string[];
  fks: SqlForeignKey[];
  uniques: { name?: string; columns: string[] }[];
  checks: { name?: string; expr: string }[];
  partitionBy?: string;
  partitionOf?: string;
  comment?: string;
}

export interface SqlView {
  name: string;
  materialized: boolean;
  columns: string[];
  sql: string;
  file: string;
  line: number;
  dependsOn: string[];
}

export interface SqlRoutine {
  name: string;
  kind: 'function' | 'procedure';
  args: string;
  returns?: string;
  language?: string;
  security: 'definer' | 'invoker';
  volatility?: 'immutable' | 'stable' | 'volatile';
  /** SET search_path de la función (obligatorio en SECURITY DEFINER). */
  searchPath?: string;
  body: string;
  file: string;
  line: number;
}

export interface SqlTrigger {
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

export interface SqlPolicy {
  name: string;
  table: string;
  command: string;
  roles?: string;
  permissive: boolean;
  using?: string;
  withCheck?: string;
  file: string;
  line: number;
}

export interface SqlRole {
  name: string;
  login: boolean;
  bypassRls: boolean;
  superuser: boolean;
  file: string;
}

export interface SqlSchema {
  tables: SqlTable[];
  roles: SqlRole[];
  indexes: SqlIndex[];
  foreignKeys: { table: string; fk: SqlForeignKey }[];
  checks: { table: string; name?: string; expr: string }[];
  views: SqlView[];
  routines: SqlRoutine[];
  triggers: SqlTrigger[];
  policies: SqlPolicy[];
  rls: Map<string, { enabled: boolean; forced: boolean }>;
  enums: { name: string; values: string[]; file: string }[];
  extensions: string[];
  comments: Map<string, string>;
  /** Tablas que alguna migración borra (DROP TABLE): no cuentan como existentes. */
  dropped: Set<string>;
  files: string[];
}

/** Nombre sin comillas ni esquema public (otros esquemas se conservan: auth.users). */
export function sqlName(raw: string): string {
  const parts = raw.trim().split('.').map((p) => p.replace(/^"|"$/g, ''));
  if (parts.length === 2 && parts[0]!.toLowerCase() === 'public') return parts[1]!;
  return parts.join('.');
}

const NAME = String.raw`(?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))?`;

/** Quita comentarios -- y /* *\/ respetando cadenas y cuerpos $$ … $$. Conserva los saltos de línea. */
function stripSqlComments(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const two = src.slice(i, i + 2);
    if (two === '--') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (two === '/*') {
      const end = src.indexOf('*/', i + 2);
      const chunk = src.slice(i, end < 0 ? src.length : end + 2);
      out += chunk.replace(/[^\n]/g, ' ');
      i += chunk.length;
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      while (j < src.length && !(src[j] === "'" && src[j + 1] !== "'")) j += src[j] === "'" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    const dollar = /^\$(\w*)\$/.exec(src.slice(i, i + 64));
    if (dollar) {
      const tag = dollar[0];
      const end = src.indexOf(tag, i + tag.length);
      const chunk = src.slice(i, end < 0 ? src.length : end + tag.length);
      out += chunk;
      i += chunk.length;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Divide en sentencias por «;» fuera de cadenas, paréntesis y cuerpos $$. Devuelve la línea inicial. */
function statements(src: string): { sql: string; line: number }[] {
  const out: { sql: string; line: number }[] = [];
  let start = 0;
  let depth = 0;
  let i = 0;
  const lineAt = (idx: number) => src.slice(0, idx).split('\n').length;
  while (i < src.length) {
    const c = src[i]!;
    if (c === "'") {
      let j = i + 1;
      while (j < src.length && !(src[j] === "'" && src[j + 1] !== "'")) j += src[j] === "'" ? 2 : 1;
      i = j + 1;
      continue;
    }
    const dollar = c === '$' ? /^\$(\w*)\$/.exec(src.slice(i, i + 64)) : null;
    if (dollar) {
      const end = src.indexOf(dollar[0], i + dollar[0].length);
      i = end < 0 ? src.length : end + dollar[0].length;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ';' && depth === 0) {
      const text = src.slice(start, i);
      const lead = text.length - text.trimStart().length;
      if (text.trim()) out.push({ sql: text.trim(), line: lineAt(start + lead) });
      start = i + 1;
    }
    i++;
  }
  const tail = src.slice(start);
  if (tail.trim()) out.push({ sql: tail.trim(), line: lineAt(start + (tail.length - tail.trimStart().length)) });
  return out;
}

/** Contenido entre el paréntesis en `open` y su cierre. */
function paren(src: string, open: number): { inner: string; end: number } | undefined {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (c === "'") {
      let j = i + 1;
      while (j < src.length && !(src[j] === "'" && src[j + 1] !== "'")) j += src[j] === "'" ? 2 : 1;
      i = j;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return { inner: src.slice(open + 1, i), end: i };
  }
  return undefined;
}

function splitCommas(src: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let quote = false;
  for (const c of src) {
    if (c === "'") quote = !quote;
    if (!quote) {
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === ',' && depth === 0) {
        out.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const cols = (s: string) => splitCommas(s).map((c) => sqlName(c.replace(/\s+(ASC|DESC|NULLS\s+(FIRST|LAST))\b.*$/i, '').trim()));
const oneLine = (s: string, max = 400) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

function parseColumnDef(def: string): SqlColumn | undefined {
  const m = new RegExp(`^(${NAME})\\s+([\\s\\S]+)$`).exec(def);
  if (!m) return undefined;
  const rest = m[2]!;
  // El tipo llega hasta la primera palabra reservada de restricción.
  const typeEnd = rest.search(/\s+(NOT\s+NULL|NULL|PRIMARY\s+KEY|UNIQUE|REFERENCES|DEFAULT|CHECK|CONSTRAINT|GENERATED|COLLATE)\b/i);
  const type = (typeEnd < 0 ? rest : rest.slice(0, typeEnd)).trim().toLowerCase().replace(/\s+/g, ' ');
  const ref = new RegExp(`REFERENCES\\s+(${NAME})\\s*(?:\\(\\s*([^)]+)\\))?([^,]*)`, 'i').exec(rest);
  const def0 = /DEFAULT\s+((?:[^\s,()]+|\([^)]*\))+(?:\s*\([^)]*\))?)/i.exec(rest)?.[1];
  return {
    name: sqlName(m[1]!),
    type: type
      .replace(/^timestamp with time zone$/, 'timestamptz')
      .replace(/^timestamp without time zone$/, 'timestamp')
      .replace(/^character varying/, 'varchar')
      .replace(/^double precision$/, 'double precision'),
    notNull: /NOT\s+NULL|PRIMARY\s+KEY/i.test(rest),
    pk: /PRIMARY\s+KEY/i.test(rest),
    unique: /\bUNIQUE\b/i.test(rest),
    default: /GENERATED\s+(ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY/i.test(rest) ? 'identity' : def0?.slice(0, 60),
    identity: /GENERATED\s+(ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY/i.test(rest) || /^(big|small)?serial$/.test(type),
    references: ref ? { table: sqlName(ref[1]!), column: ref[2] ? sqlName(ref[2]) : undefined, onDelete: /ON\s+DELETE\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)/i.exec(ref[3] ?? '')?.[1]?.toLowerCase() } : undefined,
  };
}

function parseFk(text: string): SqlForeignKey | undefined {
  const m = new RegExp(`(?:CONSTRAINT\\s+(${NAME})\\s+)?FOREIGN\\s+KEY\\s*\\(([^)]+)\\)\\s*REFERENCES\\s+(${NAME})\\s*(?:\\(([^)]+)\\))?([\\s\\S]*)$`, 'i').exec(text);
  if (!m) return undefined;
  return {
    name: m[1] ? sqlName(m[1]) : undefined,
    columns: cols(m[2]!),
    table: sqlName(m[3]!),
    toColumns: m[4] ? cols(m[4]) : [],
    onDelete: /ON\s+DELETE\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)/i.exec(m[5] ?? '')?.[1]?.toLowerCase(),
    onUpdate: /ON\s+UPDATE\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)/i.exec(m[5] ?? '')?.[1]?.toLowerCase(),
  };
}

/** Tablas y vistas que nombra una consulta (FROM / JOIN), para saber de qué depende una vista. */
function referencedRelations(query: string): string[] {
  return [...new Set([...query.matchAll(new RegExp(`\\b(?:FROM|JOIN)\\s+(?!\\()(${NAME})`, 'gi'))].map((m) => sqlName(m[1]!)).filter((n) => !/^(select|lateral|unnest|generate_series)$/i.test(n)))];
}

export function parseSqlMigrations(files: { file: string; content: string }[]): SqlSchema {
  const s: SqlSchema = {
    tables: [],
    roles: [],
    indexes: [],
    foreignKeys: [],
    checks: [],
    views: [],
    routines: [],
    triggers: [],
    policies: [],
    rls: new Map(),
    enums: [],
    extensions: [],
    comments: new Map(),
    dropped: new Set(),
    files: [],
  };
  const sorted = [...files].sort((a, b) => a.file.localeCompare(b.file));
  for (const f of sorted) {
    s.files.push(f.file);
    // Roles: suelen crearse dentro de bloques DO $$ … $$ (IF NOT EXISTS), así que se buscan en todo el texto.
    for (const r of stripSqlComments(f.content).matchAll(/\bCREATE\s+ROLE\s+("?[\w$]+"?)([^;$]*)/gi)) {
      const name = sqlName(r[1]!);
      const opts = r[2] ?? '';
      if (!s.roles.some((x) => x.name === name))
        s.roles.push({ name, login: /\bLOGIN\b/i.test(opts.replace(/\bNOLOGIN\b/gi, '')), bypassRls: /\bBYPASSRLS\b/i.test(opts.replace(/\bNOBYPASSRLS\b/gi, '')), superuser: /\bSUPERUSER\b/i.test(opts.replace(/\bNOSUPERUSER\b/gi, '')), file: f.file });
    }
    for (const st of statements(stripSqlComments(f.content))) {
      const q = st.sql;
      let m: RegExpExecArray | null;

      if ((m = new RegExp(`^CREATE\\s+(?:(?:GLOBAL\\s+|LOCAL\\s+)?(?:TEMP|TEMPORARY|UNLOGGED)\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${NAME})\\s*`, 'i').exec(q))) {
        const name = sqlName(m[1]!);
        s.dropped.delete(name);
        const rest = q.slice(m[0].length);
        const t: SqlTable = { name, file: f.file, line: st.line, columns: [], pk: [], fks: [], uniques: [], checks: [] };
        const of = new RegExp(`^PARTITION\\s+OF\\s+(${NAME})`, 'i').exec(rest);
        if (of) t.partitionOf = sqlName(of[1]!);
        const open = rest.indexOf('(');
        const body = open >= 0 && !of ? paren(rest, open) : undefined;
        if (body) {
          for (const def of splitCommas(body.inner)) {
            const head = def.trim();
            if (/^(CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\s*\(/i.test(head)) t.pk = cols(/\(([^)]+)\)/.exec(head)![1]!);
            else if (/^(CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY/i.test(head)) {
              const fk = parseFk(head);
              if (fk) t.fks.push(fk);
            } else if (/^(CONSTRAINT\s+\S+\s+)?UNIQUE\s*(NULLS\s+(NOT\s+)?DISTINCT\s*)?\(/i.test(head)) {
              t.uniques.push({ name: /^CONSTRAINT\s+(\S+)/i.exec(head)?.[1], columns: cols(/\(([^)]+)\)/.exec(head)![1]!) });
            } else if (/^(CONSTRAINT\s+\S+\s+)?CHECK\s*\(/i.test(head)) {
              const p = paren(head, head.search(/\(/));
              t.checks.push({ name: /^CONSTRAINT\s+(\S+)/i.exec(head)?.[1], expr: oneLine(p?.inner ?? head, 240) });
            } else if (/^(CONSTRAINT|EXCLUDE|LIKE)\b/i.test(head)) continue;
            else {
              const c = parseColumnDef(head);
              if (c) t.columns.push(c);
            }
          }
          const after = rest.slice(body.end + 1);
          const by = /PARTITION\s+BY\s+(RANGE|LIST|HASH)\s*\(([^)]*)\)/i.exec(after);
          if (by) t.partitionBy = `${by[1]!.toUpperCase()} (${by[2]!.trim()})`;
        }
        for (const c of t.columns) if (c.pk && !t.pk.includes(c.name)) t.pk.push(c.name);
        s.tables = s.tables.filter((x) => x.name !== name);
        s.tables.push(t);
        continue;
      }

      if ((m = new RegExp(`^DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?([\\s\\S]+?)(?:\\s+(?:CASCADE|RESTRICT))?$`, 'i').exec(q))) {
        for (const n of m[1]!.split(',')) {
          const name = sqlName(n);
          s.dropped.add(name);
          s.tables = s.tables.filter((x) => x.name !== name);
        }
        continue;
      }

      if ((m = new RegExp(`^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(${NAME})\\s+([\\s\\S]+)$`, 'i').exec(q))) {
        const table = sqlName(m[1]!);
        const actions = m[2]!;
        const rls = s.rls.get(table) ?? { enabled: false, forced: false };
        if (/\bENABLE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(actions)) rls.enabled = true;
        if (/\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(actions)) rls.enabled = false;
        if (/\bNO\s+FORCE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(actions)) rls.forced = false;
        else if (/\bFORCE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(actions)) rls.forced = true;
        s.rls.set(table, rls);
        for (const part of splitCommas(actions)) {
          if (/^ADD\s+(CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY/i.test(part)) {
            const fk = parseFk(part.replace(/^ADD\s+/i, ''));
            if (fk) s.foreignKeys.push({ table, fk });
          } else if (/^ADD\s+(CONSTRAINT\s+\S+\s+)?CHECK/i.test(part)) {
            const p = paren(part, part.search(/\(/));
            s.checks.push({ table, name: /CONSTRAINT\s+(\S+)/i.exec(part)?.[1], expr: oneLine(p?.inner ?? part, 240) });
          } else if (/^ADD\s+(CONSTRAINT\s+\S+\s+)?(UNIQUE|PRIMARY\s+KEY)\s*\(/i.test(part)) {
            const t = s.tables.find((x) => x.name === table);
            const c = cols(/\(([^)]+)\)/.exec(part)![1]!);
            if (t && /PRIMARY/i.test(part)) t.pk = c;
            else if (t) t.uniques.push({ name: /CONSTRAINT\s+(\S+)/i.exec(part)?.[1], columns: c });
          } else if (/^ADD\s+(COLUMN\s+)?(?!CONSTRAINT)/i.test(part)) {
            const t = s.tables.find((x) => x.name === table);
            const c = parseColumnDef(part.replace(/^ADD\s+(COLUMN\s+)?(IF\s+NOT\s+EXISTS\s+)?/i, ''));
            if (t && c && !t.columns.some((x) => x.name === c.name)) t.columns.push(c);
          } else if (/^DROP\s+COLUMN/i.test(part)) {
            const t = s.tables.find((x) => x.name === table);
            const name = sqlName(part.replace(/^DROP\s+COLUMN\s+(IF\s+EXISTS\s+)?/i, '').split(/\s/)[0] ?? '');
            if (t) t.columns = t.columns.filter((x) => x.name !== name);
          }
        }
        const attach = new RegExp(`ATTACH\\s+PARTITION\\s+(${NAME})`, 'i').exec(actions);
        if (attach) {
          const child = s.tables.find((x) => x.name === sqlName(attach[1]!));
          if (child) child.partitionOf = table;
        }
        continue;
      }

      if ((m = new RegExp(`^CREATE\\s+(UNIQUE\\s+)?INDEX\\s+(?:CONCURRENTLY\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?(${NAME})?\\s*ON\\s+(?:ONLY\\s+)?(${NAME})\\s*(?:USING\\s+(\\w+)\\s*)?`, 'i').exec(q))) {
        const rest = q.slice(m[0].length);
        const p = paren(rest, rest.indexOf('('));
        if (!p) continue;
        const after = rest.slice(p.end + 1);
        const table = sqlName(m[3]!);
        s.indexes.push({
          name: m[2] ? sqlName(m[2]) : `${table}_idx`,
          table,
          columns: splitCommas(p.inner).map((c) => oneLine(c.replace(/\s+(ASC|DESC)\b/i, ''), 60).replace(/"/g, '')),
          unique: !!m[1],
          method: m[4]?.toLowerCase(),
          include: /INCLUDE\s*\(([^)]+)\)/i.exec(after) ? cols(/INCLUDE\s*\(([^)]+)\)/i.exec(after)![1]!) : undefined,
          where: /\bWHERE\s+([\s\S]+)$/i.exec(after)?.[1] ? oneLine(/\bWHERE\s+([\s\S]+)$/i.exec(after)![1]!, 160) : undefined,
        });
        continue;
      }

      if ((m = new RegExp(`^CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:(?:TEMP|TEMPORARY|RECURSIVE)\\s+)?(MATERIALIZED\\s+)?VIEW\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${NAME})\\s*(\\([^)]*\\))?\\s*(?:WITH\\s*\\([^)]*\\)\\s*)?AS\\s+([\\s\\S]+)$`, 'i').exec(q))) {
        const name = sqlName(m[2]!);
        const body = m[4]!.replace(/\s+WITH\s+(NO\s+)?DATA\s*$/i, '');
        // Columnas: las declaradas o los alias del SELECT de nivel superior.
        let columns = m[3] ? cols(m[3].slice(1, -1)) : [];
        if (!columns.length) {
          const sel = /^\s*(?:WITH[\s\S]+?\)\s*)?SELECT\s+(?:DISTINCT\s+(?:ON\s*\([^)]*\)\s*)?)?([\s\S]+?)\s+FROM\s/i.exec(body);
          if (sel) columns = splitCommas(sel[1]!).map((c) => /\s+AS\s+("?[\w$]+"?)\s*$/i.exec(c)?.[1] ?? /([\w$]+)"?\s*$/.exec(c)?.[1] ?? c).map((c) => c.replace(/"/g, '')).slice(0, 60);
        }
        s.views = s.views.filter((v) => v.name !== name);
        s.views.push({ name, materialized: !!m[1], columns, sql: body.trim().slice(0, 6000), file: f.file, line: st.line, dependsOn: referencedRelations(body).filter((r) => r !== name) });
        continue;
      }

      if ((m = new RegExp(`^CREATE\\s+(?:OR\\s+REPLACE\\s+)?(FUNCTION|PROCEDURE)\\s+(${NAME})\\s*`, 'i').exec(q))) {
        const rest = q.slice(m[0].length);
        const p = paren(rest, rest.indexOf('('));
        const after = p ? rest.slice(p.end + 1) : rest;
        const dollar = /\$(\w*)\$([\s\S]*?)\$\1\$/.exec(after);
        const quoted = !dollar ? /\bAS\s+'((?:[^']|'')*)'/i.exec(after) : null;
        const opts = after.replace(/\$(\w*)\$[\s\S]*?\$\1\$/, ' ');
        const returns = /RETURNS\s+(SETOF\s+)?(TABLE\s*\([^)]*\)|[\w."\[\] ]+?)(?=\s+(?:LANGUAGE|AS|SECURITY|IMMUTABLE|STABLE|VOLATILE|STRICT|CALLED|RETURNS\s+NULL|PARALLEL|COST|ROWS|SET|WINDOW|LEAKPROOF|NOT\s+LEAKPROOF|BEGIN|$))/i.exec(opts);
        const name = sqlName(m[2]!);
        s.routines = s.routines.filter((r) => !(r.name === name && r.args === oneLine(p?.inner ?? '', 300)));
        s.routines.push({
          name,
          kind: m[1]!.toLowerCase() as 'function' | 'procedure',
          args: oneLine(p?.inner ?? '', 300),
          returns: returns ? oneLine(`${returns[1] ?? ''}${returns[2]!}`, 200).toLowerCase() : undefined,
          language: /LANGUAGE\s+'?(\w+)'?/i.exec(opts)?.[1]?.toLowerCase(),
          security: /SECURITY\s+DEFINER/i.test(opts) ? 'definer' : 'invoker',
          volatility: (/\b(IMMUTABLE|STABLE|VOLATILE)\b/i.exec(opts)?.[1]?.toLowerCase() as SqlRoutine['volatility']) ?? undefined,
          searchPath: /\bSET\s+search_path\s*(?:=|TO)\s*([^\n]+?)(?=\s+(?:AS|LANGUAGE|SECURITY|IMMUTABLE|STABLE|VOLATILE|$))/i.exec(opts)?.[1]?.trim(),
          body: (dollar?.[2] ?? quoted?.[1]?.replace(/''/g, "'") ?? /BEGIN\s+ATOMIC[\s\S]*$/i.exec(opts)?.[0] ?? '').trim().slice(0, 6000),
          file: f.file,
          line: st.line,
        });
        continue;
      }

      if ((m = new RegExp(`^CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?TRIGGER\\s+(${NAME})\\s+(BEFORE|AFTER|INSTEAD\\s+OF)\\s+([\\s\\S]+?)\\s+ON\\s+(${NAME})([\\s\\S]*?)EXECUTE\\s+(?:FUNCTION|PROCEDURE)\\s+(${NAME})`, 'i').exec(q))) {
        const middle = m[5]!;
        s.triggers.push({
          name: sqlName(m[1]!),
          table: sqlName(m[4]!),
          timing: m[2]!.toUpperCase().replace(/\s+/g, ' '),
          events: m[3]!.split(/\s+OR\s+/i).map((e) => e.trim().toUpperCase().replace(/\s+/g, ' ')),
          level: /FOR\s+EACH\s+ROW/i.test(middle) ? 'row' : 'statement',
          fn: sqlName(m[6]!),
          when: /WHEN\s*\(([\s\S]*)\)/i.exec(middle)?.[1] ? oneLine(/WHEN\s*\(([\s\S]*)\)/i.exec(middle)![1]!, 160) : undefined,
          file: f.file,
          line: st.line,
        });
        continue;
      }

      if ((m = new RegExp(`^CREATE\\s+POLICY\\s+(${NAME})\\s+ON\\s+(${NAME})([\\s\\S]*)$`, 'i').exec(q))) {
        const rest = m[3]!;
        const using = /\bUSING\s*\(/i.exec(rest);
        const check = /\bWITH\s+CHECK\s*\(/i.exec(rest);
        s.policies.push({
          name: sqlName(m[1]!),
          table: sqlName(m[2]!),
          command: /\bFOR\s+(ALL|SELECT|INSERT|UPDATE|DELETE)\b/i.exec(rest)?.[1]?.toUpperCase() ?? 'ALL',
          roles: /\bTO\s+([\w", ]+?)(?=\s+(USING|WITH)\b|$)/i.exec(rest)?.[1]?.trim(),
          permissive: !/\bAS\s+RESTRICTIVE\b/i.test(rest),
          using: using ? oneLine(paren(rest, using.index + using[0].length - 1)?.inner ?? '', 240) : undefined,
          withCheck: check ? oneLine(paren(rest, check.index + check[0].length - 1)?.inner ?? '', 240) : undefined,
          file: f.file,
          line: st.line,
        });
        continue;
      }

      if ((m = new RegExp(`^CREATE\\s+TYPE\\s+(${NAME})\\s+AS\\s+ENUM\\s*\\(([\\s\\S]*)\\)$`, 'i').exec(q))) {
        s.enums.push({ name: sqlName(m[1]!), values: [...m[2]!.matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1]!), file: f.file });
        continue;
      }

      if ((m = /^CREATE\s+EXTENSION\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([\w-]+)"?/i.exec(q))) {
        if (!s.extensions.includes(m[1]!)) s.extensions.push(m[1]!);
        continue;
      }

      if ((m = new RegExp(`^COMMENT\\s+ON\\s+TABLE\\s+(${NAME})\\s+IS\\s+'((?:[^']|'')*)'`, 'i').exec(q))) {
        s.comments.set(sqlName(m[1]!), m[2]!.replace(/''/g, "'"));
      }
    }
  }
  return s;
}
