import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';
import {
  app,
  BrowserWindow,
  dialog,
  powerMonitor,
  ipcMain,
  Menu,
  protocol,
  session,
  shell,
  utilityProcess,
  type IpcMainInvokeEvent,
  type UtilityProcess,
} from 'electron';
import { APP_ORIGIN, isAllowedMethod, isExternalEditor, isPlainJson, isSafeRelPath, safePreviewUrl, type ExternalEditor, type HostRequest, type HostResponse } from './ipc-contract.js';
import { deleteSecret, getSecret, setSecret } from './secret-store.js';
import { startCrashTrail, trail } from './crash-trail.js';
import { closeDeploy, deployCancel, deployCreateServer, deployCurrent, deployLayoutNow, deployList, deployPlanFor, deployRefreshServer, deployRemove, deployRollback, deployRun, deployRuns, deploySave, deploySetupScript, deploySummary, deployTest, deployRehearse, deployConfig, initDeploy, lastPublished } from './deploy.js';
import { closeAllDb, dbDatabases, dbDryRun, dbExec, dbList, dbMutate, dbQuery, dbRemove, dbRows, dbSave, dbTables, dbTest, dbTestDraft, dbTrace, initDbAdmin } from './db-admin.js';
import { RemoteLink, type RemoteSettings } from './remote.js';
import { TeamSync, type TeamStore } from './team-sync.js';
import type { TeamReviewDraft } from '@guardian/core';
import { audit as runAudit, createRunner, listScripts, onRunUpdate, runFix, snapshot as runSnapshot, startScript, stopScript, type Runner, type RunState } from './runner.js';
import { checkForUpdate, type UpdateInfo } from './updates.js';
import { allowedPreviewUrl, capturePreview, closePreviewWindow, remoteRun } from './preview-shot.js';
import { auditRun, auditRuns, auditStatus, cancelAudit, onAuditUpdate, startAudit } from './security-audit.js';
import { checkClaudeCode } from '@guardian/core/adapters/claude-code';
import { audit as termAudit, killAll as killTerminals, killCommand, onTermEvent, sendInput, startCommand } from './terminal.js';
import { onPtyEvent, ptyAvailable, ptyCreate, ptyKill, ptyKillAll, ptyList, ptyResize, ptyScreen, ptyWrite, savePastedImage } from './pty.js';
import { isTerminalAiMethod, terminalAiRemote } from './terminal-ai-remote.js';
import { AiSessionWatcher } from './ai-sessions.js';
import { addApiLink, apiLinkDir, ApiLinkError, readApiLinks, setApiLinkScript, ArchitectureError, AuditLog, checkProduction, auditFile, DesignSetupError, parseVaultRef, readKeychainSecret, classifyCommand, createApp, defaultRunApp, ensureRunSetup, findRunApps, gitActionCommands, planPublishJoin, runPublishJoin, type PublishJoinPlan, projectCardSummary, gitDiffAsync, gitFileAtAsync, gitLogAsync, gitShowAsync, gitStatusAsync, gitTopAsync, gitBranches, gitGraph, gitPullRequests, gitSplits, ignoreDirs, ignoreGuardianDir, projectScripts, runGitCommandAsync, uncommittedApplied, projectFinalReport, type GitAction, refreshRunLauncher, initProject, resolveRunApp, writeAccess, loadProject, resolveCd, resolveInside, redactSecrets } from '@guardian/core';
import { assertSafeBaseUrl, createProvider, presetOf, PROVIDER_PRESETS, regionBaseUrl, testProvider, type ProviderId } from '@guardian/core/adapters/providers';

/**
 * Las apps abiertas desde el Dock/escritorio heredan un PATH mínimo y no ven
 * herramientas instaladas desde la Terminal (claude, ollama, git…).
 */
function fixPath(): void {
  if (process.platform === 'win32') return;
  // Abrir una shell de inicio de sesión (nvm, oh-my-zsh…) puede tardar segundos: se usa el PATH
  // guardado la vez anterior y se actualiza en segundo plano. Solo la primera vez se espera.
  let cacheFile = '';
  try {
    cacheFile = join(app.getPath('userData'), 'login-path.txt');
  } catch {
    /* sin carpeta de datos todavía */
  }
  const cached = (() => {
    try {
      return cacheFile ? readFileSync(cacheFile, 'utf8').trim() : '';
    } catch {
      return '';
    }
  })();
  const shell = process.env.SHELL || '/bin/zsh';
  const args = ['-ilc', 'printf "__P__%s__P__" "$PATH"'];
  const save = (out: string): void => {
    const m = /__P__(.*)__P__/.exec(out);
    if (!m?.[1]) return;
    process.env.PATH = m[1];
    try {
      if (cacheFile && m[1] !== cached) writeFileSync(cacheFile, m[1]);
    } catch {
      /* sin caché: la próxima vez se espera de nuevo */
    }
  };
  if (cached) {
    process.env.PATH = cached;
    try {
      const child = spawn(shell, args, { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      child.stdout?.on('data', (d: Buffer) => (out += d.toString('utf8')));
      child.on('close', () => save(out));
      child.on('error', () => undefined);
      setTimeout(() => child.kill(), 10_000).unref();
    } catch {
      /* se mantiene el PATH guardado */
    }
    return;
  }
  try {
    save(spawnSync(shell, args, { encoding: 'utf8', timeout: 5000 }).stdout ?? '');
  } catch {
    /* se mantiene el PATH actual */
  }
}
fixPath();
startCrashTrail();

const here = dirname(fileURLToPath(import.meta.url));
const UI_DIR = app.isPackaged ? join(process.resourcesPath, 'ui') : resolve(here, '..', '..', 'ui', 'dist', 'desktop');

// CSP de la app: sin scripts externos ni eval; iframes solo para la vista previa (localhost / https).
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' https:",
  'frame-src http://localhost:* http://127.0.0.1:* https:',
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// ── Proceso de Guardian (aislado) ────────────────────────────────────────
let host: UtilityProcess | undefined;
let hostReady: Promise<void> | undefined;
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

function settingsFile(): string {
  return join(app.getPath('userData'), 'settings.json');
}
interface Settings {
  projectDir?: string;
  /** Proyectos abiertos antes (solo se reabren rutas elegidas por ti en el diálogo). */
  recent?: string[];
  llm?: { id: string; model?: string; baseUrl?: string };
  /** Control desde el teléfono (el secreto del equipo va cifrado en secret-store). */
  remote?: RemoteSettings;
}
function readSettings(): Settings {
  try {
    return JSON.parse(readFileSync(settingsFile(), 'utf8')) as Settings;
  } catch {
    return {};
  }
}
function writeSettings(patch: Partial<Settings>): void {
  writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), ...patch }), { mode: 0o600 });
}

/** Solo la clave del proveedor elegido viaja (en memoria) al proceso de Guardian. */
function keysFor(llm: Settings['llm']): Record<string, string> {
  const name = llm ? presetOf(llm.id).keyName : 'anthropic_api_key';
  const value = name ? getSecret(name) : undefined;
  return name && value ? { [name]: value } : {};
}

function startHost(projectDir: string): void {
  host?.kill();
  for (const p of pending.values()) p.reject(new Error('Guardian se reinició.'));
  pending.clear();

  host = utilityProcess.fork(join(here, 'guardian-host.js'), [], { serviceName: 'guardian-host', stdio: 'inherit' });
  const proc = host;
  hostReady = new Promise<void>((resolveReady, rejectReady) => {
    proc.on('message', (msg: HostResponse) => {
      if (msg.type === 'ready') return msg.ok ? resolveReady() : rejectReady(new Error(msg.error));
      const p = pending.get(msg.id);
      if (!p) return;
      clearTimeout(p.timer);
      pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.value);
      else p.reject(new Error(msg.error));
    });
    proc.on('exit', () => rejectReady(new Error('El proceso de Guardian terminó.')));
  });

  const init: HostRequest = {
    type: 'init',
    projectDir,
    dataDir: join(app.getPath('userData'), 'pgdata'),
    llm: readSettings().llm,
    keys: keysFor(readSettings().llm),
    version: app.getVersion(),
  };
  proc.postMessage(init);
}

async function callHost(method: string, args: unknown[]): Promise<unknown> {
  if (!host || !hostReady) throw new Error('Abre un proyecto (menú Archivo → Abrir proyecto…).');
  await hostReady;
  if (!isAllowedMethod(method)) throw new Error('Método no permitido.');
  const id = nextId++;
  return new Promise((resolveCall, rejectCall) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      rejectCall(new Error('Tiempo de espera agotado.'));
    }, 10 * 60_000);
    pending.set(id, { resolve: resolveCall, reject: rejectCall, timer });
    host!.postMessage({ type: 'call', id, method, args } satisfies HostRequest);
  });
}

let justInitialized: { path: string; stack: string[] } | undefined;

async function projectStatus(): Promise<{ path?: string; name?: string; ready: boolean; error?: string; initialized?: boolean; stack?: string[] }> {
  const path = readSettings().projectDir;
  if (!path || !hostReady) return { ready: false };
  try {
    await hostReady;
    const init = justInitialized?.path === path ? justInitialized : undefined;
    justInitialized = undefined;
    return { path, name: basename(path), ready: true, initialized: !!init, stack: init?.stack };
  } catch (e) {
    return { path, name: basename(path), ready: false, error: (e as Error).message };
  }
}

async function chooseProject(win?: BrowserWindow): Promise<void> {
  const r = await dialog.showOpenDialog(win ?? BrowserWindow.getFocusedWindow()!, {
    title: 'Abrir proyecto con carpeta .guardian',
    properties: ['openDirectory'],
  });
  const dir = r.filePaths[0];
  if (r.canceled || !dir) return;
  if (!existsSync(join(dir, '.guardian'))) {
    const answer = await dialog.showMessageBox(win ?? BrowserWindow.getFocusedWindow()!, {
      type: 'question',
      buttons: ['Preparar con Guardian', 'Cancelar'],
      defaultId: 0,
      cancelId: 1,
      message: `"${basename(dir)}" todavía no usa Guardian`,
      detail:
        'Guardian creará solo la carpeta .guardian/ (política de seguridad, configuración, plantillas y guías de reglas y diseño) y añadirá sus registros al .gitignore. Tu código no se modifica.\n\nDespués verás un diagnóstico de adecuación con las mejoras sugeridas.',
    });
    if (answer.response !== 0) return;
    const r = initProject(dir);
    justInitialized = { path: dir, stack: r.stack };
  }
  useProject(dir);
}

