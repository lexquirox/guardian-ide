import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { AuditLog, sha256Of } from './audit.js';
import { auditFile } from './config.js';
import { normalizePath } from './paths.js';
import { pendingPath, staleFiles, type PendingRecord } from './pipeline.js';
import { realInside } from './workspace.js';
import { loadProjectTests } from './endpoints.js';
import { checkProposal, projectReader } from './proposal.js';
import type { GuardianProject, Violation } from './types.js';
import { unwritableTargets } from './write-access.js';
import { compilableParts, compileStatus, diagnosticKey, recordCompileResults, typecheckParts, type PartCompileResult } from './verify.js';

export class ApplyBlockedError extends Error {
  constructor(
    message: string,
    readonly violations: Violation[] = [],
  ) {
    super(message);
  }
}

interface BackupEntry {
  file: string;
  existed: boolean;
  backup?: string;
  /** Hash del contenido que escribió Guardian (para detectar ediciones posteriores). */
  appliedHash?: string;
}

interface BackupManifest {
  taskId: string;
  createdAt: string;
  entries: BackupEntry[];
}

const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

export function backupDir(root: string, taskId: string): string {
  return join(root, '.guardian', 'backups', taskId);
}

function isInside(base: string, target: string): boolean {
  return target === base || target.startsWith(base + sep);
}

/**
 * Resuelve la ruta dentro del proyecto y verifica que ni ella ni sus carpetas
 * padre sean enlaces simbólicos que apunten fuera del proyecto.
 */
export function safeTarget(root: string, file: string): string {
  const realRoot = realpathSync(root);
  const target = resolve(realRoot, normalizePath(file));
  if (!isInside(realRoot, target)) throw new ApplyBlockedError(`Ruta fuera del proyecto: ${file}`);

  if (existsSync(target) && lstatSync(target).isSymbolicLink()) {
    throw new ApplyBlockedError(`El archivo es un enlace simbólico, no se modifica: ${file}`);
  }
  // Carpetas padre: el primer tramo existente (también un enlace roto) debe quedar dentro.
  if (!realInside(realRoot, dirname(target))) {
    throw new ApplyBlockedError(`Una carpeta de la ruta apunta fuera del proyecto: ${file}`);
  }
  return target;
}

