import { closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AuditLog, sha256Of } from './audit.js';
import { auditFile } from './config.js';
import { detectEndpoints } from './endpoints.js';
import { scanFile } from './file-scan.js';
import { matchesAny, normalizePath } from './paths.js';
import type { GuardianProject, Violation } from './types.js';
import { guardianConfigFiles, isGuardianEditable } from './guardian-files.js';
import { loadProject } from './config.js';
import { readBenchmarkConfig } from './benchmark.js';
import { parse as parseYaml } from 'yaml';

/**
 * Explorador y editor de archivos del proyecto dentro de Guardian.
 * - Todo queda confinado a la raíz del proyecto (sin "..", sin symlinks hacia afuera).
 * - Las rutas prohibidas por la política (.env, llaves, .guardian/…) no se abren ni se guardan,
 *   salvo la configuración de Guardian que la persona edita (reglas, políticas, config, skills):
 *   se valida al guardar y queda en la auditoría. La IA sigue sin poder tocarla.
 * - Cada guardado pasa por los mismos filtros que la IA y queda en la auditoría.
 */

export interface TreeEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  size?: number;
  /** Bloqueado por la política: no se puede abrir. */
  locked?: boolean;
}

export interface OpenedFile {
  path: string;
  content: string;
  /** Hash del contenido para detectar cambios externos al guardar. */
  hash: string;
  language: string;
  diagnostics: Violation[];
  endpoints: { method: string; path: string; line: number; protected: boolean }[];
  /** Tamaño real del archivo en disco (bytes). */
  size: number;
  /**
   * Archivos muy grandes (dumps .sql, logs, bundles): se abren por partes en
   * solo lectura. `range` indica qué bytes del archivo se están mostrando.
   */
  readOnly?: boolean;
  range?: { start: number; end: number; total: number };
}

export interface SaveResult {
  saved: boolean;
  hash?: string;
  diagnostics: Violation[];
  /** Motivo si se bloqueó el guardado. */
  blocked?: string;
}

const HIDDEN_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.angular', '.next', '.nuxt', 'coverage', '.cache', 'release', 'tmp']);
/** Hasta este tamaño el archivo se abre completo y editable. */
export const MAX_EDIT_BYTES = 5_000_000;
/** Por encima, se muestra en partes de este tamaño, solo lectura. */
export const PREVIEW_CHUNK_BYTES = 1_000_000;
/** Hallazgos que impiden guardar (los demás se guardan como advertencia). */
const BLOCKING = new Set(['secreto-detectado', 'ruta-prohibida']);
/** Carpetas de control que el editor nunca escribe (se gestionan desde Guardian). */
const PROTECTED_WRITE = ['.guardian/**', '.git/**', '.guardian'];

const LANGS: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  html: 'html', htm: 'html', css: 'css', scss: 'css', sass: 'css', less: 'css',
  json: 'json', md: 'markdown', yaml: 'yaml', yml: 'yaml', sql: 'sql',
  py: 'python', php: 'php', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin', gradle: 'kotlin', sh: 'shell', zsh: 'shell', bash: 'shell', xml: 'xml', svg: 'xml', plist: 'xml', arb: 'json',
  dart: 'dart', swift: 'swift', rb: 'ruby', toml: 'toml', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp', m: 'c', mm: 'cpp', rs: 'rust',
};

export function languageOf(path: string): string {
  const base = path.split('/').pop() ?? '';
  if (/^Dockerfile(\.|$)/i.test(base)) return 'dockerfile';
  if (/^(Podfile|Gemfile|Fastfile)$/.test(base)) return 'ruby';
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return LANGS[ext] ?? 'text';
}

export class WorkspaceError extends Error {}