function useProject(dir: string): void {
  // Reabrir el proyecto que ya está abierto (p. ej. desde recientes o desde el teléfono) no debe
  // cerrar las terminales, ni a Claude trabajando en ellas, ni lo que está en ejecución.
  if (host && readSettings().projectDir === dir) {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('project:changed');
    return;
  }
  stopScript();
  stopApiRunners();
  killTerminals();
  aiSessions.finishAll();
  ptyKillAll();
  const recent = [dir, ...(readSettings().recent ?? []).filter((p) => p !== dir)].slice(0, 8);
  writeSettings({ projectDir: dir, recent });
  startHost(dir);
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('project:changed');
}

function recentProjects(): { path: string; name: string; available: boolean }[] {
  return (readSettings().recent ?? []).map((p) => ({ path: p, name: basename(p), available: existsSync(join(p, '.guardian')) }));
}

// ── IPC: solo desde la propia app ───────────────────────────────────────
function fromApp(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  return url.startsWith(`${APP_ORIGIN}/`);
}

// ── Control desde el teléfono (relay) ────────────────────────────────────
/** Direcciones de red actuales (cambian al moverte de red o al cambiar la IP). */
function networkSignature(): string {
  return Object.entries(networkInterfaces())
    .flatMap(([n, list]) => (list ?? []).filter((i) => !i.internal && i.family === 'IPv4').map((i) => `${n}:${i.address}`))
    .sort()
    .join('|');
}

const remote = new RemoteLink({
  call: (method, args) => {
    trail('telefono', method);
    return callHost(method, args);
  },
  local: (method, args, phoneLabel) => {
    trail('telefono', method);
    // La sesión de IA de la terminal, vista y dirigida desde el teléfono (solo si hay una IA activa).
    if (isTerminalAiMethod(method)) return terminalAi(method, args, phoneLabel);
    if (method === 'runState') return Promise.resolve(remoteRun(runSnapshot()));
    const phone = phoneLocal(method, args);
    if (phone) return phone;
    if (method === 'runPreview') {
      const [url, path, size] = args as [unknown, unknown, { width?: unknown; height?: unknown } | undefined];
      return capturePreview(allowedPreviewUrl(runSnapshot(), url, path), size ?? {});
    }
    return undefined;
  },
  info: async () => {
    const st = await projectStatus();
    return { name: st.name, path: st.path, ready: st.ready };
  },
  readSettings: () => readSettings().remote ?? {},
  writeSettings: (r) => writeSettings({ remote: r }),
  getSecret: () => getSecret('relay_device_secret'),
  setSecret: (v) => setSecret('relay_device_secret', v),
  notify: (st) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('remote:changed', st);
  },
  onTeam: (msg) => team.onMessage(msg),
  onReady: () => team.onReady(),
});

// ── Equipo: tareas compartidas con otros Guardian del mismo repo (solo metadatos por el relay) ──
const teamFile = () => join(app.getPath('userData'), 'team.json');
const team = new TeamSync({
  root: () => readSettings().projectDir ?? '',
  send: (m) => remote.sendTeam(m),
  connected: () => remote.connected(),
  ensureConnected: () => remote.ensureConnected(),
  getKey: () => getSecret('team_private_key'),
  setKey: (v) => setSecret('team_private_key', v),
  readStore: () => {
    try {
      return existsSync(teamFile()) ? (JSON.parse(readFileSync(teamFile(), 'utf8')) as TeamStore) : {};
    } catch {
      return {};
    }
  },
  writeStore: (s) => writeFileSync(teamFile(), JSON.stringify(s), { mode: 0o600 }),
  notify: (st) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('team:changed', st);
  },
  reviewWithAi: (input) => callHost('teamReview', [input]) as Promise<TeamReviewDraft>,
});
const teamHandlers: Record<string, (...a: unknown[]) => unknown> = {
  status: () => team.status(),
  setName: (n) => team.setName(String(n ?? '')),
  create: (n) => team.create(String(n ?? '')),
  invite: () => team.invite(),
  join: (c) => team.join(String(c ?? '')),
  leave: () => team.leave(),
  upsert: (t) => team.upsertTask((t ?? {}) as { title: string }),
  claim: (id, started) => team.claim(String(id ?? ''), started === true),
  release: (id) => team.release(String(id ?? '')),
  publish: (id, summary) => team.publish(String(id ?? ''), String(summary ?? '')),
  review: (id, result, notes, patchRef) => {
    if (result !== 'validated' && result !== 'improvement' && result !== 'rejected') throw new Error('Resultado inválido.');
    return team.review(String(id ?? ''), result, Array.isArray(notes) ? notes.map(String) : [], typeof patchRef === 'string' && patchRef ? patchRef : undefined);
  },
  aiReview: (id) => team.aiReview(String(id ?? '')),
  applyImprovement: (id, reviewer) => team.applyImprovement(String(id ?? ''), String(reviewer ?? '')),
  merge: (id) => team.merge(String(id ?? '')),
  adapt: (id) => team.adapt(String(id ?? '')),
};
ipcMain.handle('team:call', async (e, action: unknown, args: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const fn = typeof action === 'string' ? teamHandlers[action] : undefined;
  trail('equipo', String(action));
  if (!fn) throw new Error('Acción no permitida.');
  const list = Array.isArray(args) ? args : [];
  if (!isPlainJson(list, 100_000)) throw new Error('Datos inválidos.');
  return fn(...list);
});
// ── Teléfono: cambiar de proyecto y desplegar ───────────────────────────
// Proyecto: solo entre los recientes que abriste en la computadora (nunca una ruta nueva).
// Despliegue: solo si lo permitiste en Ajustes; el teléfono pide un resumen con un código
// de un solo uso (2 min), lo muestra, y al confirmarlo allí se despliega sin el diálogo de
// la computadora. Todo queda en la auditoría con «desde: telefono».
const phoneTokens = new Map<string, { id: string; action: 'deploy' | 'rollback'; root: string; exp: number }>();
const PHONE_TOKEN_MS = 2 * 60_000;

function phoneLocal(method: string, args: unknown[]): Promise<unknown> | undefined {
  switch (method) {
    case 'projectRecent': {
      const cur = (() => {
        try {
          return projectRoot();
        } catch {
          return undefined;
        }
      })();
      return Promise.resolve(recentProjects().map((r) => ({ ...r, current: r.path === cur })));
    }
    case 'projectOpenRecent': {
      const entry = recentProjects().find((r) => r.path === args[0]);
      if (!entry) return Promise.reject(new Error('Ese proyecto no está en los recientes de la computadora.'));
      if (!entry.available) return Promise.reject(new Error('La carpeta ya no existe o no tiene .guardian/.'));
      if (deployCurrent()) return Promise.reject(new Error('Hay un despliegue en curso: espera a que termine para cambiar de proyecto.'));
      useProject(entry.path);
      return projectStatus();
    }
    case 'deployList':
      return Promise.resolve(deployList());
    case 'deployRuns':
      return Promise.resolve(deployRuns());
    case 'deployCurrent':
      return Promise.resolve(deployCurrent() ?? null);
    case 'deployCancel':
      return Promise.resolve(deployCancel() ?? null);
    case 'deployPrepare': {
      if (!remote.allowsDeploy()) return Promise.reject(new Error('Desplegar desde el teléfono está desactivado. Actívalo en la computadora: Ajustes → Control desde el teléfono → «Permitir desplegar desde el teléfono».'));
      const id = String(args[0] ?? '');
      const action = args[1] === 'rollback' ? 'rollback' : 'deploy';
      if (deployCurrent()) return Promise.reject(new Error('Ya hay un despliegue en curso.'));
      try {
        const t = deployList().find((x) => x.id === id);
        if (!t) throw new Error('Ese destino ya no existe.');
        const sum =
          action === 'deploy'
            ? deploySummary(id)
            : { target: t.name, lines: ['Cambia el enlace current a la versión previa y recarga la API.'], production: { ready: true, score: 100, failing: [] }, warnings: [], okLabel: 'Revertir' };
        for (const [k, v] of phoneTokens) if (v.exp < Date.now()) phoneTokens.delete(k);
        const token = randomBytes(16).toString('hex');
        const exp = Date.now() + PHONE_TOKEN_MS;
        phoneTokens.set(token, { id, action, root: projectRoot(), exp });
        return Promise.resolve({ token, expiresAt: new Date(exp).toISOString(), action, targetId: id, ...sum });
      } catch (e) {
        return Promise.reject(e);
      }
    }
    case 'deployConfirm': {
      const token = String(args[0] ?? '');
      const p = phoneTokens.get(token);
      phoneTokens.delete(token);
      if (!remote.allowsDeploy()) return Promise.reject(new Error('Desplegar desde el teléfono está desactivado en la computadora.'));
      if (!p || p.exp < Date.now()) return Promise.reject(new Error('La confirmación venció: vuelve a pedir el resumen.'));
      if (p.root !== projectRoot()) return Promise.reject(new Error('Cambió el proyecto abierto: vuelve a pedir el resumen.'));
      return p.action === 'deploy' ? deployRun(p.id, { confirmedBy: 'telefono' }) : deployRollback(p.id, { confirmedBy: 'telefono' });
    }
    default:
      return undefined;
  }
}

ipcMain.handle('remote:allowDeploy', (e, on: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (typeof on !== 'boolean') throw new Error('Valor inválido.');
  return remote.setAllowDeploy(on);
});

ipcMain.handle('remote:status', (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return remote.status();
});
ipcMain.handle('remote:enable', (e, on: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (typeof on !== 'boolean') throw new Error('Valor inválido.');
  return remote.setEnabled(on);
});
ipcMain.handle('remote:relay', (e, url: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (typeof url !== 'string' || url.length > 300) throw new Error('URL inválida.');
  return remote.setRelay(url);
});
ipcMain.handle('remote:pair', (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return remote.pair();
});
ipcMain.handle('remote:revoke', (e, phoneId: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return remote.revoke(String(phoneId ?? ''));
});

ipcMain.handle('guardian:call', async (e, method: unknown, args: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (!isAllowedMethod(method)) throw new Error('Método no permitido.');
  if (!/^(pipelineStatus|listPending|taskJobs|taskJob|automationList|automationGet|progress|activity|health|chatList|chatGet|workspaceTree|workspaceRead|policy|production|designOverview|guardianVersions)$/.test(String(method))) trail('ui', String(method));
  if (!Array.isArray(args) || !isPlainJson(args, method === 'chatSend' || method === 'designSetup' ? 40_000_000 : method === 'designReferenceAdd' ? 6_000_000 : method === 'submitTask' || method === 'taskStart' ? 20_000_000 : method === 'workspaceWriteAsset' ? 3_000_000 : method === 'workspaceWrite' || method === 'workspaceDiagnose' || method === 'workspaceInspect' ? 12_000_000 : 2_000_000)) throw new Error('Argumentos inválidos.');
  return callHost(method, args);
});

