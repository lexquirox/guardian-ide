import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Vista de Git del proyecto (como el panel de Git de WebStorm): cambios locales, historial,
 * detalle de cada commit y diffs. SOLO LECTURA: estas funciones nunca modifican el
 * repositorio. Las acciones (commit, push, pull, conectar GitHub) las ejecuta el escritorio
 * con tu permiso explícito (ver gitAction).
 *
 * Sin shell: git se llama con argumentos fijos; las rutas y hashes se validan antes.
 */

export class GitViewError extends Error {}

export interface GitFileChange {
  path: string;
  /** Ruta anterior si se renombró. */
  from?: string;
  /** A agregado · M modificado · D eliminado · R renombrado · U conflicto · ? sin seguimiento */
  status: 'A' | 'M' | 'D' | 'R' | 'U' | '?';
  staged: boolean;
  added?: number;
  removed?: number;
  binary?: boolean;
}

export interface GitRemote {
  name: string;
  url: string;
  /** owner/repo si es GitHub. */
  github?: string;
}

export interface GitStatus {
  repo: boolean;
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  changes: GitFileChange[];
  remotes: GitRemote[];
  /** Último commit (para el encabezado). */
  head?: { hash: string; subject: string; date: string };
  /**
   * La carpeta .guardian (datos de Guardian: auditoría, cadenas, respaldos…) no se muestra
   * entre los cambios ni entra en los commits. `tracked`: ya estaba en git (se puede sacar).
   */
  guardian?: { hidden: number; tracked: string[] };
  /** Carpetas generadas (cachés, compilados) que git ve porque no están en .gitignore. */
  generated?: { dir: string; files: number }[];
}

/** Carpeta generada por herramientas: nunca debería ir en git. */
const GENERATED = /(^|\/)(node_modules|\.angular|\.nx|\.turbo|\.next|\.nuxt|\.svelte-kit|\.cache|\.parcel-cache|\.vite|coverage|dist|dist-[\w-]+|out-tsc|build|tmp|\.tmp|\.DS_Store)(\/|$)/;

/** Agrupa los archivos sin seguimiento que viven en carpetas generadas. */
export function generatedDirs(changes: GitFileChange[]): { dir: string; files: number }[] {
  const by = new Map<string, number>();
  for (const c of changes) {
    if (c.status !== '?') continue;
    const m = GENERATED.exec(c.path);
    if (!m) continue;
    const dir = c.path.slice(0, m.index + m[0].length).replace(/\/$/, '');
    by.set(dir, (by.get(dir) ?? 0) + 1);
  }
  return [...by.entries()].map(([dir, files]) => ({ dir, files })).sort((a, b) => b.files - a.files);
}

/** Ruta dentro de una carpeta .guardian (en la raíz o en una subcarpeta del repositorio). */
export function isGuardianPath(path: string): boolean {
  return /(^|\/)\.guardian(\/|$)/.test(path);
}

export interface GitCommit {
  hash: string;
  short: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  subject: string;
  refs: string[];
  /** Commit hecho al aplicar una propuesta de Guardian. */
  guardian: boolean;
}

export interface GitCommitDetail extends GitCommit {
  body: string;
  files: GitFileChange[];
}

export interface DiffLine {
  kind: 'ctx' | 'add' | 'del';
  text: string;
  oldNo?: number;
  newNo?: number;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface GitDiff {
  path: string;
  from?: string;
  binary: boolean;
  /** Diff demasiado grande: se recortó. */
  truncated: boolean;
  added: number;
  removed: number;
  hunks: DiffHunk[];
}

const HASH = /^[0-9a-f]{7,40}$/i;
const MAX_DIFF_LINES = 4000;

function git(root: string, args: string[], opts: { allowFail?: boolean } = {}): string {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=off', '-c', 'color.ui=false', ...args], {
      cwd: resolve(root),
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
    });
  } catch (e) {
    if (opts.allowFail) return '';
    const msg = (e as { stderr?: string }).stderr?.toString().trim() || (e as Error).message;
    throw new GitViewError(msg.split('\n')[0] ?? 'git falló');
  }
}

const GIT_ENV = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' });

/** Igual que git(), sin bloquear el proceso (para el escritorio). */
function gitAsync(root: string, args: string[], opts: { allowFail?: boolean } = {}): Promise<string> {
  return new Promise((ok, fail) => {
    execFile('git', ['-c', 'core.quotepath=off', '-c', 'color.ui=false', ...args], { cwd: resolve(root), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 15_000, env: GIT_ENV() }, (err, stdout, stderr) => {
      if (!err) return ok(stdout);
      if (opts.allowFail) return ok('');
      const msg = String(stderr ?? '').trim() || err.message;
      fail(new GitViewError(msg.split('\n')[0] ?? 'git falló'));
    });
  });
}

/** Ruta relativa segura dentro del repositorio (sin .., sin absolutas, sin opciones). */
export function safeRepoPath(p: unknown): string {
  if (typeof p !== 'string' || !p || p.length > 1000) throw new GitViewError('Ruta inválida.');
  const n = p.replace(/\\/g, '/');
  if (n.startsWith('/') || n.startsWith('-') || /(^|\/)\.\.(\/|$)/.test(n) || n.includes('\0')) throw new GitViewError('Ruta inválida.');
  return n;
}

export function safeHash(h: unknown): string {
  if (typeof h !== 'string' || !HASH.test(h)) throw new GitViewError('Commit inválido.');
  return h;
}