/** Resuelve una ruta relativa dentro del proyecto o lanza WorkspaceError. */
export function resolveInside(root: string, rel: string): { abs: string; rel: string } {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new WorkspaceError('Ruta inválida.');
  const clean = normalizePath(rel).replace(/^\/+/, '');
  if (isAbsolute(rel) || clean.split('/').includes('..')) throw new WorkspaceError('La ruta debe ser relativa al proyecto.');
  const base = realpathSync(root);
  const abs = resolve(base, clean || '.');
  if (abs !== base && !abs.startsWith(base + sep)) throw new WorkspaceError('La ruta sale del proyecto.');
  // La ruta real (siguiendo symlinks) también debe quedar dentro. Si aún no existe (crear o
  // guardar un archivo nuevo), se mira su primer tramo existente: si no, «fuera/nuevo.ts» con
  // fuera → /otra/carpeta escribiría fuera del proyecto.
  if (!realInside(base, abs)) throw new WorkspaceError('El enlace simbólico apunta fuera del proyecto.');
  return { abs, rel: normalizePath(relative(base, abs)) };
}

/** ¿Existe la entrada (aunque sea un enlace simbólico roto)? */
function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * La ruta real del primer tramo existente de `abs` queda dentro de `base`. Un enlace roto
 * cuenta como fuera (no se sabe adónde escribiría). Mismo resultado exista o no el destino:
 * así no sirve para averiguar qué archivos hay fuera del proyecto.
 */
export function realInside(base: string, abs: string): boolean {
  let probe = abs;
  while (probe !== base && !present(probe)) {
    const up = dirname(probe);
    if (up === probe) return false;
    probe = up;
  }
  let real: string;
  try {
    real = realpathSync(probe);
  } catch {
    return false; // enlace roto
  }
  return real === base || real.startsWith(base + sep);
}

function isLocked(rel: string, project: GuardianProject): boolean {
  return matchesAny(rel, project.policy.forbiddenPaths);
}

/** Para el editor (la persona): la configuración de Guardian se puede abrir y guardar. */
function editorLocked(rel: string, project: GuardianProject): boolean {
  return isLocked(rel, project) && !isGuardianEditable(rel);
}

/**
 * Tras guardar un archivo de configuración de Guardian, el proyecto debe seguir cargando
 * (reglas, política, configuración) y el benchmark debe seguir siendo válido.
 */
function validateGuardianFile(root: string, rel: string, content: string): string | undefined {
  if (!/\.ya?ml$/.test(rel)) return undefined;
  try {
    parseYaml(content);
  } catch (e) {
    return `YAML inválido: ${(e as Error).message.split('\n')[0]}`;
  }
  try {
    if (rel === '.guardian/benchmark.yaml') readBenchmarkConfig(root);
    else loadProject(root);
  } catch (e) {
    return (e as Error).message.split('\n').slice(0, 3).join(' ');
  }
  return undefined;
}