// ── Abrir en un editor externo (VS Code, WebStorm) o mostrar en Finder ───
/** Ejecuta un CLI sin shell; si no existe, prueba la alternativa. */
function launch(cmd: string, args: string[], fallback?: () => void): void {
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => fallback?.());
  child.unref();
}

function openInEditor(editor: ExternalEditor, target: string, line?: number): void {
  const mac = process.platform === 'darwin';
  const win = process.platform === 'win32';
  const isFile = statSync(target).isFile();
  if (editor === 'finder') {
    // Mostrar, nunca ejecutar: así un archivo ejecutable no se lanza por accidente.
    shell.showItemInFolder(target);
    return;
  }
  if (editor === 'vscode') {
    const args = isFile && line ? ['-g', `${target}:${line}`] : [target];
    launch(win ? 'code.cmd' : 'code', args, () => {
      if (mac) launch('open', ['-a', 'Visual Studio Code', target]);
    });
    return;
  }
  // WebStorm: CLI "webstorm" (Toolbox o Tools → Create Command-line Launcher).
  const args = isFile && line ? ['--line', String(line), target] : [target];
  launch(win ? 'webstorm64.exe' : 'webstorm', args, () => {
    if (mac) launch('open', ['-na', 'WebStorm.app', '--args', ...args]);
  });
}

ipcMain.handle('editor:open', async (e, editor: unknown, rel: unknown, line: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (!isExternalEditor(editor)) throw new Error('Editor no permitido.');
  const root = readSettings().projectDir;
  if (!root) throw new Error('Abre un proyecto primero.');
  const relPath = rel === undefined || rel === '' ? '' : rel;
  if (!isSafeRelPath(relPath)) throw new Error('Ruta inválida.');
  const base = realpathSync(root);
  const target = resolve(base, relPath || '.');
  if (!existsSync(target)) throw new Error('El archivo no existe.');
  const real = realpathSync(target);
  if (real !== base && !real.startsWith(base + sep)) throw new Error('La ruta sale del proyecto.');
  const n = typeof line === 'number' && Number.isInteger(line) && line > 0 && line < 1e7 ? line : undefined;
  openInEditor(editor, real, n);
  return { ok: true };
});

ipcMain.handle('project:status', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return projectStatus();
});

// ── Ejecutar el proyecto (npm run …) ────────────────────────────────────
onRunUpdate((st) => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('run:update', st);
});

function projectRoot(): string {
  const root = readSettings().projectDir;
  if (!root) throw new Error('Abre un proyecto primero.');
  return root;
}

/** Carpeta de la app elegida: solo una de las detectadas en el proyecto (nunca una ruta arbitraria). */
function runAppDir(app: unknown): { dir: string; path: string; root: string } {
  const root = projectRoot();
  const r = resolveRunApp(root, typeof app === 'string' && app ? app : undefined);
  if (!r) throw new Error(typeof app === 'string' && app ? `La app «${app}» ya no está en el proyecto.` : 'Este proyecto no tiene package.json ni pubspec.yaml de Flutter.');
  return { dir: r.dir, path: r.app.path, root };
}

/** Apps del proyecto (cada carpeta con package.json) y la que conviene ejecutar por defecto. */
ipcMain.handle('run:apps', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const root = projectRoot();
  const apps = findRunApps(root);
  return { apps, default: defaultRunApp(apps, root)?.path };
});

ipcMain.handle('run:scripts', async (e, app: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return listScripts(runAppDir(app).dir);
});

ipcMain.handle('run:start', async (e, name: unknown, port: unknown, app: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (typeof name !== 'string') throw new Error('Script inválido.');
  const { dir, path, root: top } = runAppDir(app);
  const root = dir;
  if (path === '.') {
    try {
      refreshRunLauncher(top);
    } catch {
      /* sin arquitectura o sin permisos: se ejecuta tal cual */
    }
  }
  const cmd = listScripts(root).find((x) => x.name === name)?.command;
  // Flutter no usa npm: se muestra el comando real de flutter.
  const label = name.startsWith('flutter:') && cmd ? cmd : `npm run ${name}`;
  // Ejecutar la aplicación SIEMPRE pide permiso, cada vez.
  const granted = await askPermission(e, {
    message: `¿Ejecutar la aplicación con "${label}"?`,
    command: `${label}${cmd && label !== cmd ? `  →  ${cmd}` : ''}${typeof port === 'number' ? `  (puerto ${port})` : ''}`,
    cwd: root,
    warnings: ['Arranca un proceso en tu equipo que puede leer y escribir archivos del proyecto y abrir un puerto local.'],
    okLabel: 'Ejecutar la aplicación',
  });
  runAudit(top, 'run.permission', { command: label, app: path, issue: 'start', granted });
  if (!granted) return { ...runSnapshot(), log: [...runSnapshot().log, `Permiso denegado: ${label}`] };
  return startScript(root, name, { port: typeof port === 'number' ? port : undefined, top, app: path });
});

/**
 * Aplica una solución del diagnóstico. La UI solo dice CUÁL (issue + índice); el
 * comando sale del diagnóstico calculado aquí. Si ejecuta algo en tu equipo, Guardian
 * te pide permiso con un diálogo nativo y lo deja en la auditoría.
 */
ipcMain.handle('run:fix', async (e, issueId: unknown, index: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const st = runSnapshot();
  const { dir: root, path: appPath, root: top } = runAppDir(st.app);
  const issue = st.issues.find((i) => i.id === issueId);
  const fix = issue?.fixes[typeof index === 'number' ? index : -1];
  if (!issue || !fix) throw new Error('Esa solución ya no aplica.');
  if (fix.kind === 'port') {
    if (!st.script || !fix.port) throw new Error('Falta el script.');
    const ok = await askPermission(e, { message: `¿Ejecutar la aplicación en el puerto ${fix.port}?`, command: `npm run ${st.script} (puerto ${fix.port})`, cwd: root, warnings: [], okLabel: 'Ejecutar la aplicación' });
    runAudit(top, 'run.permission', { command: `npm run ${st.script}`, app: appPath, issue: issue.id, port: fix.port, granted: ok });
    if (!ok) return st;
    return startScript(root, st.script, { port: fix.port, top, app: appPath });
  }
  if (fix.kind !== 'install' && fix.kind !== 'install-package') throw new Error('Esta solución se aplica desde la interfaz.');
  const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
  const answer = await dialog.showMessageBox(win!, {
    type: 'warning',
    buttons: ['Permitir y ejecutar', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    message: 'Guardian necesita tu permiso para ejecutar un comando',
    detail: `Comando: ${fix.command}\nCarpeta: ${root}\n\nMotivo: ${issue.title}.\nDescarga paquetes de npm y modifica node_modules y package-lock.json. Queda registrado en la auditoría.${st.script ? `\n\nAl terminar se volverá a ejecutar "npm run ${st.script}".` : ''}`,
  });
  const granted = answer.response === 0;
  runAudit(top, 'run.permission', { command: fix.command, app: appPath, issue: issue.id, granted });
  if (!granted) return { ...st, log: [...st.log, `Permiso denegado: ${fix.command}`] };
  const script = st.script;
  return runFix(root, fix, script ? () => startScript(root, script, { top, app: appPath }) : undefined, { top, app: appPath });
});

// ── API vinculada: la API del app vive en otra carpeta y corre como un proceso propio ──
// El app y su API son dos procesos independientes (cada uno se inicia, detiene y
// diagnostica por separado) que forman un mismo producto. La carpeta la eliges tú con el
// diálogo del sistema; solo se ejecutan scripts de su package.json y siempre con permiso.
const apiRunners = new Map<string, Runner>();

function apiRunner(id: string): Runner {
  let r = apiRunners.get(id);
  if (!r) {
    r = createRunner();
    r.onUpdate((state) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('api:update', { id, state });
    });
    apiRunners.set(id, r);
  }
  return r;
}

function stopApiRunners(): void {
  for (const r of apiRunners.values()) r.stopScript();
  apiRunners.clear();
}

/** Vínculo de carpeta guardado en .guardian/api.yaml (nunca una ruta que mande la UI). */
function linkedApi(id: unknown): { id: string; name: string; dir: string; root: string; script?: string } {
  const root = projectRoot();
  const link = readApiLinks(root).find((l) => l.id === id);
  if (!link || link.kind !== 'folder') throw new Error('Esa API no es una carpeta conectada.');
  const dir = apiLinkDir(root, link);
  if (!existsSync(join(dir, 'package.json'))) throw new Error(`La carpeta de «${link.name}» ya no existe o no tiene package.json.`);
  return { id: link.id, name: link.name, dir, root, script: link.script };
}

ipcMain.handle('api:pickFolder', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const root = projectRoot();
  const win = BrowserWindow.fromWebContents(e.sender) ?? BrowserWindow.getFocusedWindow();
  const r = await dialog.showOpenDialog(win!, { title: 'Carpeta de la API que usa este app', buttonLabel: 'Conectar esta API', defaultPath: dirname(root), properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return { canceled: true };
  try {
    return { canceled: false, link: addApiLink(root, { kind: 'folder', path: r.filePaths[0] }) };
  } catch (err) {
    if (err instanceof ApiLinkError) throw new Error(err.message);
    throw err;
  }
});

/** APIs de carpeta conectadas (para Ejecutar): sin analizar el código ni consultar URLs. */
ipcMain.handle('api:links', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const root = projectRoot();
  return readApiLinks(root)
    .filter((l) => l.kind === 'folder')
    .map((l) => {
      const dir = apiLinkDir(root, l);
      const ok = existsSync(join(dir, 'package.json'));
      return { id: l.id, name: l.name, path: l.path, script: l.script, scripts: ok ? listScripts(dir).map((x) => x.name) : [], available: ok };
    });
});

ipcMain.handle('api:status', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const out: Record<string, RunState> = {};
  for (const [id, r] of apiRunners) out[id] = r.snapshot();
  return out;
});

ipcMain.handle('api:scripts', async (e, id: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return listScripts(linkedApi(id).dir);
});

