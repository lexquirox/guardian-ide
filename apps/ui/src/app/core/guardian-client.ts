import { Injectable, computed, signal } from '@angular/core';
import type { TeamAdaptDto, TeamAiReviewDto, TeamInviteDto, TeamStatusDto, TeamTaskInputDto,
  AgentDto,
  AgentReuseDto,
  AgentReviewDto,
  AgentSuggestionDto,
  AgentsOverviewDto,
  ChatApplyResultDto,
  CompileStatusDto,
  DeployConfigDto,
  DeployLayoutDto,
  DeployPlanDto,
  DeployRunDto,
  DeployTargetDto,
  ActivityDto,
  AssessmentDto,
  ChatListItemDto,
  ChatMessageDto,
  ChatSendDto,
  ChatSessionDto,
  RunAppDto,
  RunScriptDto,
  GitActionDto,
  GitBranchDto,
  GitActionResultDto,
  ProjectScriptDto,
  GitGraphDto,
  GitPullRequestsDto,
  ProjectScriptRunDto,
  GitCommitDetailDto,
  GitCommitDto,
  GitDiffDto,
  GitStatusDto,
  NewSecurityControlDto,
  RunStatusDto,
  GuardianApi,
  GuardianVersionsDto,
  LlmSaveDto,
  LlmStatusDto,
  LlmTestDto,
  PendingProposalDto,
  EndpointIndexDto,
  FileInspectionDto,
  OpenedFileDto,
  PolicySummaryDto,
  ProjectStatusDto,
  ProgressReportDto,
  AutomationListDto,
  ProductionPolicyDto,
  ProductionReportDto,
  TaskJobDto,
  ChainActionDto,
  ChainDto,
  ProgressStatusDto,
  RecentProjectDto,
  SaveResultDto,
  SecurityOptionsDto,
  SecurityOptionsUpdateDto,
  TreeEntryDto,
  WorkspaceApi,
  SelectionRelationsDto,
  WorkStatusDto,
  IgnoredFindingDto,
  StrategicSummaryDto,
  HistoryTimelineDto,
  ArchitectureStatusDto,
  ArchitectureAdoptDto,
  CreateAppDto,
  DesignOverviewDto,
  DesignSetupDto,
  DesignRefDto,
  RemoteStatusDto,
  RemoteInfoDto,
  RemotePairingDto,
  PipelineStatusDto,
  TaskRequestDto,
  WriteAccessDto,
  SkillsOverviewDto,
  SkillDto,
  ChatTaskInfoDto,
  PentestOverviewDto,
  PentestPlanDto,
  PentestReportDto,
  SkillStepDto,
  RemoteRunDto,
  DataModelDto,
  SecurityAuditRunDto,
  SecurityAuditStatusDto,
  DbConnectionDto,
  DbTestDto,
  DbTraceDto,
  DbQueryResultDto,
  DbRowsDto,
  DbTableInfoDto,
  BackendOverviewDto,
  ApiLinkDto,
  ApiLinksOverviewDto,
  NewApiLinkDto,
  LinkedApiDto,
  ReadinessDto,
  AppUpdateDto,
  PhoneDeployPrepareDto,
  PhoneProjectDto,
  OpenApiDto,
  RunPreviewDto,
  UsageRangeDto,
  UsageReportDto,
  CostSettingsDto,
  GuardianFileGroupDto,
  BenchmarkOverviewDto,
  BenchmarkSettingsDto,
  BenchmarkResultDto,
  CostSettingsUpdateDto,
} from '@guardian/contracts';

/** Puente que expone el preload de Electron (sin acceso a Node en la UI). */
interface DesktopBridge {
  call(method: keyof GuardianApi | keyof WorkspaceApi, ...args: unknown[]): Promise<unknown>;
  openInEditor(editor: ExternalEditor, path?: string, line?: number): Promise<{ ok: boolean }>;
  openPreview(url: string, mode: 'web' | 'mobile' | 'both'): Promise<void>;
  detachWindow(page: 'archivos' | 'ejecutar' | 'git' | 'conversacion'): Promise<void>;
  projectStatus(): Promise<ProjectStatusDto>;
  projectWriteAccess(): Promise<WriteAccessDto>;
  openProject(): Promise<ProjectStatusDto>;
  createProject(input: CreateAppDto): Promise<{ canceled: boolean; status?: ProjectStatusDto }>;
  recentProjects(): Promise<RecentProjectDto[]>;
  openRecentProject(path: string): Promise<ProjectStatusDto>;
  projectReport(path: string): Promise<{ html: string; pdf: string }>;
  removeProject(path: string, opts: { deleteConfig: boolean }): Promise<{ removed: boolean; deletedConfig: boolean; current: boolean; report?: { html: string; pdf: string } }>;
  openReport(file: string): Promise<boolean>;
  onProjectChanged(cb: () => void): () => void;
  runApps(): Promise<{ apps: RunAppDto[]; default?: string }>;
  gitStatus(): Promise<GitStatusDto>;
  gitLog(opts?: { limit?: number; skip?: number; path?: string; search?: string }): Promise<GitCommitDto[]>;
  gitShow(hash: string): Promise<GitCommitDetailDto>;
  gitDiff(opts: { path: string; hash?: string; staged?: boolean; untracked?: boolean; context?: number }): Promise<GitDiffDto>;
  gitFileAt(hash: string, path: string): Promise<string>;
  gitAction(action: GitActionDto, repo?: string): Promise<GitActionResultDto>;
  gitRepos(): Promise<{ name: string; path: string; main: boolean; branch?: string; ahead: number; behind: number; changes: number }[]>;
  gitBranchesOf(repo: string): Promise<GitBranchDto[]>;
  scriptsList(): Promise<ProjectScriptDto[]>;
  gitGraph(limit: number): Promise<GitGraphDto>;
  gitPrs(): Promise<GitPullRequestsDto>;
  scriptsRun(id: string): Promise<ProjectScriptRunDto>;
  runScripts(app?: string): Promise<RunScriptDto[]>;
  runStart(name: string, port?: number, app?: string): Promise<RunStatusDto>;
  runFix(issueId: string, index: number): Promise<RunStatusDto>;
  runStop(): Promise<RunStatusDto>;
  runSetup(): Promise<{ added: string[]; files: string[]; script?: string }>;
  runStatus(): Promise<RunStatusDto>;
  onRunUpdate(cb: (s: RunStatusDto) => void): () => void;
  apiPickFolder(): Promise<{ canceled: boolean; link?: ApiLinkDto }>;
  apiLinks(): Promise<LinkedApiDto[]>;
  appUpdate(): Promise<AppUpdateDto>;
  appCheckUpdate(): Promise<AppUpdateDto>;
  onAppUpdate(cb: (info: AppUpdateDto) => void): () => void;
  apiStatus(): Promise<Record<string, RunStatusDto>>;
  apiScripts(id: string): Promise<RunScriptDto[]>;
  apiStart(id: string, script?: string): Promise<RunStatusDto>;
  apiStop(id: string): Promise<RunStatusDto>;
  apiFix(id: string, issueId: string, index: number): Promise<RunStatusDto>;
  onApiUpdate(cb: (ev: { id: string; state: RunStatusDto }) => void): () => void;
  termRun(command: string, cwd: string, admin: boolean): Promise<TermResultDto>;
  termInput(id: string, text: string): Promise<boolean>;
  termKill(id: string): Promise<boolean>;
  onTermEvent(cb: (ev: TermEventDto) => void): () => void;
  ptyAvailable(): Promise<boolean>;
  ptyCreate(id: string, cols: number, rows: number): Promise<boolean>;
  ptyWrite(id: string, data: string): void;
  ptyResize(id: string, cols: number, rows: number): void;
  ptyKill(id: string): Promise<boolean>;
  ptyPasteImage(base64: string, mediaType: string): Promise<string>;
  pathForFile(file: File): string;
  onPtyEvent(cb: (ev: { id: string; type: 'data'; data: string } | { id: string; type: 'exit'; code: number }) => void): () => void;
  /** Sesiones de IA en la terminal (claude, codex…) que Guardian está registrando. */
  aiSessions?(): Promise<{ ptyId: string; sessionId?: string; tool: string; startedAt: string }[]>;
  onAiSession?(cb: (ev: AiSessionEventDto) => void): () => void;
  remoteStatus(): Promise<RemoteStatusDto>;
  remoteEnable(on: boolean): Promise<RemoteStatusDto>;
  remoteAllowDeploy(on: boolean): Promise<RemoteStatusDto>;
  remoteRelay(url: string): Promise<RemoteStatusDto>;
  remotePair(): Promise<RemotePairingDto>;
  remoteRevoke(phoneId: string): Promise<RemoteStatusDto>;
  onRemoteChanged(cb: (st: RemoteStatusDto) => void): () => void;
  llmStatus(): Promise<LlmStatusDto>;
  llmSave(dto: LlmSaveDto): Promise<{ ok: boolean }>;
  llmTest(): Promise<LlmTestDto>;
  llmOpenLogin(): Promise<{ ok: boolean }>;
  db(action: string, ...args: unknown[]): Promise<unknown>;
  apiTry(req: ApiTryRequest): Promise<ApiTryResult>;
  audit(action: 'status' | 'runs' | 'run' | 'start' | 'cancel', arg?: unknown): Promise<unknown>;
  onAuditUpdate(cb: (st: SecurityAuditStatusDto) => void): () => void;
  deploy(action: string, ...args: unknown[]): Promise<unknown>;
  onDeployUpdate(cb: (run: DeployRunDto) => void): () => void;
  platform: string;
}

