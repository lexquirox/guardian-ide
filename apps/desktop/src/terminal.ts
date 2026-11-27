import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { AuditLog, auditFile, redactSecrets } from '@guardian/core';

/**
 * Procesos de la terminal de Guardian.
 *
 * - Cada comando ya pasó por classifyCommand y por el permiso de la persona (main.ts).
 * - Se ejecuta en la carpeta del proyecto con el shell de la persona y su PATH real.
 * - La salida pasa por la redacción de secretos ANTES de llegar a la interfaz.
 * - Administrador: macOS usa el diálogo del sistema (osascript … with administrator
 *   privileges) y Linux pkexec; Guardian nunca ve la contraseña.
 * - Sin TTY: los programas a pantalla completa se bloquean antes (classifyCommand).
 */
export type TermEvent =
  | { id: string; type: 'data'; text: string; stream: 'out' | 'err' }
  | { id: string; type: 'exit'; code: number | null; signal?: string; durationMs: number; note?: string };

interface Proc {
  child: ChildProcess;
  root: string;
  command: string;
  admin: boolean;
  started: number;
  bytes: number;
}

const MAX_PROCS = 4;
const MAX_OUTPUT = 2_000_000;
const procs = new Map<string, Proc>();
let emit: (e: TermEvent) => void = () => undefined;
let cachedPath: string | undefined;

export function onTermEvent(cb: (e: TermEvent) => void): void {
  emit = cb;
}

function userShell(): string {
  if (process.platform === 'win32') return process.env['ComSpec'] ?? 'cmd.exe';
  return process.env['SHELL'] || '/bin/zsh';
}

/** PATH de la sesión de la persona (nvm, Homebrew…): una app abierta desde el Finder no lo hereda. */
export function loginPath(): string {
  if (cachedPath) return cachedPath;
  cachedPath = process.env['PATH'] ?? '/usr/bin:/bin';
  if (process.platform === 'win32') return cachedPath;
  try {
    const r = spawnSync(userShell(), ['-ilc', 'printf "__GPATH__%s__GPATH__" "$PATH"'], { encoding: 'utf8', timeout: 5000 });
    const m = /__GPATH__(.*?)__GPATH__/.exec(r.stdout ?? '');
    if (m?.[1]) cachedPath = m[1];
  } catch {
    /* PATH por defecto */
  }
  return cachedPath;
}

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: loginPath(), FORCE_COLOR: '1', CLICOLOR_FORCE: '1', TERM: 'xterm-256color' };
  // Variables internas de Guardian/Electron: no se filtran a los comandos.
  for (const k of Object.keys(env)) if (/^(GUARDIAN_|ELECTRON_)/.test(k)) delete env[k];
  return env;
}

function quoteSh(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function audit(root: string, data: Record<string, unknown>): void {
  try {
    new AuditLog(auditFile(root)).append('terminal.command', 'terminal', data);
  } catch {
    /* la auditoría no debe impedir trabajar */
  }
}

/** Arranca un comando ya autorizado. Devuelve su id. */
export function startCommand(root: string, cwdAbs: string, command: string, admin: boolean): string {
  if (procs.size >= MAX_PROCS) throw new Error(`Ya hay ${MAX_PROCS} comandos en marcha. Detén alguno primero.`);
  if (!statSync(cwdAbs).isDirectory()) throw new Error('La carpeta no existe.');
  const id = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  let child: ChildProcess;
  if (!admin) {
    child =
      process.platform === 'win32'
        ? spawn(userShell(), ['/d', '/s', '/c', command], { cwd: cwdAbs, env: childEnv(), windowsHide: true })
        : spawn(userShell(), ['-c', command], { cwd: cwdAbs, env: childEnv(), detached: true });
  } else if (process.platform === 'darwin') {
    // El comando va como argumento (sin interpolarlo en AppleScript). El sistema pide la contraseña.
    const script = `export PATH=${quoteSh(loginPath())}; cd ${quoteSh(cwdAbs)} && ( ${command} ) 2>&1`;
    child = spawn('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'do shell script (item 1 of argv) with administrator privileges', '-e', 'end run', script], { detached: true });
  } else if (process.platform === 'linux') {
    const script = `export PATH=${quoteSh(loginPath())}; cd ${quoteSh(cwdAbs)} && ${command}`;
    child = spawn('pkexec', ['/bin/sh', '-c', script], { detached: true, env: childEnv() });
  } else {
    throw new Error('En Windows, abre una terminal como administrador para este comando.');
  }

  const p: Proc = { child, root, command, admin, started: Date.now(), bytes: 0 };
  procs.set(id, p);
  for (const stream of ['out', 'err'] as const) {
    const src = stream === 'out' ? child.stdout : child.stderr;
    const dec = new StringDecoder('utf8');
    let pending = '';
    let flushTimer: NodeJS.Timeout | undefined;
    const send = (text: string) => {
      if (!text) return;
      if (p.bytes > MAX_OUTPUT) return;
      p.bytes += text.length;
      const clean = redactSecrets(text).text;
      emit({ id, type: 'data', stream, text: p.bytes > MAX_OUTPUT ? `${clean}\n… salida recortada (más de 2 MB).\n` : clean });
    };
    // Por líneas, para que la redacción vea cada secreto completo; lo que queda (un
    // "¿continuar? (s/n)") se envía a los 120 ms.
    src?.on('data', (buf: Buffer) => {
      pending += dec.write(buf);
      const cut = pending.lastIndexOf('\n');
      if (cut >= 0) {
        send(pending.slice(0, cut + 1));
        pending = pending.slice(cut + 1);
      }
      clearTimeout(flushTimer);
      if (pending) flushTimer = setTimeout(() => { send(pending); pending = ''; }, 120);
    });
    src?.on('end', () => {
      clearTimeout(flushTimer);
      send(pending + dec.end());
      pending = '';
    });
  }
  child.on('error', (err) => {
    emit({ id, type: 'data', stream: 'err', text: `${err.message}\n` });
  });
  child.on('close', (code, signal) => {
    procs.delete(id);
    const durationMs = Date.now() - p.started;
    let note: string | undefined;
    if (admin && code !== 0 && process.platform === 'darwin') note = 'Si cancelaste la contraseña de administrador, el comando no se ejecutó.';
    emit({ id, type: 'exit', code, signal: signal ?? undefined, durationMs, note });
    audit(root, { phase: 'exit', id, command, admin, code, signal, durationMs });
  });
  return id;
}

export function sendInput(id: string, text: string): boolean {
  const p = procs.get(id);
  if (!p || p.admin || !p.child.stdin?.writable) return false;
  p.child.stdin.write(text.endsWith('\n') ? text : `${text}\n`);
  return true;
}

export function killCommand(id: string): boolean {
  const p = procs.get(id);
  if (!p?.child.pid) return false;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.child.pid), '/T', '/F']);
    else process.kill(-p.child.pid, 'SIGTERM');
  } catch {
    p.child.kill('SIGTERM');
  }
  return true;
}

export function killAll(): void {
  for (const id of [...procs.keys()]) killCommand(id);
}

export function runningIds(): string[] {
  return [...procs.keys()];
}