/** Contenido de una carpeta (carga perezosa por carpeta). */
export function listTree(project: GuardianProject, relDir = ''): TreeEntry[] {
  const { abs, rel } = resolveInside(project.root, relDir);
  if (!statSync(abs).isDirectory()) throw new WorkspaceError('No es una carpeta.');
  const out: TreeEntry[] = [];
  for (const name of readdirSync(abs)) {
    if (HIDDEN_DIRS.has(name) || name === '.DS_Store') continue;
    const path = rel ? `${rel}/${name}` : name;
    let st;
    try {
      st = lstatSync(join(abs, name));
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push({ name, path, type: 'dir', locked: (editorLocked(path, project) && !path.startsWith('.guardian')) || undefined });
    else if (st.isFile()) out.push({ name, path, type: 'file', size: st.size, locked: editorLocked(path, project) || undefined });
  }
  return out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/** Diagnóstico en vivo: los mismos filtros que se aplican a la IA. */
export function diagnose(project: GuardianProject, rel: string, content: string): Pick<OpenedFile, 'diagnostics' | 'endpoints'> {
  const path = normalizePath(rel);
  // La configuración de Guardian está prohibida para la IA, no para ti: ese aviso no aplica aquí.
  const own = isGuardianEditable(path);
  return {
    diagnostics: scanFile(path, content, project.policy, project.design).filter((d) => !(own && d.code === 'ruta-prohibida')),
    endpoints: detectEndpoints(path, content, project.policy.endpointTesting).map((e) => ({ method: e.method, path: e.path, line: e.line, protected: e.protected })),
  };
}

export function readWorkspaceFile(project: GuardianProject, relPath: string, opts: { offset?: number } = {}): OpenedFile {
  const { abs, rel } = resolveInside(project.root, relPath);
  if (editorLocked(rel, project)) throw new WorkspaceError(`${rel} está protegido por la política de Guardian y no se puede abrir.`);
  const st = statSync(abs);
  if (!st.isFile()) throw new WorkspaceError('No es un archivo.');
  if (st.size > MAX_EDIT_BYTES || opts.offset !== undefined) return readWorkspaceChunk(rel, abs, st.size, opts.offset ?? 0);
  const buf = readFileSync(abs);
  if (looksBinary(buf)) throw new WorkspaceError('Archivo binario: ábrelo en un editor externo.');
  const content = buf.toString('utf8');
  return { path: rel, content, hash: sha256Of(content), language: languageOf(rel), size: st.size, ...diagnose(project, rel, content) };
}

/**
 * Lee una parte de un archivo grande sin cargarlo entero en memoria. Los cortes
 * caen en saltos de línea (no parte sentencias SQL ni caracteres UTF-8).
 */
function readWorkspaceChunk(rel: string, abs: string, total: number, offset: number): OpenedFile {
  const start0 = Math.max(0, Math.min(Math.floor(offset) || 0, Math.max(0, total - 1)));
  const want = Math.min(PREVIEW_CHUNK_BYTES, total - start0);
  const buf = Buffer.alloc(Math.max(0, want));
  const prev = Buffer.alloc(1);
  const fd = openSync(abs, 'r');
  try {
    readSync(fd, buf, 0, want, start0);
    if (start0 > 0) readSync(fd, prev, 0, 1, start0 - 1);
  } finally {
    closeSync(fd);
  }
  if (looksBinary(buf)) throw new WorkspaceError('Archivo binario: ábrelo en un editor externo.');
  let from = 0;
  // Si el corte no cae justo al inicio de una línea, salta la línea parcial.
  if (start0 > 0 && prev[0] !== 0x0a) {
    const nl = buf.indexOf(0x0a);
    if (nl >= 0 && nl < buf.length - 1) from = nl + 1;
  }
  let to = buf.length;
  if (start0 + buf.length < total) {
    const nl = buf.lastIndexOf(0x0a);
    if (nl > from) to = nl + 1;
  }
  const content = buf.subarray(from, to).toString('utf8');
  return {
    path: rel,
    content,
    hash: '',
    language: languageOf(rel),
    size: total,
    readOnly: true,
    range: { start: start0 + from, end: start0 + to, total },
    diagnostics: [],
    endpoints: [],
  };
}

/**
 * Guarda un archivo editado por la persona. Se bloquea si contiene secretos o la
 * ruta está prohibida; el resto de hallazgos se guardan como advertencia y quedan
 * en la auditoría. Si el archivo cambió fuera del editor, se rechaza (expectedHash).
 */
export function writeWorkspaceFile(project: GuardianProject, relPath: string, content: string, opts: { expectedHash?: string } = {}): SaveResult {
  if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_EDIT_BYTES) throw new WorkspaceError('Contenido inválido o demasiado grande para guardar desde el editor (máx. 5 MB).');
  const { abs, rel } = resolveInside(project.root, relPath);
  if (!rel || rel === '.') throw new WorkspaceError('Ruta inválida.');
  const guardianFile = isGuardianEditable(rel);
  if (!guardianFile && (isLocked(rel, project) || matchesAny(rel, PROTECTED_WRITE))) {
    return { saved: false, diagnostics: [], blocked: `${rel} está protegido: se gestiona desde Guardian, no desde el editor.` };
  }
  const exists = existsSync(abs);
  if (exists && opts.expectedHash) {
    const current = readFileSync(abs, 'utf8');
    if (sha256Of(current) !== opts.expectedHash) {
      return { saved: false, diagnostics: [], blocked: 'El archivo cambió fuera del editor. Vuelve a abrirlo antes de guardar.' };
    }
  }
  const { diagnostics } = diagnose(project, rel, content);
  const blocking = diagnostics.filter((d) => BLOCKING.has(d.code));
  const audit = new AuditLog(auditFile(project.root));
  if (blocking.length) {
    audit.append('file.saved', rel, { saved: false, blocked: blocking.map((d) => d.code), source: 'editor' });
    return { saved: false, diagnostics, blocked: 'Guardian bloqueó el guardado: el archivo contiene secretos o es una ruta prohibida.' };
  }
  mkdirSync(dirname(abs), { recursive: true });
  const before = exists ? readFileSync(abs, 'utf8') : undefined;
  writeFileSync(abs, content);
  if (guardianFile) {
    // Configuración de Guardian: si deja el proyecto inválido, se deshace y se explica por qué.
    const problem = validateGuardianFile(project.root, rel, content);
    if (problem) {
      if (before !== undefined) writeFileSync(abs, before);
      else rmSync(abs, { force: true });
      audit.append('file.saved', rel, { saved: false, blocked: ['configuracion-invalida'], source: 'editor' });
      return { saved: false, diagnostics, blocked: `No se guardó: el archivo dejaría la configuración de Guardian inválida. ${problem}` };
    }
  }
  const hash = sha256Of(content);
  audit.append('file.saved', rel, {
    saved: true,
    created: !exists,
    hash,
    warnings: diagnostics.map((d) => d.code),
    source: 'editor',
    ...(guardianFile ? { guardianConfig: true, previousHash: before !== undefined ? sha256Of(before) : undefined } : {}),
  });
  if (rel.startsWith('.guardian/policies/')) audit.append('policy.updated', rel, { source: 'editor', hash, previousHash: before !== undefined ? sha256Of(before) : undefined });
  return { saved: true, hash, diagnostics };
}

const ASSET_EXT = /\.(png|webp|jpe?g|ico|svg)$/i;
const MAX_ASSET_BYTES = 2_000_000;

/**
 * Guarda una imagen generada por la persona (íconos de la app, logo). Solo imágenes,
 * máx. 2 MB, dentro del proyecto y fuera de rutas protegidas; los SVG no pueden
 * llevar scripts ni manejadores de eventos. Queda en la auditoría.
 */
export function writeWorkspaceAsset(project: GuardianProject, relPath: string, base64: string): { saved: true; path: string; bytes: number } {
  if (typeof base64 !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(base64)) throw new WorkspaceError('Contenido inválido.');
  const { abs, rel } = resolveInside(project.root, relPath);
  if (!rel || rel === '.' || !ASSET_EXT.test(rel)) throw new WorkspaceError('Solo se pueden guardar imágenes (png, webp, jpg, ico, svg).');
  if (isLocked(rel, project) || matchesAny(rel, PROTECTED_WRITE)) throw new WorkspaceError(`${rel} está protegido por la política de Guardian.`);
  const buf = Buffer.from(base64, 'base64');
  if (!buf.length || buf.length > MAX_ASSET_BYTES) throw new WorkspaceError('La imagen está vacía o supera 2 MB.');
  const ext = rel.split('.').pop()!.toLowerCase();
  const magic: Record<string, (b: Buffer) => boolean> = {
    png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    webp: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
    jpg: (b) => b[0] === 0xff && b[1] === 0xd8,
    jpeg: (b) => b[0] === 0xff && b[1] === 0xd8,
    ico: (b) => b.readUInt32LE(0) === 0x00010000,
    svg: (b) => /<svg[\s>]/i.test(b.toString('utf8')) && !/<script|\son\w+\s*=|javascript:|<foreignObject/i.test(b.toString('utf8')),
  };
  if (!magic[ext]?.(buf)) throw new WorkspaceError(ext === 'svg' ? 'SVG no válido o con scripts.' : 'El archivo no es una imagen válida.');
  const exists = existsSync(abs);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, buf);
  new AuditLog(auditFile(project.root)).append('file.saved', rel, { saved: true, created: !exists, kind: 'asset', bytes: buf.length, hash: sha256Of(buf.toString('base64')), source: 'icons' });
  return { saved: true, path: rel, bytes: buf.length };
}