export interface ApiTryRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}
export interface ApiTryResult {
  status: number;
  ms: number;
  headers: Record<string, string>;
  body: string;
}

/** Aviso del escritorio: una IA de terminal empezó o terminó dentro de una pestaña. */
export interface AiSessionEventDto {
  phase: 'start' | 'progress' | 'end';
  ptyId: string;
  sessionId: string;
  tool: string;
  files?: number;
  commits?: number;
  findings?: number;
  durationMs?: number;
  /** Archivos cambiados hasta ahora (en vivo y al terminar). */
  paths?: string[];
}

declare global {
  interface Window {
    guardian?: DesktopBridge;
  }
}

export type ConnectionMode = 'desktop' | 'remote' | 'relay';

/** Sesión del teléfono con el relay (la cookie es httpOnly: el navegador la guarda, el código no la ve). */
export interface RelaySession {
  paired: boolean;
  phone?: { label: string };
  device?: { name: string; online: boolean };
}

/** Respuesta de la terminal al pedir un comando (ver apps/desktop/src/main.ts term:run). */
export type TermResultDto =
  | { kind: 'started'; id: string; admin: boolean; command: string; warnings: string[] }
  | { kind: 'blocked'; reasons: string[] }
  | { kind: 'denied' }
  | { kind: 'cd'; cwd: string }
  | { kind: 'clear' }
  | { kind: 'error'; message: string };

export type TermEventDto =
  | { id: string; type: 'data'; text: string; stream: 'out' | 'err' }
  | { id: string; type: 'exit'; code: number | null; signal?: string; durationMs: number; note?: string };
export type ExternalEditor = 'vscode' | 'webstorm' | 'finder';

/**
 * Un solo cliente para todas las plataformas:
 * - Escritorio: IPC hacia Nest embebido (sin red, sin token).
 * - PWA / móvil: HTTP a tu API con token Bearer.
 *
 * El token vive SOLO en memoria (regla SEC-COOKIE: nada de tokens en localStorage).
 */
/** ?from=…&to=… para el informe de consumo. */
function usageQuery(r: UsageRangeDto): string {
  const q = new URLSearchParams();
  if (r.from) q.set('from', r.from);
  if (r.to) q.set('to', r.to);
  const t = q.toString();
  return t ? `?${t}` : '';
}

@Injectable({ providedIn: 'root' })
export class GuardianClient implements GuardianApi {
  readonly isDesktop = typeof window !== 'undefined' && !!window.guardian;
  readonly apiUrl = signal<string>('');
  private readonly token = signal<string>('');
  /**
   * PWA servida en <dominio>/app/: habla con la app de escritorio de tu computadora
   * a través del relay (/relay/api), con la cookie httpOnly del teléfono vinculado.
   */
  readonly isRelay = !this.isDesktop && typeof document !== 'undefined' && new URL(document.baseURI).pathname.startsWith('/app/');
  /** Llamadas por método (IPC en escritorio, relay en el teléfono) en vez de rutas REST. */
  private readonly ipc = this.isDesktop || this.isRelay;
  readonly relay = signal<RelaySession | undefined>(undefined);
  readonly connected = computed(() => this.isDesktop || (this.isRelay ? !!this.relay()?.paired : this.apiUrl() !== '' && this.token() !== ''));
  readonly mode = computed<ConnectionMode>(() => (this.isDesktop ? 'desktop' : this.isRelay ? 'relay' : 'remote'));

  /** Estado de la vinculación del teléfono (y si la computadora está en línea). */
  async relaySession(): Promise<RelaySession> {
    const res = await fetch('/relay/session', { credentials: 'same-origin', cache: 'no-store' });
    const s = (await res.json()) as RelaySession;
    this.relay.set(s);
    return s;
  }

