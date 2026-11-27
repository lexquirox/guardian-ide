import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { AuditLog } from './audit.js';
import { normalizePath } from './paths.js';

/**
 * Versiones de la configuración de Guardian de cada proyecto (.guardian/):
 * política, reglas de negocio, diseño, plantillas y config. Cada versión es una
 * copia fiel en .guardian/versions/vX.Y.Z/ con su huella (hash), fecha y nota.
 * Los registros (audit, pending, backups, reports) no forman parte de la versión.
 */

const EXCLUDED = new Set(['audit', 'pending', 'backups', 'versions', 'reports', 'chat', 'runs', 'progress', 'automation']);

export interface GuardianVersion {
  version: string;
  createdAt: string;
  note: string;
  hash: string;
  files: string[];
}

export interface VersionIndex {
  current?: string;
  versions: GuardianVersion[];
}

function guardianDir(root: string): string {
  return join(root, '.guardian');
}

function indexFile(root: string): string {
  return join(guardianDir(root), 'versions', 'index.json');
}

function walk(dir: string, base: string, out: string[]): void {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const rel = normalizePath(relative(base, full));
    if (dir === base && EXCLUDED.has(name)) continue;
    if (statSync(full).isDirectory()) walk(full, base, out);
    else out.push(rel);
  }
}

/** Archivos que forman la configuración versionada de Guardian. */
export function guardianFiles(root: string): string[] {
  const dir = guardianDir(root);
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  walk(dir, dir, out);
  return out;
}

/** Huella de la configuración actual (cambia si cambia cualquier regla, política o diseño). */
export function guardianHash(root: string): string {
  const h = createHash('sha256');
  for (const f of guardianFiles(root)) {
    h.update(f).update('\0').update(readFileSync(join(guardianDir(root), f))).update('\0');
  }
  return h.digest('hex');
}

export function readVersions(root: string): VersionIndex {
  const f = indexFile(root);
  if (!existsSync(f)) return { versions: [] };
  return JSON.parse(readFileSync(f, 'utf8')) as VersionIndex;
}

function bumpVersion(v: string | undefined, kind: 'major' | 'minor' | 'patch'): string {
  if (!v) return '1.0.0';
  const [a = 1, b = 0, c = 0] = v.split('.').map(Number);
  if (kind === 'major') return `${a + 1}.0.0`;
  if (kind === 'minor') return `${a}.${b + 1}.0`;
  return `${a}.${b}.${c + 1}`;
}

export interface SnapshotResult {
  version: string;
  changed: boolean;
  entry: GuardianVersion;
}

/**
 * Guarda una versión si la configuración cambió desde la última.
 * La primera versión es 1.0.0; luego se incrementa según `bump` (por defecto minor).
 */
export function snapshotGuardian(root: string, opts: { note?: string; bump?: 'major' | 'minor' | 'patch'; force?: boolean } = {}): SnapshotResult {
  if (!existsSync(guardianDir(root))) throw new Error('El proyecto no tiene .guardian/.');
  const index = readVersions(root);
  const hash = guardianHash(root);
  const last = index.versions.at(-1);
  if (last && last.hash === hash && !opts.force) return { version: last.version, changed: false, entry: last };

  const version = bumpVersion(last?.version, opts.bump ?? 'minor');
  const files = guardianFiles(root);
  const dest = join(guardianDir(root), 'versions', `v${version}`);
  mkdirSync(dest, { recursive: true });
  for (const f of files) cpSync(join(guardianDir(root), f), join(dest, f));

  const entry: GuardianVersion = {
    version,
    createdAt: new Date().toISOString(),
    note: (opts.note ?? '').trim().slice(0, 500) || (last ? 'Cambios en la configuración de Guardian' : 'Versión inicial'),
    hash,
    files,
  };
  index.versions.push(entry);
  index.current = version;
  writeFileSync(indexFile(root), JSON.stringify(index, null, 2));
  new AuditLog(join(guardianDir(root), 'audit', 'audit.jsonl')).append('guardian.version', `v${version}`, { version, note: entry.note, files: files.length });
  return { version, changed: true, entry };
}

/** Versión vigente, con aviso si hay cambios sin guardar. */
export function versionStatus(root: string): { current?: string; pendingChanges: boolean; versions: GuardianVersion[] } {
  const index = readVersions(root);
  const last = index.versions.at(-1);
  return { current: index.current, pendingChanges: !last || last.hash !== guardianHash(root), versions: index.versions };
}

/**
 * Restaura una versión anterior. Antes guarda el estado actual (si cambió),
 * así que restaurar nunca pierde información.
 */
export function restoreGuardianVersion(root: string, version: string): SnapshotResult {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Versión inválida.');
  const src = join(guardianDir(root), 'versions', `v${version}`);
  if (!existsSync(src)) throw new Error(`No existe la versión ${version}.`);
  snapshotGuardian(root, { note: `Antes de restaurar ${version}`, bump: 'patch' });
  for (const f of guardianFiles(root)) rmSync(join(guardianDir(root), f));
  cpSync(src, guardianDir(root), { recursive: true });
  return snapshotGuardian(root, { note: `Restaurada la versión ${version}`, bump: 'patch', force: true });
}