ipcMain.handle('api:start', async (e, id: unknown, script: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const l = linkedApi(id);
  const name = typeof script === 'string' && script ? script : l.script;
  if (!name) throw new Error('Elige el script con el que se levanta la API.');
  const cmd = listScripts(l.dir).find((x) => x.name === name)?.command;
  if (!cmd) throw new Error(`El script «${name}» no existe en ${l.name}.`);
  const granted = await askPermission(e, {
    message: `¿Ejecutar la API «${l.name}» con "npm run ${name}"?`,
    command: `npm run ${name}  →  ${cmd}`,
    cwd: l.dir,
    warnings: ['La API está fuera del proyecto abierto: corre como un proceso aparte que puede leer y escribir su carpeta y abrir un puerto local.'],
    okLabel: 'Ejecutar la API',
  });
  runAudit(l.root, 'run.permission', { command: `npm run ${name}`, app: `api:${l.id}`, issue: 'start', granted });
  const r = apiRunner(l.id);
  if (!granted) return { ...r.snapshot(), log: [...r.snapshot().log, `Permiso denegado: npm run ${name}`] };
  if (name !== l.script) {
    try {
      setApiLinkScript(l.root, l.id, name);
    } catch {
      /* se recuerda la próxima vez */
    }
  }
  return r.startScript(l.dir, name, { top: l.dir, app: l.name, auditRoot: l.root });
});

ipcMain.handle('api:stop', async (e, id: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const r = apiRunners.get(String(id));
  return r ? r.stopScript() : { running: false, log: [], issues: [] };
});

/** Solo «Instalar dependencias» del diagnóstico de la API, con tu permiso. */
ipcMain.handle('api:fix', async (e, id: unknown, issueId: unknown, index: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const l = linkedApi(id);
  const r = apiRunner(l.id);
  const st = r.snapshot();
  const issue = st.issues.find((i) => i.id === issueId);
  const fix = issue?.fixes[typeof index === 'number' ? index : -1];
  if (!issue || !fix) throw new Error('Esa solución ya no aplica.');
  if (fix.kind !== 'install' && fix.kind !== 'install-package') throw new Error('Esta solución se aplica desde la carpeta de la API.');
  const granted = await askPermission(e, { message: `¿Instalar las dependencias de la API «${l.name}»?`, command: fix.command ?? 'npm install', cwd: l.dir, warnings: ['Descarga paquetes de npm y modifica node_modules y package-lock.json de la API.'], okLabel: 'Instalar' });
  runAudit(l.root, 'run.permission', { command: fix.command, app: `api:${l.id}`, issue: issue.id, granted });
  if (!granted) return { ...st, log: [...st.log, `Permiso denegado: ${fix.command}`] };
  const script = st.script;
  return r.runFix(l.dir, fix, script ? () => r.startScript(l.dir, script, { top: l.dir, app: l.name, auditRoot: l.root }) : undefined, { top: l.dir, app: l.name });
});

// ── Git (como el panel de Git de WebStorm) ───────────────────────────────
// Leer (estado, historial, diffs) no cambia nada. Las acciones (commit, push, pull,
// conectar GitHub) muestran el comando exacto y piden tu permiso cada vez.

/** Raíz del repositorio del proyecto abierto (las rutas de git son relativas a ella). */
// Git corre sin bloquear: antes, cada refresco del panel de Git congelaba todas las ventanas.
async function gitRoot(): Promise<{ top: string; prefix: string; root: string }> {
  const root = projectRoot();
  const t = await gitTopAsync(root);
  return t ? { ...t, root } : { top: root, prefix: '', root };
}

/** Estado de git con lo que Guardian sabe: carpetas de publicación y lo que aplicó sin commit. */
async function fullStatus(top: string, root: string, prefix: string) {
  const [st, splits] = await Promise.all([gitStatusAsync(top), gitSplits(top).catch(() => [])]);
  const changed = new Set(st.changes.map((c) => c.path));
  const applied = uncommittedApplied(root)
    .map((a) => ({ ...a, files: a.files.map((f) => `${prefix}${f}`).filter((f) => changed.has(f)) }))
    .filter((a) => a.files.length);
  return { ...st, prefix, splits, applied };
}

/**
 * Repositorios del proyecto, como los muestra WebStorm: el del proyecto, el de cada API vinculada
 * (aunque viva en otra carpeta), los que WebStorm ya asocia (.idea/vcs.xml) y los repositorios
 * anidados dentro del proyecto (hasta 2 niveles).
 * Se detectan solos; no hay que configurar nada.
 */
async function projectRepos(): Promise<{ name: string; top: string; main: boolean }[]> {
  const root = projectRoot();
  const out = new Map<string, { name: string; top: string; main: boolean }>();
  const add = async (dir: string, main = false) => {
    try {
      const t = await gitTopAsync(dir);
      if (t && !out.has(t.top)) out.set(t.top, { name: basename(t.top), top: t.top, main });
    } catch {
      /* no es repositorio */
    }
  };
  await add(root, true);
  for (const l of readApiLinks(root)) if (l.kind === 'folder' && l.path) await add(apiLinkDir(root, l));
  // Repositorios que WebStorm/IntelliJ tiene asociados al proyecto (.idea/vcs.xml), aunque estén fuera.
  try {
    const xml = readFileSync(join(root, '.idea', 'vcs.xml'), 'utf8');
    for (const m of xml.matchAll(/<mapping\s+directory="([^"]*)"\s+vcs="Git"/g)) {
      const d = m[1]!.replace('$PROJECT_DIR$', root);
      if (d && d !== root) await add(resolve(d));
    }
  } catch {
    /* sin .idea */
  }
  const walk = async (dir: string, depth: number) => {
    if (depth > 2) return;
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (n === 'node_modules' || n.startsWith('.') || n === 'dist' || n === 'vendor') continue;
      const d = join(dir, n);
      try {
        if (!statSync(d).isDirectory()) continue;
      } catch {
        continue;
      }
      if (existsSync(join(d, '.git'))) await add(d);
      await walk(d, depth + 1);
    }
  };
  await walk(root, 1);
  return [...out.values()].slice(0, 20);
}

/** Raíz de git para una acción: el proyecto, u otro repositorio del proyecto si se pide (solo de la lista). */
async function gitRootFor(repo: unknown): Promise<{ top: string; prefix: string; root: string }> {
  const base = await gitRoot();
  if (typeof repo !== 'string' || !repo || repo === base.top) return base;
  const known = await projectRepos();
  if (!known.some((r) => r.top === repo)) throw new Error('Ese repositorio no es parte del proyecto.');
  return { top: repo, prefix: '', root: base.root };
}

ipcMain.handle('git:repos', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const repos = await projectRepos();
  return Promise.all(
    repos.map(async (r) => {
      const st = await gitStatusAsync(r.top).catch(() => undefined);
      return { name: r.name, path: r.top, main: r.main, branch: st?.branch, ahead: st?.ahead ?? 0, behind: st?.behind ?? 0, changes: st?.changes.length ?? 0 };
    }),
  );
});

ipcMain.handle('git:branches', async (e, repo: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const { top } = await gitRootFor(repo);
  return gitBranches(top);
});

ipcMain.handle('git:status', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const { top, prefix, root } = await gitRoot();
  return fullStatus(top, root, prefix);
});

ipcMain.handle('git:log', async (e, opts: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const o = (opts ?? {}) as { limit?: unknown; skip?: unknown; path?: unknown; search?: unknown };
  return gitLogAsync((await gitRoot()).top, {
    limit: typeof o.limit === 'number' ? o.limit : undefined,
    skip: typeof o.skip === 'number' ? o.skip : undefined,
    path: typeof o.path === 'string' && o.path ? o.path : undefined,
    search: typeof o.search === 'string' && o.search ? o.search : undefined,
  });
});

ipcMain.handle('git:show', async (e, hash: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return gitShowAsync((await gitRoot()).top, String(hash));
});

ipcMain.handle('git:diff', async (e, opts: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const o = (opts ?? {}) as { path?: unknown; hash?: unknown; staged?: unknown; untracked?: unknown; context?: unknown };
  return gitDiffAsync((await gitRoot()).top, {
    path: String(o.path ?? ''),
    hash: typeof o.hash === 'string' && o.hash ? o.hash : undefined,
    staged: o.staged === true,
    untracked: o.untracked === true,
    context: typeof o.context === 'number' ? o.context : undefined,
  });
});

ipcMain.handle('git:fileAt', async (e, hash: unknown, path: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return gitFileAtAsync((await gitRoot()).top, String(hash), String(path));
});

