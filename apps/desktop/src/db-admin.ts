import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import ssh2 from 'ssh2';
import type { Client as SshClientType, ConnectConfig } from 'ssh2';

const SshClient = ssh2.Client;
type SshClient = SshClientType;
import type { DbConnectionDto, DbQueryResultDto, DbRowsDto, DbTableInfoDto } from '@guardian/contracts';

/**
 * Administrador de bases de datos de Guardian (proceso principal).
 * - Conexiones guardadas fuera del repositorio (datos de la app), SIN secretos:
 *   contraseñas y llaves van cifradas con el sistema (Keychain/DPAPI/libsecret).
 * - Local: la DATABASE_URL del proyecto (secrets.map → Llavero) o host/usuario.
 * - Externa: túnel SSH (llave, agente o contraseña) con verificación de huella del servidor.
 * - Consultas en transacción de solo lectura; los cambios se confirman con un diálogo
 *   nativo, solo si la conexión los permite, y quedan en la auditoría.
 */

export interface DbDeps {
  dataDir: string;
  projectRoot(): string;
  /** DATABASE_URL del proyecto desde .guardian/secrets.map (Llavero). */
  projectDatabaseUrl(): Promise<string | undefined>;
  getSecret(name: string): string | undefined;
  setSecret(name: string, value: string): void;
  deleteSecret(name: string): void;
  confirm(o: { message: string; detail: string; okLabel: string }): Promise<boolean>;
  audit(data: Record<string, unknown>): void;
}

interface Stored extends Omit<DbConnectionDto, 'hasPassword' | 'hasSshSecret'> {
  project: string;
  /** Huella SHA-256 del servidor SSH aceptada la primera vez (TOFU). */
  hostKey?: string;
}

interface Live {
  client: pg.Client;
  ssh?: SshClient;
  server?: Server;
  timer?: NodeJS.Timeout;
}

const IDLE_MS = 5 * 60_000;
const MAX_ROWS = 1000;
const live = new Map<string, Live>();
let deps: DbDeps;

export function initDbAdmin(d: DbDeps): void {
  deps = d;
}

const file = () => join(deps.dataDir, 'db-connections.json');
function readAll(): Stored[] {
  try {
    return existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as Stored[]) : [];
  } catch {
    return [];
  }
}
function writeAll(list: Stored[]): void {
  writeFileSync(file(), JSON.stringify(list, null, 2), { mode: 0o600 });
}
const secretName = (id: string, kind: 'password' | 'ssh') => `db_${id}_${kind}`;

function toDto(s: Stored): DbConnectionDto {
  const { project: _p, hostKey: _h, ...rest } = s;
  return { ...rest, hasPassword: !!safeGet(secretName(s.id, 'password')), hasSshSecret: !!safeGet(secretName(s.id, 'ssh')) };
}
function safeGet(n: string): string | undefined {
  try {
    return deps.getSecret(n);
  } catch {
    return undefined;
  }
}

/** Conexiones del proyecto abierto; si no hay ninguna, la del proyecto (DATABASE_URL). */
export function dbList(): DbConnectionDto[] {
  const root = deps.projectRoot();
  const mine = readAll().filter((c) => c.project === root);
  if (!mine.length && existsSync(join(root, '.guardian', 'secrets.map')) && /DATABASE_URL\s*=/.test(readFileSync(join(root, '.guardian', 'secrets.map'), 'utf8'))) {
    const def: Stored = { id: randomUUID().slice(0, 8), project: root, name: 'Local del proyecto', kind: 'local', fromProject: true, host: '', port: 5432, database: '', user: '', ssl: false, allowWrite: true };
    writeAll([...readAll(), def]);
    return [toDto(def)];
  }
  return mine.map(toDto);
}

const HOST = /^[A-Za-z0-9.-]{1,253}$|^\[[0-9a-fA-F:]+\]$/;
const NAME = /^[\w.-]{1,63}$/;

