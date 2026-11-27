import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export type DbMode = 'local' | 'server';

export type DatabaseOptions =
  | {
      /** Postgres embebido (PGlite) guardado en el escritorio del usuario. */
      mode: 'local';
      /** Carpeta de datos. Sin valor = en memoria (pruebas). */
      dataDir?: string;
    }
  | {
      /** PostgreSQL real en tu servidor. */
      mode: 'server';
      host: string;
      port?: number;
      database: string;
      user: string;
      /** Se lee del Keychain o de un Docker secret; nunca de .env. */
      password: string;
      /** Exige TLS verificado salvo que se desactive explícitamente para localhost. */
      ssl?: boolean | { ca?: string };
      maxConnections?: number;
    };

export type GuardianDb = ReturnType<typeof drizzlePglite<typeof schema>> | ReturnType<typeof drizzlePg<typeof schema>>;

export interface Database {
  mode: DbMode;
  db: GuardianDb;
  /** Ejecuta SQL con varias sentencias (migraciones). */
  exec(sql: string): Promise<void>;
  /** Consulta parametrizada. */
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Aplica una migración (varias sentencias) y la registra con parámetro, todo en una transacción. */
  runMigration(sql: string, name: string): Promise<void>;
  /** Transacción con consultas parametrizadas. */
  transaction<T>(fn: (q: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<R[]>) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function openDatabase(opts: DatabaseOptions): Promise<Database> {
  if (opts.mode === 'local') {
    const client = opts.dataDir ? new PGlite(opts.dataDir) : new PGlite();
    await client.waitReady;
    return {
      mode: 'local',
      db: drizzlePglite({ client, schema }),
      exec: async (sql) => {
        await client.exec(sql);
      },
      query: async <T>(sql: string, params: unknown[] = []) => (await client.query<T>(sql, params)).rows,
      runMigration: async (sql, name) => {
        await client.transaction(async (tx) => {
          await tx.exec(sql);
          await tx.query('INSERT INTO guardian_migrations (name) VALUES ($1)', [name]);
        });
      },
      transaction: (fn) =>
        client.transaction((tx) => fn(async <R>(sql: string, params: unknown[] = []) => (await tx.query<R>(sql, params)).rows)),
      close: () => client.close(),
    };
  }

  if (opts.ssl === undefined && !['localhost', '127.0.0.1', '::1'].includes(opts.host)) {
    throw new Error('El modo servidor exige TLS (ssl) para hosts remotos.');
  }
  const pool = new pg.Pool({
    host: opts.host,
    port: opts.port ?? 5432,
    database: opts.database,
    user: opts.user,
    password: opts.password,
    ssl: opts.ssl === true ? { rejectUnauthorized: true } : opts.ssl || undefined,
    max: opts.maxConnections ?? 10,
    statement_timeout: 15_000,
    connectionTimeoutMillis: 10_000,
  });
  return {
    mode: 'server',
    db: drizzlePg({ client: pool, schema }),
    exec: async (sql) => {
      await pool.query(sql);
    },
    query: async <T>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[],
    runMigration: async (sql, name) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(sql);
        await c.query('INSERT INTO guardian_migrations (name) VALUES ($1)', [name]);
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    },
    transaction: async (fn) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn(async <R>(sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows as R[]);
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

export function migrationsDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
}

/** Aplica en orden las migraciones NNNN_*.sql que falten. */
export async function migrate(database: Database, dir = migrationsDir()): Promise<string[]> {
  await database.exec(
    `CREATE TABLE IF NOT EXISTS guardian_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  );
  const done = new Set((await database.query<{ name: string }>('SELECT name FROM guardian_migrations')).map((r) => r.name));
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
  const applied: string[] = [];
  for (const f of files) {
    if (done.has(f)) continue;
    await database.runMigration(readFileSync(join(dir, f), 'utf8'), f);
    applied.push(f);
  }
  return applied;
}

/**
 * Modo servidor: crea el rol de la app con permisos mínimos.
 * guardian_app puede leer y anexar a la auditoría, pero no modificarla ni borrarla
 * (no es dueño de las tablas, así que tampoco puede desactivar los triggers).
 */
export async function applyServerRoles(database: Database, appPassword: string): Promise<void> {
  if (appPassword.length < 16) throw new Error('La contraseña de guardian_app debe tener al menos 16 caracteres.');
  await database.exec(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'guardian_app') THEN CREATE ROLE guardian_app LOGIN; END IF;
  END $$;`);
  const [row] = await database.query<{ sql: string }>(`SELECT format('ALTER ROLE guardian_app WITH LOGIN PASSWORD %L', $1::text) AS sql`, [appPassword]);
  await database.exec(row!.sql);
  await database.exec(`
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM guardian_app;
    GRANT USAGE ON SCHEMA public TO guardian_app;
    GRANT SELECT, INSERT ON audit_events TO guardian_app;
    GRANT USAGE ON SEQUENCE audit_events_seq_seq TO guardian_app;
    GRANT SELECT, INSERT, UPDATE ON proposals TO guardian_app;
    GRANT SELECT ON guardian_migrations TO guardian_app;
  `);
}
