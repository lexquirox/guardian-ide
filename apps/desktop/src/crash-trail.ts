import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, crashReporter } from 'electron';

/**
 * Rastro para diagnosticar cierres inesperados:
 * - crashReporter guarda el minidump en la carpeta de la app (sin enviarlo a ningún servidor).
 * - Cada acción relevante (métodos del teléfono, despliegues, base de datos…) se anota en
 *   logs/actividad.log con su hora, sin datos sensibles.
 * - Al arrancar, si la sesión anterior no se cerró bien, se anota y se avisa a la interfaz.
 */
let dir = '';
let marker = '';
let file = '';
export let previousCrash: { at: string; last: string[] } | undefined;
const recent: string[] = [];

export function startCrashTrail(): void {
  try {
    crashReporter.start({ uploadToServer: false, compress: true });
  } catch {
    /* sin crashpad */
  }
  dir = join(app.getPath('userData'), 'logs');
  mkdirSync(dir, { recursive: true });
  file = join(dir, 'actividad.log');
  marker = join(dir, 'sesion-abierta');
  if (existsSync(marker)) {
    previousCrash = { at: new Date().toISOString(), last: [] };
    trail('arranque', 'La sesión anterior terminó sin cerrarse bien (cierre inesperado).');
  }
  writeFileSync(marker, String(process.pid));
  trail('arranque', `Guardian ${app.getVersion()} · Electron ${process.versions.electron} · ${process.platform}`);
  process.on('uncaughtException', (e) => trail('error', `uncaughtException: ${e.stack ?? e.message}`));
  process.on('unhandledRejection', (e) => trail('error', `unhandledRejection: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
  app.on('render-process-gone', (_e, _wc, d) => trail('error', `render-process-gone: ${d.reason} (${d.exitCode})`));
  app.on('child-process-gone', (_e, d) => trail('error', `child-process-gone: ${d.type} ${d.reason} (${d.exitCode})`));
  app.on('will-quit', () => {
    trail('salida', 'Cierre normal.');
    try {
      unlinkSync(marker);
    } catch {
      /* ya no existe */
    }
  });
}

/** Anota un evento (sin secretos: solo nombres de acciones y mensajes cortos). */
export function trail(kind: string, text: string): void {
  const line = `${new Date().toISOString()} [${kind}] ${text.replace(/\s+/g, ' ').slice(0, 600)}`;
  recent.push(line);
  if (recent.length > 50) recent.shift();
  if (!file) return;
  try {
    if (existsSync(file) && statSync(file).size > 1_000_000) renameSync(file, join(dir, 'actividad.1.log'));
    appendFileSync(file, `${line}\n`);
  } catch {
    /* el rastro nunca debe romper la app */
  }
}

export function trailDir(): string {
  return dir;
}