function validate(c: Partial<DbConnectionDto>): Omit<Stored, 'id' | 'project'> {
  const kind = c.kind === 'ssh' ? 'ssh' : 'local';
  const name = String(c.name ?? '').trim().slice(0, 60);
  if (!name) throw new Error('Ponle un nombre a la conexión.');
  const fromProject = kind === 'local' && !!c.fromProject;
  const port = Number(c.port ?? 5432);
  if (!fromProject) {
    if (!HOST.test(String(c.host ?? ''))) throw new Error('Servidor de la base de datos inválido.');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Puerto inválido.');
    if (!NAME.test(String(c.database ?? ''))) throw new Error('Nombre de base de datos inválido.');
    if (!NAME.test(String(c.user ?? ''))) throw new Error('Usuario inválido.');
  }
  let ssh: Stored['ssh'];
  if (kind === 'ssh') {
    const s = c.ssh;
    if (!s || !HOST.test(String(s.host ?? ''))) throw new Error('Servidor SSH inválido (usa la IP, el dominio o un alias de ~/.ssh/config).');
    const sp = Number(s.port ?? 22);
    if (!Number.isInteger(sp) || sp < 1 || sp > 65535) throw new Error('Puerto SSH inválido.');
    const auth = s.auth === 'contrasena' || s.auth === 'agente' ? s.auth : 'llave';
    const keyPath = auth === 'llave' ? String(s.keyPath ?? '').trim() || undefined : undefined;
    if (keyPath && (keyPath.length > 300 || /[\0\n]/.test(keyPath))) throw new Error('Ruta de la llave inválida.');
    ssh = { host: String(s.host), port: sp, user: String(s.user ?? '').slice(0, 64), auth, keyPath };
  }
  return {
    name,
    kind,
    fromProject,
    host: fromProject ? '' : String(c.host),
    port: fromProject ? 5432 : port,
    database: fromProject ? '' : String(c.database),
    user: fromProject ? '' : String(c.user),
    ssl: !!c.ssl,
    // Externa: empieza en solo lectura salvo que la habilites explícitamente.
    allowWrite: !!c.allowWrite,
    ssh,
  };
}

export async function dbSave(input: Partial<DbConnectionDto>, secrets: { password?: string; sshSecret?: string } = {}): Promise<DbConnectionDto> {
  const root = deps.projectRoot();
  const all = readAll();
  const v = validate(input);
  const prev = input.id ? all.find((c) => c.id === input.id && c.project === root) : undefined;
  if (prev && !prev.allowWrite && v.allowWrite) {
    const ok = await deps.confirm({ message: `¿Permitir cambios en «${v.name}»?`, detail: 'Podrás editar filas y ejecutar SQL de cambio. Cada cambio te pedirá confirmación y quedará en la auditoría.', okLabel: 'Permitir cambios' });
    if (!ok) v.allowWrite = false;
  }
  const id = prev?.id ?? randomUUID().slice(0, 8);
  // Si cambia el servidor SSH, se vuelve a verificar su huella.
  const hostKey = prev && prev.ssh?.host === v.ssh?.host && prev.ssh?.port === v.ssh?.port ? prev.hostKey : undefined;
  const stored: Stored = { ...v, id, project: root, hostKey };
  writeAll([...all.filter((c) => !(c.id === id && c.project === root)), stored]);
  if (typeof secrets.password === 'string' && secrets.password) deps.setSecret(secretName(id, 'password'), secrets.password);
  if (typeof secrets.sshSecret === 'string' && secrets.sshSecret) deps.setSecret(secretName(id, 'ssh'), secrets.sshSecret);
  await close(id);
  deps.audit({ action: prev ? 'conexion-editada' : 'conexion-creada', connection: v.name, kind: v.kind, allowWrite: v.allowWrite });
  return toDto(stored);
}