/** Crea un archivo vacío o una carpeta nueva; nunca sobrescribe. */
export function createWorkspaceEntry(project: GuardianProject, relPath: string, kind: 'file' | 'dir'): TreeEntry {
  const name = normalizePath(relPath).split('/').pop() ?? '';
  if (!name || /[<>:"|?*\\]/.test(name) || name === '.' || name === '..') throw new WorkspaceError('Nombre no válido.');
  const { abs, rel } = resolveInside(project.root, relPath);
  if (!rel || rel === '.') throw new WorkspaceError('Nombre no válido.');
  if (isLocked(rel, project) || matchesAny(rel, PROTECTED_WRITE)) throw new WorkspaceError(`${rel} está protegido por la política de Guardian.`);
  if (existsSync(abs)) throw new WorkspaceError(`${rel} ya existe.`);
  mkdirSync(kind === 'dir' ? abs : dirname(abs), { recursive: true });
  if (kind === 'file') writeFileSync(abs, '', { flag: 'wx' });
  new AuditLog(auditFile(project.root)).append('file.saved', rel, { saved: true, created: true, kind, source: 'editor' });
  return { name, path: rel, type: kind, ...(kind === 'file' ? { size: 0 } : {}) };
}

const BAD_NAME = /[<>:"|?*\\]/;

function checkName(name: string): void {
  if (!name || BAD_NAME.test(name) || name === '.' || name === '..' || name.includes('/')) throw new WorkspaceError('Nombre no válido.');
}

/** Primer archivo protegido por la política dentro de una carpeta (o la ruta misma). */
function lockedInside(project: GuardianProject, abs: string, rel: string, depth = 0): string | undefined {
  if (isLocked(rel, project) || matchesAny(rel, PROTECTED_WRITE)) return rel;
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return undefined;
  }
  if (!st.isDirectory() || depth > 12) return undefined;
  for (const name of readdirSync(abs)) {
    if (name === 'node_modules' || name === '.git') continue;
    const hit = lockedInside(project, join(abs, name), `${rel}/${name}`, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

function guardMovable(project: GuardianProject, abs: string, rel: string): void {
  if (!rel || rel === '.') throw new WorkspaceError('No se puede modificar la raíz del proyecto.');
  if (!existsSync(abs)) throw new WorkspaceError(`${rel} no existe.`);
  const hit = lockedInside(project, abs, rel);
  if (hit) throw new WorkspaceError(hit === rel ? `${rel} está protegido por la política de Guardian.` : `${rel} contiene ${hit}, que está protegido por la política de Guardian.`);
}

/**
 * Renombra o mueve un archivo/carpeta dentro del proyecto (destino relativo a la raíz).
 * Rechaza rutas protegidas (origen, destino o algo dentro de la carpeta) y destinos existentes.
 */
export function renameWorkspaceEntry(project: GuardianProject, fromPath: string, toPath: string): TreeEntry {
  const from = resolveInside(project.root, fromPath);
  guardMovable(project, from.abs, from.rel);
  checkName(normalizePath(toPath).split('/').pop() ?? '');
  const to = resolveInside(project.root, toPath);
  if (!to.rel || to.rel === '.') throw new WorkspaceError('Nombre no válido.');
  if (to.rel === from.rel) return entryOf(to.abs, to.rel);
  if (to.rel.startsWith(`${from.rel}/`)) throw new WorkspaceError('No se puede mover una carpeta dentro de sí misma.');
  if (isLocked(to.rel, project) || matchesAny(to.rel, PROTECTED_WRITE)) throw new WorkspaceError(`${to.rel} está protegido por la política de Guardian.`);
  // En macOS/Windows el disco no distingue mayúsculas: «a.ts» → «A.ts» es válido aunque «exista».
  const caseOnly = to.rel.toLowerCase() === from.rel.toLowerCase();
  if (existsSync(to.abs) && !caseOnly) throw new WorkspaceError(`${to.rel} ya existe.`);
  mkdirSync(dirname(to.abs), { recursive: true });
  renameSync(from.abs, to.abs);
  new AuditLog(auditFile(project.root)).append('file.renamed', to.rel, { from: from.rel, to: to.rel, source: 'editor' });
  return entryOf(to.abs, to.rel);
}

/** Copia un archivo o carpeta junto al original («nombre copia.ext», «nombre copia 2.ext»…). */
export function duplicateWorkspaceEntry(project: GuardianProject, relPath: string): TreeEntry {
  const src = resolveInside(project.root, relPath);
  guardMovable(project, src.abs, src.rel);
  const dir = dirname(src.rel) === '.' ? '' : dirname(src.rel);
  const name = src.rel.split('/').pop() ?? '';
  const isDir = statSync(src.abs).isDirectory();
  const dot = isDir ? -1 : name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let rel = '';
  for (let i = 1; i < 100; i++) {
    const candidate = `${base} copia${i > 1 ? ` ${i}` : ''}${ext}`;
    rel = dir ? `${dir}/${candidate}` : candidate;
    if (!existsSync(resolveInside(project.root, rel).abs)) break;
  }
  const dst = resolveInside(project.root, rel);
  if (isDir) cpSync(src.abs, dst.abs, { recursive: true, errorOnExist: true, force: false });
  else copyFileSync(src.abs, dst.abs);
  new AuditLog(auditFile(project.root)).append('file.saved', dst.rel, { saved: true, created: true, kind: isDir ? 'dir' : 'file', from: src.rel, source: 'editor' });
  return entryOf(dst.abs, dst.rel);
}

/**
 * «Eliminar» desde el editor: no borra, mueve a .guardian/papelera/<fecha>/<ruta> para poder
 * recuperarlo. Queda en la auditoría con la ruta de la papelera.
 */
export function trashWorkspaceEntry(project: GuardianProject, relPath: string): { path: string; trashedTo: string } {
  const src = resolveInside(project.root, relPath);
  guardMovable(project, src.abs, src.rel);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const trashedTo = `.guardian/papelera/${stamp}/${src.rel}`;
  const dst = join(realpathSync(project.root), ...trashedTo.split('/'));
  mkdirSync(dirname(dst), { recursive: true });
  renameSync(src.abs, dst);
  new AuditLog(auditFile(project.root)).append('file.trashed', src.rel, { trashedTo, source: 'editor' });
  return { path: src.rel, trashedTo };
}

function entryOf(abs: string, rel: string): TreeEntry {
  const st = statSync(abs);
  const name = rel.split('/').pop() ?? rel;
  return st.isDirectory() ? { name, path: rel, type: 'dir' } : { name, path: rel, type: 'file', size: st.size };
}

/** Busca archivos por nombre (para "Ir a archivo"). */
export function findFiles(project: GuardianProject, query: string, max = 50): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: string[] = [];
  const walk = (dir: string, rel: string): void => {
    if (out.length >= max) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (out.length >= max) return;
      if (HIDDEN_DIRS.has(name) || name === '.guardian') continue;
      const path = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = lstatSync(join(dir, name));
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(join(dir, name), path);
      else if (st.isFile() && path.toLowerCase().includes(q) && !isLocked(path, project)) out.push(path);
    }
  };
  // Configuración de Guardian primero: se encuentra por ruta, nombre o id (BR-014, SEC…).
  for (const g of guardianConfigFiles(project.root)) {
    for (const f of g.files) {
      if (out.length >= max) break;
      if ([f.path, f.label, f.id ?? ''].some((t) => t.toLowerCase().includes(q))) out.push(f.path);
    }
  }
  walk(realpathSync(project.root), '');
  return [...new Set(out)];
}

const REF_RE = /(?:^|[\s(`'"\-])((?:[\w@.-]+\/)*[\w@.-]+\.(?:[cm]?[jt]sx?|html?|s?css|json|ya?ml|sql|py|php|md))\b/g;

/**
 * Archivos del proyecto que la tarea menciona por su ruta (p. ej. las tareas de
 * adecuación). Se adjuntan solos como contexto para que la IA no trabaje a ciegas.
 * Respeta rutas prohibidas, symlinks y límites de tamaño.
 */
/**
 * Ruta real de un archivo del proyecto a partir de una ruta completa, parcial o solo el
 * nombre (`student-exams.ts`, `src/app/x.ts` dentro de `apps/web/`). Si hay varias
 * coincidencias, la más corta; undefined si no existe o está protegido.
 */
export function resolveProjectPath(project: GuardianProject, path: string): string | undefined {
  const want = normalizePath(path).replace(/^\.\//, '').replace(/^\/+/, '');
  if (!want || want.includes('..')) return undefined;
  try {
    const { abs, rel } = resolveInside(project.root, want);
    if (existsSync(abs) && statSync(abs).isFile() && !isLocked(rel, project)) return rel;
  } catch {
    /* fuera del proyecto */
  }
  const base = want.split('/').pop()!;
  const hits = findFiles(project, base, 400).filter((f) => f === want || f.endsWith(`/${want}`));
  if (!hits.length) return undefined;
  return hits.sort((a, b) => a.length - b.length)[0];
}

export interface ProjectSearchHit {
  path: string;
  line: number;
  text: string;
}

const SEARCH_EXT = /\.(?:[cm]?[jt]sx?|html?|s?css|json|ya?ml|sql|py|php|md|prisma|graphql|vue|svelte)$/i;

/**
 * Busca un texto en los archivos de código del proyecto (como «Buscar en el proyecto» del
 * IDE). Respeta las rutas protegidas; no entra en node_modules, dist ni .git.
 */
export function searchProject(project: GuardianProject, query: string, max = 40): ProjectSearchHit[] {
  const q = query.trim();
  if (q.length < 2) return [];
  const needle = q.toLowerCase();
  const out: ProjectSearchHit[] = [];
  let scanned = 0;
  const walk = (dir: string, rel: string): void => {
    if (out.length >= max || scanned > 6000) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (out.length >= max) return;
      if (HIDDEN_DIRS.has(name) || name === '.guardian') continue;
      const path = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = lstatSync(join(dir, name));
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(join(dir, name), path);
        continue;
      }
      if (!st.isFile() || st.size > 400_000 || !SEARCH_EXT.test(name) || isLocked(path, project)) continue;
      scanned++;
      let content: string;
      try {
        content = readFileSync(join(dir, name), 'utf8');
      } catch {
        continue;
      }
      if (!content.toLowerCase().includes(needle)) continue;
      const lines = content.split('\n');
      for (let i = 0; i < lines.length && out.length < max; i++) {
        if (lines[i]!.toLowerCase().includes(needle)) out.push({ path, line: i + 1, text: lines[i]!.trim().slice(0, 220) });
      }
    }
  };
  walk(project.root, '');
  return out;
}

/**
 * Recorre los archivos de código del proyecto (mismas exclusiones y bloqueos que la búsqueda).
 * `visit` devuelve false para detener el recorrido.
 */
export function forEachCodeFile(project: GuardianProject, visit: (path: string, content: string) => boolean | void, maxFiles = 6000): void {
  let scanned = 0;
  let stop = false;
  const walk = (dir: string, rel: string): void => {
    if (stop) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (stop) return;
      if (HIDDEN_DIRS.has(name) || name === '.guardian') continue;
      const path = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = lstatSync(join(dir, name));
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(join(dir, name), path);
        continue;
      }
      if (!st.isFile() || st.size > 400_000 || !SEARCH_EXT.test(name) || isLocked(path, project)) continue;
      if (++scanned > maxFiles) {
        stop = true;
        return;
      }
      let content: string;
      try {
        content = readFileSync(join(dir, name), 'utf8');
      } catch {
        continue;
      }
      if (visit(path, content) === false) stop = true;
    }
  };
  walk(project.root, '');
}

export function referencedFiles(project: GuardianProject, text: string, already: string[] = [], max = 20): { path: string; content: string }[] {
  const have = new Set(already.map((p) => normalizePath(p)));
  const out: { path: string; content: string }[] = [];
  for (const m of text.matchAll(REF_RE)) {
    if (out.length >= max) break;
    const raw = normalizePath(m[1]!).replace(/^\.\//, '');
    if (have.has(raw)) continue;
    have.add(raw);
    // Ruta parcial («src/app/x.ts» dentro de un monorepo) o solo el nombre: se busca en el proyecto.
    const candidate = resolveProjectPath(project, raw) ?? raw;
    if (candidate !== raw && have.has(candidate)) continue;
    have.add(candidate);
    try {
      const { abs, rel } = resolveInside(project.root, candidate);
      if (isLocked(rel, project) || !existsSync(abs)) continue;
      const st = statSync(abs);
      if (!st.isFile() || st.size > 300_000) continue;
      const buf = readFileSync(abs);
      if (looksBinary(buf)) continue;
      out.push({ path: rel, content: buf.toString('utf8') });
    } catch {
      /* ruta inválida o fuera del proyecto */
    }
  }
  return out;
}
