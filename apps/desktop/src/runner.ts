import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { AuditLog, auditFile, diagnoseRun, missingDependencies, versionConflicts, portArgs, type RunFix, type RunIssue } from '@guardian/core';

/**
 * Ejecuta un script del package.json del proyecto (npm run dev/start/serve…) con un clic.
 * - Solo scripts que existen en el package.json, por nombre; sin shell en macOS/Linux.
 * - Logs en vivo (sin colores ANSI), detección de la URL local y comprobación de que
 *   responde ANTES de cargar la vista previa (evita ERR_CONNECTION_REFUSED).
 * - Diagnóstico de bloqueos con soluciones; las que ejecutan comandos las autoriza la
 *   persona (el diálogo lo muestra main.ts) y quedan en la auditoría.
 */
export interface RunState {
  running: boolean;
  /** Tarea en curso: el script o una solución autorizada (npm install…). */
  task?: 'script' | 'fix';
  script?: string;
  url?: string;
  /** La URL respondió: la vista previa ya puede cargarse. */
  ready?: boolean;
  startedAt?: string;
  exitCode?: number | null;
  port?: number;
  /** URL de cada web cuando hay varias (scripts/dev.mjs antepone [nombre] a cada línea). */
  webs?: { name: string; url: string }[];
  log: string[];
  issues: RunIssue[];
}

const PREFERRED = ['dev', 'start', 'serve', 'preview', 'start:dev', 'dev:web', 'ionic:serve'];
const MAX_LINES = 600;
const URL_RE = /(https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\d{1,3}(?:\.\d{1,3}){3}):\d{2,5}[^\s'"]*)/i;
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

let child: ChildProcess | undefined;
let root = '';
let state: RunState = { running: false, log: [], issues: [] };
let notify: (s: RunState) => void = () => undefined;
let timer: NodeJS.Timeout | undefined;
let probe: NodeJS.Timeout | undefined;

function scriptsOf(dir: string): Record<string, string> {
  try {
    return (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
  } catch {
    return {};
  }
}

function refreshIssues(): void {
  if (!root) return;
  state.issues = diagnoseRun({
    log: state.log,
    running: state.running,
    exitCode: state.exitCode,
    script: state.script,
    command: state.script ? scriptsOf(root)[state.script] : undefined,
    url: state.url,
    ready: state.ready,
    elapsedMs: state.startedAt ? Date.now() - Date.parse(state.startedAt) : 0,
    hasNodeModules: existsSync(join(root, 'node_modules')),
    missingDeps: state.running ? undefined : missingDependencies(root),
    conflicts: state.running ? undefined : versionConflicts(root),
  });
}

function emit(): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    refreshIssues();
    notify(snapshot());
  }, 150);
}

export function onRunUpdate(cb: (s: RunState) => void): void {
  notify = cb;
}

export function snapshot(): RunState {
  return { ...state, log: state.log.slice(-MAX_LINES), issues: [...state.issues] };
}