export async function dbRemove(id: string): Promise<DbConnectionDto[]> {
  const root = deps.projectRoot();
  const c = readAll().find((x) => x.id === id && x.project === root);
  if (!c) throw new Error('Conexión no encontrada.');
  await close(id);
  writeAll(readAll().filter((x) => !(x.id === id && x.project === root)));
  for (const k of ['password', 'ssh'] as const) {
    try {
      deps.deleteSecret(secretName(id, k));
    } catch {
      /* no había */
    }
  }
  deps.audit({ action: 'conexion-eliminada', connection: c.name });
  return dbList();
}

function get(id: string): Stored {
  const c = readAll().find((x) => x.id === id && x.project === deps.projectRoot());
  if (!c) throw new Error('Conexión no encontrada.');
  return c;
}

/** ~/.ssh/config mínimo: HostName, User, Port, IdentityFile y ProxyJump del alias. */
export function sshAlias(alias: string): { host?: string; user?: string; port?: number; identity?: string; proxyJump?: string } {
  try {
    const txt = readFileSync(join(homedir(), '.ssh', 'config'), 'utf8');
    let match = false;
    const out: { host?: string; user?: string; port?: number; identity?: string; proxyJump?: string } = {};
    for (const raw of txt.split('\n')) {
      const line = raw.trim();
      const m = /^(\w+)\s+(.+)$/.exec(line);
      if (!m) continue;
      const key = m[1]!.toLowerCase();
      const val = m[2]!.trim();
      if (key === 'host') {
        if (match) break;
        match = val.split(/\s+/).includes(alias);
        continue;
      }
      if (!match) continue;
      if (key === 'hostname') out.host = val;
      if (key === 'user') out.user = val;
      if (key === 'port') out.port = Number(val);
      if (key === 'identityfile') out.identity = val.replace(/^~/, homedir());
      if (key === 'proxyjump' && val.toLowerCase() !== 'none') out.proxyJump = val;
    }
    return match ? out : {};
  } catch {
    return {};
  }
}