ipcMain.handle('git:action', async (e, action: unknown, repo?: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const a = (action ?? {}) as Record<string, unknown>;
  const kind = a['kind'];
  let act: GitAction;
  const remote = typeof a['remote'] === 'string' && /^[\w.-]{1,100}$/.test(a['remote']) ? a['remote'] : undefined;
  if (kind === 'commit') act = { kind, message: String(a['message'] ?? ''), files: Array.isArray(a['files']) ? (a['files'] as unknown[]).map(String) : [], push: a['push'] === true, remote };
  else if (kind === 'remote') act = { kind, url: String(a['url'] ?? '') };
  else if (kind === 'push') act = { kind, remote };
  else if (kind === 'publish' || kind === 'publish-join') act = { kind, prefix: String(a['prefix'] ?? ''), remote: String(a['remote'] ?? ''), branch: String(a['branch'] ?? ''), remoteBranch: String(a['remoteBranch'] ?? 'main') };
  else if (kind === 'checkout') act = { kind, branch: String(a['branch'] ?? ''), remote: a['remote'] === true };
  else if (kind === 'new-branch') act = { kind, name: String(a['name'] ?? ''), ...(typeof a['from'] === 'string' && a['from'] ? { from: String(a['from']) } : {}) };
  else if (kind === 'checkout-rev') act = { kind, ref: String(a['ref'] ?? '') };
  else if (kind === 'ignore') act = { kind, dirs: Array.isArray(a['dirs']) ? (a['dirs'] as unknown[]).map(String).slice(0, 50) : [] };
  else if (kind === 'pull' || kind === 'fetch' || kind === 'init' || kind === 'untrack-guardian') act = { kind };
  else throw new Error('Acción de git no permitida.');
  const { top, root, prefix } = await gitRootFor(repo);
  const st = await gitStatusAsync(top);
  if (act.kind !== 'init' && !st.repo) throw new Error('Este proyecto todavía no es un repositorio de git.');
  let cmds: string[][];
  let joinPlan: PublishJoinPlan | undefined;
  try {
    cmds = gitActionCommands(act, st);
    if (act.kind === 'publish-join') {
      const plan = await planPublishJoin(top, act);
      if ('reason' in plan) throw new Error(plan.reason);
      joinPlan = plan;
    }
  } catch (err) {
    throw new Error((err as Error).message);
  }
  const shown = act.kind === 'ignore' ? act.dirs.map((d) => `.gitignore += /${d}/`) : joinPlan ? joinPlan.shown : cmds.map((c) => `git ${c.map((x) => (/[\s"']/.test(x) ? JSON.stringify(x) : x)).join(' ')}`);
  const labels = { checkout: 'Cambiar de rama', 'new-branch': 'Crear rama', 'checkout-rev': 'Ir a una etiqueta o commit', commit: act.kind === 'commit' && act.push ? 'Hacer commit y subir' : 'Hacer commit', push: 'Subir', pull: 'Traer cambios', fetch: 'Buscar cambios', remote: 'Conectar repositorio', init: 'Crear repositorio', 'untrack-guardian': 'Sacar .guardian de git', publish: 'Publicar la carpeta', 'publish-join': 'Unir y publicar', ignore: 'Ignorar en git' } as const;
  const warnings: string[] = [];
  if (act.kind === 'commit') {
    const files = act.files;
    const byDir = new Map<string, number>();
    for (const f of files) byDir.set(f.split('/').slice(0, 3).join('/'), (byDir.get(f.split('/').slice(0, 3).join('/')) ?? 0) + 1);
    warnings.push(`${files.length} archivo(s): ${[...byDir.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([d, n]) => `${d} (${n})`).join(', ')}${byDir.size > 8 ? '…' : ''}`);
    if (files.length > 500) warnings.push('Son muchos archivos: revisa que no haya carpetas generadas (cachés, compilados) en la lista.');
  }
  if (act.kind === 'push' || (act.kind === 'commit' && act.push)) warnings.push('Sube tus commits al repositorio remoto: quedarán visibles para quien tenga acceso a él.');
  if (act.kind === 'publish') warnings.push(`Saca la historia de «${act.prefix}» a la rama ${act.branch} y la sube a ${act.remote}/${act.remoteBranch}. No fuerza nada: si el remoto divergió, se detiene. La primera vez puede tardar unos minutos.`);
  if (joinPlan) {
    warnings.push(
      `${joinPlan.action.remote}/${joinPlan.action.remoteBranch} ya tiene el mismo código que tu commit «${joinPlan.mainlineSubject}», pero con otra historia (${joinPlan.remoteOnly} commit(s) que tu rama publicada no tiene). Guardian añade un commit de unión que no cambia ningún archivo y vuelve a publicar: la subida es normal, sin forzar, y lo que ya está en el remoto se conserva.`,
    );
  }
  if (act.kind === 'checkout') warnings.push('Cambia la rama en la que trabajas. Si tienes cambios sin commit que chocan con esa rama, git no cambia y te lo dice.');
  if (act.kind === 'untrack-guardian') warnings.push('Añade .guardian a .gitignore. Los archivos se quedan en tu disco; solo dejan de estar en git (en el historial anterior siguen).');
  const granted = await askPermission(e, {
    message: `¿${labels[act.kind]}?`,
    command: shown.join('\n'),
    cwd: top,
    warnings,
    okLabel: labels[act.kind],
  });
  new AuditLog(auditFile(root)).append('git.action', 'git', { action: act.kind, commands: shown, granted });
  if (!granted) return { ok: false, output: 'Permiso denegado.', status: await fullStatus(top, root, prefix) };
  const output: string[] = [];
  try {
    if (act.kind === 'untrack-guardian' && ignoreGuardianDir(top, st.guardian?.tracked)) output.push('.gitignore: añadida la carpeta .guardian');
    if (act.kind === 'ignore') {
      const added = ignoreDirs(top, act.dirs);
      output.push(added.length ? `.gitignore: ${added.join(', ')}` : 'Ya estaban en .gitignore.');
    }
    for (const c of cmds) output.push(await runGitCommandAsync(top, c));
    if (joinPlan) output.push(...(await runPublishJoin(top, joinPlan)));
    if (act.kind === 'commit' && cmds[0]?.some((x) => x.startsWith('--pathspec-from-file='))) {
      const list = cmds[0].find((x) => x.startsWith('--pathspec-from-file='))!.split('=')[1]!;
      rmSync(dirname(list), { recursive: true, force: true });
    }
  } catch (err) {
    const msg = (err as Error).message;
    // Publicar rechazado: si el remoto ya tiene el mismo código (historia reescrita), se ofrece unirlas.
    let fix: { label: string; detail: string; action: GitAction } | undefined;
    if (act.kind === 'publish' && /El remoto tiene commits que tú no tienes/.test(msg)) {
      try {
        const plan = await planPublishJoin(top, act);
        fix =
          'reason' in plan
            ? undefined
            : {
                label: 'Unir con lo ya publicado y subir',
                detail: `${act.remote}/${act.remoteBranch} tiene ${plan.remoteOnly} commit(s) que tu rama publicada no tiene, pero con el mismo código que tu commit «${plan.mainlineSubject}» (la historia se reescribió después de publicar). No hay nada que traer: Guardian puede unir ambas historias sin cambiar ningún archivo y subir sin forzar.`,
                action: plan.action,
              };
        if ('reason' in plan) output.push(plan.reason);
      } catch {
        /* sin red o sin remoto: queda el aviso original */
      }
    }
    return { ok: false, output: [...output, msg].filter(Boolean).join('\n'), status: await fullStatus(top, root, prefix), ...(fix ? { fix } : {}) };
  }
  return { ok: true, output: output.filter(Boolean).join('\n'), status: await fullStatus(top, root, prefix) };
});

// ── Gráfico y pull requests (solo lectura) ───────────────────────────────
ipcMain.handle('git:graph', async (e, limit: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const { top } = await gitRoot();
  const n = Math.min(Math.max(Number(limit) || 300, 50), 3000);
  const [rows, branches] = await Promise.all([gitGraph(top, n + 1), gitBranches(top)]);
  return { rows: rows.slice(0, n), branches, more: rows.length > n };
});

ipcMain.handle('git:prs', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const { top } = await gitRoot();
  const st = await gitStatusAsync(top);
  return gitPullRequests(top, st.remotes);
});

// ── Scripts del proyecto (build y despliegue que ya existen) ─────────────
ipcMain.handle('scripts:list', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const { top, root } = await gitRoot();
  return projectScripts(root, top).map(({ cwd: _cwd, ...s }) => s);
});

ipcMain.handle('scripts:run', async (e, id: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const { top, root } = await gitRoot();
  const s = projectScripts(root, top).find((x) => x.id === String(id));
  if (!s) return { kind: 'error', message: 'Ese script ya no existe en el proyecto.' };
  const granted = await askPermission(e, {
    message: `¿Ejecutar «${s.label}»?`,
    command: s.command,
    cwd: s.cwd,
    warnings: [s.kind === 'deploy' || s.kind === 'release' ? 'Es un script de despliegue del proyecto: puede subir cambios a un servidor. Guardian lo corre tal cual, sin modificarlo.' : 'Script del proyecto: Guardian lo corre tal cual.', ...(s.note ? [`Qué dice el script: ${s.note}`] : [])],
    okLabel: 'Ejecutar',
  });
  termAudit(root, { phase: 'permission', command: s.command, cwd: s.where, admin: false, granted, warnings: [`script del proyecto: ${s.source}`] });
  if (!granted) return { kind: 'denied' };
  try {
    const procId = startCommand(root, s.cwd, s.command, false);
    return { kind: 'started', id: procId, command: s.command, where: s.where };
  } catch (err) {
    return { kind: 'error', message: err instanceof Error ? err.message : 'No se pudo ejecutar.' };
  }
});

// ── Terminal de Guardian ────────────────────────────────────────────────
// ── Terminal completa (pestañas con tu shell real) ──
onPtyEvent((ev) => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('pty:event', ev);
});
// IA en la terminal (claude, codex, gemini…): lo que cambie queda auditado, revisado y en el historial.
const aiSessions = new AiSessionWatcher({
  listPtys: () => ptyList(),
  loadProject: (root) => loadProject(root),
  notify: (ev) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('ai-session:event', ev);
  },
});
aiSessions.start();
const terminalAi = terminalAiRemote({
  sessions: () => aiSessions.sessions(),
  screen: (id, n) => ptyScreen(id, n),
  write: (id, data) => ptyWrite(id, data),
  audit: (s, e) => {
    try {
      new AuditLog(auditFile(s.root)).append('terminal.ai-input', s.sessionId, {
        tool: s.tool,
        phone: e.phone,
        ...(e.text ? { text: redactSecrets(e.text).text } : { key: e.key }),
      });
    } catch {
      /* la auditoría no debe impedir responder */
    }
    // El mensaje también entra en la conversación activa de Guardian (hilo compartido con la computadora).
    if (e.text)
      void (async () => {
        try {
          const cur = (await callHost('chatCurrent', [])) as { id: string | null } | undefined;
          const session = (await callHost('chatTerminalMessage', [{ chatId: cur?.id ?? undefined, sessionId: s.sessionId, tool: s.tool, text: e.text, from: e.phone }])) as { id: string } | undefined;
          if (session?.id && session.id !== cur?.id) await callHost('chatSetCurrent', [session.id]);
        } catch {
          /* la conversación es un extra: el mensaje ya llegó a la terminal */
        }
      })();
  },
});
ipcMain.handle('ai-session:list', (e) => (fromApp(e) ? aiSessions.sessions() : []));
ipcMain.handle('pty:available', (e) => fromApp(e) && ptyAvailable());
ipcMain.handle('pty:create', (e, id: unknown, cols: unknown, rows: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const dir = readSettings().projectDir;
  if (!dir || !existsSync(dir)) throw new Error('Abre un proyecto para usar la terminal.');
  ptyCreate(String(id), dir, Number(cols), Number(rows));
  return true;
});
ipcMain.on('pty:write', (e, id: unknown, data: unknown) => {
  if (fromApp(e) && typeof id === 'string' && typeof data === 'string') ptyWrite(id, data);
});
ipcMain.on('pty:resize', (e, id: unknown, cols: unknown, rows: unknown) => {
  if (fromApp(e) && typeof id === 'string') ptyResize(id, Number(cols), Number(rows));
});
ipcMain.handle('pty:kill', (e, id: unknown) => {
  if (fromApp(e) && typeof id === 'string') ptyKill(id);
  return true;
});
ipcMain.handle('pty:pasteImage', (e, base64: unknown, mediaType: unknown) => {
  if (!fromApp(e) || typeof base64 !== 'string' || typeof mediaType !== 'string') throw new Error('Imagen no válida.');
  return savePastedImage(base64, mediaType);
});

onTermEvent((ev) => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('term:event', ev);
});

