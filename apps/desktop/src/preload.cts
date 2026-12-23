// Preload con sandbox: expone SOLO este puente a la UI. Sin Node, sin ipcRenderer directo.
import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('guardian', {
  call: (method: string, ...args: unknown[]) => ipcRenderer.invoke('guardian:call', method, args),
  openPreview: (url: string, mode: 'web' | 'mobile' | 'both') => ipcRenderer.invoke('preview:open', url, mode),
  openDiagram: (conn: string, db?: string) => ipcRenderer.invoke('diagram:open', conn, db),
  /** Abre una pantalla en su propia ventana (o la trae al frente si ya está abierta). */
  detachWindow: (page: string) => ipcRenderer.invoke('window:detach', page),
  setSecret: (name: string, value: string) => ipcRenderer.invoke('secrets:set', name, value),
  projectStatus: () => ipcRenderer.invoke('project:status'),
  projectWriteAccess: () => ipcRenderer.invoke('project:writeAccess'),
  openProject: () => ipcRenderer.invoke('project:open'),
  createProject: (input: unknown) => ipcRenderer.invoke('project:create', input),
  recentProjects: () => ipcRenderer.invoke('project:recent'),
  openRecentProject: (path: string) => ipcRenderer.invoke('project:openRecent', path),
  projectReport: (path: string) => ipcRenderer.invoke('project:report', path),
  removeProject: (path: string, opts: { deleteConfig: boolean }) => ipcRenderer.invoke('project:remove', path, opts),
  openReport: (file: string) => ipcRenderer.invoke('report:open', file),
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
  runApps: () => ipcRenderer.invoke('run:apps'),
  gitStatus: () => ipcRenderer.invoke('git:status'),
  gitLog: (opts?: unknown) => ipcRenderer.invoke('git:log', opts),
  gitShow: (hash: string) => ipcRenderer.invoke('git:show', hash),
  gitDiff: (opts: unknown) => ipcRenderer.invoke('git:diff', opts),
  gitFileAt: (hash: string, path: string) => ipcRenderer.invoke('git:fileAt', hash, path),
  gitAction: (action: unknown, repo?: string) => ipcRenderer.invoke('git:action', action, repo),
  gitRepos: () => ipcRenderer.invoke('git:repos'),
  gitBranchesOf: (repo: string) => ipcRenderer.invoke('git:branches', repo),
  scriptsList: () => ipcRenderer.invoke('scripts:list'),
  gitGraph: (limit: number) => ipcRenderer.invoke('git:graph', limit),
  gitPrs: () => ipcRenderer.invoke('git:prs'),
  scriptsRun: (id: string) => ipcRenderer.invoke('scripts:run', id),
  runScripts: (app?: string) => ipcRenderer.invoke('run:scripts', app),
  runStart: (name: string, port?: number, app?: string) => ipcRenderer.invoke('run:start', name, port, app),
  runFix: (issueId: string, index: number) => ipcRenderer.invoke('run:fix', issueId, index),
  runStop: () => ipcRenderer.invoke('run:stop'),
  runSetup: () => ipcRenderer.invoke('run:setup'),
  runStatus: () => ipcRenderer.invoke('run:status'),
  /** API vinculada (otra carpeta): un proceso propio junto al app. */
  apiPickFolder: () => ipcRenderer.invoke('api:pickFolder'),
  apiLinks: () => ipcRenderer.invoke('api:links'),
  /** ¿Hay una versión nueva de Guardian? (página oficial o GitHub) */
  appUpdate: () => ipcRenderer.invoke('app:update'),
  appCheckUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  onAppUpdate: (cb: (info: unknown) => void) => {
    const handler = (_e: unknown, info: unknown) => cb(info);
    ipcRenderer.on('app:update', handler);
    return () => ipcRenderer.removeListener('app:update', handler);
  },
  apiStatus: () => ipcRenderer.invoke('api:status'),
  apiScripts: (id: string) => ipcRenderer.invoke('api:scripts', id),
  apiStart: (id: string, script?: string) => ipcRenderer.invoke('api:start', id, script),
  apiStop: (id: string) => ipcRenderer.invoke('api:stop', id),
  apiFix: (id: string, issueId: string, index: number) => ipcRenderer.invoke('api:fix', id, issueId, index),
  onApiUpdate: (cb: (ev: unknown) => void) => {
    const handler = (_e: unknown, ev: unknown) => cb(ev);
    ipcRenderer.on('api:update', handler);
    return () => ipcRenderer.removeListener('api:update', handler);
  },
  onRunUpdate: (cb: (state: unknown) => void) => {
    const handler = (_e: unknown, state: unknown) => cb(state);
    ipcRenderer.on('run:update', handler);
    return () => ipcRenderer.removeListener('run:update', handler);
  },
  /** Terminal completa (pty): pestañas con tu shell real. */
  ptyAvailable: () => ipcRenderer.invoke('pty:available'),
  ptyCreate: (id: string, cols: number, rows: number) => ipcRenderer.invoke('pty:create', id, cols, rows),
  ptyWrite: (id: string, data: string) => ipcRenderer.send('pty:write', id, data),
  ptyResize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
  ptyKill: (id: string) => ipcRenderer.invoke('pty:kill', id),
  ptyPasteImage: (base64: string, mediaType: string) => ipcRenderer.invoke('pty:pasteImage', base64, mediaType),
  /** Ruta real de un archivo arrastrado (fotos a la terminal). */
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  onPtyEvent: (cb: (ev: unknown) => void) => {
    const handler = (_: unknown, ev: unknown) => cb(ev);
    ipcRenderer.on('pty:event', handler);
    return () => ipcRenderer.removeListener('pty:event', handler);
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
  remoteAllowDeploy: (on: boolean) => ipcRenderer.invoke('remote:allowDeploy', on),
  onRemoteChanged: (cb: (st: unknown) => void) => {
    const handler = (_e: unknown, st: unknown) => cb(st);
    ipcRenderer.on('remote:changed', handler);
    return () => ipcRenderer.removeListener('remote:changed', handler);
  },
  /** Sesiones de IA en la terminal (claude, codex…): Guardian las audita y avisa al terminar. */
  aiSessions: () => ipcRenderer.invoke('ai-session:list'),
  onAiSession: (cb: (ev: unknown) => void) => {
    const handler = (_e: unknown, ev: unknown) => cb(ev);
    ipcRenderer.on('ai-session:event', handler);
    return () => ipcRenderer.removeListener('ai-session:event', handler);
  },
  /** Equipo: tareas compartidas con otros Guardian del mismo repo. */
  team: (action: string, ...args: unknown[]) => ipcRenderer.invoke('team:call', action, args),
  onTeamChanged: (cb: (st: unknown) => void) => {
    const handler = (_e: unknown, st: unknown) => cb(st);
    ipcRenderer.on('team:changed', handler);
    return () => ipcRenderer.removeListener('team:changed', handler);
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