/**
 * Raíz del repositorio y la ruta del proyecto dentro de él. Las rutas de git son relativas
 * a la raíz del repositorio; si el proyecto es una subcarpeta, `prefix` sirve para pasarlas
 * a rutas del proyecto.
 */
export function gitTop(root: string): { top: string; prefix: string } | undefined {
  const top = git(root, ['rev-parse', '--show-toplevel'], { allowFail: true }).trim();
  if (!top) return undefined;
  return { top, prefix: git(root, ['rev-parse', '--show-prefix'], { allowFail: true }).trim() };
}

export function isRepo(root: string): boolean {
  return git(root, ['rev-parse', '--is-inside-work-tree'], { allowFail: true }).trim() === 'true';
}

/** owner/repo de una URL de GitHub (https o ssh). */
export function githubSlug(url: string): string | undefined {
  const m = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : undefined;
}

function numstat(out: string): Map<string, { added?: number; removed?: number; binary?: boolean }> {
  const map = new Map<string, { added?: number; removed?: number; binary?: boolean }>();
  for (const line of out.split('\n')) {
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/.exec(line);
    if (!m) continue;
    // Renombres: «dir/{a => b}/x» o «a => b»: se toma el destino.
    let path = m[3]!;
    const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(path);
    if (brace) path = `${brace[1]}${brace[3]}${brace[4]}`.replace(/\/\//g, '/');
    else if (path.includes(' => ')) path = path.split(' => ')[1]!;
    map.set(path, m[1] === '-' ? { binary: true } : { added: Number(m[1]), removed: Number(m[2]) });
  }
  return map;
}

const STATUS_ARGS = ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'];
const GUARDIAN_LS = ['ls-files', '-z', '--', ':(glob)**/.guardian/**', ':(glob).guardian/**'];
const HEAD_ARGS = ['log', '-1', '--format=%H%x00%s%x00%cI'];

export function gitStatus(root: string): GitStatus {
  if (!isRepo(root)) return { repo: false, ahead: 0, behind: 0, changes: [], remotes: [] };
  const out = git(root, STATUS_ARGS);
  return parseStatus({
    status: out,
    remotes: git(root, ['remote', '-v'], { allowFail: true }),
    guardian: git(root, GUARDIAN_LS, { allowFail: true }),
    staged: git(root, ['diff', '--cached', '--numstat', '-M'], { allowFail: true }),
    work: git(root, ['diff', '--numstat', '-M'], { allowFail: true }),
    head: git(root, HEAD_ARGS, { allowFail: true }),
  });
}

/**
 * Igual que gitStatus, sin bloquear: las órdenes de git corren en paralelo y en segundo plano.
 * El escritorio usa esta versión para no congelar las ventanas mientras git trabaja.
 */
export async function gitStatusAsync(root: string): Promise<GitStatus> {
  if ((await gitAsync(root, ['rev-parse', '--is-inside-work-tree'], { allowFail: true })).trim() !== 'true') return { repo: false, ahead: 0, behind: 0, changes: [], remotes: [] };
  const [status, remotes, guardian, staged, work, head] = await Promise.all([
    gitAsync(root, STATUS_ARGS),
    gitAsync(root, ['remote', '-v'], { allowFail: true }),
    gitAsync(root, GUARDIAN_LS, { allowFail: true }),
    gitAsync(root, ['diff', '--cached', '--numstat', '-M'], { allowFail: true }),
    gitAsync(root, ['diff', '--numstat', '-M'], { allowFail: true }),
    gitAsync(root, HEAD_ARGS, { allowFail: true }),
  ]);
  return parseStatus({ status, remotes, guardian, staged, work, head });
}

function parseStatus(raw: { status: string; remotes: string; guardian: string; staged: string; work: string; head: string }): GitStatus {
  const out = raw.status;
  const st: GitStatus = { repo: true, ahead: 0, behind: 0, changes: [], remotes: parseRemotes(raw.remotes) };
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]!;
    if (!rec) continue;
    if (rec.startsWith('# branch.head ')) st.branch = rec.slice(14) === '(detached)' ? undefined : rec.slice(14);
    else if (rec.startsWith('# branch.upstream ')) st.upstream = rec.slice(18);
    else if (rec.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(rec);
      if (m) {
        st.ahead = Number(m[1]);
        st.behind = Number(m[2]);
      }
    } else if (rec.startsWith('1 ') || rec.startsWith('2 ')) {
      const f = rec.split(' ');
      const xy = f[1]!;
      const path = rec.startsWith('1 ') ? f.slice(8).join(' ') : f.slice(9).join(' ');
      const from = rec.startsWith('2 ') ? parts[++i] : undefined;
      const kind = (c: string): GitFileChange['status'] => (c === 'A' ? 'A' : c === 'D' ? 'D' : c === 'R' || c === 'C' ? 'R' : 'M');
      if (xy[0] !== '.') st.changes.push({ path, from, status: kind(xy[0]!), staged: true });
      if (xy[1] !== '.') st.changes.push({ path, from: xy[0] === '.' ? from : undefined, status: kind(xy[1]!), staged: false });
    } else if (rec.startsWith('u ')) {
      st.changes.push({ path: rec.split(' ').slice(10).join(' '), status: 'U', staged: false });
    } else if (rec.startsWith('? ')) {
      st.changes.push({ path: rec.slice(2), status: '?', staged: false });
    }
  }
  // Los datos de Guardian no son cambios tuyos: se ocultan (y se dice cuántos).
  const hidden = st.changes.filter((c) => isGuardianPath(c.path));
  st.changes = st.changes.filter((c) => !isGuardianPath(c.path));
  const tracked = [...new Set(raw.guardian.split('\0').filter(Boolean).map((f) => f.slice(0, f.indexOf('.guardian') + '.guardian'.length)))];
  st.guardian = { hidden: hidden.length, tracked };
  st.generated = generatedDirs(st.changes);
  // Conteo de líneas (+/−) de lo preparado y de lo no preparado.
  const staged = numstat(raw.staged);
  const work = numstat(raw.work);
  for (const c of st.changes) Object.assign(c, (c.staged ? staged : work).get(c.path) ?? {});
  const head = raw.head.trim();
  if (head) {
    const [hash, subject, date] = head.split('\0');
    st.head = { hash: hash!, subject: subject!, date: date! };
  }
  return st;
}