/** Diálogo nativo de permiso. Se muestra en CADA ejecución: no hay "recordar". */
async function askPermission(
  e: IpcMainInvokeEvent,
  o: { message: string; command: string; cwd: string; warnings: string[]; admin?: boolean; okLabel?: string },
): Promise<boolean> {
  const win = BrowserWindow.fromWebContents(e.sender) ?? BrowserWindow.getFocusedWindow();
  const lines = [`Comando: ${o.command}`, `Carpeta: ${o.cwd}`];
  if (o.admin) {
    lines.push('', 'Se ejecutará como ADMINISTRADOR.', process.platform === 'darwin' ? 'macOS te pedirá tu contraseña; Guardian no la ve ni la guarda.' : 'El sistema te pedirá tu contraseña; Guardian no la ve ni la guarda.');
  }
  if (o.warnings.length) lines.push('', 'Antes de permitirlo:', ...o.warnings.map((w) => `• ${w}`));
  lines.push('', 'Queda registrado en la auditoría de Guardian.');
  const opts = {
    type: o.admin ? ('warning' as const) : ('question' as const),
    buttons: [o.okLabel ?? (o.admin ? 'Ejecutar como administrador' : 'Ejecutar'), 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    message: o.message,
    detail: lines.join('\n'),
  };
  const answer = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  return answer.response === 0;
}

function isTermText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max && !v.includes('\0');
}

ipcMain.handle('term:run', async (e, command: unknown, cwd: unknown, asAdmin: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (typeof command === 'string' && command.length > 4000) throw new Error('El comando es demasiado largo (máximo 4.000 caracteres).');
  if (!isTermText(command, 4000)) throw new Error('Comando inválido.');
  const rel = typeof cwd === 'string' && cwd !== '' ? cwd : '';
  if (rel && !isSafeRelPath(rel)) throw new Error('Carpeta inválida.');
  const root = projectRoot();
  let forbiddenPaths: string[] = [];
  try {
    forbiddenPaths = loadProject(root).policy.forbiddenPaths;
  } catch {
    /* sin política: se aplican los secretos por defecto */
  }
  const check = classifyCommand(command, { forbiddenPaths });
  if (check.builtin?.name === 'clear') return { kind: 'clear' };
  if (check.builtin?.name === 'cd') {
    const next = resolveCd(rel, check.builtin.target);
    if ('error' in next) return { kind: 'error', message: next.error };
    try {
      const target = resolveInside(root, next.cwd);
      if (!statSync(target.abs).isDirectory()) return { kind: 'error', message: `${next.cwd} no es una carpeta.` };
      return { kind: 'cd', cwd: target.rel === '.' ? '' : target.rel };
    } catch (err) {
      return { kind: 'error', message: err instanceof Error ? err.message : 'Carpeta inválida.' };
    }
  }
  const admin = check.level === 'admin' || asAdmin === true;
  if (check.level === 'blocked') {
    termAudit(root, { phase: 'blocked', command, cwd: rel, reasons: check.reasons });
    return { kind: 'blocked', reasons: check.reasons };
  }
  let cwdAbs: string;
  try {
    cwdAbs = resolveInside(root, rel).abs;
  } catch (err) {
    return { kind: 'error', message: err instanceof Error ? err.message : 'Carpeta inválida.' };
  }
  const granted = await askPermission(e, {
    message: admin ? 'Guardian necesita tu permiso de administrador' : '¿Permites que Guardian ejecute este comando?',
    command: check.command,
    cwd: rel ? `${root}/${rel}` : root,
    warnings: check.warnings,
    admin,
  });
  termAudit(root, { phase: 'permission', command: check.command, cwd: rel, admin, granted, warnings: check.warnings });
  if (!granted) return { kind: 'denied' };
  try {
    const id = startCommand(root, cwdAbs, check.command, admin);
    return { kind: 'started', id, admin, command: check.command, warnings: check.warnings };
  } catch (err) {
    return { kind: 'error', message: err instanceof Error ? err.message : 'No se pudo ejecutar.' };
  }
});

ipcMain.handle('term:input', async (e, id: unknown, text: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (!isTermText(id, 40) || !isTermText(text, 10_000)) throw new Error('Entrada inválida.');
  return sendInput(id, text);
});

ipcMain.handle('term:kill', async (e, id: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (!isTermText(id, 40)) throw new Error('Id inválido.');
  return killCommand(id);
});

// Preparar para ejecutar: scripts dev/build y lanzador web + API (no reemplaza los existentes).
ipcMain.handle('project:writeAccess', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return writeAccess(projectRoot());
});

ipcMain.handle('run:setup', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  try {
    return ensureRunSetup(projectRoot());
  } catch (err) {
    if (err instanceof ArchitectureError) throw new Error(err.message);
    throw err;
  }
});

ipcMain.handle('run:stop', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return stopScript();
});

ipcMain.handle('run:status', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return runSnapshot();
});

app.on('before-quit', () => {
  stopScript();
  stopApiRunners();
  killTerminals();
  aiSessions.finishAll();
  ptyKillAll();
});

ipcMain.handle('project:recent', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  // Cada tarjeta lleva su etapa, el camino a producción y el tiempo estimado de revisión.
  return recentProjects().map((p) => {
    if (!p.available) return p;
    try {
      return { ...p, summary: projectCardSummary(p.path, lastPublished(p.path)) };
    } catch {
      return p;
    }
  });
});

// ── Informe del proyecto (PDF para imprimir) y quitar un proyecto de Guardian ──

/** Escribe el informe en Documentos/Guardian/Informes como HTML y PDF (A4, listo para imprimir). */
async function writeProjectReport(path: string, reason: 'quitar' | 'informe'): Promise<{ html: string; pdf: string }> {
  const r = projectFinalReport(path, { reason, guardianVersion: app.getVersion() });
  const dir = join(app.getPath('documents'), 'Guardian', 'Informes');
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const base = join(dir, `${r.name.replace(/[^\w.-]+/g, '-')}-${reason === 'quitar' ? 'final-' : ''}${stamp}`);
  const html = `${base}.html`;
  const pdf = `${base}.pdf`;
  writeFileSync(html, r.html);
  // Ventana oculta, sin JavaScript: solo convierte el HTML (que generó Guardian) en PDF.
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
  try {
    await w.loadFile(html);
    writeFileSync(pdf, await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true }));
  } finally {
    w.destroy();
  }
  return { html, pdf };
}

ipcMain.handle('project:report', async (e, path: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const entry = recentProjects().find((r) => r.path === path);
  if (!entry) throw new Error('Ese proyecto no está en tus recientes.');
  if (!entry.available) throw new Error('La carpeta ya no existe o no tiene .guardian/.');
  const out = await writeProjectReport(entry.path, 'informe');
  void shell.openPath(out.pdf);
  return out;
});

/**
 * Quita un proyecto de Guardian: primero guarda su informe final (PDF), luego, si lo pides, borra
 * su configuración de Guardian (solo la carpeta .guardian; el código no se toca) y lo saca de la lista.
 */
ipcMain.handle('project:remove', async (e, path: unknown, opts: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const entry = recentProjects().find((r) => r.path === path);
  if (!entry) throw new Error('Ese proyecto no está en tus recientes.');
  const deleteConfig = !!(opts && typeof opts === 'object' && (opts as { deleteConfig?: unknown }).deleteConfig === true);
  const gdir = join(entry.path, '.guardian');
  let report: { html: string; pdf: string } | undefined;
  if (existsSync(gdir)) report = await writeProjectReport(entry.path, 'quitar');
  if (deleteConfig && existsSync(gdir)) {
    const real = realpathSync(entry.path);
    const home = app.getPath('home');
    if (real === sep || real === home || real.split(sep).filter(Boolean).length < 2) throw new Error('Esa carpeta no se puede limpiar desde Guardian.');
    rmSync(gdir, { recursive: true, force: true });
  }
  const settings = readSettings();
  const current = settings.projectDir === entry.path;
  if (current) {
    host?.kill();
    host = undefined;
    hostReady = undefined;
  }
  writeSettings({ ...(current ? { projectDir: undefined } : {}), recent: (settings.recent ?? []).filter((p) => p !== entry.path) });
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('project:changed');
  return { removed: true, deletedConfig: deleteConfig, current, report };
});

ipcMain.handle('report:open', async (e, file: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const dir = join(app.getPath('documents'), 'Guardian', 'Informes');
  if (typeof file !== 'string' || !resolve(file).startsWith(dir + sep) || !/\.(pdf|html)$/.test(file)) throw new Error('Archivo no permitido.');
  const err = await shell.openPath(file);
  if (err) throw new Error(err);
  return true;
});

// Solo reabre rutas que ya están en la lista de recientes (elegidas por ti en el diálogo).
ipcMain.handle('project:openRecent', async (e, path: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const entry = recentProjects().find((r) => r.path === path);
  if (!entry) throw new Error('Ese proyecto no está en tus recientes.');
  if (!entry.available) throw new Error('La carpeta ya no existe o no tiene .guardian/.');
  useProject(entry.path);
  return projectStatus();
});

ipcMain.handle('project:open', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  await chooseProject(BrowserWindow.fromWebContents(e.sender) ?? undefined);
  return projectStatus();
});

// Crear una app nueva: el usuario elige la carpeta padre en el diálogo; Guardian
// crea <padre>/<nombre> con la arquitectura elegida y la abre como proyecto.
ipcMain.handle('project:create', async (e, input: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  // Hasta 60 MB: el diseño puede traer imágenes de referencia de las pantallas.
  if (!isPlainJson(input, 60_000_000) || typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('Datos inválidos.');
  const req = input as { name?: unknown; blueprint?: unknown; database?: unknown; auth?: unknown; data?: unknown; design?: unknown; platforms?: unknown };
  const name = String(req.name ?? '');
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(name)) throw new Error('Nombre inválido: minúsculas, números y guiones (2 a 40 caracteres).');
  const win = BrowserWindow.fromWebContents(e.sender) ?? BrowserWindow.getFocusedWindow()!;
  const r = await dialog.showOpenDialog(win, { title: `¿Dónde crear «${name}»?`, buttonLabel: 'Crear aquí', properties: ['openDirectory', 'createDirectory'] });
  const parent = r.filePaths[0];
  if (r.canceled || !parent) return { canceled: true };
  const dir = join(parent, name);
  if (existsSync(dir)) throw new Error(`Ya existe una carpeta «${name}» en ${parent}. Elige otro nombre u otra carpeta.`);
  mkdirSync(dir);
  try {
    createApp(dir, {
      name,
      blueprint: String(req.blueprint ?? ''),
      database: req.database as never,
      auth: req.auth as never,
      data: (req.data && typeof req.data === 'object' ? req.data : undefined) as never,
      design: (req.design && typeof req.design === 'object' && !Array.isArray(req.design) ? req.design : undefined) as never,
      platforms: Array.isArray(req.platforms) ? req.platforms.filter((x): x is 'movil' | 'escritorio' => x === 'movil' || x === 'escritorio') : undefined,
    });
  } catch (err) {
    if (err instanceof ArchitectureError || err instanceof DesignSetupError) throw new Error(err.message);
    throw err;
  }
  useProject(dir);
  return { canceled: false, status: await projectStatus() };
});