async function openTunnel(c: Stored): Promise<{ ssh: SshClient; server: Server; port: number }> {
  const s = c.ssh!;
  const alias = sshAlias(s.host);
  const cfg: ConnectConfig = {
    host: alias.host ?? s.host,
    port: alias.port ?? s.port,
    username: s.user || alias.user || '',
    readyTimeout: 15_000,
    keepaliveInterval: 20_000,
    hostHash: 'sha256',
    hostVerifier: (hash: string) => {
      if (!c.hostKey) {
        c.hostKey = hash;
        writeAll(readAll().map((x) => (x.id === c.id && x.project === c.project ? { ...x, hostKey: hash } : x)));
        return true;
      }
      return c.hostKey === hash;
    },
  } as ConnectConfig;
  if (!cfg.username) throw new Error('Falta el usuario SSH.');
  const secret = safeGet(secretName(c.id, 'ssh'));
  if (s.auth === 'contrasena') {
    if (!secret) throw new Error('Falta la contraseña SSH: guárdala en la conexión.');
    cfg.password = secret;
  } else if (s.auth === 'agente') {
    if (!process.env.SSH_AUTH_SOCK) throw new Error('No hay agente SSH disponible (SSH_AUTH_SOCK). Usa una llave o la contraseña.');
    cfg.agent = process.env.SSH_AUTH_SOCK;
  } else {
    const candidates = [s.keyPath?.replace(/^~/, homedir()), alias.identity, join(homedir(), '.ssh', 'id_ed25519'), join(homedir(), '.ssh', 'id_rsa')].filter(Boolean) as string[];
    const key = candidates.find((p) => existsSync(p));
    if (!key) throw new Error('No se encontró la llave SSH (indica su ruta, p. ej. ~/.ssh/id_ed25519).');
    cfg.privateKey = readFileSync(key);
    if (secret) cfg.passphrase = secret;
    if (process.env.SSH_AUTH_SOCK) cfg.agent = process.env.SSH_AUTH_SOCK;
  }
  const ssh = new SshClient();
  await new Promise<void>((resolve, reject) => {
    ssh.once('ready', () => resolve());
    ssh.once('error', (e: Error & { level?: string }) => {
      const msg = /verification failed|Host denied/i.test(e.message)
        ? 'La huella del servidor SSH cambió desde la última conexión. Si cambiaste el servidor, edita y vuelve a guardar la conexión; si no, NO continúes.'
        : /authentication/i.test(e.message)
          ? 'El servidor SSH rechazó las credenciales.'
          : `No se pudo conectar por SSH: ${e.message}`;
      reject(new Error(msg));
    });
    ssh.connect(cfg);
  });
  const server = createServer((sock) => {
    ssh.forwardOut('127.0.0.1', 0, c.host, c.port, (err, stream) => {
      if (err) return sock.destroy();
      sock.pipe(stream).pipe(sock);
      stream.on('error', () => sock.destroy());
      sock.on('error', () => stream.destroy());
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { ssh, server, port: (server.address() as AddressInfo).port };
}

async function connect(id: string): Promise<pg.Client> {
  const cur = live.get(id);
  if (cur) {
    touch(id, cur);
    return cur.client;
  }
  const c = get(id);
  let conf: pg.ClientConfig;
  let tunnel: Awaited<ReturnType<typeof openTunnel>> | undefined;
  if (c.kind === 'local' && c.fromProject) {
    const url = await deps.projectDatabaseUrl();
    if (!url) throw new Error('El proyecto no tiene DATABASE_URL en .guardian/secrets.map (o no está en el Llavero).');
    const u = new URL(url);
    if (!['localhost', '127.0.0.1', '[::1]', 'db', 'postgres'].includes(u.hostname)) throw new Error('La DATABASE_URL del proyecto no apunta a esta computadora: crea una conexión externa (SSH) para ese servidor.');
    conf = { connectionString: url };
  } else {
    if (c.kind === 'ssh') tunnel = await openTunnel(c);
    conf = {
      host: tunnel ? '127.0.0.1' : c.host,
      port: tunnel ? tunnel.port : c.port,
      database: c.database,
      user: c.user,
      password: safeGet(secretName(id, 'password')),
      ssl: c.ssl ? { rejectUnauthorized: true, servername: c.host } : undefined,
    };
  }
  const client = new pg.Client({ ...conf, connectionTimeoutMillis: 10_000, application_name: 'guardian-ide', statement_timeout: 30_000 });
  try {
    await client.connect();
  } catch (e) {
    tunnel?.server.close();
    tunnel?.ssh.end();
    throw new Error(friendly(e));
  }
  client.on('error', () => void close(id));
  const l: Live = { client, ssh: tunnel?.ssh, server: tunnel?.server };
  live.set(id, l);
  touch(id, l);
  return client;
}

function touch(id: string, l: Live): void {
  clearTimeout(l.timer);
  l.timer = setTimeout(() => void close(id), IDLE_MS);
}

async function close(id: string): Promise<void> {
  const l = live.get(id);
  if (!l) return;
  live.delete(id);
  clearTimeout(l.timer);
  await l.client.end().catch(() => undefined);
  l.server?.close();
  l.ssh?.end();
}

export async function closeAllDb(): Promise<void> {
  await Promise.all([...live.keys()].map(close));
}

function friendly(e: unknown): string {
  const err = e as { code?: string; message?: string };
  if (err.code === '28P01') return 'Usuario o contraseña de la base de datos incorrectos.';
  if (err.code === '3D000') return 'La base de datos no existe.';
  if (err.code === 'ECONNREFUSED') return 'La base de datos no responde en ese servidor y puerto (¿está encendida?).';
  if (err.code === '42501') return 'Ese usuario no tiene permiso para esta operación.';
  if (err.code === '25006') return 'Esta consulta intenta cambiar datos: usa «Ejecutar cambio» (requiere permiso).';
  if (err.code === '57014') return 'La consulta tardó demasiado y se canceló.';
  return err.message ?? String(e);
}

export async function dbTest(id: string): Promise<{ ok: true; version: string; database: string; ms: number }> {
  const t = Date.now();
  const client = await connect(id);
  const r = await client.query<{ v: string; d: string }>('select version() as v, current_database() as d');
  return { ok: true, version: r.rows[0]!.v.split(',')[0]!, database: r.rows[0]!.d, ms: Date.now() - t };
}

export async function dbTables(id: string): Promise<DbTableInfoDto[]> {
  const client = await connect(id);
  const tables = await client.query<{ schema: string; name: string; rows: string; size: string }>(`
    select n.nspname as schema, c.relname as name, greatest(c.reltuples, coalesce(s.n_live_tup, 0), 0)::bigint::text as rows,
           pg_size_pretty(pg_total_relation_size(c.oid)) as size
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    left join pg_stat_user_tables s on s.relid = c.oid
    where c.relkind in ('r','p') and n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'
    order by n.nspname, c.relname`);
  const cols = await client.query<{ schema: string; table: string; name: string; type: string; nullable: boolean; def: string | null }>(`
    select table_schema as schema, table_name as table, column_name as name,
           case when data_type = 'USER-DEFINED' then udt_name when data_type = 'character varying' then 'varchar(' || character_maximum_length || ')' else data_type end as type,
           is_nullable = 'YES' as nullable, column_default as def
    from information_schema.columns where table_schema not in ('pg_catalog','information_schema') order by ordinal_position`);
  const keys = await client.query<{ schema: string; table: string; column: string; kind: string; ftable: string | null; fcolumn: string | null }>(`
    select n.nspname as schema, c.relname as table, a.attname as column, con.contype as kind,
           fc.relname as ftable, fa.attname as fcolumn
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
    join lateral unnest(con.conkey) with ordinality k(attnum, ord) on true
    join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
    left join pg_class fc on fc.oid = con.confrelid
    left join pg_attribute fa on fa.attrelid = con.confrelid and fa.attnum = con.confkey[k.ord]
    where con.contype in ('p','f') and n.nspname not in ('pg_catalog','information_schema')`);
  return tables.rows.map((t) => ({
    schema: t.schema,
    name: t.name,
    rows: Number(t.rows),
    size: t.size,
    columns: cols.rows
      .filter((c) => c.schema === t.schema && c.table === t.name)
      .map((c) => {
        const ks = keys.rows.filter((k) => k.schema === t.schema && k.table === t.name && k.column === c.name);
        const fk = ks.find((k) => k.kind === 'f');
        return { name: c.name, type: c.type, nullable: c.nullable, default: c.def ?? undefined, pk: ks.some((k) => k.kind === 'p'), fk: fk?.ftable ? { table: fk.ftable, column: fk.fcolumn ?? '' } : undefined };
      }),
  }));
}

const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;

async function tableInfo(id: string, schema: unknown, table: unknown): Promise<DbTableInfoDto> {
  if (typeof schema !== 'string' || typeof table !== 'string') throw new Error('Tabla inválida.');
  const t = (await dbTables(id)).find((x) => x.schema === schema && x.name === table);
  if (!t) throw new Error('La tabla no existe.');
  return t;
}

function plain(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return `\\x${v.subarray(0, 64).toString('hex')}${v.length > 64 ? '…' : ''}`;
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'object') return JSON.parse(JSON.stringify(v));
  return v;
}
const plainRows = (rows: Record<string, unknown>[]) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)])));