  async relayPair(code: string, label: string): Promise<RelaySession> {
    const res = await fetch('/relay/pair', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-guardian-relay': '1' },
      body: JSON.stringify({ code, label }),
    });
    const data = (await res.json()) as RelaySession & { error?: string };
    if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`);
    this.relay.set(data);
    await this.refreshProject().catch(() => undefined);
    this.projectVersion.update((v) => v + 1);
    return data;
  }

  async relayLogout(): Promise<void> {
    await fetch('/relay/logout', { method: 'POST', credentials: 'same-origin', headers: { 'x-guardian-relay': '1' } });
    this.relay.set({ paired: false });
  }

  private async viaRelay<T>(method: string, args: unknown[]): Promise<T> {
    let res: Response;
    try {
      res = await fetch('/relay/api', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', 'x-guardian-relay': '1' },
        body: JSON.stringify({ method, args }),
      });
    } catch {
      throw new Error('Sin conexión a internet.');
    }
    const data = (await res.json().catch(() => ({}))) as { value?: T; error?: string };
    if (res.status === 401) this.relay.set({ paired: false });
    if (res.status === 503) this.relay.update((s) => (s?.device ? { ...s, device: { ...s.device, online: false } } : s));
    if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`);
    if (this.relay()?.device && !this.relay()!.device!.online) this.relay.update((s) => ({ ...s!, device: { ...s!.device!, online: true } }));
    return data.value as T;
  }

  configureRemote(apiUrl: string, token: string): void {
    const u = new URL(apiUrl);
    if (u.protocol !== 'https:' && u.hostname !== 'localhost') throw new Error('La API debe usar https.');
    this.apiUrl.set(u.origin);
    this.token.set(token);
  }

  disconnect(): void {
    this.token.set('');
  }

  private async http<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
    if (!this.connected()) throw new Error('Configura la conexión en Ajustes.');
    const res = await fetch(`${this.apiUrl()}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit',
      cache: 'no-store',
    });
    const text = await res.text();
    const data = text ? (res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text) : undefined;
    if (!res.ok) {
      // Nest responde { message, error: 'Bad Request' }: el motivo real está en message
      // (a veces una lista). Otros servidores de Guardian responden { error: motivo }.
      const d = data as { error?: string; message?: string | string[]; issues?: string[] } | string | undefined;
      const base = typeof d === 'string' ? d : (Array.isArray(d?.message) ? d.message.join('; ') : d?.message) || d?.error;
      const reason = typeof d === 'object' && d?.issues?.length ? `${base ?? 'Entrada inválida'}: ${d.issues.slice(0, 3).join('; ')}` : base;
      throw new Error(reason || `Error ${res.status}`);
    }
    return data as T;
  }

  private async desktop<T>(method: keyof GuardianApi | keyof WorkspaceApi, ...args: unknown[]): Promise<T> {
    if (this.isRelay) return this.viaRelay<T>(method, args);
    try {
      return (await window.guardian!.call(method, ...args)) as T;
    } catch (e) {
      // Electron antepone "Error invoking remote method …": se muestra solo el motivo.
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(msg.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
    }
  }

  taskStart(req: TaskRequestDto): Promise<TaskJobDto> {
    return this.ipc ? this.desktop('taskStart', req) : this.http('POST', '/guardian/tasks/jobs', req);
  }
  taskJobs(): Promise<TaskJobDto[]> {
    return this.ipc ? this.desktop('taskJobs') : this.http('GET', '/guardian/tasks/jobs');
  }
  taskJob(id: string): Promise<TaskJobDto> {
    return this.ipc ? this.desktop('taskJob', id) : this.http('GET', `/guardian/tasks/jobs/${encodeURIComponent(id)}`);
  }

  listPending(): Promise<PendingProposalDto[]> {
    return this.ipc ? this.desktop('listPending') : this.http('GET', '/guardian/pending');
  }
  submitTask(req: TaskRequestDto): Promise<unknown> {
    return this.ipc ? this.desktop('submitTask', req) : this.http('POST', '/guardian/tasks', req);
  }
  approve(taskId: string, note?: string): Promise<unknown> {
    return this.ipc ? this.desktop('approve', taskId, note) : this.http('POST', `/guardian/proposals/${taskId}/approve`, { note });
  }
  reject(taskId: string, note?: string): Promise<unknown> {
    return this.ipc ? this.desktop('reject', taskId, note) : this.http('POST', `/guardian/proposals/${taskId}/reject`, { note });
  }
  async apply(taskId: string, commit: boolean): Promise<unknown> {
    const r = await (this.ipc ? this.desktop('apply', taskId, commit) : this.http('POST', `/guardian/proposals/${taskId}/apply`, { commit }));
    this.codeChanged();
    return r;
  }
  async rollback(taskId: string, force: boolean): Promise<unknown> {
    const r = await (this.ipc ? this.desktop('rollback', taskId, force) : this.http('POST', `/guardian/proposals/${taskId}/rollback`, { force }));
    this.codeChanged();
    return r;
  }
  historyReport(): Promise<StrategicSummaryDto> {
    return this.ipc ? this.desktop('historyReport') : this.http('GET', '/guardian/history');
  }
  policy(): Promise<PolicySummaryDto> {
    return this.ipc ? this.desktop('policy') : this.http('GET', '/guardian/policy');
  }
  assessProject(): Promise<AssessmentDto> {
    return this.ipc ? this.desktop('assessProject') : this.http('POST', '/guardian/assess', {});
  }
  guardianVersions(): Promise<GuardianVersionsDto> {
    return this.ipc ? this.desktop('guardianVersions') : this.http('GET', '/guardian/versions');
  }
  saveGuardianVersion(note?: string): Promise<{ version: string; changed: boolean }> {
    return this.ipc ? this.desktop('saveGuardianVersion', note) : this.http('POST', '/guardian/versions', { note });
  }
  pipelineStatus(): Promise<PipelineStatusDto> {
    return this.ipc ? this.desktop('pipelineStatus') : this.http('GET', '/guardian/pipeline');
  }

  taskCancel(id: string): Promise<TaskJobDto> {
    return this.ipc ? this.desktop('taskCancel', id) : this.http('POST', `/guardian/tasks/jobs/${encodeURIComponent(id)}/cancel`, {});
  }

  architecture(): Promise<ArchitectureStatusDto> {
    return this.ipc ? this.desktop('architecture') : this.http('GET', '/guardian/architecture');
  }

  architectureAdopt(input: ArchitectureAdoptDto): Promise<ArchitectureStatusDto> {
    return this.ipc ? this.desktop('architectureAdopt', input) : this.http('PUT', '/guardian/architecture', input);
  }

  architectureHardening(): Promise<unknown> {
    return this.ipc ? this.desktop('architectureHardening') : this.http('POST', '/guardian/architecture/hardening', {});
  }

  designOverview(): Promise<DesignOverviewDto> {
    return this.ipc ? this.desktop('designOverview') : this.http('GET', '/guardian/design');
  }
  designSetupGet(): Promise<DesignSetupDto | null> {
    return this.ipc ? this.desktop('designSetupGet') : this.http('GET', '/guardian/design/setup');
  }
  designSetup(input: DesignSetupDto): Promise<DesignOverviewDto> {
    return this.ipc ? this.desktop('designSetup', input) : this.http('PUT', '/guardian/design', input);
  }
  designReferenceAdd(input: { folder: string; name: string; base64?: string; text?: string; note?: string }): Promise<DesignRefDto> {
    return this.ipc ? this.desktop('designReferenceAdd', input) : this.http('POST', '/guardian/design/references', input);
  }
  designReferenceRemove(path: string): Promise<DesignOverviewDto> {
    return this.ipc ? this.desktop('designReferenceRemove', path) : this.http('POST', '/guardian/design/references/remove', { path });
  }
  designReferenceImage(path: string): Promise<{ mediaType: string; base64: string }> {
    return this.ipc ? this.desktop('designReferenceImage', path) : this.http('POST', '/guardian/design/references/image', { path });
  }

  historyTimeline(): Promise<HistoryTimelineDto> {
    return this.ipc ? this.desktop('historyTimeline') : this.http('GET', '/guardian/history/timeline');
  }

  historyMarkdown(): Promise<string> {
    return this.ipc ? this.desktop('historyMarkdown') : this.http('GET', '/guardian/history.md');
  }

  usageReport(range: UsageRangeDto = {}): Promise<UsageReportDto> {
    return this.ipc ? this.desktop('usageReport', range) : this.http('GET', `/guardian/usage${usageQuery(range)}`);
  }

  benchmark(): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmark') : this.http('GET', '/guardian/benchmark');
  }

  benchmarkStart(): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkStart') : this.http('POST', '/guardian/benchmark/start', {});
  }

  benchmarkCancel(): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkCancel') : this.http('POST', '/guardian/benchmark/cancel', {});
  }

  benchmarkInit(input: { url?: string }): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkInit', input) : this.http('POST', '/guardian/benchmark/init', input);
  }

  benchmarkBaseline(id: string): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkBaseline', id) : this.http('POST', '/guardian/benchmark/baseline', { id });
  }

  benchmarkProbe(): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkProbe') : this.http('POST', '/guardian/benchmark/probe', {});
  }

  benchmarkAuth(input: { value: string }): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkAuth', input) : this.http('POST', '/guardian/benchmark/auth', input);
  }

  benchmarkUrl(input: { url: string }): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkUrl', input) : this.http('POST', '/guardian/benchmark/url', input);
  }

  benchmarkSettings(input: BenchmarkSettingsDto): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkSettings', input) : this.http('POST', '/guardian/benchmark/settings', input);
  }

  benchmarkK6Export(): Promise<{ path: string; command: string }> {
    return this.ipc ? this.desktop('benchmarkK6Export') : this.http('POST', '/guardian/benchmark/k6/export', {});
  }

  benchmarkK6Script(text: string): Promise<BenchmarkOverviewDto & { warnings: string[] }> {
    return this.ipc ? this.desktop('benchmarkK6Script', text) : this.http('POST', '/guardian/benchmark/k6/script', { text });
  }

  benchmarkSweep(): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkSweep') : this.http('POST', '/guardian/benchmark/sweep', {});
  }

  benchmarkSweepCancel(): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkSweepCancel') : this.http('POST', '/guardian/benchmark/sweep/cancel', {});
  }

  benchmarkParams(params: Record<string, string>): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkParams', params) : this.http('POST', '/guardian/benchmark/params', { params });
  }

  benchmarkK6Clear(): Promise<BenchmarkOverviewDto> {
    return this.ipc ? this.desktop('benchmarkK6Clear') : this.http('POST', '/guardian/benchmark/k6/clear', {});
  }

  benchmarkImportK6(json: string): Promise<BenchmarkResultDto> {
    return this.ipc ? this.desktop('benchmarkImportK6', json) : this.http('POST', '/guardian/benchmark/k6', { json });
  }

  costSettings(): Promise<CostSettingsDto> {
    return this.ipc ? this.desktop('costSettings') : this.http('GET', '/guardian/cost-settings');
  }

  setCostSettings(update: CostSettingsUpdateDto): Promise<CostSettingsDto> {
    return this.ipc ? this.desktop('setCostSettings', update) : this.http('PUT', '/guardian/cost-settings', update);
  }

  usageCsv(range: UsageRangeDto = {}): Promise<string> {
    return this.ipc ? this.desktop('usageCsv', range) : this.http('GET', `/guardian/usage.csv${usageQuery(range)}`);
  }
  health(): Promise<{ ok: boolean; mode: 'local' | 'server'; version: string }> {
    return this.ipc ? this.desktop('health') : this.http('GET', '/health');
  }
  auditStatus(): Promise<{ ok: boolean; entries: number; brokenAt?: number; reason?: string }> {
    return this.ipc ? this.desktop('auditStatus') : this.http('GET', '/guardian/audit');
  }
  auditRepair(): Promise<{ repaired: boolean; relinked: number[]; backup?: string }> {
    return this.ipc ? this.desktop('auditRepair') : this.http('POST', '/guardian/audit/repair', {});
  }
  /** Idioma de la persona: la IA responde en ese idioma. */
  setLanguage(lang: string): Promise<{ lang: string }> {
    return this.ipc ? this.desktop('setLanguage', lang) : this.http('POST', '/guardian/language', { lang });
  }
  /** Compila todas las partes del proyecto (sin generar archivos) y devuelve el resultado. */
  verifyCompile(): Promise<CompileStatusDto> {
    return this.ipc ? this.desktop('verifyCompile') : this.http('POST', '/guardian/verify/compile', {});
  }
  production(): Promise<ProductionReportDto> {
    return this.ipc ? this.desktop('production') : this.http('GET', '/guardian/production');
  }
  productionPolicy(): Promise<ProductionPolicyDto> {
    return this.ipc ? this.desktop('productionPolicy') : this.http('GET', '/guardian/production/policy');
  }
  setProductionPolicy(input: { disabledChecks?: string[]; enabled?: boolean; reason: string }): Promise<ProductionPolicyDto & { version: string }> {
    return this.ipc ? this.desktop('setProductionPolicy', input) : this.http('PUT', '/guardian/production/policy', input);
  }
  automationList(): Promise<AutomationListDto> {
    return this.ipc ? this.desktop('automationList') : this.http('GET', '/guardian/automation');
  }
  automationGet(id: string): Promise<ChainDto> {
    return this.ipc ? this.desktop('automationGet', id) : this.http('GET', `/guardian/automation/${encodeURIComponent(id)}`);
  }
  automationCreate(input: { fromTaskId?: string; fromProgress?: string[]; fromSkill?: string; title?: string; everyMinutes?: number }): Promise<ChainDto> {
    return this.ipc ? this.desktop('automationCreate', input) : this.http('POST', '/guardian/automation', input);
  }
  dataModel(): Promise<DataModelDto> {
    return this.ipc ? this.desktop('dataModel') : this.http('GET', '/guardian/data-model');
  }
  backendOverview(): Promise<BackendOverviewDto> {
    return this.ipc ? this.desktop('backendOverview') : this.http('GET', '/guardian/backend');
  }

  /** En qué va la app y qué le falta. */
  readiness(): Promise<ReadinessDto> {
    return this.ipc ? this.desktop('readiness') : this.http('GET', '/guardian/readiness');
  }

  /** Re-escanea el código (sin IA) y devuelve el estado. */
  readinessCheck(): Promise<ReadinessDto> {
    return this.ipc ? this.desktop('readinessCheck') : this.http('POST', '/guardian/readiness/check');
  }

  /** A dónde llama el app y la API conectada (carpeta local o URL). */
  apiLinks(): Promise<ApiLinksOverviewDto> {
    return this.ipc ? this.desktop('apiLinks') : this.http('GET', '/guardian/api-links');
  }

  apiLinkAdd(input: NewApiLinkDto): Promise<ApiLinkDto> {
    return this.ipc ? this.desktop('apiLinkAdd', input) : this.http('POST', '/guardian/api-links', input);
  }

  apiLinkRemove(id: string): Promise<{ ok: true }> {
    return this.ipc ? this.desktop('apiLinkRemove', id) : this.http('DELETE', `/guardian/api-links/${encodeURIComponent(id)}`);
  }

  /** Versión nueva de Guardian (solo escritorio; la web se actualiza sola con el servidor). */
  readonly appUpdate = signal<AppUpdateDto | undefined>(undefined);
  async checkAppUpdate(): Promise<AppUpdateDto | undefined> {
    if (!this.isDesktop) return undefined;
    const info = await window.guardian!.appCheckUpdate();
    this.appUpdate.set(info);
    return info;
  }

  /** Procesos de las APIs vinculadas (id → estado), solo escritorio. */
  readonly apiRuns = signal<Record<string, RunStatusDto>>({});
  get apiRunner() {
    if (!this.isDesktop) throw new Error('Ejecutar la API vinculada está disponible en la app de escritorio.');
    const g = window.guardian!;
    const put = (id: string, st: RunStatusDto) => this.apiRuns.update((m) => ({ ...m, [id]: st }));
    return {
      /** Elegir la carpeta con el diálogo del sistema (así das permiso a esa carpeta). */
      pickFolder: () => g.apiPickFolder(),
      /** APIs de carpeta conectadas (rápido: sin analizar código). */
      links: () => g.apiLinks(),
      scripts: (id: string) => g.apiScripts(id),
      start: async (id: string, script?: string) => put(id, await g.apiStart(id, script)),
      stop: async (id: string) => put(id, await g.apiStop(id)),
      fix: async (id: string, issueId: string, index: number) => put(id, await g.apiFix(id, issueId, index)),
    };
  }
  openApi(): Promise<OpenApiDto> {
    return this.ipc ? this.desktop('openApi') : this.http('GET', '/guardian/openapi');
  }
  skillsOverview(): Promise<SkillsOverviewDto> {
    return this.ipc ? this.desktop('skillsOverview') : this.http('GET', '/guardian/skills');
  }
  skillInstall(id: string): Promise<SkillsOverviewDto> {
    return this.ipc ? this.desktop('skillInstall', id) : this.http('POST', `/guardian/skills/${encodeURIComponent(id)}`, {});
  }
  skillRemove(id: string): Promise<SkillsOverviewDto> {
    return this.ipc ? this.desktop('skillRemove', id) : this.http('DELETE', `/guardian/skills/${encodeURIComponent(id)}`);
  }
  skillGet(id: string): Promise<SkillDto> {
    return this.ipc ? this.desktop('skillGet', id) : this.http('GET', `/guardian/skill/${encodeURIComponent(id)}`);
  }
  skillSave(input: { skill: SkillDto; global?: boolean; previousId?: string; isNew?: boolean }): Promise<SkillsOverviewDto> {
    return this.ipc ? this.desktop('skillSave', input) : this.http('POST', '/guardian/skill/save', input);
  }
  skillStepSave(input: { skillId: string; step: SkillStepDto; previousId?: string }): Promise<SkillsOverviewDto> {
    return this.ipc ? this.desktop('skillStepSave', input) : this.http('POST', '/guardian/skill/step', input);
  }
  skillStepRemove(input: { skillId: string; stepId: string }): Promise<SkillsOverviewDto> {
    return this.ipc ? this.desktop('skillStepRemove', input) : this.http('POST', '/guardian/skill/step/remove', input);
  }
  skillStepMove(input: { skillId: string; stepId: string; delta: -1 | 1 }): Promise<SkillsOverviewDto> {
    return this.ipc ? this.desktop('skillStepMove', input) : this.http('POST', '/guardian/skill/step/move', input);
  }
  skillShare(input: { id: string; global: boolean }): Promise<SkillsOverviewDto> {
    return this.ipc ? this.desktop('skillShare', input) : this.http('POST', '/guardian/skill/share', input);
  }
  skillExport(id: string): Promise<{ file: string; yaml: string }> {
    return this.ipc ? this.desktop('skillExport', id) : this.http('GET', `/guardian/skill/${encodeURIComponent(id)}/export`);
  }
  skillImport(input: { yaml: string; global?: boolean }): Promise<SkillsOverviewDto> {
    return this.ipc ? this.desktop('skillImport', input) : this.http('POST', '/guardian/skill/import', input);
  }
  skillDraft(description: string): Promise<SkillDto> {
    return this.ipc ? this.desktop('skillDraft', description) : this.http('POST', '/guardian/skill/draft', { description });
  }
  agentsOverview(): Promise<AgentsOverviewDto> {
    return this.ipc ? this.desktop('agentsOverview') : this.http('GET', '/guardian/agents');
  }
  agentSave(input: { agent: Partial<AgentDto> & { role: string }; global?: boolean; previousId?: string }): Promise<AgentsOverviewDto> {
    return this.ipc ? this.desktop('agentSave', input) : this.http('POST', '/guardian/agents/save', input);
  }
  agentRemove(input: { id: string; global?: boolean }): Promise<AgentsOverviewDto> {
    return this.ipc ? this.desktop('agentRemove', input) : this.http('POST', '/guardian/agents/remove', input);
  }
  agentAssign(input: { id: string; assigned: boolean; chatId?: string }): Promise<AgentsOverviewDto> {
    return this.ipc ? this.desktop('agentAssign', input) : this.http('POST', '/guardian/agents/assign', input);
  }
  agentSuggest(input: { task: string; files?: string[]; ai?: boolean }): Promise<AgentSuggestionDto> {
    return this.ipc ? this.desktop('agentSuggest', input) : this.http('POST', '/guardian/agents/suggest', input);
  }
  agentReview(input: { id: string }): Promise<AgentReviewDto> {
    return this.ipc ? this.desktop('agentReview', input) : this.http('POST', '/guardian/agents/review', input);
  }
  agentLastReview(id: string): Promise<AgentReviewDto | null> {
    return this.ipc ? this.desktop('agentLastReview', id) : this.http('GET', `/guardian/agents/review/${encodeURIComponent(id)}`);
  }
  agentDraft(description: string): Promise<AgentDto> {
    return this.ipc ? this.desktop('agentDraft', description) : this.http('POST', '/guardian/agents/draft', { description });
  }
  agentReuse(task: string): Promise<AgentReuseDto> {
    return this.ipc ? this.desktop('agentReuse', task) : this.http('POST', '/guardian/agents/reuse', { task });
  }
  dbFindingIgnore(id: string, title: string, reason?: string): Promise<IgnoredFindingDto[]> {
    return this.ipc ? this.desktop('dbFindingIgnore', id, title, reason) : this.http('POST', '/guardian/data/findings/ignore', { id, title, reason });
  }

  dbFindingRestore(id: string): Promise<IgnoredFindingDto[]> {
    return this.ipc ? this.desktop('dbFindingRestore', id) : this.http('POST', '/guardian/data/findings/restore', { id });
  }

  /** Estado del trabajo ya encargado para cada sugerencia (de cualquier sección). */
  workStatus(tasks: string[]): Promise<Record<string, WorkStatusDto | null>> {
    if (!tasks.length) return Promise.resolve({});
    return this.ipc ? this.desktop('workStatus', tasks) : this.http('POST', '/guardian/work/status', { tasks });
  }

  automationUpdate(input: { id: string; action: ChainActionDto; everyMinutes?: number }): Promise<ChainDto> {
    const { id, ...body } = input;
    return this.ipc ? this.desktop('automationUpdate', input) : this.http('PUT', `/guardian/automation/${encodeURIComponent(id)}`, body);
  }
  progress(): Promise<ProgressReportDto> {
    return this.ipc ? this.desktop('progress') : this.http('GET', '/guardian/progress');
  }
  progressAdd(input: { title: string; detail?: string }): Promise<ProgressReportDto> {
    return this.ipc ? this.desktop('progressAdd', input) : this.http('POST', '/guardian/progress', input);
  }
  progressUpdate(input: { id: string; status?: ProgressStatusDto; note?: string }): Promise<ProgressReportDto> {
    const { id, ...body } = input;
    return this.ipc ? this.desktop('progressUpdate', input) : this.http('PUT', `/guardian/progress/${encodeURIComponent(id)}`, body);
  }
  activity(): Promise<ActivityDto> {
    return this.ipc ? this.desktop('activity') : this.http('GET', '/guardian/activity');
  }
  chatList(): Promise<ChatListItemDto[]> {
    return this.ipc ? this.desktop('chatList') : this.http('GET', '/guardian/chats');
  }
  chatGet(id: string): Promise<ChatSessionDto> {
    return this.ipc ? this.desktop('chatGet', id) : this.http('GET', `/guardian/chats/${encodeURIComponent(id)}`);
  }
  pentestOverview(): Promise<PentestOverviewDto> {
    return this.ipc ? this.desktop('pentestOverview') : this.http('GET', '/guardian/pentest');
  }
  pentestRun(input: { baseUrl: string; apiPrefix?: string }): Promise<PentestReportDto> {
    return this.ipc ? this.desktop('pentestRun', input) : this.http('POST', '/guardian/pentest/run', input);
  }
  pentestPlan(input: { baseUrl: string }): Promise<PentestPlanDto> {
    return this.ipc ? this.desktop('pentestPlan', input) : this.http('POST', '/guardian/pentest/plan', input);
  }
  pentestStep(input: { planId: string; index: number }): Promise<PentestPlanDto> {
    return this.ipc ? this.desktop('pentestStep', input) : this.http('POST', '/guardian/pentest/step', input);
  }
  pentestHost(input: { host: string; allow: boolean }): Promise<string[]> {
    return this.ipc ? this.desktop('pentestHost', input) : this.http('POST', '/guardian/pentest/host', input);
  }
  chatAddTask(input: { chatId?: string; task: string; title?: string; jobId?: string }): Promise<ChatSessionDto> {
    return this.ipc ? this.desktop('chatAddTask', input) : this.http('POST', '/guardian/chat/task', input);
  }
  chatUpdateTask(input: { chatId: string; jobId: string; status: ChatTaskInfoDto['status']; taskId?: string; detail?: string }): Promise<ChatSessionDto> {
    return this.ipc ? this.desktop('chatUpdateTask', input) : this.http('POST', '/guardian/chat/task/update', input);
  }
  chatSend(input: ChatSendDto): Promise<{ session: ChatSessionDto; reply: ChatMessageDto }> {
    return this.ipc ? this.desktop('chatSend', input) : this.http('POST', '/guardian/chat', input);
  }
  /** Conversación activa compartida entre la computadora y el teléfono. */
  chatCurrent(): Promise<{ id: string | null; updatedAt: string | null }> {
    return this.ipc ? this.desktop('chatCurrent') : this.http('GET', '/guardian/chat/current');
  }
  chatSetCurrent(id: string | null): Promise<void> {
    return this.ipc ? this.desktop('chatSetCurrent', id) : this.http('POST', '/guardian/chat/current', { id });
  }
  /** Registra en la conversación una sesión de IA de la terminal (solo escritorio). */
  chatTerminalMessage(input: { chatId?: string; sessionId: string; tool: string; text: string; from?: string }): Promise<ChatSessionDto | undefined> {
    return this.ipc ? this.desktop('chatTerminalMessage', input) : Promise.resolve(undefined);
  }
  chatTerminalSession(input: { chatId?: string; sessionId: string }): Promise<ChatSessionDto | undefined> {
    return this.ipc ? this.desktop('chatTerminalSession', input) : Promise.resolve(undefined);
  }
  /** Aplica tal cual un bloque del chat (propuesta sin IA, espera tu aprobación). */
  chatApplyBlock(input: { chatId: string; at: string; block: number }): Promise<ChatApplyResultDto> {
    return this.ipc ? this.desktop('chatApplyBlock', input) : this.http('POST', '/guardian/chat/apply-block', input);
  }
  /** Base de datos (solo escritorio): conexiones, tablas, filas y SQL. */
  get db() {
    const d = <T>(action: string, ...args: unknown[]) => {
      if (!this.isDesktop) return Promise.reject(new Error('La base de datos se administra desde la app de escritorio.'));
      return (window.guardian!.db(action, ...args) as Promise<T>).catch((e: unknown) => {
        throw new Error(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
      });
    };
    return {
      list: () => d<DbConnectionDto[]>('list'),
      save: (c: Partial<DbConnectionDto>, secrets: { password?: string; sshSecret?: string }) => d<DbConnectionDto>('save', c, secrets),
      remove: (id: string) => d<DbConnectionDto[]>('remove', id),
      test: (id: string, db?: string) => d<DbTestDto>('test', id, db),
      testDraft: (c: Partial<DbConnectionDto>, secrets: { password?: string; sshSecret?: string }) => d<DbTestDto>('testDraft', c, secrets),
      databases: (id: string) => d<string[]>('databases', id),
      tables: (id: string, db?: string) => d<DbTableInfoDto[]>('tables', id, db),
      rows: (id: string, db: string | undefined, schema: string, table: string, o: { offset?: number; limit?: number; orderBy?: string; dir?: 'asc' | 'desc'; filter?: { column: string; value: string }; where?: string; order?: string }) => d<DbRowsDto>('rows', id, db, schema, table, o),
      query: (id: string, db: string | undefined, sql: string) => d<DbQueryResultDto>('query', id, db, sql),
      exec: (id: string, db: string | undefined, sql: string, preview?: number) => d<DbQueryResultDto>('exec', id, db, sql, preview),
      dryRun: (id: string, db: string | undefined, sql: string) => d<{ rowCount: number; ms: number }>('dryRun', id, db, sql),
      trace: (id: string, db: string | undefined, schema: string, table: string, key: Record<string, unknown>) => d<DbTraceDto>('trace', id, db, schema, table, key),
      mutate: (id: string, db: string | undefined, schema: string, table: string, op: 'insert' | 'update' | 'delete', key?: Record<string, unknown>, values?: Record<string, unknown>) => d<{ rowCount: number }>('mutate', id, db, schema, table, op, key, values),
    };
  }
  /** Auditoría de seguridad con el skill de Cloudflare (solo escritorio). */
  get audit() {
    const d = <T>(action: 'status' | 'runs' | 'run' | 'start' | 'cancel', arg?: unknown) => {
      if (!this.isDesktop) return Promise.reject(new Error('La auditoría de seguridad se ejecuta desde la app de escritorio.'));
      return (window.guardian!.audit(action, arg) as Promise<T>).catch((e: unknown) => {
        throw new Error(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
      });
    };
    return {
      status: () => d<SecurityAuditStatusDto>('status'),
      runs: () => d<SecurityAuditRunDto[]>('runs'),
      run: (id: string) => d<SecurityAuditRunDto>('run', id),
      start: (profile: 'quick' | 'standard' | 'deep') => d<SecurityAuditStatusDto>('start', profile),
      cancel: () => d<SecurityAuditStatusDto>('cancel'),
      onUpdate: (cb: (st: SecurityAuditStatusDto) => void) => (this.isDesktop ? window.guardian!.onAuditUpdate(cb) : () => {}),
    };
  }
  /** Despliegue a producción (solo escritorio): destinos, plan, preparación del servidor y ejecuciones. */
  get deploy() {
    const d = <T>(action: string, ...args: unknown[]) => {
      if (!this.isDesktop) return Promise.reject(new Error('El despliegue se hace desde la app de escritorio.'));
      return (window.guardian!.deploy(action, ...args) as Promise<T>).catch((e: unknown) => {
        throw new Error(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
      });
    };
    return {
      layout: () => d<DeployLayoutDto>('layout'),
      list: () => d<DeployTargetDto[]>('list'),
      save: (t: Partial<DeployTargetDto>, secrets: { secret?: string; agentKey?: string; cloudToken?: string }) => d<DeployTargetDto>('save', t, secrets),
      remove: (id: string) => d<DeployTargetDto[]>('remove', id),
      plan: (id: string) => d<DeployPlanDto>('plan', id),
      setupScript: (id: string) => d<{ filename: string; script: string }>('setupScript', id),
      saveScript: (id: string) => d<string | undefined>('saveScript', id),
      test: (id: string) => d<DeployRunDto>('test', id),
      rehearse: (id: string) => d<DeployRunDto>('rehearse', id),
      config: (id: string) => d<DeployConfigDto>('config', id),
      run: (id: string) => d<DeployRunDto>('run', id),
      rollback: (id: string) => d<DeployRunDto>('rollback', id),
      createServer: (id: string) => d<DeployRunDto>('createServer', id),
      refreshServer: (id: string) => d<DeployTargetDto>('refreshServer', id),
      runs: () => d<DeployRunDto[]>('runs'),
      current: () => d<DeployRunDto | undefined>('current'),
      cancel: () => d<DeployRunDto | undefined>('cancel'),
      onUpdate: (cb: (run: DeployRunDto) => void) => (this.isDesktop ? window.guardian!.onDeployUpdate(cb) : () => {}),
    };
  }
  apiTry(req: ApiTryRequest): Promise<ApiTryResult> {
    if (!this.isDesktop) return Promise.reject(new Error('Probar la API está disponible en la app de escritorio.'));
    return window.guardian!.apiTry(req).catch((e: unknown) => {
      throw new Error(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
    });
  }
  /** Teléfono: cambiar de proyecto, ver y lanzar despliegues (con confirmación en el teléfono). */
  get phone() {
    const r = <T>(method: string, ...args: unknown[]) => {
      if (!this.isRelay) return Promise.reject(new Error('Disponible desde el teléfono.'));
      return this.viaRelay<T>(method, args);
    };
    return {
      projects: () => r<PhoneProjectDto[]>('projectRecent'),
      openProject: async (path: string) => {
        await r('projectOpenRecent', path);
        await this.refreshProject().catch(() => undefined);
        this.projectVersion.update((v) => v + 1);
      },
      deployTargets: () => r<DeployTargetDto[]>('deployList'),
      deployRuns: () => r<DeployRunDto[]>('deployRuns'),
      deployCurrent: () => r<DeployRunDto | null>('deployCurrent'),
      deployPrepare: (id: string, action: 'deploy' | 'rollback') => r<PhoneDeployPrepareDto>('deployPrepare', id, action),
      deployConfirm: (token: string) => r<DeployRunDto>('deployConfirm', token),
      deployCancel: () => r<DeployRunDto | null>('deployCancel'),
    };
  }

  /** Teléfono: la app del proyecto corriendo en la computadora. */
  runState(): Promise<RemoteRunDto> {
    if (!this.isRelay) return Promise.reject(new Error('Disponible desde el teléfono.'));
    return this.viaRelay('runState', []);
  }
  /** Teléfono: sesiones de IA (claude, codex…) trabajando ahora en la terminal de la computadora. */
  terminalAiList(): Promise<{ ptyId: string; sessionId: string; tool: string; startedAt: string }[]> {
    if (!this.isRelay) return Promise.resolve([]);
    return this.viaRelay('terminalAiList', []);
  }
  /** Teléfono: lo que se ve ahora en esa terminal. */
  terminalAiScreen(ptyId: string, lines = 120): Promise<{ ptyId: string; tool: string; startedAt: string; lines: string[] }> {
    if (!this.isRelay) return Promise.reject(new Error('Disponible desde el teléfono.'));
    return this.viaRelay('terminalAiScreen', [ptyId, lines]);
  }
  /** Teléfono: escribirle a la IA de la terminal (texto + Enter) o pulsar una tecla permitida. */
  terminalAiSend(ptyId: string, input: { text: string } | { key: string }): Promise<{ ok: boolean }> {
    if (!this.isRelay) return Promise.reject(new Error('Disponible desde el teléfono.'));
    return this.viaRelay('terminalAiSend', [ptyId, input]);
  }
  /** Teléfono: captura de una web en ejecución, a tamaño de teléfono. */
  runPreview(url: string, path: string, size: { width: number; height: number }): Promise<RunPreviewDto> {
    if (!this.isRelay) return Promise.reject(new Error('Disponible desde el teléfono.'));
    return this.viaRelay('runPreview', [url, path, size]);
  }
  chatImage(id: string, file: string): Promise<{ mediaType: string; base64: string }> {
    if (!this.ipc) return Promise.reject(new Error('Disponible en el escritorio.'));
    return this.desktop('chatImage', id, file);
  }

  /** Ejecutar el proyecto (solo escritorio). */
  readonly run = signal<RunStatusDto>({ running: false, log: [], issues: [] });
  get runner() {
    if (!this.isDesktop) throw new Error('Ejecutar el proyecto está disponible en la app de escritorio.');
    const g = window.guardian!;
    return {
      /** Apps del proyecto (raíz y subcarpetas con package.json) y la recomendada. */
      apps: () => g.runApps(),
      scripts: (app?: string) => g.runScripts(app),
      start: async (name: string, app?: string, port?: number) => this.run.set(await g.runStart(name, port, app)),
      fix: async (issueId: string, index: number) => this.run.set(await g.runFix(issueId, index)),
      stop: async () => this.run.set(await g.runStop()),
      /** Agrega los scripts para ejecutar la app (dev, build) si faltan. */
      setup: (): Promise<{ added: string[]; files: string[]; script?: string }> => g.runSetup(),
    };
  }

  /** Git del proyecto (solo escritorio): leer no cambia nada; las acciones piden permiso. */
  get git() {
    if (!this.isDesktop) throw new Error('Git está disponible en la app de escritorio.');
    const g = window.guardian!;
    return {
      status: () => g.gitStatus(),
      log: (opts?: { limit?: number; skip?: number; path?: string; search?: string }) => g.gitLog(opts),
      show: (hash: string) => g.gitShow(hash),
      diff: (opts: { path: string; hash?: string; staged?: boolean; untracked?: boolean; context?: number }) => g.gitDiff(opts),
      fileAt: (hash: string, path: string) => g.gitFileAt(hash, path),
      action: (action: GitActionDto, repo?: string) => g.gitAction(action, repo),
      repos: () => g.gitRepos(),
      branchesOf: (repo: string) => g.gitBranchesOf(repo),
      scripts: () => g.scriptsList(),
      graph: (limit = 300) => g.gitGraph(limit),
      prs: () => g.gitPrs(),
      runScript: (id: string) => g.scriptsRun(id),
    };
  }

  /** Terminal (solo escritorio): Guardian revisa cada comando y pide permiso. */
  get terminal() {
    if (!this.isDesktop) throw new Error('La terminal está disponible en la app de escritorio.');
    const g = window.guardian!;
    return {
      run: (command: string, cwd: string, admin: boolean) => g.termRun(command, cwd, admin),
      input: (id: string, text: string) => g.termInput(id, text),
      kill: (id: string) => g.termKill(id),
      onEvent: (cb: (ev: TermEventDto) => void) => g.onTermEvent(cb),
    };
  }

  /** Terminal completa (pty) con tu shell real; solo escritorio. */
  get pty() {
    const g = window.guardian;
    return {
      available: (): Promise<boolean> => (g?.ptyAvailable ? g.ptyAvailable() : Promise.resolve(false)),
      create: (id: string, cols: number, rows: number) => g!.ptyCreate(id, cols, rows),
      write: (id: string, data: string) => g!.ptyWrite(id, data),
      resize: (id: string, cols: number, rows: number) => g!.ptyResize(id, cols, rows),
      kill: (id: string) => g!.ptyKill(id),
      pasteImage: (base64: string, mediaType: string) => g!.ptyPasteImage(base64, mediaType),
      pathForFile: (f: File) => (g?.pathForFile ? g.pathForFile(f) : ''),
      onEvent: (cb: Parameters<NonNullable<typeof g>['onPtyEvent']>[0]) => g!.onPtyEvent(cb),
    };
  }

  securityOptions(): Promise<SecurityOptionsDto> {
    return this.ipc ? this.desktop('securityOptions') : this.http('GET', '/guardian/security');
  }
  setSecurityOptions(update: SecurityOptionsUpdateDto): Promise<SecurityOptionsDto & { version: string }> {
    return this.ipc ? this.desktop('setSecurityOptions', update) : this.http('PUT', '/guardian/security', update);
  }

  /** Archivos del proyecto: solo escritorio (el servidor no expone el disco por HTTP). */
  get workspace() {
    if (!this.isDesktop) throw new Error('El explorador de archivos está disponible en la app de escritorio.');
    const d = <T>(m: keyof WorkspaceApi, ...a: unknown[]) => this.desktop<T>(m, ...a);
    return {
      tree: (dir = '') => d<TreeEntryDto[]>('workspaceTree', dir),
      read: (path: string, offset?: number) => d<OpenedFileDto>('workspaceRead', path, ...(offset === undefined ? [] : [offset])),
      diagnose: (path: string, content: string) => d<Pick<OpenedFileDto, 'diagnostics' | 'endpoints'>>('workspaceDiagnose', path, content),
      write: (path: string, content: string, expectedHash?: string) => d<SaveResultDto>('workspaceWrite', path, content, expectedHash),
      create: (path: string, kind: 'file' | 'dir') => d<TreeEntryDto>('workspaceCreate', path, kind),
      rename: (from: string, to: string) => d<TreeEntryDto>('workspaceRename', from, to),
      duplicate: (path: string) => d<TreeEntryDto>('workspaceDuplicate', path),
      trash: (path: string) => d<{ path: string; trashedTo: string }>('workspaceTrash', path),
      writeAsset: (path: string, base64: string) => d<{ saved: true; path: string; bytes: number }>('workspaceWriteAsset', path, base64),
      find: (q: string) => d<string[]>('workspaceFind', q),
      guardianFiles: () => d<GuardianFileGroupDto[]>('workspaceGuardianFiles'),
      createRule: (input: { title: string; id?: string; criticality?: 'low' | 'medium' | 'high' | 'critical'; paths?: string[] }) => d<{ path: string; id: string }>('workspaceCreateRule', input),
      keyLine: (path: string, key: string) => d<number | null>('workspaceKeyLine', path, key),
      relations: (path: string, text: string, startLine: number) => d<SelectionRelationsDto>('workspaceRelations', path, text, startLine),
      createControl: (input: NewSecurityControlDto) => d<{ path: string; id: string; line?: number }>('workspaceCreateControl', input),
      inspect: (path: string, content: string) => d<FileInspectionDto>('workspaceInspect', path, content),
      endpoints: () => d<EndpointIndexDto[]>('workspaceEndpoints'),
      openExternal: (editor: ExternalEditor, path?: string, line?: number) => window.guardian!.openInEditor(editor, path, line),
    };
  }

  /** Escritorio: proyecto abierto. Remoto: conectado al servidor. */
  readonly project = signal<ProjectStatusDto>({ ready: false });

  async refreshProject(): Promise<ProjectStatusDto> {
    let s: ProjectStatusDto;
    if (this.isDesktop) s = await window.guardian!.projectStatus();
    else if (this.isRelay) {
      const info = await this.viaRelay<RemoteInfoDto>('remoteInfo', []);
      s = { ready: !!info.project?.ready, name: info.project?.name, path: info.project?.path };
    } else s = { ready: this.connected(), name: this.apiUrl() ? new URL(this.apiUrl()).host : undefined };
    this.project.set(s);
    return s;
  }

  /** Sube cada vez que cambia el proyecto abierto (desde la app o desde el menú Archivo). */
  readonly projectVersion = signal(0);

  /**
   * Sube cada vez que cambia el código del proyecto: una propuesta aplicada o revertida (desde
   * aquí, el chat o una cadena automática; ver CodeChanges). Las pantallas de auditoría la
   * escuchan para recalcular solas, sin «Analizar de nuevo».
   */
  readonly codeVersion = signal(0);
  codeChanged(): void {
    this.codeVersion.update((v) => v + 1);
  }

  constructor() {
    if (this.isDesktop) {
      window.guardian!.onRunUpdate((st) => this.run.set(st));
      window.guardian!.onAppUpdate((info) => this.appUpdate.set(info));
      void window.guardian!.appUpdate().then((info) => this.appUpdate.set(info)).catch(() => undefined);
      window.guardian!.onApiUpdate(({ id, state }) => this.apiRuns.update((m) => ({ ...m, [id]: state })));
      void window.guardian!.apiStatus().then((m) => this.apiRuns.set(m)).catch(() => undefined);
      void window.guardian!.runStatus().then((st) => this.run.set(st)).catch(() => undefined);
      window.guardian!.onProjectChanged(() => {
        void this.refreshProject().then(() => this.projectVersion.update((v) => v + 1));
      });
    }
  }

  async openProject(): Promise<ProjectStatusDto> {
    if (!this.isDesktop) throw new Error('Abrir un proyecto local solo está disponible en el escritorio.');
    const s = await window.guardian!.openProject();
    this.project.set(s);
    return s;
  }

  /** Crea una app nueva con su arquitectura (solo escritorio: elige la carpeta en el diálogo). */
  async createProject(input: CreateAppDto): Promise<{ canceled: boolean; status?: ProjectStatusDto }> {
    if (!this.isDesktop) throw new Error('Crear una app local solo está disponible en el escritorio.');
    const r = await window.guardian!.createProject(input);
    if (r.status) this.project.set(r.status);
    return r;
  }

  recentProjects(): Promise<RecentProjectDto[]> {
    return this.isDesktop ? window.guardian!.recentProjects() : Promise.resolve([]);
  }

  async openRecentProject(path: string): Promise<ProjectStatusDto> {
    const s = await window.guardian!.openRecentProject(path);
    this.project.set(s);
    return s;
  }

  /** Informe del proyecto en PDF (Documentos/Guardian/Informes); se abre para imprimir. */
  projectReport(path: string): Promise<{ html: string; pdf: string }> {
    return window.guardian!.projectReport(path);
  }

  /** Quita el proyecto de Guardian; antes guarda su informe final. Con deleteConfig borra su carpeta .guardian. */
  async removeProject(path: string, deleteConfig: boolean) {
    const r = await window.guardian!.removeProject(path, { deleteConfig });
    if (r.current) this.project.set({ ready: false });
    return r;
  }

  openReport(file: string): Promise<boolean> {
    return window.guardian!.openReport(file);
  }

  /** Control desde el teléfono (solo en la app de escritorio). */
  get remote() {
    if (!this.isDesktop) throw new Error('El control desde el teléfono se activa en la app de escritorio.');
    const g = window.guardian!;
    const clean = <T>(p: Promise<T>) => p.catch((e: unknown) => { throw new Error(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')); });
    return {
      status: () => clean(g.remoteStatus()),
      enable: (on: boolean) => clean(g.remoteEnable(on)),
      relay: (url: string) => clean(g.remoteRelay(url)),
      pair: () => clean(g.remotePair()),
      revoke: (id: string) => clean(g.remoteRevoke(id)),
      allowDeploy: (on: boolean) => clean(g.remoteAllowDeploy(on)),
      onChanged: (cb: (st: RemoteStatusDto) => void) => g.onRemoteChanged(cb),
    };
  }

  /** Equipo: tareas compartidas con otros Guardian del mismo repo (solo en escritorio). */
  get team() {
    if (!this.isDesktop) throw new Error('El equipo se usa desde la app de escritorio.');
    const g = window.guardian as unknown as {
      team(action: string, ...args: unknown[]): Promise<unknown>;
      onTeamChanged(cb: (st: TeamStatusDto) => void): () => void;
    };
    const call = <T>(action: string, ...args: unknown[]) =>
      (g.team(action, ...args) as Promise<T>).catch((e: unknown) => {
        throw new Error(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
      });
    return {
      status: () => call<TeamStatusDto>('status'),
      setName: (name: string) => call<TeamStatusDto>('setName', name),
      create: (name: string) => call<TeamStatusDto>('create', name),
      invite: () => call<TeamInviteDto>('invite'),
      join: (code: string) => call<TeamStatusDto>('join', code),
      leave: () => call<TeamStatusDto>('leave'),
      upsert: (t: TeamTaskInputDto) => call<TeamStatusDto>('upsert', t),
      claim: (id: string, started = false) => call<TeamStatusDto>('claim', id, started),
      release: (id: string) => call<TeamStatusDto>('release', id),
      publish: (id: string, summary: string) => call<TeamStatusDto>('publish', id, summary),
      review: (id: string, result: 'validated' | 'improvement' | 'rejected', notes: string[], patchRef?: string) => call<TeamStatusDto>('review', id, result, notes, patchRef ?? ''),
      /** La IA de este Guardian revisa la publicación de otro: devuelve un borrador para confirmar. */
      aiReview: (id: string) => call<TeamAiReviewDto>('aiReview', id),
      applyImprovement: (id: string, reviewer: string) => call<TeamStatusDto>('applyImprovement', id, reviewer),
      merge: (id: string) => call<TeamStatusDto>('merge', id),
      adapt: (id: string) => call<TeamAdaptDto>('adapt', id),
      onChanged: (cb: (st: TeamStatusDto) => void) => g.onTeamChanged(cb),
    };
  }

  /** Asistente de IA: solo en escritorio (en servidor se configura en .guardian/guardian.config.yaml). */
  get llm() {
    if (!this.isDesktop) throw new Error('El proveedor de IA del servidor se configura en .guardian/guardian.config.yaml.');
    const g = window.guardian!;
    return { status: () => g.llmStatus(), save: (d: LlmSaveDto) => g.llmSave(d), test: () => g.llmTest(), openLogin: () => g.llmOpenLogin() };
  }

  /** Abre una pantalla (editor, ejecución, git) en su propia ventana; en el navegador, en otra pestaña. */
  async detachWindow(page: 'archivos' | 'ejecutar' | 'git' | 'conversacion'): Promise<void> {
    if (this.isDesktop) return window.guardian!.detachWindow(page);
    window.open(`/${page}?ventana=1`, `guardian-${page}`);
  }

  /** Diagrama de la base en otra ventana (otro monitor). */
  async openDiagram(conn: string, db?: string): Promise<void> {
    if (this.isDesktop) return (window.guardian as unknown as { openDiagram(c: string, d?: string): Promise<void> }).openDiagram(conn, db);
  }

  async openPreview(url: string, mode: 'web' | 'mobile' | 'both'): Promise<void> {
    if (this.isDesktop) return window.guardian!.openPreview(url, mode);
    window.open(`/vista-previa?url=${encodeURIComponent(url)}&modo=${mode}`, '_blank', 'noopener');
  }
}
