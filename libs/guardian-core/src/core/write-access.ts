import { accessSync, constants, existsSync, lstatSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

/**
 * Permisos de escritura del proyecto. Al abrirlo, Guardian comprueba que puede escribir
 * donde aplica cambios (código, .guardian, node_modules, .git). Si algo pertenece a otro
 * usuario —típico tras un `sudo npm install`— o es de solo lectura, lo dice ANTES de
 * aplicar y propone el comando exacto. Guardian nunca usa sudo por su cuenta: el comando
 * de administrador pasa por el diálogo de permiso y macOS pide la contraseña (Guardian no
 * la ve ni la guarda).
 */

export interface BlockedPath {
  /** Ruta relativa al proyecto ('.' = la carpeta del proyecto). */
  path: string;
  kind: 'file' | 'dir';
  /** Pertenece a otro usuario (p. ej. root): hace falta administrador. */
  foreign: boolean;
  owner?: string;
  /** Cuántos elementos agrupa (si es una carpeta que reúne varios archivos bloqueados). */
  count?: number;
  /** Salida generada (dist, build, logs, correos de prueba…): no impide cambiar el código. */
  generated?: boolean;
}

export interface WriteFix {
  label: string;
  command: string;
  admin: boolean;
}

export interface WriteAccessDto {
  ok: boolean;
  /** Elementos revisados. */
  checked: number;
  /** Rutas sin permiso de escritura (las más altas: si una carpeta falla, no se listan sus hijos). */
  blocked: BlockedPath[];
  /** Hay rutas de otro usuario: los cambios requieren permisos de administrador. */
  needsAdmin: boolean;
  /** Todo lo bloqueado es salida generada: puedes seguir cambiando el código. */
  onlyGenerated: boolean;
  /** Elementos bloqueados en total (antes de agrupar). */
  total: number;
  fixes: WriteFix[];
  truncated?: boolean;
}

/** Carpetas que no se recorren por dentro (se revisan solo ellas mismas). */
const SHALLOW = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.angular', '.nx', '.turbo', '.next', 'out', 'android', 'ios']);
const MAX_ENTRIES = 6000;
const MAX_DEPTH = 6;
/** Bloqueados que se reúnen antes de agrupar (el comando sale de aquí, no de la lista mostrada). */
const MAX_COLLECT = 5000;
/** Entradas que se muestran y van en el comando tras agrupar. */
const MAX_GROUPS = 12;
/** La terminal de Guardian acepta comandos de hasta 4000 caracteres: el comando debe caber holgado. */
const MAX_COMMAND = 3000;

/** Carpetas y archivos que se generan al compilar o ejecutar: no son código que Guardian cambie. */
const GENERATED_DIRS = new Set(['dist', 'build', 'out', 'coverage', 'tmp', 'temp', '.angular', '.nx', '.turbo', '.next', '.nuxt', '.cache', '.parcel-cache', 'var', 'logs', 'log', 'storage', 'uploads']);
export function isGeneratedPath(rel: string): boolean {
  const parts = rel.split('/');
  const name = parts.at(-1) ?? '';
  return parts.some((p) => GENERATED_DIRS.has(p)) || /\.(tsbuildinfo|log)$/.test(name);
}

const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.');

/**
 * Agrupa: si varios bloqueados comparten carpeta (y son del mismo tipo: de otro usuario o de solo
 * lectura), se reportan como esa carpeta. Sube de nivel hasta que quepan en MAX_GROUPS.
 */
export function groupBlocked(items: BlockedPath[]): BlockedPath[] {
  let list: BlockedPath[] = items.map((b) => ({ ...b, count: b.count ?? 1 }));
  for (let round = 0; round < 8; round++) {
    const groups = new Map<string, BlockedPath[]>();
    for (const b of list) {
      const key = `${b.foreign ? 'f' : 'r'}|${parentOf(b.path)}`;
      groups.set(key, [...(groups.get(key) ?? []), b]);
    }
    const next: BlockedPath[] = [];
    for (const [key, g] of groups) {
      const parent = key.slice(2);
      // Solo se junta lo que de verdad comparte carpeta (nunca la raíz del proyecto entera).
      // Primera pasada: solo archivos sueltos de una misma carpeta (3 o más). Si aun así son
      // demasiados, se sube de nivel con lo que haya.
      const many = round === 0 ? g.filter((x) => x.kind === 'file').length >= 3 && g.every((x) => x.kind === 'file') : g.length >= 2 || list.length > MAX_GROUPS;
      if (parent !== '.' && many) {
        next.push({
          path: parent,
          kind: 'dir',
          foreign: g[0]!.foreign,
          owner: g[0]!.owner,
          count: g.reduce((n, b) => n + (b.count ?? 1), 0),
          generated: g.every((b) => b.generated),
        });
      } else next.push(...g);
    }
    // Una carpeta agrupada absorbe a sus descendientes ya listados.
    next.sort((a, b) => a.path.length - b.path.length);
    const kept: BlockedPath[] = [];
    for (const b of next) {
      const parent = kept.find((k) => k.kind === 'dir' && k.foreign === b.foreign && (b.path === k.path || b.path.startsWith(`${k.path}/`)));
      if (parent) parent.count = (parent.count ?? 1) + (b.path === parent.path ? 0 : (b.count ?? 1));
      else kept.push(b);
    }
    const changed = kept.length !== list.length;
    list = kept.sort((a, b) => a.path.localeCompare(b.path));
    if (round > 0 && (list.length <= MAX_GROUPS || !changed)) break;
    if (round === 0 && list.length <= MAX_GROUPS) break;
  }
  return list;
}

function writable(abs: string): boolean {
  try {
    accessSync(abs, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function ownerName(uid: number): string {
  if (uid === 0) return 'root';
  try {
    if (uid === process.getuid?.()) return userInfo().username;
  } catch {
    /* sin información de usuario */
  }
  return `uid ${uid}`;
}

function quote(p: string): string {
  return `"${p.replace(/(["\\$`])/g, '\\$1')}"`;
}

