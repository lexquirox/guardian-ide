import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import mysql from 'mysql2/promise';
import ssh2 from 'ssh2';
import type { Client as SshClientType, ConnectConfig } from 'ssh2';

const SshClient = ssh2.Client;
type SshClient = SshClientType;
import type { DbConnectionDto, DbTraceDto, DbQueryResultDto, DbRowsDto, DbTableInfoDto } from '@guardian/contracts';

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

type Engine = 'postgres' | 'mysql';
interface Res {
  rows: Record<string, unknown>[];
  fields: string[];
  rowCount: number;
  command: string;
}
/** Conexión abierta a cualquier motor: la misma forma para PostgreSQL y MySQL/MariaDB. */
interface Conn {
  engine: Engine;
  q(sql: string, params?: unknown[], opts?: { multi?: boolean }): Promise<Res>;
  end(): Promise<void>;
}
interface Live {
  conn: Conn;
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

const engineOf = (c: { engine?: unknown }): Engine => (c.engine === 'mysql' || c.engine === 'mariadb' ? 'mysql' : 'postgres');

function validate(c: Partial<DbConnectionDto>): Omit<Stored, 'id' | 'project'> {
  const kind = c.kind === 'ssh' ? 'ssh' : 'local';
  const engine = engineOf(c);
  const name = String(c.name ?? '').trim().slice(0, 60);
  if (!name) throw new Error('Ponle un nombre a la conexión.');
  const fromProject = kind === 'local' && !!c.fromProject;
  const port = Number(c.port ?? (engine === 'mysql' ? 3306 : 5432));
  if (!fromProject) {
    if (!HOST.test(String(c.host ?? ''))) throw new Error('Servidor de la base de datos inválido.');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Puerto inválido.');
    // La base es opcional (como en DataGrip): sin ella se listan todas y eliges en el explorador.
    if (c.database && !NAME.test(String(c.database))) throw new Error('Nombre de base de datos inválido.');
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
    engine: engine === 'mysql' ? (c.engine === 'mariadb' ? 'mariadb' : 'mysql') : 'postgres',
    kind,
    fromProject,
    host: fromProject ? '' : String(c.host),
    port: fromProject ? 5432 : port,
    database: fromProject ? '' : String(c.database ?? ''),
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
  await closeAll(id);
  deps.audit({ action: prev ? 'conexion-editada' : 'conexion-creada', connection: v.name, kind: v.kind, allowWrite: v.allowWrite });
  return toDto(stored);
}

export async function dbRemove(id: string): Promise<DbConnectionDto[]> {
  const root = deps.projectRoot();
  const c = readAll().find((x) => x.id === id && x.project === root);
  if (!c) throw new Error('Conexión no encontrada.');
  await closeAll(id);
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

/** Secretos de una conexión que solo se está probando (no se guardan). */
const drafts = new Map<string, { password?: string; sshSecret?: string }>();

async function openTunnel(c: Stored, persist = true): Promise<{ ssh: SshClient; server: Server; port: number }> {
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
        if (persist) writeAll(readAll().map((x) => (x.id === c.id && x.project === c.project ? { ...x, hostKey: hash } : x)));
        return true;
      }
      return c.hostKey === hash;
    },
  } as ConnectConfig;
  if (!cfg.username) throw new Error('Falta el usuario SSH.');
  const secret = drafts.get(c.id)?.sshSecret || safeGet(secretName(c.id, 'ssh'));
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


const key = (id: string, db?: string) => `${id}|${db ?? ''}`;

function pgConn(client: pg.Client): Conn {
  return {
    engine: 'postgres',
    async q(sql, params, opts) {
      const cfg = (opts?.multi ? { text: sql, values: params } : { text: sql, values: params, queryMode: 'extended' }) as pg.QueryConfig;
      const res = (await client.query(cfg)) as pg.QueryResult | pg.QueryResult[];
      const last = Array.isArray(res) ? res[res.length - 1]! : res;
      return { rows: (last.rows ?? []) as Record<string, unknown>[], fields: (last.fields ?? []).map((f) => f.name), rowCount: last.rowCount ?? last.rows?.length ?? 0, command: last.command ?? '' };
    },
    end: () => client.end(),
  };
}

function myConn(conn: mysql.Connection): Conn {
  return {
    engine: 'mysql',
    async q(sql, params) {
      const [rows, fields] = await conn.query({ sql, values: params });
      const command = (/^\s*(\w+)/.exec(sql)?.[1] ?? '').toUpperCase();
      if (Array.isArray(rows)) {
        const list = rows as Record<string, unknown>[];
        return { rows: list, fields: ((fields ?? []) as mysql.FieldPacket[]).map((f) => f.name), rowCount: list.length, command };
      }
      const h = rows as mysql.ResultSetHeader;
      return { rows: [], fields: [], rowCount: h.affectedRows ?? 0, command };
    },
    end: () => conn.end(),
  };
}

/** Abre (o reutiliza) la conexión a una base concreta de esa conexión guardada. */
async function connectStored(c: Stored, db: string | undefined, persist = true): Promise<Conn> {
  const k = key(c.id, db);
  const cur = live.get(k);
  if (cur) {
    touch(k, cur);
    return cur.conn;
  }
  const engine = engineOf(c);
  const password = drafts.get(c.id)?.password || safeGet(secretName(c.id, 'password'));
  let tunnel: Awaited<ReturnType<typeof openTunnel>> | undefined;
  let conn: Conn;
  try {
    if (c.kind === 'local' && c.fromProject) {
      const url = await deps.projectDatabaseUrl();
      if (!url) throw new Error('El proyecto no tiene DATABASE_URL en .guardian/secrets.map (o no está en el Llavero).');
      const u = new URL(url);
      if (/^mysql|^mariadb/.test(u.protocol)) {
        const m = await mysql.createConnection({ uri: url.replace(/^mariadb:/, 'mysql:'), database: db || undefined, connectTimeout: 10_000, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true });
        conn = myConn(m);
      } else {
        if (db) u.pathname = `/${db}`;
        const client = new pg.Client({ connectionString: u.toString(), connectionTimeoutMillis: 10_000, application_name: 'guardian-ide', statement_timeout: 30_000 });
        await client.connect();
        client.on('error', () => void close(k));
        conn = pgConn(client);
      }
    } else {
      if (c.kind === 'ssh') tunnel = await openTunnel(c, persist);
      const host = tunnel ? '127.0.0.1' : c.host;
      const port = tunnel ? tunnel.port : c.port;
      if (engine === 'mysql') {
        const m = await mysql.createConnection({
          host,
          port,
          user: c.user,
          password,
          database: db || c.database || undefined,
          ssl: c.ssl ? { rejectUnauthorized: true } : undefined,
          connectTimeout: 10_000,
          dateStrings: true,
          supportBigNumbers: true,
          bigNumberStrings: true,
          multipleStatements: false,
        });
        m.on('error', () => void close(k));
        // Límite de tiempo por consulta (MariaDB en segundos; MySQL en ms). El que no exista se ignora.
        await m.query('set session max_statement_time = 30').catch(() => m.query('set session max_execution_time = 30000').catch(() => undefined));
        conn = myConn(m);
      } else {
        const client = new pg.Client({
          host,
          port,
          database: db || c.database || 'postgres',
          user: c.user,
          password,
          ssl: c.ssl ? { rejectUnauthorized: true, servername: c.host } : undefined,
          connectionTimeoutMillis: 10_000,
          application_name: 'guardian-ide',
          statement_timeout: 30_000,
        });
        await client.connect();
        client.on('error', () => void close(k));
        conn = pgConn(client);
      }
    }
  } catch (e) {
    tunnel?.server.close();
    tunnel?.ssh.end();
    throw new Error(friendly(e));
  }
  const l: Live = { conn, ssh: tunnel?.ssh, server: tunnel?.server };
  live.set(k, l);
  touch(k, l);
  return conn;
}

const connect = (id: string, db?: string) => connectStored(get(id), clean(db));
const clean = (db: unknown) => (typeof db === 'string' && db && NAME.test(db) ? db : undefined);

function touch(k: string, l: Live): void {
  clearTimeout(l.timer);
  l.timer = setTimeout(() => void close(k), IDLE_MS);
}

async function close(k: string): Promise<void> {
  const l = live.get(k);
  if (!l) return;
  live.delete(k);
  clearTimeout(l.timer);
  await l.conn.end().catch(() => undefined);
  l.server?.close();
  l.ssh?.end();
}

/** Cierra todas las conexiones abiertas de una conexión guardada (todas sus bases). */
async function closeAll(id: string): Promise<void> {
  await Promise.all([...live.keys()].filter((k) => k.startsWith(`${id}|`)).map(close));
}

export async function closeAllDb(): Promise<void> {
  await Promise.all([...live.keys()].map(close));
}

function friendly(e: unknown): string {
  const err = e as { code?: string; message?: string; errno?: number };
  if (err.code === '28P01' || err.code === 'ER_ACCESS_DENIED_ERROR') return 'Usuario o contraseña de la base de datos incorrectos.';
  if (err.code === '3D000' || err.code === 'ER_BAD_DB_ERROR') return 'La base de datos no existe.';
  if (err.code === 'ECONNREFUSED') return 'La base de datos no responde en ese servidor y puerto (¿está encendida? ¿el puerto es el correcto?).';
  if (err.code === 'ETIMEDOUT' || err.code === 'ENOTFOUND' || err.code === 'EHOSTUNREACH') return 'No se llega a ese servidor desde esta computadora (revisa la IP, la red o la VPN).';
  if (err.code === '42501' || err.code === 'ER_TABLEACCESS_DENIED_ERROR' || err.code === 'ER_DBACCESS_DENIED_ERROR') return 'Ese usuario no tiene permiso para esta operación.';
  if (err.code === '25006' || err.code === 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION') return 'Esta consulta intenta cambiar datos: usa «Ejecutar cambio» (requiere permiso).';
  if (err.code === '57014' || err.code === 'ER_STATEMENT_TIMEOUT' || err.code === 'ER_QUERY_TIMEOUT') return 'La consulta tardó demasiado y se canceló.';
  if (err.code === 'HANDSHAKE_SSL_ERROR' || /self.signed|certificate/i.test(err.message ?? '')) return 'El certificado TLS del servidor no es válido: desactiva TLS o usa un certificado confiable.';
  return err.message ?? String(e);
}

const SYSTEM_DBS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys']);

async function listDatabases(conn: Conn): Promise<string[]> {
  if (conn.engine === 'mysql') return (await conn.q('show databases')).rows.map((r) => String(Object.values(r)[0])).filter((d) => !SYSTEM_DBS.has(d.toLowerCase()));
  return (await conn.q('select datname as d from pg_database where not datistemplate and datallowconn order by 1')).rows.map((r) => String(r['d']));
}

async function info(conn: Conn): Promise<{ version: string; database: string }> {
  const r = await conn.q(conn.engine === 'mysql' ? 'select version() as v, database() as d' : 'select version() as v, current_database() as d');
  const v = String(r.rows[0]?.['v'] ?? '');
  return { version: conn.engine === 'mysql' ? `${/mariadb/i.test(v) ? 'MariaDB' : 'MySQL'} ${v.split('-')[0]}` : v.split(',')[0]!, database: String(r.rows[0]?.['d'] ?? '') };
}

export async function dbTest(id: string, db?: unknown): Promise<{ ok: true; version: string; database: string; ms: number; databases: string[] }> {
  const t = Date.now();
  const conn = await connect(id, clean(db));
  const i = await info(conn);
  return { ok: true, ...i, ms: Date.now() - t, databases: await listDatabases(conn).catch(() => []) };
}

/** «Probar conexión» antes de guardar (como DataGrip): no guarda nada ni la huella SSH. */
export async function dbTestDraft(input: Partial<DbConnectionDto>, secrets: { password?: string; sshSecret?: string } = {}): Promise<{ ok: true; version: string; database: string; ms: number; databases: string[] }> {
  const v = validate({ ...input, name: input.name || 'Prueba' });
  const prev = input.id ? readAll().find((c) => c.id === input.id && c.project === deps.projectRoot()) : undefined;
  const id = prev?.id ?? `draft-${randomUUID().slice(0, 8)}`;
  const tmp: Stored = { ...v, id, project: deps.projectRoot(), hostKey: prev && prev.ssh?.host === v.ssh?.host ? prev.hostKey : undefined };
  drafts.set(id, { password: secrets.password || undefined, sshSecret: secrets.sshSecret || undefined });
  const k = key(id, undefined);
  // Una prueba no reutiliza una conexión abierta con datos viejos.
  if (prev) await closeAll(prev.id);
  const t = Date.now();
  try {
    const conn = await connectStored(tmp, undefined, false);
    const i = await info(conn);
    return { ok: true, ...i, ms: Date.now() - t, databases: await listDatabases(conn).catch(() => []) };
  } finally {
    drafts.delete(id);
    await close(k);
  }
}

export async function dbDatabases(id: string): Promise<string[]> {
  return listDatabases(await connect(id));
}

function pretty(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const u = ['kB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}

export async function dbTables(id: string, db?: unknown): Promise<DbTableInfoDto[]> {
  const conn = await connect(id, clean(db));
  if (conn.engine === 'mysql') {
    const cur = String((await conn.q('select database() as d')).rows[0]?.['d'] ?? '');
    if (!cur) throw new Error('Elige una base de datos en el explorador.');
    const tables = await conn.q("select table_name as name, coalesce(table_rows, 0) as n, coalesce(data_length, 0) + coalesce(index_length, 0) as bytes from information_schema.tables where table_schema = ? and table_type in ('BASE TABLE', 'SYSTEM VERSIONED') order by table_name", [cur]);
    const cols = await conn.q("select table_name as tbl, column_name as name, column_type as type, is_nullable = 'YES' as nullable, column_default as def, column_key = 'PRI' as pk from information_schema.columns where table_schema = ? order by table_name, ordinal_position", [cur]);
    const fks = await conn.q(
      'select k.table_name as tbl, k.column_name as col, k.referenced_table_name as ft, k.referenced_column_name as fc, r.delete_rule as del, r.update_rule as upd from information_schema.key_column_usage k left join information_schema.referential_constraints r on r.constraint_schema = k.constraint_schema and r.constraint_name = k.constraint_name where k.table_schema = ? and k.referenced_table_name is not null',
      [cur],
    );
    const uniq = await conn.q("select table_name as tbl, column_name as col from information_schema.statistics where table_schema = ? and non_unique = 0 and index_name <> 'PRIMARY' and seq_in_index = 1", [cur]);
    return tables.rows.map((t) => ({
      schema: cur,
      name: String(t['name']),
      rows: Number(t['n']),
      size: pretty(Number(t['bytes'])),
      columns: cols.rows
        .filter((c) => c['tbl'] === t['name'])
        .map((c) => {
          const fk = fks.rows.find((f) => f['tbl'] === t['name'] && f['col'] === c['name']);
          const unique = uniq.rows.some((u) => u['tbl'] === t['name'] && u['col'] === c['name']);
          return { name: String(c['name']), type: String(c['type']), nullable: !!Number(c['nullable']), default: c['def'] == null ? undefined : String(c['def']), pk: !!Number(c['pk']), unique, fk: fk ? { table: String(fk['ft']), column: String(fk['fc']), onDelete: fk['del'] ? String(fk['del']) : undefined, onUpdate: fk['upd'] ? String(fk['upd']) : undefined } : undefined };
        }),
    }));
  }
  const tables = await conn.q(`
    select n.nspname as schema, c.relname as name, greatest(c.reltuples, coalesce(s.n_live_tup, 0), 0)::bigint::text as rows,
           pg_size_pretty(pg_total_relation_size(c.oid)) as size
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    left join pg_stat_user_tables s on s.relid = c.oid
    where c.relkind in ('r','p') and n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'
    order by n.nspname, c.relname`);
  const cols = await conn.q(`
    select table_schema as schema, table_name as table, column_name as name,
           case when data_type = 'USER-DEFINED' then udt_name when data_type = 'character varying' then 'varchar(' || character_maximum_length || ')' else data_type end as type,
           is_nullable = 'YES' as nullable, column_default as def
    from information_schema.columns where table_schema not in ('pg_catalog','information_schema') order by ordinal_position`);
  const keys = await conn.q(`
    select n.nspname as schema, c.relname as table, a.attname as column, con.contype as kind,
           fc.relname as ftable, fa.attname as fcolumn, con.confdeltype as del, con.confupdtype as upd, array_length(con.conkey, 1) as nkeys
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
    join lateral unnest(con.conkey) with ordinality k(attnum, ord) on true
    join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
    left join pg_class fc on fc.oid = con.confrelid
    left join pg_attribute fa on fa.attrelid = con.confrelid and fa.attnum = con.confkey[k.ord]
    where con.contype in ('p','f','u') and n.nspname not in ('pg_catalog','information_schema')`);
  const rule = (r: unknown) => ({ a: 'NO ACTION', r: 'RESTRICT', c: 'CASCADE', n: 'SET NULL', d: 'SET DEFAULT' })[String(r)] ?? undefined;
  return tables.rows.map((t) => ({
    schema: String(t['schema']),
    name: String(t['name']),
    rows: Number(t['rows']),
    size: String(t['size']),
    columns: cols.rows
      .filter((c) => c['schema'] === t['schema'] && c['table'] === t['name'])
      .map((c) => {
        const ks = keys.rows.filter((k) => k['schema'] === t['schema'] && k['table'] === t['name'] && k['column'] === c['name']);
        const fk = ks.find((k) => k['kind'] === 'f');
        const unique = ks.some((k) => k['kind'] === 'u' && Number(k['nkeys']) === 1);
        return { name: String(c['name']), type: String(c['type']), nullable: !!c['nullable'], default: c['def'] == null ? undefined : String(c['def']), pk: ks.some((k) => k['kind'] === 'p'), unique, fk: fk?.['ftable'] ? { table: String(fk['ftable']), column: String(fk['fcolumn'] ?? ''), onDelete: rule(fk['del']), onUpdate: rule(fk['upd']) } : undefined };
      }),
  }));
}

/** Identificador entre comillas del motor (solo nombres del catálogo de la base). */
const qiFor = (engine: Engine) => (s: string) => (engine === 'mysql' ? `\`${s.replace(/`/g, '``')}\`` : `"${s.replace(/"/g, '""')}"`);
const phFor = (engine: Engine) => (n: number) => (engine === 'mysql' ? '?' : `$${n}`);

async function tableInfo(id: string, db: string | undefined, schema: unknown, table: unknown): Promise<DbTableInfoDto> {
  if (typeof schema !== 'string' || typeof table !== 'string') throw new Error('Tabla inválida.');
  const t = (await dbTables(id, db)).find((x) => x.schema === schema && x.name === table);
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

/** Un fragmento escrito a mano (WHERE / ORDER BY, como en DataGrip): sin «;» ni comentarios. */
function fragment(raw: unknown, what: string): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const s = raw.trim();
  if (s.length > 2000) throw new Error(`${what} demasiado largo.`);
  const bare = withoutLiterals(s);
  if (/;|--|\/\*/.test(bare)) throw new Error(`${what}: sin «;» ni comentarios.`);
  return s;
}

async function begin(conn: Conn): Promise<void> {
  await conn.q(conn.engine === 'mysql' ? 'start transaction read only' : 'begin transaction read only', undefined, { multi: true });
}

export async function dbRows(id: string, db: unknown, schema: unknown, table: unknown, o: { offset?: unknown; limit?: unknown; orderBy?: unknown; dir?: unknown; filter?: { column?: unknown; value?: unknown }; where?: unknown; order?: unknown } = {}): Promise<DbRowsDto> {
  const d = clean(db);
  const t = await tableInfo(id, d, schema, table);
  const conn = await connect(id, d);
  const qi = qiFor(conn.engine);
  const ph = phFor(conn.engine);
  const limit = Math.min(500, Math.max(1, Number(o.limit) || 100));
  const offset = Math.max(0, Number(o.offset) || 0);
  const cols = t.columns.map((c) => c.name);
  const pk = t.columns.filter((c) => c.pk).map((c) => c.name);
  const where: string[] = [];
  const params: unknown[] = [];
  if (o.filter && typeof o.filter.column === 'string' && cols.includes(o.filter.column) && typeof o.filter.value === 'string' && o.filter.value !== '') {
    params.push(`%${o.filter.value}%`);
    where.push(conn.engine === 'mysql' ? `cast(${qi(o.filter.column)} as char) like ${ph(params.length)}` : `${qi(o.filter.column)}::text ilike ${ph(params.length)}`);
  }
  const w = fragment(o.where, 'WHERE');
  if (w) where.push(`(${w})`);
  const rawOrder = fragment(o.order, 'ORDER BY');
  const col = typeof o.orderBy === 'string' && cols.includes(o.orderBy) ? o.orderBy : undefined;
  const dir = o.dir === 'desc' ? 'desc' : 'asc';
  const orderSql = rawOrder ? ` order by ${rawOrder}` : col ? (conn.engine === 'mysql' ? ` order by ${qi(col)} is null, ${qi(col)} ${dir}` : ` order by ${qi(col)} ${dir} nulls last`) : '';
  const from = `${conn.engine === 'mysql' ? qi(t.name) : `${qi(t.schema)}.${qi(t.name)}`}${where.length ? ` where ${where.join(' and ')}` : ''}`;
  await begin(conn);
  try {
    const total = await conn.q(`select count(*) as n from ${from}`, params);
    const rows = await conn.q(`select * from ${from}${orderSql} limit ${ph(params.length + 1)} offset ${ph(params.length + 2)}`, [...params, limit, offset]);
    return { columns: cols, rows: plainRows(rows.rows), total: Number(total.rows[0]?.['n'] ?? 0), offset, limit, pk };
  } catch (e) {
    throw new Error(friendly(e));
  } finally {
    await conn.q('rollback', undefined, { multi: true }).catch(() => undefined);
  }
}

/** Consulta de solo lectura: corre en una transacción READ ONLY que siempre se revierte. */
export async function dbQuery(id: string, db: unknown, sql: unknown): Promise<DbQueryResultDto> {
  if (typeof sql !== 'string' || !sql.trim() || sql.length > 20_000) throw new Error('Consulta vacía o demasiado larga.');
  // Una sola sentencia: nadie puede cerrar la transacción de solo lectura con «; commit; …».
  if (/;\s*\S/.test(withoutLiterals(sql).replace(/;\s*$/, ''))) throw new Error('Una consulta a la vez (sin «;» en medio). Selecciona la que quieres ejecutar.');
  const conn = await connect(id, clean(db));
  const t = Date.now();
  await begin(conn);
  try {
    if (conn.engine === 'postgres') await conn.q('set local statement_timeout = 15000', undefined, { multi: true });
    const res = await conn.q(sql.replace(/;\s*$/, ''));
    return { columns: res.fields, rows: plainRows(res.rows.slice(0, MAX_ROWS)), rowCount: res.rowCount, ms: Date.now() - t, command: res.command, truncated: res.rows.length > MAX_ROWS };
  } catch (e) {
    throw new Error(friendly(e));
  } finally {
    await conn.q('rollback', undefined, { multi: true }).catch(() => undefined);
  }
}

/** Quita cadenas, identificadores entre comillas y comentarios para analizar la estructura. */
function withoutLiterals(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/#[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, "''")
    .replace(/'(?:[^'\\]|\\.|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/`(?:[^`]|``)*`/g, '``');
}

async function guardWrite(id: string, db: string | undefined, what: string, detail: string): Promise<Stored> {
  const c = get(id);
  if (!c.allowWrite) throw new Error(`«${c.name}» está en solo lectura. Habilita los cambios en la conexión para poder editar.`);
  const where = c.kind === 'ssh' ? `${c.ssh?.host} (SSH) → ${db || c.database}` : c.fromProject ? 'DATABASE_URL del proyecto' : `${c.host}/${db || c.database}`;
  const ok = await deps.confirm({
    message: `¿${what} en «${c.name}»?`,
    detail: `${detail}\n\nConexión: ${where}\nSe ejecuta en una transacción; queda registrado en la auditoría de Guardian.`,
    okLabel: what,
  });
  if (!ok) throw new Error('Cancelado: no se cambió nada.');
  return c;
}

/** SQL de cambio (INSERT/UPDATE/DELETE/DDL) con tu confirmación. */
export async function dbExec(id: string, db: unknown, sql: unknown, preview?: unknown): Promise<DbQueryResultDto> {
  if (typeof sql !== 'string' || !sql.trim() || sql.length > 20_000) throw new Error('SQL vacío o demasiado largo.');
  const d = clean(db);
  const pv = typeof preview === 'number' && Number.isFinite(preview) ? `\n\nSimulación (revertida): afectaría ${preview} fila(s).` : '';
  const c = await guardWrite(id, d, 'Ejecutar este cambio', `${sql.length > 600 ? `${sql.slice(0, 600)}…` : sql}${pv}`);
  const conn = await connect(id, d);
  const t = Date.now();
  await conn.q(conn.engine === 'mysql' ? 'start transaction' : 'begin', undefined, { multi: true });
  try {
    const res = await conn.q(sql, undefined, { multi: true });
    await conn.q('commit', undefined, { multi: true });
    deps.audit({ action: 'sql', connection: c.name, database: d ?? c.database, kind: c.kind, sql: sql.slice(0, 2000), rowCount: res.rowCount });
    return { columns: res.fields, rows: plainRows(res.rows.slice(0, MAX_ROWS)), rowCount: res.rowCount, ms: Date.now() - t, command: res.command, truncated: res.rows.length > MAX_ROWS };
  } catch (e) {
    await conn.q('rollback', undefined, { multi: true }).catch(() => undefined);
    throw new Error(friendly(e));
  }
}

/** Editar, crear o borrar una fila (SQL parametrizado, por llave primaria). */
export async function dbMutate(id: string, db: unknown, schema: unknown, table: unknown, op: unknown, keyVals: Record<string, unknown> | undefined, values: Record<string, unknown> | undefined): Promise<{ rowCount: number }> {
  const d = clean(db);
  const t = await tableInfo(id, d, schema, table);
  const conn = await connect(id, d);
  const qi = qiFor(conn.engine);
  const ph = phFor(conn.engine);
  const cols = new Map(t.columns.map((c) => [c.name, c]));
  const pk = t.columns.filter((c) => c.pk).map((c) => c.name);
  if (op !== 'insert' && !pk.length) throw new Error('La tabla no tiene llave primaria: usa SQL para cambiarla.');
  const vals = Object.entries(values ?? {}).filter(([k]) => cols.has(k));
  const params: unknown[] = [];
  const p = (v: unknown) => (params.push(v === '' ? null : v), ph(params.length));
  const keyWhere = () =>
    pk
      .map((k) => {
        if (!keyVals || !(k in keyVals)) throw new Error('Falta la llave primaria de la fila.');
        return `${qi(k)} = ${p(keyVals[k])}`;
      })
      .join(' and ');
  const name = conn.engine === 'mysql' ? qi(t.name) : `${qi(t.schema)}.${qi(t.name)}`;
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
  const keyText = pk.map((k) => `${k} = ${String(keyVals?.[k] ?? '')}`).join(', ');
  const c = await guardWrite(id, d, what, `Tabla ${t.schema}.${t.name}${keyText ? ` · ${keyText}` : ''}${vals.length ? `\nCampos: ${vals.map(([k]) => k).join(', ')}` : ''}`);
  await conn.q(conn.engine === 'mysql' ? 'start transaction' : 'begin', undefined, { multi: true });
  try {
    const r = await conn.q(sql, params);
    if (op !== 'insert' && r.rowCount > 1) throw new Error('El cambio afectaría más de una fila: se canceló.');
    await conn.q('commit', undefined, { multi: true });
    // La auditoría guarda qué se cambió, no los valores (pueden ser datos personales).
    deps.audit({ action: `fila-${op}`, connection: c.name, kind: c.kind, table: `${t.schema}.${t.name}`, key: keyText, columns: vals.map(([k]) => k), rowCount: r.rowCount });
    return { rowCount: r.rowCount };
  } catch (e) {
    await conn.q('rollback', undefined, { multi: true }).catch(() => undefined);
    throw new Error(friendly(e));
  }
}

/** Recorre un registro: lo lee por su llave primaria, sigue sus FK (padres) y quién lo referencia (hijos). Solo lectura. */
export async function dbTrace(id: string, db: unknown, schema: unknown, table: unknown, key: Record<string, unknown> | undefined): Promise<DbTraceDto> {
  const d = clean(db);
  const all = await dbTables(id, d);
  const t = all.find((x) => x.schema === schema && x.name === table);
  if (!t) throw new Error('La tabla no existe.');
  const pk = t.columns.filter((c) => c.pk).map((c) => c.name);
  if (!pk.length) throw new Error('La tabla no tiene llave primaria: no se puede recorrer.');
  if (!key || pk.some((k) => !(k in key))) throw new Error(`Indica ${pk.join(' y ')}.`);
  const conn = await connect(id, d);
  const qi = qiFor(conn.engine);
  const ph = phFor(conn.engine);
  const name = (x: DbTableInfoDto) => (conn.engine === 'mysql' ? qi(x.name) : `${qi(x.schema)}.${qi(x.name)}`);
  const t0 = Date.now();
  await begin(conn);
  try {
    const params = pk.map((k) => key[k]);
    const r = await conn.q(`select * from ${name(t)} where ${pk.map((k, i) => `${qi(k)} = ${ph(i + 1)}`).join(' and ')} limit 1`, params);
    const row = r.rows[0] ? plainRows(r.rows)[0]! : null;
    const parents: DbTraceDto['parents'] = [];
    if (row) {
      for (const c of t.columns.filter((x) => x.fk)) {
        const target = all.find((x) => x.name === c.fk!.table) ;
        const v = row[c.name];
        if (!target || v === null || v === undefined) {
          parents.push({ via: c.name, table: c.fk!.table, schema: target?.schema ?? t.schema, column: c.fk!.column, row: null });
          continue;
        }
        const p = await conn.q(`select * from ${name(target)} where ${qi(c.fk!.column)} = ${ph(1)} limit 1`, [v]);
        parents.push({ via: c.name, table: target.name, schema: target.schema, column: c.fk!.column, row: p.rows[0] ? plainRows(p.rows)[0]! : null });
      }
    }
    const children: DbTraceDto['children'] = [];
    for (const other of all) {
      for (const c of other.columns.filter((x) => x.fk && x.fk.table === t.name)) {
        const v = row ? row[c.fk!.column] : key[c.fk!.column];
        if (v === null || v === undefined) continue;
        const cnt = await conn.q(`select count(*) as n from ${name(other)} where ${qi(c.name)} = ${ph(1)}`, [v]);
        const total = Number(cnt.rows[0]?.['n'] ?? 0);
        if (!total) continue;
        const rows = await conn.q(`select * from ${name(other)} where ${qi(c.name)} = ${ph(1)} limit 20`, [v]);
        children.push({ via: c.name, table: other.name, schema: other.schema, column: c.fk!.column, rows: plainRows(rows.rows), total, pk: other.columns.filter((x) => x.pk).map((x) => x.name) });
      }
    }
    return { table: t.name, schema: t.schema, key, row, parents, children, ms: Date.now() - t0 };
  } catch (e) {
    throw new Error(friendly(e));
  } finally {
    await conn.q('rollback', undefined, { multi: true }).catch(() => undefined);
  }
}

/**
 * Simulación de un cambio (INSERT/UPDATE/DELETE): se ejecuta dentro de una transacción que
 * SIEMPRE se revierte, y devuelve cuántas filas afectaría. No aplica a DDL (en MySQL se confirma solo).
 */
export async function dbDryRun(id: string, db: unknown, sql: unknown): Promise<{ rowCount: number; ms: number }> {
  if (typeof sql !== 'string' || !sql.trim() || sql.length > 20_000) throw new Error('SQL vacío o demasiado largo.');
  const bare = withoutLiterals(sql).trim().toLowerCase();
  if (!/^(insert|update|delete|with)\b/.test(bare)) throw new Error('Solo se simulan INSERT, UPDATE y DELETE.');
  if (/;\s*\S/.test(bare.replace(/;\s*$/, ''))) throw new Error('Simula una sentencia a la vez.');
  const conn = await connect(id, clean(db));
  const t = Date.now();
  await conn.q(conn.engine === 'mysql' ? 'start transaction' : 'begin', undefined, { multi: true });
  try {
    if (conn.engine === 'postgres') await conn.q('set local statement_timeout = 15000', undefined, { multi: true });
    const r = await conn.q(sql.replace(/;\s*$/, ''));
    return { rowCount: r.rowCount, ms: Date.now() - t };
  } catch (e) {
    throw new Error(friendly(e));
  } finally {
    await conn.q('rollback', undefined, { multi: true }).catch(() => undefined);
  }
}