ipcMain.handle('preview:open', async (e, rawUrl: unknown, mode: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const url = safePreviewUrl(rawUrl);
  const m = mode === 'web' || mode === 'mobile' || mode === 'both' ? mode : 'both';
  if (!url) throw new Error('URL no válida (solo http/https).');
  openPreviewWindow(url, m);
});

ipcMain.handle('window:detach', async (e, page: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (page !== 'archivos' && page !== 'ejecutar' && page !== 'git' && page !== 'conversacion') throw new Error('Pantalla no permitida.');
  openDetachedWindow(page);
});

ipcMain.handle('secrets:set', async (e, name: unknown, value: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (typeof name !== 'string' || typeof value !== 'string') throw new Error('Datos inválidos.');
  setSecret(name, value);
  const dir = readSettings().projectDir;
  if (dir && host) startHost(dir); // recarga con la nueva clave, que nunca vuelve a la UI
});

// ── Base de datos (local y externa por SSH) ─────────────────────────────
initDbAdmin({
  dataDir: app.getPath('userData'),
  projectRoot: () => projectRoot(),
  projectDatabaseUrl: async () => {
    const root = projectRoot();
    const map = join(root, '.guardian', 'secrets.map');
    if (!existsSync(map)) return undefined;
    const ref = /^\s*DATABASE_URL\s*=\s*(\S+)/m.exec(readFileSync(map, 'utf8'))?.[1];
    if (!ref) return undefined;
    return readKeychainSecret(loadProject(root).config.provider.keychainService, parseVaultRef(ref));
  },
  getSecret,
  setSecret,
  deleteSecret,
  confirm: async (o) => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const opts = { type: 'warning' as const, buttons: [o.okLabel, 'Cancelar'], defaultId: 1, cancelId: 1, noLink: true, message: o.message, detail: o.detail };
    return (win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)).response === 0;
  },
  audit: (data) => {
    try {
      new AuditLog(auditFile(projectRoot())).append('db.admin', 'base-de-datos', data);
    } catch {
      /* sin proyecto */
    }
  },
});
const dbHandlers: Record<string, (...a: unknown[]) => Promise<unknown> | unknown> = {
  list: () => dbList(),
  save: (c, s) => dbSave(c as never, (s ?? {}) as never),
  remove: (id) => dbRemove(String(id)),
  test: (id, db) => dbTest(String(id), db),
  testDraft: (c, s) => dbTestDraft(c as never, (s ?? {}) as never),
  databases: (id) => dbDatabases(String(id)),
  tables: (id, db) => dbTables(String(id), db),
  rows: (id, db, schema, table, o) => dbRows(String(id), db, schema, table, (o ?? {}) as never),
  query: (id, db, sql) => dbQuery(String(id), db, sql),
  exec: (id, db, sql, preview) => dbExec(String(id), db, sql, preview),
  dryRun: (id, db, sql) => dbDryRun(String(id), db, sql),
  trace: (id, db, schema, table, key) => dbTrace(String(id), db, schema, table, key as never),
  mutate: (id, db, schema, table, op, key, values) => dbMutate(String(id), db, schema, table, op, key as never, values as never),
};
ipcMain.handle('db:call', async (e, action: unknown, args: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const fn = typeof action === 'string' ? dbHandlers[action] : undefined;
  trail('base-de-datos', String(action));
  if (!fn) throw new Error('Acción no permitida.');
  const list = Array.isArray(args) ? args : [];
  if (!isPlainJson(list, 1_000_000)) throw new Error('Datos inválidos.');
  return fn(...list);
});
app.on('before-quit', () => void closeAllDb());

// ── Despliegue a producción (SSH/SFTP, hosting SFTP/FTPS, agente y nube) ──
initDeploy({
  dataDir: app.getPath('userData'),
  projectRoot: () => projectRoot(),
  getSecret,
  setSecret,
  deleteSecret,
  confirm: async (o) => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const opts = { type: 'warning' as const, buttons: [o.okLabel, 'Cancelar'], defaultId: 1, cancelId: 1, noLink: true, message: o.message, detail: o.detail };
    return (win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)).response === 0;
  },
  audit: (data) => {
    try {
      new AuditLog(auditFile(projectRoot())).append('deploy.run', 'despliegue', data);
    } catch {
      /* sin proyecto */
    }
  },
  production: () => {
    try {
      const r = checkProduction(loadProject(projectRoot()));
      return { ready: r.ready, score: r.score, failing: r.checks.filter((c) => c.status === 'fail').map((c) => c.title) };
    } catch {
      return { ready: false, score: 0, failing: ['No se pudo evaluar el pase a producción'] };
    }
  },
  notify: (run) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('deploy:update', run);
  },
});
const deployHandlers: Record<string, (...a: unknown[]) => Promise<unknown> | unknown> = {
  layout: () => deployLayoutNow(),
  list: () => deployList(),
  save: (t, s) => deploySave(t as never, (s ?? {}) as never),
  remove: (id) => deployRemove(String(id)),
  plan: (id) => deployPlanFor(String(id)),
  setupScript: (id) => deploySetupScript(String(id)),
  test: (id) => deployTest(String(id)),
  rehearse: (id) => deployRehearse(String(id)),
  config: (id) => deployConfig(String(id)),
  run: (id) => deployRun(String(id)),
  rollback: (id) => deployRollback(String(id)),
  createServer: (id) => deployCreateServer(String(id)),
  refreshServer: (id) => deployRefreshServer(String(id)),
  runs: () => deployRuns(),
  current: () => deployCurrent(),
  cancel: () => deployCancel(),
  saveScript: async (id) => {
    const { filename, script } = deploySetupScript(String(id));
    const win = BrowserWindow.getFocusedWindow() ?? undefined;
    const opts = { defaultPath: join(app.getPath('downloads'), filename), filters: [{ name: 'Script de bash', extensions: ['sh'] }] };
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return undefined;
    writeFileSync(r.filePath, script, { mode: 0o644 });
    return r.filePath;
  },
};
ipcMain.handle('deploy:call', async (e, action: unknown, args: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const fn = typeof action === 'string' ? deployHandlers[action] : undefined;
  trail('despliegue', String(action));
  if (!fn) throw new Error('Acción no permitida.');
  const list = Array.isArray(args) ? args : [];
  if (!isPlainJson(list, 200_000)) throw new Error('Datos inválidos.');
  return fn(...list);
});
app.on('before-quit', () => void closeDeploy());
app.on('before-quit', () => closePreviewWindow());

// ── Auditoría de seguridad (skill de Cloudflare con Claude Code) ─────────
// Carpeta sin espacios (las reglas de permisos de Claude Code van por ruta): ~/.guardian-ide
const auditData = () => join(app.getPath('home'), '.guardian-ide');
onAuditUpdate((st) => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('audit:update', st);
});
ipcMain.handle('audit:status', (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return auditStatus();
});
ipcMain.handle('audit:runs', (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return auditRuns(auditData(), projectRoot());
});
ipcMain.handle('audit:run', (e, id: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return auditRun(auditData(), projectRoot(), id);
});
ipcMain.handle('audit:start', async (e, profile: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
  const label = profile === 'deep' ? 'profunda' : profile === 'standard' ? 'estándar' : 'rápida';
  const opts = {
    type: 'question' as const,
    buttons: ['Iniciar auditoría', 'Cancelar'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    message: `¿Iniciar la auditoría de seguridad ${label}?`,
    detail: [
      'Claude Code ejecutará el skill security-audit de Cloudflare sobre este proyecto con tu sesión.',
      'Puede tardar de minutos a horas y usa tu plan de Claude (lanza varios agentes).',
      '',
      'Permisos: lee el proyecto, escribe solo en la carpeta de resultados (fuera del proyecto), sin red y sin ejecutar código del proyecto.',
      'Queda registrado en la auditoría de Guardian.',
    ].join('\n'),
  };
  const ok = (win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)).response === 0;
  if (!ok) throw new Error('Cancelado: no se inició la auditoría.');
  const sel = readSettings().llm;
  return startAudit({ dataDir: auditData(), root: projectRoot(), profile, model: sel?.id === 'claude-code' ? sel.model : undefined });
});
ipcMain.handle('audit:cancel', (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return cancelAudit();
});

/** «Probar» de la documentación de la API: solo contra tu API local (localhost). */
ipcMain.handle('api:try', async (e, req: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (!isPlainJson([req], 300_000)) throw new Error('Datos inválidos.');
  const r = req as { method?: unknown; url?: unknown; headers?: unknown; body?: unknown };
  const method = typeof r.method === 'string' && /^(GET|POST|PUT|PATCH|DELETE)$/.test(r.method) ? r.method : undefined;
  if (!method || typeof r.url !== 'string') throw new Error('Petición inválida.');
  const u = new URL(r.url);
  if (!['http:', 'https:'].includes(u.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) throw new Error('Solo se puede probar contra tu API local (localhost).');
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries((r.headers ?? {}) as Record<string, unknown>)) {
    if (typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(k) && v.length < 4000 && !/^(host|content-length|connection)$/i.test(k)) headers[k] = v;
  }
  const body = typeof r.body === 'string' && r.body && method !== 'GET' ? r.body : undefined;
  if (body && !headers['content-type'] && !headers['Content-Type']) headers['content-type'] = 'application/json';
  const t = Date.now();
  const res = await fetch(u, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(15_000) }).catch((err: Error) => {
    throw new Error(/ECONNREFUSED|fetch failed/.test(String(err.cause ?? err.message)) ? 'La API no responde: ejecútala desde «Ejecutar».' : err.message);
  });
  const text = await res.text();
  const keep = ['content-type', 'x-request-id', 'ratelimit-remaining', 'retry-after', 'location', 'set-cookie'];
  return {
    status: res.status,
    ms: Date.now() - t,
    headers: Object.fromEntries([...res.headers].filter(([k]) => keep.includes(k)).map(([k, v]) => [k, k === 'set-cookie' ? v.replace(/=([^;]{6})[^;]*/g, '=$1…') : v])),
    body: text.length > 200_000 ? `${text.slice(0, 200_000)}\n… (recortado)` : text,
  };
});

// ── Asistente de IA ─────────────────────────────────────────────────────
ipcMain.handle('llm:status', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const keys: Record<string, boolean> = {};
  for (const p of PROVIDER_PRESETS) if (p.keyName) keys[p.id] = !!getSecret(p.keyName);
  return {
    presets: PROVIDER_PRESETS.map(({ id, label, description, auth, customBaseUrl, regions, defaultModel, modelHint, docsUrl }) => ({
      id, label, description, auth, customBaseUrl, regions: regions ? [...regions] : undefined, defaultModel, modelHint, docsUrl,
    })),
    selected: readSettings().llm,
    keys,
  };
});