export function gitRemotes(root: string): GitRemote[] {
  return parseRemotes(git(root, ['remote', '-v'], { allowFail: true }));
}

function parseRemotes(text: string): GitRemote[] {
  const seen = new Map<string, GitRemote>();
  for (const line of text.split('\n')) {
    const m = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(line.trim());
    if (!m || seen.has(m[1]!)) continue;
    // Nunca se muestran credenciales embebidas en la URL (https://usuario:token@…).
    const url = m[2]!.replace(/\/\/[^/@]+@/, '//');
    seen.set(m[1]!, { name: m[1]!, url, github: githubSlug(url) });
  }
  return [...seen.values()];
}

const LOG_FORMAT = ['%H', '%h', '%P', '%an', '%ae', '%aI', '%s', '%D'].join('%x1f');

function parseCommit(rec: string): GitCommit {
  const [hash, short, parents, author, email, date, subject, refs] = rec.split('\x1f');
  return {
    hash: hash!,
    short: short!,
    parents: parents ? parents.split(' ').filter(Boolean) : [],
    author: author!,
    email: email!,
    date: date!,
    subject: subject!,
    refs: refs ? refs.split(', ').filter(Boolean) : [],
    guardian: /^guardian:/i.test(subject ?? ''),
  };
}

/** Historial (más reciente primero). `path`: solo los commits que tocan ese archivo. */
export function gitLog(root: string, opts: { limit?: number; skip?: number; path?: string; search?: string } = {}): GitCommit[] {
  if (!isRepo(root)) return [];
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const args = ['log', `--max-count=${limit}`, `--skip=${Math.max(opts.skip ?? 0, 0)}`, `--format=${LOG_FORMAT}%x1e`];
  if (opts.search) args.push('-i', `--grep=${opts.search.slice(0, 120)}`);
  args.push('--');
  if (opts.path) args.push(safeRepoPath(opts.path));
  const out = git(root, args, { allowFail: true });
  return out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map(parseCommit);
}

export function gitShow(root: string, hash: string): GitCommitDetail {
  const h = safeHash(hash);
  const head = git(root, ['show', '-s', `--format=${LOG_FORMAT}%x1f%b`, h]);
  const parts = head.split('\x1f');
  const commit = parseCommit(parts.slice(0, 8).join('\x1f'));
  const body = (parts[8] ?? '').trim();
  const isRoot = commit.parents.length === 0;
  const base = isRoot ? ['--root'] : [];
  const status = git(root, ['diff-tree', '--no-commit-id', '-r', '-M', '--name-status', '-z', ...base, h]);
  const stats = numstat(git(root, ['diff-tree', '--no-commit-id', '-r', '-M', '--numstat', ...base, h]));
  const files: GitFileChange[] = [];
  const tok = status.split('\0').filter((x) => x !== '');
  for (let i = 0; i < tok.length; i++) {
    const code = tok[i]!;
    const letter = code[0]!;
    if (letter === 'R' || letter === 'C') {
      const from = tok[++i]!;
      const path = tok[++i]!;
      files.push({ path, from, status: 'R', staged: true, ...stats.get(path) });
    } else {
      const path = tok[++i]!;
      files.push({ path, status: letter === 'A' ? 'A' : letter === 'D' ? 'D' : 'M', staged: true, ...stats.get(path) });
    }
  }
  return { ...commit, body, files };
}