function writeAtomic(target: string, content: string): void {
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.guardian-tmp-${process.pid}`;
  writeFileSync(tmp, content);
  renameSync(tmp, target);
}

function git(root: string, args: string[], input?: string): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

/**
 * Archivos del cambio agrupados por el repositorio git al que pertenecen (rutas relativas a
 * cada repositorio), sin la carpeta .guardian.
 */
function commitGroups(root: string, files: string[]): { top: string; paths: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const f of files) {
    if (/(^|\/)\.guardian(\/|$)/.test(f)) continue;
    const abs = join(root, f);
    let dir = dirname(abs);
    while (!existsSync(dir) && dir !== dirname(dir)) dir = dirname(dir);
    let top: string;
    try {
      top = git(dir, ['rev-parse', '--show-toplevel']);
    } catch {
      continue; // fuera de un repositorio: no se versiona
    }
    // git da la ruta real (en macOS /private/var…): se compara con la ruta real de la carpeta.
    const rel = relative(top, join(realpathSync(dir), relative(dir, abs))).split(sep).join('/');
    groups.set(top, [...(groups.get(top) ?? []), rel]);
  }
  return [...groups].map(([top, paths]) => ({ top, paths }));
}

function isGitRepo(root: string): boolean {
  try {
    return git(root, ['rev-parse', '--is-inside-work-tree']) === 'true';
  } catch {
    return false;
  }
}

function readRecord(root: string, taskId: string): PendingRecord {
  const file = pendingPath(root, taskId);
  if (!existsSync(file)) throw new ApplyBlockedError('Propuesta no encontrada.');
  return JSON.parse(readFileSync(file, 'utf8')) as PendingRecord;
}

function saveRecord(root: string, record: PendingRecord): void {
  writeFileSync(pendingPath(root, record.taskId), JSON.stringify(record, null, 2), { mode: 0o600 });
}

/**
 * Verifica que la propuesta no fue alterada desde que la IA la generó y que
 * tú la aprobaste. La fuente de verdad es la auditoría, no el archivo pendiente.
 */
function verifyIntegrity(audit: AuditLog, record: PendingRecord): string {
  const chain = audit.verify();
  if (!chain.ok) throw new ApplyBlockedError(`La auditoría está alterada (evento ${chain.brokenAt}). No se aplica nada.`);

  const pending = audit.findLast(record.taskId, 'proposal.pending');
  const data = pending?.data as { proposalHash?: string; baseHash?: string } | undefined;
  const expected = data?.proposalHash;
  if (!expected) throw new ApplyBlockedError('No hay registro de esta propuesta en la auditoría.');
  if (sha256Of(record.proposal) !== expected) {
    throw new ApplyBlockedError('La propuesta fue modificada después de ser validada. No se aplica.');
  }
  // La huella de los archivos también queda en la auditoría: editarla no sirve para saltarse el control.
  if (data?.baseHash && sha256Of(record.base ?? []) !== data.baseHash) {
    throw new ApplyBlockedError('La huella de los archivos de la propuesta fue modificada. No se aplica.');
  }
  if (!audit.findLast(record.taskId, 'proposal.approved')) {
    throw new ApplyBlockedError('La auditoría no registra tu aprobación para esta propuesta.');
  }
  return chain.headHash;
}

export interface ApplyResult {
  taskId: string;
  files: string[];
  backupDir: string;
  commit?: string;
}

/**
 * Punto de control final: escribe en disco una propuesta aprobada.
 * 1. Verifica integridad y aprobación contra la auditoría.
 * 2. Vuelve a validarla con las reglas y la política ACTUALES.
 * 3. Respalda los archivos originales.
 * 4. Escribe los cambios y, si se pide, crea un commit con el hash de auditoría.
 * Si el commit falla (p. ej. el pre-commit lo bloquea), deshace todo.
 *
 * Es asíncrona: la compilación de control corre en un proceso aparte sin bloquear el
 * servidor (las demás vistas siguen respondiendo). Dos aplicaciones del mismo proyecto
 * nunca se intercalan: van en fila.
 */
export function applyProposal(project: GuardianProject, taskId: string, opts: { commit?: boolean } = {}): Promise<ApplyResult> {
  const prev = applying.get(project.root) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(() => applyNow(project, taskId, opts));
  const tail = run.catch(() => undefined);
  applying.set(project.root, tail);
  void tail.finally(() => {
    if (applying.get(project.root) === tail) applying.delete(project.root);
  });
  return run;
}

/** Aplicaciones en curso por proyecto (para ponerlas en fila). */
const applying = new Map<string, Promise<unknown>>();

async function applyNow(project: GuardianProject, taskId: string, opts: { commit?: boolean }): Promise<ApplyResult> {
  const { root } = project;
  const audit = new AuditLog(auditFile(root));
  const record = readRecord(root, taskId);

  const block = (message: string, violations: Violation[] = []): never => {
    audit.append('proposal.apply_blocked', taskId, { reason: message, violations });
    throw new ApplyBlockedError(message, violations);
  };

  if (record.status !== 'approved') block(`La propuesta está "${record.status}", solo se aplican propuestas aprobadas.`);
  if (record.applied && !record.rolledBackAt) block('Esta propuesta ya fue aplicada.');

  let auditHead = '';
  try {
    auditHead = verifyIntegrity(audit, record);
  } catch (e) {
    block((e as Error).message);
  }

  // Misma validación que al generarla: con las pruebas que ya existen en el proyecto.
  const existingTests = project.policy.endpointTesting?.enabled === false ? [] : loadProjectTests(root, project.policy.endpointTesting);
  const recheck = checkProposal(JSON.stringify(record.proposal), project.policy, project.rules, project.design, { existingTests, readFile: projectReader(root) });
  if (recheck.violations.length) {
    const detail = recheck.violations.slice(0, 2).map((v) => v.message).join(' ');
    const more = recheck.violations.length > 2 ? ` (y ${recheck.violations.length - 2} más)` : '';
    block(`La propuesta ya no cumple las reglas o la política actuales: ${detail}${more}`, recheck.violations);
  }

  // No pisar cambios posteriores: si un archivo ya no es el que vio la IA (lo editaste, otra
  // propuesta lo cambió, o apareció/desapareció), se detiene ANTES de escribir nada.
  // Se comprueba aquí (para fallar pronto) y otra vez justo antes de escribir, porque la
  // compilación previa es asíncrona y mientras tanto pudiste guardar el archivo.
  const blockIfStale = (): void => {
    const stale = staleFiles(root, record);
    if (!stale.length) return;
    block(
      `${stale.length === 1 ? `${stale[0]} cambió` : `${stale.length} archivos cambiaron (${stale.slice(0, 4).join(', ')}${stale.length > 4 ? '…' : ''})`} desde que se generó la propuesta. Aplicarla borraría esos cambios: pide a la IA que la rehaga sobre la versión actual.`,
      stale.map((file) => ({ code: 'archivo-cambiado', file, message: 'El archivo cambió desde que se generó la propuesta.' })),
    );
  };
  blockIfStale();

  const changes = record.proposal.changes;
  const targets = changes.map((c) => {
    try {
      return safeTarget(root, c.file);
    } catch (e) {
      return block((e as Error).message);
    }
  });

  let gitEnabled = false;
  if (opts.commit) {
    if (!isGitRepo(root)) block('El proyecto no es un repositorio git; usa apply sin --commit.');
    try {
      git(root, ['diff', '--cached', '--quiet']);
    } catch {
      block('Hay cambios en stage que no son de Guardian. Haz commit o quítalos del stage antes de aplicar.');
    }
    gitEnabled = true;
  }

  // Permisos: si algún archivo (o su carpeta) no es escribible, se dice ANTES de tocar nada.
  const denied = unwritableTargets(root, [...changes.map((c) => c.file), '.guardian/backups']);
  if (denied.length) {
    const message = `Guardian no tiene permiso para escribir en ${denied.slice(0, 5).join(', ')}${denied.length > 5 ? '…' : ''}. Suele pasar cuando se usó sudo en el proyecto: corrige los permisos (Guardian te lo propone en el aviso de permisos) y vuelve a aplicar.`;
    block(message, denied.map((file) => ({ code: 'sin-permiso-escritura', message: 'Sin permiso de escritura', file })));
  }

  // Compilación ANTES (o el último resultado si sigue vigente), para comparar después.
  const compileOn = project.config.verify?.compileOnApply !== false;
  const touched = compileOn ? partsTouched(root, changes.map((c) => normalizePath(c.file))) : [];
  let before: PartCompileResult[] = [];
  if (touched.length) {
    const fresh = compileStatus(root);
    const stale = touched.filter((p) => {
      const s = fresh.find((x) => x.path === p.path);
      return !s?.result || s.stale;
    });
    before = [...fresh.filter((s) => s.result && !s.stale && touched.some((p) => p.path === s.path)).map((s) => s.result!), ...(stale.length ? await typecheckParts(root, stale) : [])];
  }

  // Desde aquí hasta escribir no hay esperas: nada puede colarse entre la comprobación y la escritura.
  blockIfStale();

  // Respaldo
  const bdir = backupDir(root, taskId);
  mkdirSync(join(bdir, 'files'), { recursive: true });
  const manifest: BackupManifest = { taskId, createdAt: new Date().toISOString(), entries: [] };
  changes.forEach((c, i) => {
    const target = targets[i] as string;
    const existed = existsSync(target);
    const entry: BackupEntry = { file: normalizePath(c.file), existed };
    if (existed) {
      entry.backup = `files/${i}.bak`;
      copyFileSync(target, join(bdir, entry.backup));
    }
    manifest.entries.push(entry);
  });

  // Escritura
  try {
    changes.forEach((c, i) => {
      const target = targets[i] as string;
      const entry = manifest.entries[i] as BackupEntry;
      if (c.action === 'delete') {
        if (existsSync(target)) unlinkSync(target);
      } else {
        writeAtomic(target, c.content ?? '');
        entry.appliedHash = sha(c.content ?? '');
      }
    });
    writeFileSync(join(bdir, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  } catch (e) {
    restore(root, manifest, true);
    block(`Error al escribir los cambios, se restauró todo: ${(e as Error).message}`);
  }

  const files = manifest.entries.map((e) => e.file);

  // Control de compilación DESPUÉS: si el cambio agrega errores, se deshace (el código que no
  // compila no cuenta como avance y rompe lo que ya funcionaba).
  if (touched.length) {
    const after = await typecheckParts(root, touched);
    const known = new Set(before.flatMap((r) => r.errors.map(diagnosticKey)));
    const fresh = after.flatMap((r) => (r.status === 'error' ? r.errors.filter((e) => !known.has(diagnosticKey(e))) : []));
    const grew = after.some((r) => r.status === 'error' && r.errorCount > (before.find((b) => b.path === r.path)?.errorCount ?? 0));
    if (fresh.length && grew) {
      const kept = restoreUntouched(root, manifest);
      recordCompileResults(root, before.filter((b) => b.status !== 'skipped'));
      const violations: Violation[] = fresh.slice(0, 30).map((e) => ({ code: 'no-compila', file: e.file, line: e.line || undefined, message: `${e.code}: ${e.message}` }));
      block(
        `El cambio no compila (${fresh.length} error(es) nuevo(s) en ${[...new Set(after.filter((r) => r.status === 'error').map((r) => r.path))].join(', ')}); se deshizo${keptNote(kept)}. Primero: ${fresh[0]!.file}:${fresh[0]!.line} ${fresh[0]!.code} ${fresh[0]!.message}`,
        violations,
      );
    }
    recordCompileResults(root, after);
  }

  // Mientras compilaba pudiste cancelarla: entonces no se queda aplicada. Se comprueba ANTES del
  // commit (y sin esperas entre medias), así nunca hay que revertir un commit de git.
  if (readRecord(root, taskId).status !== 'approved') {
    const kept = restoreUntouched(root, manifest);
    block(`La cancelaste mientras se aplicaba: se deshicieron los cambios${keptNote(kept)}.`);
  }

  let commit: string | undefined;

  if (gitEnabled) {
    const p = record.proposal;
    const message = [
      `guardian: ${p.plan.split('\n')[0]?.slice(0, 72) ?? 'cambio aprobado'}`,
      '',
      p.businessImpact,
      '',
      `Guardian-Task: ${taskId}`,
      `Guardian-Rules: ${p.rulesAffected.join(', ') || 'ninguna'}`,
      `Guardian-Approval: ${record.approvalLevel}`,
      `Guardian-Version: ${(audit.findLast(taskId, 'proposal.pending')?.data as { guardianVersion?: string } | undefined)?.guardianVersion ?? 'n/a'}`,
      `Guardian-Audit-Head: ${auditHead}`,
    ].join('\n');
    // Solo los archivos del cambio: nunca la carpeta .guardian (datos de Guardian) ni lo que
    // tuvieras preparado aparte. Si el proyecto tiene repositorios anidados (app y API con su
    // propio .git), cada archivo va al commit de SU repositorio.
    const groups = commitGroups(root, files);
    try {
      const done: string[] = [];
      for (const g of groups) {
        git(g.top, ['add', '-A', '--', ...g.paths]);
        // Si un archivo quedó igual que en el último commit, no hay nada que guardar en ese repo.
        if (!git(g.top, ['diff', '--cached', '--name-only', '--', ...g.paths])) continue;
        git(g.top, ['commit', '-F', '-', '--', ...g.paths], message);
        done.push(git(g.top, ['rev-parse', 'HEAD']));
      }
      commit = done[0];
    } catch (e) {
      for (const g of groups) {
        try {
          git(g.top, ['reset', '-q', '--', ...g.paths]);
        } catch {
          /* sin commits previos: no hay nada que resetear */
        }
      }
      const kept = restoreUntouched(root, manifest);
      const detail = (e as { stderr?: string }).stderr?.toString().trim() || (e as Error).message;
      block(`El commit falló y se deshicieron los cambios${keptNote(kept)}: ${detail.slice(0, 1000)}`);
    }
  }

  record.applied = { at: new Date().toISOString(), files, backupDir: bdir, commit };
  delete record.rolledBackAt;
  saveRecord(root, record);
  audit.append('proposal.applied', taskId, { files, commit });

  return { taskId, files, backupDir: bdir, commit };
}

/** Partes compilables que toca un cambio; si cambia una librería compartida, todas las que la usan. */
function partsTouched(root: string, files: string[]) {
  const parts = compilableParts(root);
  const hit = parts.filter((p) => files.some((f) => f.startsWith(`${p.path}/`) && /\.(m|c)?tsx?$|\.html$|tsconfig.*\.json$|package\.json$/.test(f)));
  if (hit.some((p) => p.kind === 'contracts')) return parts;
  return hit;
}

/**
 * Deshace lo que escribió esta aplicación, pero SOLO en los archivos que siguen tal como Guardian
 * los dejó. Si guardaste uno mientras compilaba, se respeta tu versión y se devuelve su ruta.
 */
function restoreUntouched(root: string, manifest: BackupManifest): string[] {
  const kept: string[] = [];
  const untouched = manifest.entries.filter((e) => {
    const target = safeTarget(root, e.file);
    const now = existsSync(target) ? sha(readFileSync(target)) : undefined;
    // Escrito por Guardian: debe seguir con ese contenido. Borrado: debe seguir sin existir.
    const same = e.appliedHash ? now === e.appliedHash : now === undefined;
    if (!same) kept.push(e.file);
    return same;
  });
  restore(root, { ...manifest, entries: untouched }, true);
  return kept;
}

function keptNote(kept: string[]): string {
  return kept.length ? ` (salvo ${kept.join(', ')}, que editaste mientras se aplicaba: se dejó tu versión)` : '';
}

function restore(root: string, manifest: BackupManifest, force: boolean): string[] {
  const bdir = backupDir(root, manifest.taskId);
  const conflicts: string[] = [];
  if (!force) {
    for (const e of manifest.entries) {
      if (!e.appliedHash) continue;
      const target = safeTarget(root, e.file);
      if (existsSync(target) && sha(readFileSync(target)) !== e.appliedHash) conflicts.push(e.file);
    }
    if (conflicts.length) return conflicts;
  }
  for (const e of manifest.entries) {
    const target = safeTarget(root, e.file);
    if (e.existed && e.backup) {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(bdir, e.backup), target);
    } else if (existsSync(target)) {
      unlinkSync(target);
    }
  }
  return [];
}

/**
 * Deshace una propuesta aplicada usando el respaldo. Si editaste alguno de
 * esos archivos después, se detiene (usa force para sobrescribir igual).
 * No reescribe el historial de git: si hubo commit, deja los archivos listos
 * para que hagas un commit de reversión.
 */
export function rollbackProposal(project: GuardianProject, taskId: string, opts: { force?: boolean } = {}): { files: string[] } {
  const { root } = project;
  const audit = new AuditLog(auditFile(root));
  const record = readRecord(root, taskId);
  if (!record.applied || record.rolledBackAt) throw new ApplyBlockedError('Esta propuesta no está aplicada.');

  const mfile = join(backupDir(root, taskId), 'manifest.json');
  if (!existsSync(mfile)) throw new ApplyBlockedError('No se encontró el respaldo de esta propuesta.');
  const manifest = JSON.parse(readFileSync(mfile, 'utf8')) as BackupManifest;

  const conflicts = restore(root, manifest, opts.force ?? false);
  if (conflicts.length) {
    throw new ApplyBlockedError(
      `Editaste estos archivos después de aplicar: ${conflicts.join(', ')}. Revisa o usa --force para sobrescribirlos.`,
    );
  }

  record.rolledBackAt = new Date().toISOString();
  saveRecord(root, record);
  audit.append('proposal.rolled_back', taskId, { files: manifest.entries.map((e) => e.file), commit: record.applied.commit });
  return { files: manifest.entries.map((e) => e.file) };
}
