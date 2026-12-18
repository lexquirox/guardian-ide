import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IPty } from 'node-pty';

/**
 * Terminal real (pseudo-terminal), como la de WebStorm: varias pestañas, tu shell con su PATH,
 * programas interactivos (claude, vim, htop) y `sudo` con la contraseña escrita en la propia
 * terminal. A diferencia de la pestaña «Guardian», aquí los comandos no pasan por la revisión de
 * Guardian: es tu terminal. Si node-pty no está disponible (p. ej. un build de Linux sin el módulo
 * compilado), `available()` es false y la interfaz ofrece solo la terminal revisada por Guardian.
 */

type PtyModule = typeof import('node-pty');
let mod: PtyModule | null | undefined;
function load(): PtyModule | null {
  if (mod !== undefined) return mod;
  try {
    mod = createRequire(import.meta.url)('node-pty') as PtyModule;
  } catch {
    mod = null;
  }
  return mod;
}

export type PtyEvent = { id: string; type: 'data'; data: string } | { id: string; type: 'exit'; code: number };

const MAX = 12;
const sessions = new Map<string, IPty>();
let emit: (e: PtyEvent) => void = () => undefined;

export function onPtyEvent(fn: (e: PtyEvent) => void): void {
  emit = fn;
}

export function ptyAvailable(): boolean {
  return !!load();
}

function shell(): { file: string; args: string[] } {
  if (process.platform === 'win32') return { file: process.env.COMSPEC || 'powershell.exe', args: [] };
  // Shell de inicio de sesión: carga tu PATH, alias y prompt como en Terminal.app.
  return { file: process.env.SHELL || '/bin/zsh', args: ['-l'] };
}

export function ptyCreate(id: string, cwd: string, cols: number, rows: number): void {
  const pty = load();
  if (!pty) throw new Error('La terminal completa no está disponible en esta instalación.');
  if (!/^[\w-]{6,64}$/.test(id)) throw new Error('Id de terminal no válido.');
  if (sessions.has(id)) return;
  if (sessions.size >= MAX) throw new Error(`Máximo ${MAX} pestañas de terminal abiertas.`);
  const { file, args } = shell();
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Guardian' } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const p = pty.spawn(file, args, { name: 'xterm-256color', cols: clamp(cols, 20, 500), rows: clamp(rows, 5, 200), cwd, env });
  sessions.set(id, p);
  p.onData((data) => emit({ id, type: 'data', data }));
  p.onExit(({ exitCode }) => {
    sessions.delete(id);
    emit({ id, type: 'exit', code: exitCode });
  });
}

const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, Math.floor(Number(n) || a)));

export function ptyWrite(id: string, data: string): void {
  if (typeof data !== 'string' || data.length > 1_000_000) return;
  sessions.get(id)?.write(data);
}

export function ptyResize(id: string, cols: number, rows: number): void {
  try {
    sessions.get(id)?.resize(clamp(cols, 20, 500), clamp(rows, 5, 200));
  } catch {
    /* la sesión ya terminó */
  }
}

export function ptyKill(id: string): void {
  const p = sessions.get(id);
  if (!p) return;
  sessions.delete(id);
  try {
    p.kill();
  } catch {
    /* ya terminó */
  }
}

export function ptyKillAll(): void {
  for (const id of [...sessions.keys()]) ptyKill(id);
}

/** Guarda una imagen pegada en la terminal y devuelve su ruta (para pasársela a la IA o a un comando). */
export function savePastedImage(base64: string, mediaType: string): string {
  const ext = mediaType === 'image/jpeg' ? 'jpg' : mediaType === 'image/gif' ? 'gif' : mediaType === 'image/webp' ? 'webp' : 'png';
  if (!/^image\/(png|jpeg|gif|webp)$/.test(mediaType)) throw new Error('Solo imágenes PNG, JPG, GIF o WebP.');
  if (base64.length > 30_000_000) throw new Error('La imagen es demasiado grande.');
  const dir = join(tmpdir(), 'guardian-imagenes');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `captura-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`);
  writeFileSync(file, Buffer.from(base64, 'base64'), { mode: 0o600 });
  return file;
}
