import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const GENESIS_HASH = '0'.repeat(64);

export type AuditEventType =
  | 'task.received'
  | 'context.filtered'
  | 'model.attempt'
  | 'model.usage'
  | 'proposal.pending'
  | 'proposal.rejected_by_guardian'
  | 'proposal.approved'
  | 'proposal.rejected_by_human'
  | 'proposal.applied'
  | 'proposal.apply_blocked'
  | 'proposal.rolled_back'
  | 'deploy.completed'
  | 'project.assessed'
  | 'guardian.version'
  | 'deploy.rolled_back'
  | 'commit.checked'
  | 'policy.updated'
  | 'config.cost'
  | 'benchmark.run'
  | 'benchmark.baseline'
  | 'benchmark.configured'
  | 'benchmark.sweep'
  | 'benchmark.auth'
  | 'file.saved'
  | 'file.renamed'
  | 'file.trashed'
  | 'chat.message'
  | 'project.run'
  | 'run.permission'
  | 'terminal.command'
  | 'terminal.ai-session'
  | 'terminal.ai-input'
  | 'progress.updated'
  | 'automation.created'
  | 'automation.step'
  | 'automation.updated'
  | 'production.checked'
  | 'audit.repaired'
  | 'design.updated'
  | 'design.reference.added'
  | 'design.reference.removed'
  | 'project.run-setup'
  | 'db.admin'
  | 'deploy.run'
  | 'security.audit'
  | 'project.skill-installed'
  | 'project.skill-removed'
  | 'project.agent-saved'
  | 'project.agent-removed'
  | 'project.agent-assigned'
  | 'git.action'
  | 'api.linked'
  | 'api.unlinked'
  | 'pentest.run'
  | 'pentest.plan'
  | 'pentest.step'
  | 'pentest.host-allowed';

export interface AuditEntry {
  id: string;
  ts: string;
  type: AuditEventType;
  /** Agrupa todos los eventos de una misma tarea. */
  taskId: string;
  data: unknown;
  prevHash: string;
  hash: string;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

function hashEntry(e: Omit<AuditEntry, 'hash'>): string {
  return createHash('sha256').update(e.prevHash).update(canonicalJson(e)).digest('hex');
}

/**
 * Bitácora solo-anexar con cadena de hashes: si alguien edita o borra una
 * línea, `verify()` lo detecta. No impide que alguien con acceso a tu máquina
 * reescriba toda la cadena; para eso, respalda el último hash fuera (p. ej. en
 * el mensaje de cada commit).
 */
export class AuditLog {
  constructor(readonly file: string) {}

  /**
   * Hash del último evento, leído SIEMPRE del archivo (nunca de memoria): varios
   * procesos (escritorio, Guardian, programador de cadenas) escriben en la misma
   * auditoría y una tarea puede tardar minutos entre dos eventos.
   */
  private lastHash(): string {
    if (!existsSync(this.file)) return GENESIS_HASH;
    const fd = openSync(this.file, 'r');
    try {
      const size = fstatSync(fd).size;
      if (!size) return GENESIS_HASH;
      let chunk = 65_536;
      for (;;) {
        const start = Math.max(0, size - chunk);
        const buf = Buffer.alloc(size - start);
        readSync(fd, buf, 0, buf.length, start);
        const lines = buf.toString('utf8').trim().split('\n').filter(Boolean);
        // La primera línea puede estar cortada si no leímos desde el inicio.
        if (lines.length > (start > 0 ? 1 : 0)) return (JSON.parse(lines.at(-1)!) as AuditEntry).hash;
        if (start === 0) return GENESIS_HASH;
        chunk *= 4;
      }
    } finally {
      closeSync(fd);
    }
  }

  /** Bloqueo entre procesos para que dos escrituras no rompan la cadena. */
  private withLock<T>(fn: () => T): T {
    const lock = `${this.file}.lock`;
    mkdirSync(dirname(this.file), { recursive: true });
    const until = Date.now() + 5000;
    let fd: number | undefined;
    while (fd === undefined) {
      try {
        fd = openSync(lock, 'wx');
      } catch {
        try {
          if (Date.now() - statSync(lock).mtimeMs > 10_000) unlinkSync(lock); // bloqueo huérfano
        } catch {
          /* otro proceso lo liberó */
        }
        if (Date.now() > until) throw new Error('La auditoría está ocupada; inténtalo de nuevo.');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    try {
      return fn();
    } finally {
      closeSync(fd);
      try {
        unlinkSync(lock);
      } catch {
        /* ya liberado */
      }
    }
  }

  append(type: AuditEventType, taskId: string, data: unknown): AuditEntry {
    return this.withLock(() => {
      const base = { id: randomUUID(), ts: new Date().toISOString(), type, taskId, data, prevHash: this.lastHash() };
      const entry: AuditEntry = { ...base, hash: hashEntry(base) };
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      return entry;
    });
  }

  /**
   * Repara una cadena rota por escrituras concurrentes (versiones anteriores de
   * Guardian guardaban el último hash en memoria). Solo re-enlaza: si el CONTENIDO
   * de algún evento no coincide con su propio hash (edición o borrado), se niega.
   * Guarda una copia del archivo original y deja un evento "audit.repaired".
   */
  repair(): { repaired: boolean; relinked: number[]; backup?: string; oldHead?: string } {
    return this.withLock(() => {
      const entries = this.readAll();
      const relinked: number[] = [];
      let prev = GENESIS_HASH;
      for (let i = 0; i < entries.length; i++) {
        const { hash, ...base } = entries[i]!;
        if (hashEntry(base) !== hash) throw new Error(`El evento ${i + 1} tiene el contenido alterado: no se puede reparar automáticamente.`);
        if (base.prevHash !== prev) relinked.push(i + 1);
        prev = hash;
      }
      if (!relinked.length) return { repaired: false, relinked };
      const oldHead = entries.at(-1)?.hash;
      const backup = `${this.file}.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`;
      copyFileSync(this.file, backup);
      let link = GENESIS_HASH;
      const fixed = entries.map((e) => {
        const { hash: _h, ...rest } = e;
        const base = { ...rest, prevHash: link };
        const entry: AuditEntry = { ...base, hash: hashEntry(base) };
        link = entry.hash;
        return entry;
      });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, fixed.map((e) => JSON.stringify(e)).join('\n') + '\n', { mode: 0o600 });
      renameSync(tmp, this.file);
      const base = { id: randomUUID(), ts: new Date().toISOString(), type: 'audit.repaired' as const, taskId: 'auditoria', data: { relinked, oldHead, backup: backup.split(/[\\/]/).pop() }, prevHash: link };
      appendFileSync(this.file, `${JSON.stringify({ ...base, hash: hashEntry(base) })}\n`, { mode: 0o600 });
      return { repaired: true, relinked, backup, oldHead };
    });
  }

  readAll(): AuditEntry[] {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as AuditEntry);
  }

  /** Último evento de un tipo para una tarea. */
  findLast(taskId: string, type: AuditEventType): AuditEntry | undefined {
    return this.readAll()
      .filter((e) => e.taskId === taskId && e.type === type)
      .at(-1);
  }

  verify(): { ok: boolean; entries: number; brokenAt?: number; reason?: string; headHash: string } {
    let prev = GENESIS_HASH;
    const entries = this.readAll();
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

export function sha256Of(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}