export async function dbRows(id: string, schema: unknown, table: unknown, o: { offset?: unknown; limit?: unknown; orderBy?: unknown; dir?: unknown; filter?: { column?: unknown; value?: unknown } } = {}): Promise<DbRowsDto> {
  const t = await tableInfo(id, schema, table);
  const client = await connect(id);
  const limit = Math.min(200, Math.max(1, Number(o.limit) || 50));
  const offset = Math.max(0, Number(o.offset) || 0);
  const cols = t.columns.map((c) => c.name);
  const pk = t.columns.filter((c) => c.pk).map((c) => c.name);
  const order = typeof o.orderBy === 'string' && cols.includes(o.orderBy) ? o.orderBy : pk[0] ?? cols[0];
  const dir = o.dir === 'desc' ? 'desc' : 'asc';
  const where: string[] = [];
  const params: unknown[] = [];
  if (o.filter && typeof o.filter.column === 'string' && cols.includes(o.filter.column) && typeof o.filter.value === 'string' && o.filter.value !== '') {
    params.push(`%${o.filter.value}%`);
    where.push(`${qi(o.filter.column)}::text ilike $${params.length}`);
  }
  const from = `${qi(t.schema)}.${qi(t.name)}${where.length ? ` where ${where.join(' and ')}` : ''}`;
  await client.query('begin transaction read only');
  try {
    // Identificadores: solo nombres del catálogo de la base, entre comillas (qi). Valores: parámetros.
    const countSql = `select count(*)::text as n from ${from}`;
    const pageSql = `select * from ${from}${order ? ` order by ${qi(order)} ${dir} nulls last` : ''} limit $${params.length + 1} offset $${params.length + 2}`;
    const total = await client.query<{ n: string }>(countSql, params);
    const rows = await client.query(pageSql, [...params, limit, offset]);
    return { columns: cols, rows: plainRows(rows.rows), total: Number(total.rows[0]!.n), offset, limit, pk };
  } finally {
    await client.query('rollback').catch(() => undefined);
  }
}