/** Separa un diff unificado en bloques con números de línea antiguos y nuevos. */
export function parseUnifiedDiff(text: string, path: string): GitDiff {
  const diff: GitDiff = { path, binary: false, truncated: false, added: 0, removed: 0, hunks: [] };
  let hunk: DiffHunk | undefined;
  let oldNo = 0;
  let newNo = 0;
  let count = 0;
  for (const raw of text.split('\n')) {
    if (raw.startsWith('Binary files') || raw.startsWith('GIT binary patch')) diff.binary = true;
    if (raw.startsWith('rename from ')) diff.from = raw.slice(12);
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (h) {
      hunk = { header: raw, lines: [] };
      diff.hunks.push(hunk);
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      continue;
    }
    if (!hunk) continue;
    if (count >= MAX_DIFF_LINES) {
      diff.truncated = true;
      break;
    }
    if (raw.startsWith('+')) {
      hunk.lines.push({ kind: 'add', text: raw.slice(1), newNo: newNo++ });
      diff.added++;
    } else if (raw.startsWith('-')) {
      hunk.lines.push({ kind: 'del', text: raw.slice(1), oldNo: oldNo++ });
      diff.removed++;
    } else if (raw.startsWith(' ')) {
      hunk.lines.push({ kind: 'ctx', text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
    } else continue; // «\ No newline at end of file»
    count++;
  }
  return diff;
}

/**
 * Diff de un archivo: de un commit (`hash`), de lo preparado (`staged`) o de lo que
 * tienes sin preparar. Un archivo nuevo sin seguimiento se muestra entero como agregado.
 */
export function gitDiff(root: string, opts: { path: string; hash?: string; staged?: boolean; untracked?: boolean; context?: number }): GitDiff {
  const path = safeRepoPath(opts.path);
  const ctx = `-U${Math.min(Math.max(opts.context ?? 3, 0), 50)}`;
  let out: string;
  if (opts.hash) {
    const h = safeHash(opts.hash);
    const parents = git(root, ['rev-list', '--parents', '-n', '1', h]).trim().split(' ').slice(1);
    out = parents.length
      ? git(root, ['diff', ctx, '-M', '--no-ext-diff', `${h}^`, h, '--', path], { allowFail: true })
      : git(root, ['show', ctx, '--no-ext-diff', '--format=', h, '--', path], { allowFail: true });
    // Renombrado: el diff necesita también la ruta antigua.
    if (!out.trim() && parents.length) out = git(root, ['show', ctx, '-M', '--no-ext-diff', '--format=', h, '--', path], { allowFail: true });
  } else if (opts.untracked) {
    out = git(root, ['diff', ctx, '--no-index', '--no-ext-diff', '--', '/dev/null', path], { allowFail: true });
  } else {
    out = git(root, ['diff', ctx, '-M', '--no-ext-diff', ...(opts.staged ? ['--cached'] : []), '--', path], { allowFail: true });
  }
  return parseUnifiedDiff(out, path);
}

/** Contenido de un archivo en un commit (para revisarlo con los controles de Guardian). */
export function gitFileAt(root: string, hash: string, path: string): string {
  return git(root, ['show', `${safeHash(hash)}:${safeRepoPath(path)}`], { allowFail: true });
}

// ── Acciones (las ejecuta el escritorio con tu permiso) ─────────────────────

export type GitAction =
  | { kind: 'commit'; message: string; files: string[]; push?: boolean; remote?: string }
  | { kind: 'push'; remote?: string }
  | { kind: 'publish'; prefix: string; remote: string; branch: string; remoteBranch: string }
  | { kind: 'publish-join'; prefix: string; remote: string; branch: string; remoteBranch: string }
  | { kind: 'ignore'; dirs: string[] }
  | { kind: 'checkout'; branch: string; remote?: boolean }
  | { kind: 'new-branch'; name: string; from?: string }
  | { kind: 'checkout-rev'; ref: string }
  | { kind: 'pull' }
  | { kind: 'fetch' }
  | { kind: 'remote'; url: string }
  | { kind: 'init' }
  | { kind: 'untrack-guardian' };

/**
 * Comandos exactos de una acción (se muestran en el diálogo de permiso y se ejecutan
 * tal cual, sin shell). Valida mensaje, rutas y URL.
 */
export function gitActionCommands(action: GitAction, status: Pick<GitStatus, 'branch' | 'upstream' | 'remotes' | 'guardian'> & { changes?: GitFileChange[] }): string[][] {
  switch (action.kind) {
    case 'untrack-guardian': {
      // Deja de seguir .guardian (los archivos se quedan en tu disco) y la añade a .gitignore.
      const dirs = (status.guardian?.tracked ?? []).map(safeRepoPath);
      if (!dirs.length) throw new GitViewError('La carpeta .guardian ya no está en git.');
      // El commit no lleva rutas (con rutas, git volvería a tomar .guardian del disco): por eso
      // no puede haber otros cambios preparados que se colarían.
      if (status.changes?.some((c) => c.staged)) throw new GitViewError('Tienes cambios preparados (staged): haz su commit o quítalos antes de sacar .guardian de git.');
      return [['rm', '-r', '--cached', '-q', '--', ...dirs], ['add', '--', '.gitignore'], ['commit', '-m', 'Guardian: su carpeta .guardian deja de estar en git (queda en .gitignore)']];
    }
    case 'init':
      return [['init']];
    case 'fetch':
      return [['fetch', '--prune']];
    case 'pull':
      return [['pull', '--ff-only']];
    case 'push': {
      if (!status.remotes.length) throw new GitViewError('Conecta primero un repositorio remoto (GitHub).');
      if (status.upstream && !action.remote) return [['push']];
      if (!status.branch) throw new GitViewError('No estás en una rama.');
      // Sin rama remota asignada y con varios remotos, adivinar puede subir el repositorio
      // entero al remoto equivocado: se elige explícitamente.
      const remote = action.remote ?? (status.remotes.find((r) => r.name === 'origin') ?? (status.remotes.length === 1 ? status.remotes[0] : undefined))?.name;
      if (!remote) throw new GitViewError(`Esta rama no sigue a ningún remoto y hay ${status.remotes.length} (${status.remotes.map((r) => r.name).join(', ')}): elige a cuál subir.`);
      if (!status.remotes.some((r) => r.name === remote)) throw new GitViewError(`No existe el remoto «${remote}».`);
      return [['push', '-u', remote, status.branch]];
    }
    case 'publish': {
      // Monorepo que publica cada proyecto en su repositorio (git subtree split).
      const prefix = safeRepoPath(action.prefix).replace(/\/$/, '');
      const branch = safeRepoPath(action.branch);
      const rb = safeRepoPath(action.remoteBranch);
      if (!status.remotes.some((r) => r.name === action.remote)) throw new GitViewError(`No existe el remoto «${action.remote}».`);
      if (!/^[\w./-]+$/.test(branch) || !/^[\w./-]+$/.test(rb)) throw new GitViewError('Rama inválida.');
      return [['subtree', 'split', `--prefix=${prefix}`, '-b', branch], ['push', action.remote, `${branch}:${rb}`]];
    }
    case 'ignore':
    case 'publish-join':
      // ignore: lo hace ignoreDirs (escribe .gitignore). publish-join: planPublishJoin (sus pasos
      // dependen del remoto que se acaba de traer).
      return [];
    case 'checkout': {
      const b = safeRepoPath(action.branch);
      if (!/^[\w./-]+$/.test(b) || b.startsWith('-')) throw new GitViewError('Rama inválida.');
      if (!action.remote) return [['switch', b]];
      // Rama remota: se crea la local que la sigue (api/main → main si no existe, si no api-main).
      const local = b.split('/').slice(1).join('/');
      return [['switch', '--track', '-c', local, b]];
    }
    case 'new-branch': {
      const name = action.name.trim();
      // Nombre de rama válido para git (sin espacios, sin «..», sin empezar por «-»).
      if (!/^[\w][\w./-]{0,120}$/.test(name) || name.includes('..') || name.endsWith('/') || name.endsWith('.lock')) throw new GitViewError('Nombre de rama inválido: usa letras, números, «-», «_», «/» y «.» (p. ej. feat/nuevo-registro).');
      if (action.from) {
        const from = action.from.trim();
        if (!/^[\w][\w./-]{0,200}$/.test(from) || from.includes('..')) throw new GitViewError('Rama de origen inválida.');
        return [['switch', '-c', name, from]];
      }
      return [['switch', '-c', name]];
    }
    case 'checkout-rev': {
      const ref = action.ref.trim();
      if (!/^[\w][\w./^~-]{0,200}$/.test(ref) || ref.includes('..')) throw new GitViewError('Etiqueta o commit inválido (p. ej. v1.2.0 o 3f2a9c1).');
      return [['switch', '--detach', ref]];
    }
    case 'remote': {
      const url = action.url.trim();
      if (!/^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+?(\.git)?|git@github\.com:[\w.-]+\/[\w.-]+?(\.git)?)$/.test(url)) {
        throw new GitViewError('Usa la URL del repositorio de GitHub (https://github.com/usuario/repo o git@github.com:usuario/repo.git).');
      }
      return [status.remotes.some((r) => r.name === 'origin') ? ['remote', 'set-url', 'origin', url] : ['remote', 'add', 'origin', url]];
    }
    case 'commit': {
      const message = action.message.trim();
      if (!message) throw new GitViewError('Escribe el mensaje del commit.');
      if (message.length > 5000) throw new GitViewError('El mensaje es demasiado largo.');
      if (!action.files.length) throw new GitViewError('Elige al menos un archivo.');
      // Nunca entra la carpeta de Guardian, solo tus archivos.
      const files = action.files.map(safeRepoPath).filter((f) => !isGuardianPath(f));
      if (!files.length) throw new GitViewError('Los archivos elegidos son datos de Guardian (.guardian): no se guardan en git.');
      // Con muchos archivos la línea de comandos se pasa del límite del sistema (E2BIG): las rutas
      // van en un archivo temporal (--pathspec-from-file), una por entrada separada por NUL.
      let cmds: string[][];
      if (files.length > 50) {
        const list = join(mkdtempSync(join(tmpdir(), 'guardian-commit-')), 'archivos');
        writeFileSync(list, files.join('\0'));
        cmds = [
          ['add', '-A', `--pathspec-from-file=${list}`, '--pathspec-file-nul'],
          ['commit', '-m', message, `--pathspec-from-file=${list}`, '--pathspec-file-nul'],
        ];
      } else cmds = [['add', '-A', '--', ...files], ['commit', '-m', message, '--', ...files]];
      if (action.push) cmds.push(...gitActionCommands({ kind: 'push', remote: action.remote }, status));
      return cmds;
    }
  }
}

/** Ejecuta UNA orden de git ya autorizada (sin shell). Devuelve la salida para mostrarla. */
export function runGitCommand(root: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd: resolve(root),
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Sin pedir usuario/contraseña en una terminal invisible: si falta la sesión, falla con un mensaje claro.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    }).trim();
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message: string };
    const text = `${err.stdout ?? ''}\n${err.stderr ?? ''}`.trim() || err.message;
    if (/could not read Username|Authentication failed|Permission denied \(publickey\)|terminal prompts disabled/i.test(text)) {
      throw new GitViewError('GitHub pidió iniciar sesión. Conéctate una vez con «gh auth login» (GitHub CLI) o configura tu llave SSH, y vuelve a intentarlo.');
    }
    throw new GitViewError(text.split('\n').slice(-6).join('\n'));
  }
}

