import { BrowserWindow, session } from 'electron';
import type { RemoteRunDto, RunPreviewDto } from '@guardian/contracts';
import type { RunState } from './runner.js';

/**
 * Vista de la app desde el teléfono: la app corre en la computadora (localhost), así que el
 * teléfono no puede abrirla. Guardian la carga en una ventana invisible a tamaño de teléfono y
 * envía una captura. Solo URLs locales de la ejecución en curso; sin acceso a Node ni a Guardian.
 */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
let busy = false;

/** Estado de la ejecución para el teléfono (sin el log completo). */
export function remoteRun(st: RunState): RemoteRunDto {
  const webs = st.webs?.length ? st.webs : st.url ? [{ name: 'App', url: st.url }] : [];
  return {
    running: st.running && st.task === 'script',
    ready: !!st.ready,
    script: st.script,
    startedAt: st.startedAt,
    webs,
    issues: st.issues.map((i) => ({
      id: i.id,
      severity: i.severity,
      title: i.title,
      detail: i.detail,
      evidence: i.evidence,
      task: i.fixes.find((f) => f.task && f.kind !== 'chat')?.task,
    })),
  };
}

/** Comprueba que la URL pedida pertenece a una web de la ejecución en curso. */
export function allowedPreviewUrl(st: RunState, raw: unknown, path: unknown): string {
  if (!(st.running && st.task === 'script')) throw new Error('La app no se está ejecutando: pulsa Ejecutar en la computadora.');
  if (typeof raw !== 'string' || raw.length > 300) throw new Error('URL inválida.');
  const base = new URL(raw);
  const known = remoteRun(st).webs.map((w) => new URL(w.url).origin);
  if (!LOCAL_HOSTS.has(base.hostname) || !known.includes(base.origin)) throw new Error('Solo se pueden ver las webs de la ejecución en curso.');
  const p = typeof path === 'string' && path.trim() ? path.trim() : '/';
  if (p.length > 200 || !p.startsWith('/') || p.startsWith('//')) throw new Error('Ruta inválida: debe empezar con /.');
  const u = new URL(p, base.origin);
  if (u.origin !== base.origin) throw new Error('Ruta inválida.');
  return u.toString();
}

/**
 * Una sola ventana invisible reutilizada para todas las capturas. Crear y destruir ventanas
 * offscreen cada pocos segundos (la vista «Auto» del teléfono) puede tumbar el proceso
 * principal de Electron: ahora se crea una vez, se reutiliza y se cierra tras 3 min sin uso,
 * siempre fuera de cualquier callback de red y sin emulación de dispositivo.
 */
let shotWin: BrowserWindow | undefined;
let idleTimer: NodeJS.Timeout | undefined;
const IDLE_MS = 3 * 60_000;

function previewWindow(width: number, height: number): BrowserWindow {
  if (shotWin && !shotWin.isDestroyed()) {
    shotWin.setContentSize(width, height);
    return shotWin;
  }
  const ses = session.fromPartition('guardian-phone-preview');
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setUserAgent(MOBILE_UA);
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, session: ses, backgroundThrottling: false, spellcheck: false },
  });
  win.webContents.setFrameRate(5);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, to) => {
    try {
      if (!LOCAL_HOSTS.has(new URL(to).hostname)) e.preventDefault();
    } catch {
      e.preventDefault();
    }
  });
  win.webContents.on('render-process-gone', () => {
    shotWin = undefined;
    if (!win.isDestroyed()) setTimeout(() => !win.isDestroyed() && win.close(), 0);
  });
  win.on('closed', () => {
    if (shotWin === win) shotWin = undefined;
  });
  shotWin = win;
  return win;
}

function scheduleIdleClose(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const w = shotWin;
    shotWin = undefined;
    if (w && !w.isDestroyed()) w.close();
  }, IDLE_MS);
}

/** Cierra la ventana de capturas (al salir de la app). */
export function closePreviewWindow(): void {
  if (idleTimer) clearTimeout(idleTimer);
  const w = shotWin;
  shotWin = undefined;
  if (w && !w.isDestroyed()) w.destroy();
}

export async function capturePreview(url: string, size: { width?: unknown; height?: unknown } = {}): Promise<RunPreviewDto> {
  const width = clamp(size.width, 320, 480, 390);
  const height = clamp(size.height, 568, 1000, 844);
  if (busy) throw new Error('Ya se está generando una vista; espera un momento.');
  busy = true;
  // Fuera del callback de red que trajo la petición (el mensaje del relay).
  await new Promise((r) => setImmediate(r));
  try {
    const win = previewWindow(width, height);
    const wc = win.webContents;
    await withTimeout(win.loadURL(url), 20_000, 'La app tardó demasiado en cargar.');
    // Tiempo para que Angular pinte y lleguen los datos de la API.
    await new Promise((r) => setTimeout(r, 1500));
    if (win.isDestroyed()) throw new Error('La vista se cerró: vuelve a intentarlo.');
    const img = await wc.capturePage({ x: 0, y: 0, width, height });
    if (img.isEmpty()) throw new Error('La captura salió vacía: vuelve a intentarlo.');
    return { image: `data:image/jpeg;base64,${img.toJPEG(78).toString('base64')}`, url, width, height, at: new Date().toISOString() };
  } finally {
    busy = false;
    scheduleIdleClose();
  }
}

function clamp(v: unknown, min: number, max: number, def: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(min, v))) : def;
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e: unknown) => (clearTimeout(t), reject(e instanceof Error ? e : new Error(String(e)))),
    );
  });
}