/** Consulta de solo lectura: corre en una transacción READ ONLY que siempre se revierte. */
export async function dbQuery(id: string, sql: unknown): Promise<DbQueryResultDto> {
  if (typeof sql !== 'string' || !sql.trim() || sql.length > 20_000) throw new Error('Consulta vacía o demasiado larga.');
  // Una sola sentencia (protocolo extendido): nadie puede cerrar la transacción de solo lectura con «; commit; …».
  if (/;\s*\S/.test(withoutLiterals(sql).replace(/;\s*$/, ''))) throw new Error('Una consulta a la vez (sin «;» en medio).');
  const client = await connect(id);
  const t = Date.now();
  await client.query('begin transaction read only');
  try {
    await client.query('set local statement_timeout = 15000');
    const res = (await client.query({ text: sql.replace(/;\s*$/, ''), queryMode: 'extended' } as pg.QueryConfig)) as pg.QueryResult | pg.QueryResult[];
    const last = Array.isArray(res) ? res[res.length - 1]! : res;
    const rows = (last.rows ?? []) as Record<string, unknown>[];
    return { columns: (last.fields ?? []).map((f) => f.name), rows: plainRows(rows.slice(0, MAX_ROWS)), rowCount: last.rowCount ?? rows.length, ms: Date.now() - t, command: last.command ?? '', truncated: rows.length > MAX_ROWS };
  } catch (e) {
    throw new Error(friendly(e));
  } finally {
    await client.query('rollback').catch(() => undefined);
  }
}

/** Quita cadenas, identificadores entre comillas y comentarios para analizar la estructura. */
function withoutLiterals(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, "''")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
}

async function guardWrite(id: string, what: string, detail: string): Promise<Stored> {
  const c = get(id);
  if (!c.allowWrite) throw new Error(`«${c.name}» está en solo lectura. Habilita los cambios en la conexión para poder editar.`);
  const ok = await deps.confirm({
    message: `¿${what} en «${c.name}»?`,
    detail: `${detail}\n\nConexión: ${c.kind === 'ssh' ? `${c.ssh?.host} (SSH) → ${c.database}` : c.fromProject ? 'DATABASE_URL del proyecto' : `${c.host}/${c.database}`}\nSe ejecuta en una transacción; queda registrado en la auditoría de Guardian.`,
    okLabel: what,
  });
  if (!ok) throw new Error('Cancelado: no se cambió nada.');
  return c;
}