/** Añade carpetas (generadas) al .gitignore del repositorio. Devuelve las líneas nuevas. */
export function ignoreDirs(top: string, dirs: string[]): string[] {
  const file = join(resolve(top), '.gitignore');
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const have = new Set(current.split(/\r?\n/).map((l) => l.trim()));
  const add = [...new Set(dirs.map((d) => `/${safeRepoPath(d).replace(/\/$/, '')}/`))].filter((l) => !have.has(l) && !have.has(l.slice(1)));
  if (!add.length) return [];
  writeFileSync(file, `${current}${current && !current.endsWith('\n') ? '\n' : ''}\n# Generado (cachés y compilados): no va en git\n${add.join('\n')}\n`);
  return add;
}

/**
 * Monorepo que publica cada proyecto en su propio repositorio con «git subtree split»: ramas
 * locales que siguen a otro remoto (p. ej. split-api → api/main), con la carpeta que publican.
 */
export async function gitSplits(top: string): Promise<{ branch: string; remote: string; remoteBranch: string; prefix?: string }[]> {
  const out = await gitAsync(top, ['for-each-ref', '--format=%(refname:short)%00%(upstream:remotename)%00%(upstream:remoteref)', 'refs/heads'], { allowFail: true });
  const head = (await gitAsync(top, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).trim();
  const rows = out
    .split('\n')
    .map((l) => l.split('\0'))
    .filter((r) => r[0] && r[1] && r[0] !== head && /split|subtree|publish|publicar/i.test(r[0]!))
    .map((r) => ({ branch: r[0]!, remote: r[1]!, remoteBranch: r[2]!.replace(/^refs\/heads\//, '') }));
  if (!rows.length) return [];
  // Carpeta publicada: la que tiene en HEAD los mismos nombres que la raíz de la rama.
  const pkgs = (await gitAsync(top, ['ls-files', '--', '*package.json', '*/go.mod', '*/pyproject.toml', '*/Cargo.toml'], { allowFail: true }))
    .split('\n')
    .filter(Boolean)
    .map((f) => f.split('/').slice(0, -1).join('/'))
    .filter((d) => d && d.split('/').length <= 3 && !/node_modules/.test(d));
  const dirs = [...new Set(pkgs)];
  const names = async (ref: string) => new Set((await gitAsync(top, ['ls-tree', '--name-only', ref], { allowFail: true })).split('\n').filter(Boolean));
  const dirNames = new Map<string, Set<string>>();
  for (const d of dirs) dirNames.set(d, await names(`HEAD:${d}`));
  const result = [];
  for (const r of rows) {
    const mine = await names(r.branch);
    let best: { d: string; score: number } | undefined;
    for (const [d, set] of dirNames) {
      const inter = [...mine].filter((n) => set.has(n)).length;
      const score = inter / Math.max(1, new Set([...mine, ...set]).size);
      if (!best || score > best.score) best = { d, score };
    }
    result.push({ ...r, ...(best && best.score >= 0.6 ? { prefix: best.d } : {}) });
  }
  return result;
}

/** Añade la carpeta .guardian al .gitignore del repositorio (si no está). Devuelve si cambió. */
export function ignoreGuardianDir(top: string, dirs: string[] = ['.guardian']): boolean {
  const file = join(resolve(top), '.gitignore');
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const have = new Set(current.split(/\r?\n/).map((l) => l.trim()));
  const add = [...new Set(dirs.map((d) => `/${safeRepoPath(d).replace(/\/$/, '')}/`))].filter((l) => !have.has(l) && !have.has(l.slice(1)) && !have.has('.guardian/') && !have.has('.guardian'));
  if (!add.length) return false;
  writeFileSync(file, `${current}${current && !current.endsWith('\n') ? '\n' : ''}\n# Datos de Guardian (auditoría, cadenas, respaldos): no van en git\n${add.join('\n')}\n`);
  return true;
}

// ── Versiones sin bloqueo (el escritorio las usa para no congelar la ventana) ──

export async function gitTopAsync(root: string): Promise<{ top: string; prefix: string } | undefined> {
  const [top, prefix] = await Promise.all([gitAsync(root, ['rev-parse', '--show-toplevel'], { allowFail: true }), gitAsync(root, ['rev-parse', '--show-prefix'], { allowFail: true })]);
  return top.trim() ? { top: top.trim(), prefix: prefix.trim() } : undefined;
}

export async function gitLogAsync(root: string, opts: { limit?: number; skip?: number; path?: string; search?: string } = {}): Promise<GitCommit[]> {
  if ((await gitAsync(root, ['rev-parse', '--is-inside-work-tree'], { allowFail: true })).trim() !== 'true') return [];
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const args = ['log', `--max-count=${limit}`, `--skip=${Math.max(opts.skip ?? 0, 0)}`, `--format=${LOG_FORMAT}%x1e`];
  if (opts.search) args.push('-i', `--grep=${opts.search.slice(0, 120)}`);
  args.push('--');
  if (opts.path) args.push(safeRepoPath(opts.path));
  return (await gitAsync(root, args, { allowFail: true }))
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map(parseCommit);
}

export async function gitShowAsync(root: string, hash: string): Promise<GitCommitDetail> {
  const h = safeHash(hash);
  const head = await gitAsync(root, ['show', '-s', `--format=${LOG_FORMAT}%x1f%b`, h]);
  const parts = head.split('\x1f');
  const commit = parseCommit(parts.slice(0, 8).join('\x1f'));
  const base = commit.parents.length === 0 ? ['--root'] : [];
  const [status, numbers] = await Promise.all([
    gitAsync(root, ['diff-tree', '--no-commit-id', '-r', '-M', '--name-status', '-z', ...base, h]),
    gitAsync(root, ['diff-tree', '--no-commit-id', '-r', '-M', '--numstat', ...base, h]),
  ]);
  return { ...commit, body: (parts[8] ?? '').trim(), files: parseNameStatus(status, numstat(numbers)) };
}

function parseNameStatus(status: string, stats: Map<string, { added?: number; removed?: number; binary?: boolean }>): GitFileChange[] {
  const files: GitFileChange[] = [];
  const tok = status.split('\0').filter((x) => x !== '');
  for (let i = 0; i < tok.length; i++) {
    const letter = tok[i]![0]!;
    if (letter === 'R' || letter === 'C') {
      const from = tok[++i]!;
      const path = tok[++i]!;
      files.push({ path, from, status: 'R', staged: true, ...stats.get(path) });
    } else {
      const path = tok[++i]!;
      files.push({ path, status: letter === 'A' ? 'A' : letter === 'D' ? 'D' : 'M', staged: true, ...stats.get(path) });
    }
  }
  return files;
}

export async function gitDiffAsync(root: string, opts: { path: string; hash?: string; staged?: boolean; untracked?: boolean; context?: number }): Promise<GitDiff> {
  const path = safeRepoPath(opts.path);
  const ctx = `-U${Math.min(Math.max(opts.context ?? 3, 0), 50)}`;
  let out: string;
  if (opts.hash) {
    const h = safeHash(opts.hash);
    const parents = (await gitAsync(root, ['rev-list', '--parents', '-n', '1', h])).trim().split(' ').slice(1);
    out = parents.length
      ? await gitAsync(root, ['diff', ctx, '-M', '--no-ext-diff', `${h}^`, h, '--', path], { allowFail: true })
      : await gitAsync(root, ['show', ctx, '--no-ext-diff', '--format=', h, '--', path], { allowFail: true });
    if (!out.trim() && parents.length) out = await gitAsync(root, ['show', ctx, '-M', '--no-ext-diff', '--format=', h, '--', path], { allowFail: true });
  } else if (opts.untracked) {
    out = await gitAsync(root, ['diff', ctx, '--no-index', '--no-ext-diff', '--', '/dev/null', path], { allowFail: true });
  } else {
    out = await gitAsync(root, ['diff', ctx, '-M', '--no-ext-diff', ...(opts.staged ? ['--cached'] : []), '--', path], { allowFail: true });
  }
  return parseUnifiedDiff(out, path);
}

export function gitFileAtAsync(root: string, hash: string, path: string): Promise<string> {
  return gitAsync(root, ['show', `${safeHash(hash)}:${safeRepoPath(path)}`], { allowFail: true });
}

/**
 * Quita el progreso que imprime git (subtree split: «1/ 371 (0) [0]2/ 371 (1) [0]…»; push:
 * «Counting objects: 45% (…)\r») para que el aviso muestre solo lo que importa.
 */
export function cleanGitOutput(text: string): string {
  return text
    .replace(/(?:\d+\/\s*\d+\s+\(\d+\)\s+\[\d+\]\s*)+/g, '')
    .split('\n')
    .map((l) => l.split('\r').pop() ?? '')
    .filter((l) => !/^(?:remote: )?(?:Enumerating|Counting|Compressing|Writing|Delta compression|Total \d|Resolving deltas)/.test(l.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** git con entrada estándar (p. ej. cat-file --batch-check). */
function gitInput(root: string, args: string[], input: string): Promise<string> {
  return new Promise((ok, fail) => {
    const p = spawn('git', args, { cwd: resolve(root), env: GIT_ENV() });
    let out = '';
    let err = '';
    const timer = setTimeout(() => p.kill(), 60_000);
    p.stdout.on('data', (c: Buffer) => (out += c.toString('utf8')));
    p.stderr.on('data', (c: Buffer) => (err += c.toString('utf8')));
    p.on('error', (e) => {
      clearTimeout(timer);
      fail(e);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) ok(out);
      else fail(new GitViewError(err.trim().split('\n')[0] || 'git falló'));
    });
    p.stdin.end(input);
  });
}

export interface PublishJoinPlan {
  action: Extract<GitAction, { kind: 'publish-join' }>;
  /** Último commit del remoto (lo que ya está publicado). */
  remoteTip: string;
  /** Commit de tu proyecto cuya carpeta es idéntica a lo publicado. */
  mainline: string;
  mainlineSubject: string;
  /** Commits del remoto que tu rama publicada no tiene. */
  remoteOnly: number;
  /** Lo que se muestra en el permiso (los pasos que se ejecutan). */
  shown: string[];
}

/**
 * Publicar falló porque el remoto «divergió»: suele pasar cuando la historia del proyecto se
 * reescribió (p. ej. al sacar .guardian de git) después de publicar. Si el código que está en el
 * remoto es idéntico al de algún commit de tu proyecto, no hay nada que traer: basta con unir las
 * dos historias (un commit de unión con las marcas de git subtree, sin cambiar ningún archivo) y
 * volver a publicar. Así la subida es un fast-forward y nada se fuerza ni se pierde. Si el remoto
 * tiene código que tu proyecto no tiene, devuelve el motivo y no se une nada.
 */
export async function planPublishJoin(top: string, a: Extract<GitAction, { kind: 'publish-join' | 'publish' }>): Promise<PublishJoinPlan | { reason: string }> {
  const prefix = safeRepoPath(a.prefix).replace(/\/$/, '');
  const branch = safeRepoPath(a.branch);
  const rb = safeRepoPath(a.remoteBranch);
  if (!/^[\w./-]+$/.test(branch) || !/^[\w./-]+$/.test(rb) || !/^[\w.-]+$/.test(a.remote)) throw new GitViewError('Rama o remoto inválido.');
  await runGitCommandAsync(top, ['fetch', a.remote, `+refs/heads/${rb}:refs/remotes/${a.remote}/${rb}`]);
  const remoteTip = (await gitAsync(top, ['rev-parse', '--verify', `refs/remotes/${a.remote}/${rb}^{commit}`])).trim();
  const remoteTree = (await gitAsync(top, ['rev-parse', `${remoteTip}^{tree}`])).trim();
  const head = (await gitAsync(top, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).trim();
  if (!head || head === 'HEAD') return { reason: 'No estás en una rama: cambia a la rama de tu proyecto antes de publicar.' };
  const commits = (await gitAsync(top, ['rev-list', '--max-count=5000', 'HEAD', '--', prefix])).split('\n').filter(Boolean);
  const trees = (await gitInput(top, ['cat-file', '--batch-check=%(objectname)'], commits.map((c) => `${c}:${prefix}`).join('\n') + '\n')).split('\n');
  const i = trees.findIndex((t) => t.trim() === remoteTree);
  if (i < 0) {
    return { reason: `${a.remote}/${rb} tiene código que tu proyecto no tiene. Revísalo antes de publicar (por ejemplo con «git subtree pull --prefix=${prefix} ${a.remote} ${rb}»); Guardian no lo une solo para no perder nada.` };
  }
  const mainline = commits[i]!;
  const mainlineSubject = (await gitAsync(top, ['log', '-1', '--format=%s', mainline])).trim();
  const remoteOnly = Number((await gitAsync(top, ['rev-list', '--count', `${branch}..${remoteTip}`], { allowFail: true })).trim()) || 0;
  const action = { kind: 'publish-join' as const, prefix, remote: a.remote, branch, remoteBranch: rb };
  return {
    action,
    remoteTip,
    mainline,
    mainlineSubject,
    remoteOnly,
    shown: [
      `git commit-tree HEAD^{tree} -p HEAD -p ${remoteTip.slice(0, 12)}   (unión sin cambiar archivos: git-subtree-mainline ${mainline.slice(0, 12)})`,
      `git update-ref HEAD <unión>`,
      `git subtree split --prefix=${prefix}`,
      `git branch -f ${branch} <split>`,
      `git push ${a.remote} ${branch}:${rb}`,
    ],
  };
}

/** Ejecuta el plan: une las historias (sin cambiar archivos), vuelve a sacar la carpeta y sube sin forzar. */
export async function runPublishJoin(top: string, plan: PublishJoinPlan): Promise<string[]> {
  const { prefix, remote, branch, remoteBranch } = plan.action;
  const out: string[] = [];
  const head = (await gitAsync(top, ['rev-parse', 'HEAD'])).trim();
  const tree = (await gitAsync(top, ['rev-parse', 'HEAD^{tree}'])).trim();
  const message = `Guardian: une el historial ya publicado de ${prefix} (${remote}/${remoteBranch})\n\nNo cambia ningún archivo: solo enlaza la historia publicada para que la próxima publicación\nno diverja.\n\ngit-subtree-dir: ${prefix}\ngit-subtree-mainline: ${plan.mainline}\ngit-subtree-split: ${plan.remoteTip}\n`;
  const join = (await runGitCommandAsync(top, ['commit-tree', tree, '-p', head, '-p', plan.remoteTip, '-m', message])).trim();
  if (!/^[0-9a-f]{40}$/.test(join)) throw new GitViewError('No se pudo crear el commit de unión.');
  // Solo si HEAD no cambió mientras tanto.
  await runGitCommandAsync(top, ['update-ref', '-m', 'guardian: une el historial publicado', 'HEAD', join, head]);
  out.push(`Unión creada: ${join.slice(0, 12)} (tus archivos no cambiaron).`);
  const split = /^[0-9a-f]{40}$/m.exec(await runGitCommandAsync(top, ['subtree', 'split', `--prefix=${prefix}`]))?.[0];
  if (!split) throw new GitViewError('git subtree split no devolvió un commit.');
  await runGitCommandAsync(top, ['branch', '-f', branch, split]);
  out.push(`${branch} → ${split.slice(0, 12)}`);
  out.push(await runGitCommandAsync(top, ['push', remote, `${branch}:${remoteBranch}`]));
  return out.filter(Boolean);
}

/** runGitCommand sin bloquear (push/pull pueden tardar: la ventana sigue respondiendo). */
export function runGitCommandAsync(root: string, args: string[]): Promise<string> {
  return new Promise((ok, fail) => {
    // subtree split recorre todo el historial: puede tardar minutos la primera vez.
    const timeout = args[0] === 'subtree' ? 15 * 60_000 : args[0] === 'push' || args[0] === 'pull' || args[0] === 'fetch' ? 5 * 60_000 : 120_000;
    execFile('git', args, { cwd: resolve(root), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }, (err, stdout, stderr) => {
      if (!err) return ok(cleanGitOutput(`${String(stdout).trim()}${args[0] === 'push' || args[0] === 'subtree' ? `\n${String(stderr).trim()}` : ''}`));
      const text = cleanGitOutput(`${stdout ?? ''}\n${stderr ?? ''}`) || err.message;
      if (/could not read Username|Authentication failed|Permission denied \(publickey\)|terminal prompts disabled/i.test(text)) {
        return fail(new GitViewError('El servidor de git pidió iniciar sesión. Para GitHub: «gh auth login». Para otro servidor (Gitea…): haz un push una vez desde la terminal para que el llavero guarde tu acceso, o usa una llave SSH. Luego vuelve a intentarlo.'));
      }
      if (/\[rejected\]|non-fast-forward|fetch first/i.test(text)) {
        return fail(new GitViewError(`El remoto tiene commits que tú no tienes (o la historia divergió): no se forzó nada. Trae los cambios primero o revisa la rama.\n${text.split('\n').slice(-4).join('\n')}`));
      }
      if (/command not found|not found: (node|npx|npm)|husky/i.test(text)) {
        return fail(new GitViewError(`Falló un gancho (hook) de git del repositorio: ${text.split('\n').slice(-4).join('\n')}`));
      }
      fail(new GitViewError(text.split('\n').slice(-6).join('\n')));
    });
  });
}
