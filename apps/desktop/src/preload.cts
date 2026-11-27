// Preload con sandbox: expone SOLO este puente a la UI. Sin Node, sin ipcRenderer directo.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('guardian', {
  call: (method: string, ...args: unknown[]) => ipcRenderer.invoke('guardian:call', method, args),
  openPreview: (url: string, mode: 'web' | 'mobile' | 'both') => ipcRenderer.invoke('preview:open', url, mode),
  /** Abre el editor en su propia ventana (o la trae al frente si ya está abierta). */
  detachEditor: () => ipcRenderer.invoke('editor:detach'),
  setSecret: (name: string, value: string) => ipcRenderer.invoke('secrets:set', name, value),
  projectStatus: () => ipcRenderer.invoke('project:status'),
  projectWriteAccess: () => ipcRenderer.invoke('project:writeAccess'),
  openProject: () => ipcRenderer.invoke('project:open'),
  createProject: (input: unknown) => ipcRenderer.invoke('project:create', input),
  recentProjects: () => ipcRenderer.invoke('project:recent'),
  openRecentProject: (path: string) => ipcRenderer.invoke('project:openRecent', path),
  /** Avisa cuando el proyecto cambia (también desde el menú Archivo → Abrir proyecto…). */
  onProjectChanged: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('project:changed', handler);
    return () => ipcRenderer.removeListener('project:changed', handler);
  },
  llmStatus: () => ipcRenderer.invoke('llm:status'),
  llmSave: (dto: unknown) => ipcRenderer.invoke('llm:save', dto),
  llmTest: () => ipcRenderer.invoke('llm:test'),
  llmOpenLogin: () => ipcRenderer.invoke('llm:login'),
  runScripts: () => ipcRenderer.invoke('run:scripts'),
  runStart: (name: string, port?: number) => ipcRenderer.invoke('run:start', name, port),
  runFix: (issueId: string, index: number) => ipcRenderer.invoke('run:fix', issueId, index),
  runStop: () => ipcRenderer.invoke('run:stop'),
  runSetup: () => ipcRenderer.invoke('run:setup'),
  runStatus: () => ipcRenderer.invoke('run:status'),
  onRunUpdate: (cb: (state: unknown) => void) => {
    const handler = (_e: unknown, state: unknown) => cb(state);
    ipcRenderer.on('run:update', handler);
    return () => ipcRenderer.removeListener('run:update', handler);
  },
  /** Terminal: cada comando lo revisa Guardian y pide tu permiso con un diálogo nativo. */
  termRun: (command: string, cwd: string, admin: boolean) => ipcRenderer.invoke('term:run', command, cwd, admin),
  termInput: (id: string, text: string) => ipcRenderer.invoke('term:input', id, text),
  termKill: (id: string) => ipcRenderer.invoke('term:kill', id),
  onTermEvent: (cb: (ev: unknown) => void) => {
    const handler = (_e: unknown, ev: unknown) => cb(ev);
    ipcRenderer.on('term:event', handler);
    return () => ipcRenderer.removeListener('term:event', handler);
  },
  openInEditor: (editor: 'vscode' | 'webstorm' | 'finder', path?: string, line?: number) => ipcRenderer.invoke('editor:open', editor, path, line),
  /** Control desde el teléfono: la app se conecta al relay (salida) y el teléfono habla con ella. */
  remoteStatus: () => ipcRenderer.invoke('remote:status'),
  remoteEnable: (on: boolean) => ipcRenderer.invoke('remote:enable', on),
  remoteRelay: (url: string) => ipcRenderer.invoke('remote:relay', url),
  remotePair: () => ipcRenderer.invoke('remote:pair'),
  remoteRevoke: (phoneId: string) => ipcRenderer.invoke('remote:revoke', phoneId),
  onRemoteChanged: (cb: (st: unknown) => void) => {
    const handler = (_e: unknown, st: unknown) => cb(st);
    ipcRenderer.on('remote:changed', handler);
    return () => ipcRenderer.removeListener('remote:changed', handler);
  },
  /** Base de datos: conexiones, tablas, filas y SQL (los cambios piden confirmación). */
  db: (action: string, ...args: unknown[]) => ipcRenderer.invoke('db:call', action, args),
  apiTry: (req: unknown) => ipcRenderer.invoke('api:try', req),
  /** Auditoría de seguridad (skill de Cloudflare): iniciarla pide confirmación en un diálogo nativo. */
  audit: (action: 'status' | 'runs' | 'run' | 'start' | 'cancel', arg?: unknown) => ipcRenderer.invoke(`audit:${action}`, arg),
  onAuditUpdate: (cb: (st: unknown) => void) => {
    const handler = (_e: unknown, st: unknown) => cb(st);
    ipcRenderer.on('audit:update', handler);
    return () => ipcRenderer.removeListener('audit:update', handler);
  },
  /** Despliegue: destinos, plan, script de preparación y ejecuciones (desplegar pide confirmación nativa). */
  deploy: (action: string, ...args: unknown[]) => ipcRenderer.invoke('deploy:call', action, args),
  onDeployUpdate: (cb: (run: unknown) => void) => {
    const handler = (_e: unknown, run: unknown) => cb(run);
    ipcRenderer.on('deploy:update', handler);
    return () => ipcRenderer.removeListener('deploy:update', handler);
  },
  platform: process.platform,
});
