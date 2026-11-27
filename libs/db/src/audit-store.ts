import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson, GENESIS_HASH, type AuditEntry, type AuditEventType } from '@guardian/core';
import type { Database } from './database.js';

interface Row {
  id: string;
  ts: string;
  type: string;
  task_id: string;
  data: unknown;
  prev_hash: string;
  hash: string;
}

function hashEntry(e: Omit<AuditEntry, 'hash'>): string {
  // Mismo algoritmo que la bitácora en archivo de @guardian/core.
  return createHash('sha256').update(e.prevHash).update(canonicalJson(e)).digest('hex');
}

const toEntry = (r: Row): AuditEntry => ({
  id: r.id,
  ts: r.ts,
  type: r.type as AuditEventType,
  taskId: r.task_id,
  data: r.data,
  prevHash: r.prev_hash,
  hash: r.hash,
});

/**
 * Auditoría en Postgres/PGlite. Tres capas de protección:
 * 1. Cadena de hashes (como la versión en archivo).
 * 2. Triggers que rechazan UPDATE/DELETE/TRUNCATE y exigen continuidad de la cadena.
 * 3. En servidor, el rol de la app solo tiene SELECT/INSERT (server-roles.sql).
 */
export class PgAuditStore {
  constructor(private readonly database: Database) {}

  async append(type: AuditEventType, taskId: string, data: unknown): Promise<AuditEntry> {
    return this.database.transaction(async (q) => {
      await q('SELECT pg_advisory_xact_lock(7777)');
      const last = await q<{ hash: string }>('SELECT hash FROM audit_events ORDER BY seq DESC LIMIT 1');
      const base = {
        id: randomUUID(),
        ts: new Date().toISOString(),
        type,
        taskId,
        data: JSON.parse(JSON.stringify(data ?? null)) as unknown,
        prevHash: last[0]?.hash ?? GENESIS_HASH,
      };
      const entry: AuditEntry = { ...base, hash: hashEntry(base) };
      await q(
        'INSERT INTO audit_events (id, ts, type, task_id, data, prev_hash, hash) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)',
        [entry.id, entry.ts, entry.type, entry.taskId, JSON.stringify(entry.data), entry.prevHash, entry.hash],
      );
      return entry;
    });
  }

  async readAll(): Promise<AuditEntry[]> {
    const rows = await this.database.query<Row>('SELECT id, ts, type, task_id, data, prev_hash, hash FROM audit_events ORDER BY seq');
    return rows.map(toEntry);
  }

  async byTask(taskId: string): Promise<AuditEntry[]> {
    const rows = await this.database.query<Row>(
      'SELECT id, ts, type, task_id, data, prev_hash, hash FROM audit_events WHERE task_id = $1 ORDER BY seq',
      [taskId],
    );
    return rows.map(toEntry);
  }

  async verify(): Promise<{ ok: boolean; entries: number; brokenAt?: number; reason?: string; headHash: string }> {
    const entries = await this.readAll();
    let prev = GENESIS_HASH;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i] as AuditEntry;
      const { hash, ...base } = e;
      if (e.prevHash !== prev) return { ok: false, entries: entries.length, brokenAt: i + 1, reason: 'prevHash no coincide', headHash: prev };
      if (hashEntry(base) !== hash) return { ok: false, entries: entries.length, brokenAt: i + 1, reason: 'contenido alterado', headHash: prev };
      prev = hash;
    }
    return { ok: true, entries: entries.length, headHash: prev };
  }
}