export function listScripts(dir: string): { name: string; command: string }[] {
  if (!existsSync(join(dir, 'package.json'))) return [];
  const scripts = scriptsOf(dir);
  const names = Object.keys(scripts).filter((n) => /^[\w:.-]{1,60}$/.test(n) && !/^(pre|post)/.test(n));
  names.sort((a, b) => {
    const ia = PREFERRED.indexOf(a);
    const ib = PREFERRED.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
  return names.map((name) => ({ name, command: String(scripts[name]).slice(0, 300) }));
}

function push(text: string): void {
  for (const raw of text.replace(ANSI_RE, '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line) continue;
    state.log.push(line);
    if (state.task === 'script') {
      // «[web-negocio] ➜ Local: http://localhost:4201/» → una web por parte.
      const w = /^\[([\w.-]+)\].*?Local:\s+(https?:\/\/\S+)/.exec(line);
      if (w && w[1] !== 'api') {
        const url = w[2]!.replace('0.0.0.0', 'localhost').replace(/[.,;)]+$/, '');
        state.webs = [...(state.webs ?? []).filter((x) => x.name !== w[1]), { name: w[1]!, url }];
      }
    }
    if (!state.url && state.task === 'script') {
      const m = URL_RE.exec(line);
      if (m) {
        state.url = m[1]!.replace('0.0.0.0', 'localhost').replace(/[.,;)]+$/, '');
        startProbe();
      }
    }
  }
  if (state.log.length > MAX_LINES * 2) state.log = state.log.slice(-MAX_LINES);
  emit();
}

/** Comprueba que la URL responde (cualquier código HTTP) antes de mostrar la vista previa. */
function startProbe(): void {
  clearInterval(probe);
  const target = state.url;
  if (!target) return;
  let u: URL;
  try {
    u = new URL(target);
  } catch {
    return;
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) {
    state.ready = true;
    return;
  }
  state.ready = false;
  probe = setInterval(() => {
    if (!state.running || state.url !== target) return clearInterval(probe);
    const req = request({ host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port, path: '/', method: 'HEAD', timeout: 1500 }, (res) => {
      res.resume();
      if (!state.ready) {
        state.ready = true;
        push(`Guardian: ${target} responde (${res.statusCode}). Vista previa lista.`);
      }
      clearInterval(probe);
    });
    req.on('error', () => emit()); // aún no acepta conexiones: se reintenta
    req.on('timeout', () => req.destroy());
    req.end();
  }, 1000);
}

function spawnNpm(dir: string, args: string[], extraEnv: Record<string, string> = {}): ChildProcess {
  const win = process.platform === 'win32';
  return spawn(win ? 'npm.cmd' : 'npm', args, {
    cwd: dir,
    env: { ...process.env, BROWSER: 'none', FORCE_COLOR: '0', NG_CLI_ANALYTICS: 'false', ...extraEnv },
    detached: !win,
    shell: win, // en Windows npm es un .cmd; los argumentos están validados
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function attach(proc: ChildProcess, onExit?: (code: number | null) => void): void {
  child = proc;
  proc.stdout?.on('data', (d: Buffer) => push(d.toString()));
  proc.stderr?.on('data', (d: Buffer) => push(d.toString()));
  proc.on('error', (e) => {
    push(`No se pudo ejecutar: ${(e as Error).message}`);
    state.running = false;
    emit();
  });
  proc.on('exit', (code) => {
    if (child !== proc) return;
    state.running = false;
    state.exitCode = code;
    child = undefined;
    clearInterval(probe);
    push(code === 0 ? 'Proceso terminado correctamente.' : `Proceso terminado (código ${code ?? 'señal'})`);
    onExit?.(code);
  });
}

export function startScript(dir: string, name: string, opts: { port?: number } = {}): RunState {
  if (!listScripts(dir).some((s) => s.name === name)) throw new Error(`El script "${name}" no existe en package.json.`);
  if (opts.port !== undefined && (!Number.isInteger(opts.port) || opts.port < 1024 || opts.port > 65535)) throw new Error('Puerto inválido (1024–65535).');
  stopScript();
  root = dir;
  // Antes de arrancar: si faltan dependencias (p. ej. la API se creó sin instalar), no se
  // ejecuta a ciegas; se muestra la causa con «Instalar dependencias» (con tu permiso).
  const missing = existsSync(join(dir, 'node_modules')) ? missingDependencies(dir) : ['node_modules'];
  if (missing.length) {
    state = {
      running: false,
      task: 'script',
      script: name,
      startedAt: new Date().toISOString(),
      exitCode: null,
      log: [`$ npm run ${name}`, `Guardian: faltan dependencias sin instalar (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? '…' : ''}). Instálalas antes de ejecutar.`],
      issues: [],
    };
    emit();
    return snapshot();
  }
  const extra = opts.port ? portArgs(scriptsOf(dir)[name], opts.port) : { args: [], env: {} };
  state = { running: true, task: 'script', script: name, port: opts.port, startedAt: new Date().toISOString(), log: [`$ npm run ${name}${extra.args.length ? ` ${extra.args.join(' ')}` : ''}`], issues: [] };
  attach(spawnNpm(dir, ['run', name, ...extra.args], extra.env));
  audit(dir, 'project.run', { script: name, port: opts.port });
  emit();
  return snapshot();
}

/**
 * Ejecuta una solución YA AUTORIZADA por la persona (main.ts muestra el diálogo).
 * Solo comandos conocidos: npm install y npm install <paquete>.
 */
export function runFix(dir: string, fix: RunFix, then?: () => void): RunState {
  const args = fix.kind === 'install' ? ['install'] : fix.kind === 'install-package' && fix.pkg && /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(fix.pkg) ? ['install', fix.pkg] : undefined;
  if (!args) throw new Error('Solución no permitida.');
  stopScript();
  root = dir;
  const script = state.script;
  state = { running: true, task: 'fix', script, startedAt: new Date().toISOString(), log: [...state.log.slice(-40), '', `$ npm ${args.join(' ')}   (autorizado por ti)`], issues: [] };
  attach(spawnNpm(dir, args), (code) => {
    if (code === 0 && then) then();
  });
  emit();
  return snapshot();
}

export function audit(dir: string, type: 'project.run' | 'run.permission', data: Record<string, unknown>): void {
  try {
    new AuditLog(auditFile(dir)).append(type, 'run', data);
  } catch {
    /* la auditoría no debe impedir ejecutar */
  }
}

export function stopScript(): RunState {
  const proc = child;
  clearInterval(probe);
  if (proc?.pid) {
    try {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F']);
      else process.kill(-proc.pid, 'SIGTERM');
    } catch {
      proc.kill('SIGTERM');
    }
    state.log.push('Deteniendo…');
  }
  child = undefined;
  state.running = false;
  emit();
  return snapshot();
}
