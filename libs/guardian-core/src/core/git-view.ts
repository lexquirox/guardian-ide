import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
  | { kind: 'commit'; message: string; files: string[]; push?: boolean }
  | { kind: 'push' }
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
      if (status.upstream) return [['push']];
      if (!status.branch) throw new GitViewError('No estás en una rama.');
      return [['push', '-u', status.remotes.find((r) => r.name === 'origin')?.name ?? status.remotes[0]!.name, status.branch]];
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
      const cmds = [['add', '-A', '--', ...files], ['commit', '-m', message, '--', ...files]];
      if (action.push) cmds.push(...gitActionCommands({ kind: 'push' }, status));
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

/** runGitCommand sin bloquear (push/pull pueden tardar: la ventana sigue respondiendo). */
export function runGitCommandAsync(root: string, args: string[]): Promise<string> {
  return new Promise((ok, fail) => {
    execFile('git', args, { cwd: resolve(root), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }, (err, stdout, stderr) => {
      if (!err) return ok(String(stdout).trim());
      const text = `${stdout ?? ''}\n${stderr ?? ''}`.trim() || err.message;
      if (/could not read Username|Authentication failed|Permission denied \(publickey\)|terminal prompts disabled/i.test(text)) {
        return fail(new GitViewError('GitHub pidió iniciar sesión. Conéctate una vez con «gh auth login» (GitHub CLI) o configura tu llave SSH, y vuelve a intentarlo.'));
      }
      fail(new GitViewError(text.split('\n').slice(-6).join('\n')));
    });
  });
}