ipcMain.handle('llm:save', async (e, dto: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const d = (dto ?? {}) as Record<string, unknown>;
  if (typeof d.id !== 'string') throw new Error('Proveedor inválido.');
  const preset = presetOf(d.id);
  const model = typeof d.model === 'string' ? d.model.trim().slice(0, 120) : undefined;
  if (model && !/^[\w.:/@-]+$/.test(model)) throw new Error('Nombre de modelo inválido.');
  // Con regiones (Qwen) solo vale una de las suyas; las demás no guardan URL.
  const baseUrl = preset.customBaseUrl ? assertSafeBaseUrl(String(d.baseUrl ?? '')) : preset.regions ? regionBaseUrl(preset, String(d.baseUrl ?? '')) : undefined;
  if (typeof d.apiKey === 'string' && d.apiKey.trim()) {
    if (!preset.keyName) throw new Error('Este proveedor no usa clave.');
    setSecret(preset.keyName, d.apiKey.trim());
  }
  writeSettings({ llm: { id: preset.id, model: model || undefined, baseUrl } });
  const dir = readSettings().projectDir;
  if (dir && host) startHost(dir);
  return { ok: true };
});

ipcMain.handle('llm:test', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  const sel = readSettings().llm ?? { id: 'anthropic' };
  if (sel.id === 'claude-code') {
    const st = await checkClaudeCode({ model: sel.model });
    return { ok: st.loggedIn, error: st.error, claudeCode: { installed: st.installed, version: st.version, loggedIn: st.loggedIn } };
  }
  try {
    const provider = createProvider({ id: sel.id as ProviderId, model: sel.model, baseUrl: sel.baseUrl, maxTokens: 50 }, async (name) => {
      const k = getSecret(name);
      if (!k) throw new Error('Falta la API key: guárdala primero.');
      return k;
    });
    return await testProvider(provider);
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
});

/** Abre la Terminal con el CLI oficial para que inicies sesión tú mismo (/login). */
ipcMain.handle('llm:login', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (process.platform === 'darwin') {
    spawn('osascript', ['-e', 'tell application "Terminal" to do script "claude"', '-e', 'tell application "Terminal" to activate'], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', 'cmd', '/k', 'claude'], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('x-terminal-emulator', ['-e', 'claude'], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
  }
  return { ok: true };
});

// ── Ventanas ─────────────────────────────────────────────────────────────
const secureWebPreferences = {
  preload: join(here, 'preload.cjs'),
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  spellcheck: false,
} as const;

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 380,
    title: 'Guardian IDE',
    backgroundColor: '#FFFFFF',
    show: false,
    webPreferences: secureWebPreferences,
  });
  win.once('ready-to-show', () => win.show());
  void win.loadURL(`${APP_ORIGIN}/inicio`);
  return win;
}

/** Pantallas desacopladas (editor, ejecución, git): una ventana por pantalla; si existe, se trae al frente. */
const DETACHED_TITLES = { archivos: 'Editor · Guardian', ejecutar: 'Ejecutar · Guardian', git: 'Git · Guardian', conversacion: 'Chat · Guardian' } as const;
const detachedWindows = new Map<keyof typeof DETACHED_TITLES, BrowserWindow>();
function openDetachedWindow(page: keyof typeof DETACHED_TITLES): void {
  const existing = detachedWindows.get(page);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return;
  }
  const win = new BrowserWindow({
    // El chat es una columna: ventana estrecha y alta; el resto, amplias.
    width: page === 'conversacion' ? 560 : 1440,
    height: page === 'conversacion' ? 860 : 900,
    minWidth: page === 'conversacion' ? 380 : 720,
    minHeight: 480,
    title: DETACHED_TITLES[page],
    backgroundColor: '#0B0D14',
    show: false,
    webPreferences: secureWebPreferences,
  });
  detachedWindows.set(page, win);
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => detachedWindows.delete(page));
  void win.loadURL(`${APP_ORIGIN}/${page}?ventana=1`);
}

/** Pantalla emergente con la vista previa web/móvil del proyecto en desarrollo. */
/** Diagrama en una ventana propia (otro monitor). Solo viaja el id de la conexión: las credenciales siguen en el Llavero. */
const ID_SAFE = /^[A-Za-z0-9._-]{1,80}$/;
ipcMain.handle('diagram:open', async (e, conn: unknown, db: unknown) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  if (typeof conn !== 'string' || !ID_SAFE.test(conn) || (db !== undefined && (typeof db !== 'string' || !ID_SAFE.test(db)))) throw new Error('Datos inválidos.');
  const win = new BrowserWindow({ width: 1600, height: 1000, title: `Diagrama — ${db ?? conn}`, webPreferences: secureWebPreferences });
  const q = new URLSearchParams({ seccion: 'base', diagrama: conn, ...(db ? { db } : {}), ventana: '1' });
  void win.loadURL(`${APP_ORIGIN}/datos?${q.toString()}`);
});

function openPreviewWindow(url: string, mode: 'web' | 'mobile' | 'both'): void {
  const win = new BrowserWindow({
    width: mode === 'mobile' ? 480 : 1440,
    height: 940,
    title: `Vista previa — ${mode}`,
    alwaysOnTop: false,
    webPreferences: secureWebPreferences,
  });
  const q = new URLSearchParams({ url, modo: mode, ventana: '1' });
  void win.loadURL(`${APP_ORIGIN}/vista-previa?${q.toString()}`);
}

function buildMenu(): void {
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' as const }] : []),
      {
        label: 'Archivo',
        submenu: [
          { label: 'Abrir proyecto…', accelerator: 'CmdOrCtrl+O', click: () => void chooseProject() },
          { type: 'separator' },
          isMac ? { role: 'close' } : { role: 'quit' },
        ],
      },
      { role: 'editMenu' },
      {
        label: 'Ver',
        submenu: [
          { role: 'reload' },
          ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }]),
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  );
}

// ── Versión nueva: se consulta la página oficial (o GitHub) al abrir y cada 6 horas ──
let updateInfo: UpdateInfo | undefined;
let updateCheck: Promise<UpdateInfo> | undefined;
const UPDATE_EVERY_MS = 6 * 3_600_000;

function refreshUpdate(): Promise<UpdateInfo> {
  updateCheck ??= checkForUpdate(app.getVersion())
    .then((info) => {
      // Un fallo de red no borra una versión nueva ya encontrada.
      updateInfo = info.error && updateInfo?.available ? { ...updateInfo, checkedAt: info.checkedAt } : info;
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('app:update', updateInfo);
      return updateInfo;
    })
    .finally(() => {
      updateCheck = undefined;
    });
  return updateCheck;
}

ipcMain.handle('app:update', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return updateInfo ?? refreshUpdate();
});

ipcMain.handle('app:checkUpdate', async (e) => {
  if (!fromApp(e)) throw new Error('Origen no permitido.');
  return refreshUpdate();
});

// ── Endurecimiento global ────────────────────────────────────────────────
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (ev, url) => {
    if (!url.startsWith(`${APP_ORIGIN}/`)) ev.preventDefault();
  });
  contents.on('will-attach-webview', (ev) => ev.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
});

app.enableSandbox();

// Acerca de (menú de la app en macOS / Ayuda): versión y derechos del desarrollador.
app.setAboutPanelOptions({
  applicationName: 'Guardian IDE',
  applicationVersion: app.getVersion(),
  version: '',
  copyright: `© ${Math.max(new Date().getFullYear(), 2026)} Alexander Quiroz. Todos los derechos reservados.`,
  credits: 'Diseñado y desarrollado por Alexander Quiroz · alexanderquiroz.com',
  website: 'https://alexanderquiroz.com',
  authors: ['Alexander Quiroz'],
});

void app.whenReady().then(() => {
  // Sin permisos de cámara, micrófono, notificaciones, etc.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  // Vista previa: tu servidor de desarrollo (localhost) suele enviar X-Frame-Options o
  // frame-ancestors, que impiden mostrarlo dentro de Guardian. Solo para iframes de la UI de
  // Guardian que cargan localhost se quitan esas dos cabeceras; nada más cambia.
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(details.url);
    const parent = details.frame?.parent?.url ?? details.referrer ?? '';
    if (details.resourceType !== 'subFrame' || !local || !(parent.startsWith(`${APP_ORIGIN}/`) || details.referrer?.startsWith(`${APP_ORIGIN}/`))) {
      cb({});
      return;
    }
    const headers: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(details.responseHeaders ?? {})) {
      const key = k.toLowerCase();
      if (key === 'x-frame-options') continue;
      if (key === 'content-security-policy') {
        const kept = v.map((p) => p.split(';').filter((d) => !/^\s*frame-ancestors\b/i.test(d)).join(';')).filter((p) => p.trim());
        if (kept.length) headers[k] = kept;
        continue;
      }
      headers[k] = v;
    }
    cb({ responseHeaders: headers });
  });

  // app://guardian/… sirve la UI compilada (con fallback a index.html para las rutas).
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    if (u.host !== 'guardian') return new Response('No encontrado', { status: 404 });
    const rel = normalize(decodeURIComponent(u.pathname)).replace(/^([/\\])+/, '');
    let file = resolve(UI_DIR, rel);
    if (!file.startsWith(UI_DIR + sep) && file !== UI_DIR) return new Response('Prohibido', { status: 403 });
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(UI_DIR, 'index.html');
    const type = MIME[extname(file)] ?? 'application/octet-stream';
    return new Response(readFileSync(file), {
      headers: {
        'content-type': type,
        'content-security-policy': CSP,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      },
    });
  });

  buildMenu();
  remote.boot();
  // Control desde el teléfono: al despertar la Mac o cambiar de red (otra IP, otra Wi‑Fi, cable↔Wi‑Fi)
  // la conexión con el relay se rehace al instante, sin esperar a que caduque.
  powerMonitor.on('resume', () => remote.kick('La computadora despertó: reconectando.'));
  powerMonitor.on('unlock-screen', () => remote.kick('Reconectando.'));
  let netSig = networkSignature();
  setInterval(() => {
    const now = networkSignature();
    if (now !== netSig) {
      netSig = now;
      remote.kick();
    }
  }, 10_000).unref?.();
  // No se reabre el último proyecto en silencio: la bienvenida muestra los proyectos
  // abiertos recientemente y tú eliges con cuál trabajar.
  createMainWindow();
  setTimeout(() => void refreshUpdate(), 10_000);
  setInterval(() => void refreshUpdate(), UPDATE_EVERY_MS).unref?.();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  host?.kill();
  if (process.platform !== 'darwin') app.quit();
});