/** Revisa la carpeta del proyecto y lo que Guardian o npm necesitan modificar. */
export function writeAccess(root: string): WriteAccessDto {
  const base = resolve(root);
  const uid = process.getuid?.();
  const blocked: BlockedPath[] = [];
  let checked = 0;
  let truncated = false;

  const visit = (abs: string, depth: number): void => {
    if (checked >= MAX_ENTRIES) {
      truncated = true;
      return;
    }
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    checked++;
    const rel = relative(base, abs) || '.';
    const isDir = st.isDirectory();
    const foreign = uid !== undefined && st.uid !== uid;
    const name0 = abs.split(sep).pop() ?? '';
    // Si tienes permiso (por grupo o ACL), no se reporta aunque el dueño sea otro: lo que cuenta es
    // poder escribir. Excepción: node_modules y .git ajenos, donde npm y git crean archivos mezclados.
    if (!writable(abs) || (foreign && isDir && (name0 === 'node_modules' || name0 === '.git'))) {
      if (blocked.length < MAX_COLLECT) blocked.push({ path: rel, kind: isDir ? 'dir' : 'file', foreign, owner: foreign ? ownerName(st.uid) : undefined, generated: isGeneratedPath(rel) });
      else truncated = true;
      return;
    }
    if (!isDir || depth >= MAX_DEPTH) return;
    const name = abs.split(sep).pop() ?? '';
    let entries: string[];
    try {
      entries = readdirSync(abs);
    } catch {
      return;
    }
    if (depth > 0 && SHALLOW.has(name)) {
      // Solo lo que npm y git tocan siempre.
      for (const e of ['.bin', '.package-lock.json', '.vite', 'index', 'objects', 'refs', 'HEAD']) if (entries.includes(e)) visit(join(abs, e), MAX_DEPTH);
      return;
    }
    for (const e of entries) visit(join(abs, e), depth + 1);
  };
  visit(base, 0);

  const user = (() => {
    try {
      return userInfo().username;
    } catch {
      return '';
    }
  })();
  const grouped = groupBlocked(blocked);
  const foreign = grouped.filter((b) => b.foreign);
  const readonly = grouped.filter((b) => !b.foreign);
  // Comando corto y legible: carpetas agrupadas, y si aun así es largo, la carpeta del proyecto entera.
  const cmd = (prefix: string, list: BlockedPath[]) => {
    const c = `${prefix} ${list.map((b) => quote(b.path)).join(' ')}`;
    return c.length <= MAX_COMMAND ? c : `${prefix} .`;
  };
  const fixes: WriteFix[] = [];
  if (foreign.length && user && /^[a-z_][\w.-]*$/i.test(user)) {
    fixes.push({ label: 'Devolverte la propiedad de estos archivos (pide tu contraseña de administrador)', command: cmd(`sudo chown -R ${user}`, foreign), admin: true });
  }
  if (readonly.length) fixes.push({ label: 'Quitar el modo de solo lectura', command: cmd('chmod -R u+w', readonly), admin: false });
  return {
    ok: blocked.length === 0,
    checked,
    blocked: grouped,
    total: blocked.length,
    needsAdmin: foreign.length > 0,
    onlyGenerated: blocked.length > 0 && blocked.every((b) => b.generated),
    fixes,
    ...(truncated ? { truncated } : {}),
  };
}

/**
 * Archivos de una propuesta que no se podrían escribir: el archivo si existe, o la carpeta
 * existente más cercana si es nuevo. Devuelve rutas relativas.
 */
export function unwritableTargets(root: string, files: string[]): string[] {
  const base = resolve(root);
  const out: string[] = [];
  for (const f of files) {
    let abs = resolve(base, f);
    if (!abs.startsWith(base + sep)) continue;
    while (!existsSync(abs) && abs !== base) abs = dirname(abs);
    if (!writable(abs)) out.push(relative(base, abs) || '.');
  }
  return [...new Set(out)];
}