/** SQL de cambio (INSERT/UPDATE/DELETE/DDL) con tu confirmación. */
export async function dbExec(id: string, sql: unknown): Promise<DbQueryResultDto> {
  if (typeof sql !== 'string' || !sql.trim() || sql.length > 20_000) throw new Error('SQL vacío o demasiado largo.');
  const c = await guardWrite(id, 'Ejecutar este cambio', sql.length > 600 ? `${sql.slice(0, 600)}…` : sql);
  const client = await connect(id);
  const t = Date.now();
  await client.query('begin');
  try {
    const res = (await client.query(sql)) as pg.QueryResult | pg.QueryResult[];
    await client.query('commit');
    const last = Array.isArray(res) ? res[res.length - 1]! : res;
    deps.audit({ action: 'sql', connection: c.name, kind: c.kind, sql: sql.slice(0, 2000), rowCount: last.rowCount ?? 0 });
    const rows = (last.rows ?? []) as Record<string, unknown>[];
    return { columns: (last.fields ?? []).map((f) => f.name), rows: plainRows(rows.slice(0, MAX_ROWS)), rowCount: last.rowCount ?? 0, ms: Date.now() - t, command: last.command ?? '', truncated: rows.length > MAX_ROWS };
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw new Error(friendly(e));
  }
}

/** Editar, crear o borrar una fila (SQL parametrizado, por llave primaria). */
export async function dbMutate(id: string, schema: unknown, table: unknown, op: unknown, key: Record<string, unknown> | undefined, values: Record<string, unknown> | undefined): Promise<{ rowCount: number }> {
  const t = await tableInfo(id, schema, table);
  const cols = new Map(t.columns.map((c) => [c.name, c]));
  const pk = t.columns.filter((c) => c.pk).map((c) => c.name);
  if (op !== 'insert' && !pk.length) throw new Error('La tabla no tiene llave primaria: usa SQL para cambiarla.');
  const vals = Object.entries(values ?? {}).filter(([k]) => cols.has(k));
  const params: unknown[] = [];
  const p = (v: unknown) => (params.push(v === '' ? null : v), `$${params.length}`);
  const keyWhere = () => pk.map((k) => {
    if (!key || !(k in key)) throw new Error('Falta la llave primaria de la fila.');
    return `${qi(k)} = ${p(key[k])}`;
  }).join(' and ');
  const name = `${qi(t.schema)}.${qi(t.name)}`;
  let sql: string;
  let what: string;
  if (op === 'update') {
    if (!vals.length) throw new Error('No hay cambios.');
    sql = `update ${name} set ${vals.map(([k, v]) => `${qi(k)} = ${p(v)}`).join(', ')} where ${keyWhere()}`;
    what = 'Guardar los cambios de la fila';
  } else if (op === 'insert') {
    if (!vals.length) throw new Error('Completa al menos un campo.');
    sql = `insert into ${name} (${vals.map(([k]) => qi(k)).join(', ')}) values (${vals.map(([, v]) => p(v)).join(', ')})`;
    what = 'Crear la fila';
  } else if (op === 'delete') {
    sql = `delete from ${name} where ${keyWhere()}`;
    what = 'Eliminar la fila';
  } else throw new Error('Operación inválida.');
  const keyText = pk.map((k) => `${k} = ${String(key?.[k] ?? '')}`).join(', ');
  const c = await guardWrite(id, what, `Tabla ${t.schema}.${t.name}${keyText ? ` · ${keyText}` : ''}${vals.length ? `\nCampos: ${vals.map(([k]) => k).join(', ')}` : ''}`);
  const client = await connect(id);
  await client.query('begin');
  try {
    const r = await client.query(sql, params);
    if (op !== 'insert' && (r.rowCount ?? 0) > 1) throw new Error('El cambio afectaría más de una fila: se canceló.');
    await client.query('commit');
    // La auditoría guarda qué se cambió, no los valores (pueden ser datos personales).
    deps.audit({ action: `fila-${op}`, connection: c.name, kind: c.kind, table: `${t.schema}.${t.name}`, key: keyText, columns: vals.map(([k]) => k), rowCount: r.rowCount ?? 0 });
    return { rowCount: r.rowCount ?? 0 };
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw new Error(friendly(e));
  }
}
