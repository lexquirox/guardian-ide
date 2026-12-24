// Contratos compartidos entre la UI (Angular), el puente IPC de Electron y la API (NestJS).
// Sin dependencias: se puede importar desde el navegador.

export type ApprovalLevel = 'standard' | 'elevated';
export type ControlStatus = 'cumple' | 'no-aplica' | 'riesgo-aceptado';

export interface ProposalChangeDto {
  file: string;
  action: 'create' | 'modify' | 'delete';
  content?: string;
  explanation: string;
}

export interface ProposalDto {
  plan: string;
  reasoning: string;
  businessImpact: string;
  rulesAffected: string[];
  securityRisks: { risk: string; mitigation: string }[];
  changes: ProposalChangeDto[];
  tests: { file: string; covers: string[] }[];
  securityChecklist: { control: string; status: ControlStatus; evidence: string }[];
  requiresApproval: boolean;
  /** Solicitudes siguientes que la IA dejó planificadas (Guardian las encadena). */
  followUps?: FollowUpDto[];
  /** La IA indica que la tarea ya estaba hecha (sin cambios): evidencia y archivos. */
  alreadyDone?: { evidence: string; files: string[] };
}

export interface PendingProposalDto {
  taskId: string;
  createdAt: string;
  task: string;
  proposal: ProposalDto;
  approvalLevel: ApprovalLevel;
  uncoveredFiles: string[];
  /** Endpoints de la propuesta y las pruebas que los llaman (verificado por Guardian). */
  endpoints?: { endpoint: string; protected: boolean; tests: string[]; authTested: boolean }[];
  /** Efectos en el resto del app que la tarea pidió (cambio de permisos, reescritura…): por eso la aprobación es reforzada. */
  impact?: { code: string; message: string; file?: string; line?: number }[];
  status: 'pending' | 'approved' | 'rejected';
  applied?: { at: string; files: string[]; commit?: string };
  rolledBackAt?: string;
  /** La cancelaste después de aprobarla, sin aplicarla. */
  cancelledAt?: string;
  /** Huella de cada archivo tal como lo vio la IA (null = no existía). */
  base?: { file: string; hash: string | null }[];
  /** Archivos que cambiaron desde que se generó: aplicarla los pisaría, así que Guardian no la aplica. */
  stale?: string[];
  /** Quién la escribió si no fue la IA de Guardian: «mcp:claude-code», «cli», «vscode»… */
  source?: string;
  /** Lo que costó generarla (todos sus intentos). */
  usage?: UsageSummaryDto;
}

/** Tokens y costo (USD) de un conjunto de llamadas a la IA. */
export interface UsageSummaryDto {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  /** Llamadas de modelos sin tarifa conocida: su costo no está sumado. */
  unpriced: number;
}

export type UsageKindDto = 'tarea' | 'automatizacion' | 'directa' | 'chat' | 'externa';

export interface UsageItemDto {
  at: string;
  taskId: string;
  hash: string;
  kind: UsageKindDto;
  title?: string;
  ref?: string;
  attempt?: number;
  ms?: number;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number | null;
  costSource: 'proveedor' | 'tarifa' | 'tarifa-propia' | 'sin-tarifa';
  rate?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
}

export interface UsageGroupDto extends UsageSummaryDto {
  key: string;
  label: string;
}

/** Consumo de la IA en un período (fechas YYYY-MM-DD, ambas incluidas). */
export interface UsageReportDto {
  from?: string;
  to?: string;
  totals: UsageSummaryDto;
  byDay: UsageGroupDto[];
  byKind: UsageGroupDto[];
  byModel: UsageGroupDto[];
  byTask: (UsageGroupDto & { kind: UsageKindDto; lastAt: string })[];
  items: UsageItemDto[];
  budget?: { monthlyUsd: number; month: string; spentUsd: number; pct: number };
  integrity: { ok: boolean; brokenAt?: number; reason?: string };
  hasSubscriptionCosts: boolean;
  /** Dónde se va el dinero del período y qué hacer. */
  insights: UsageInsightsDto;
  settings?: CostSettingsDto;
}

export type CostStrategyDto = 'calidad' | 'equilibrado' | 'ahorro';

/** Ajustes de costo de la IA (guardian.config.yaml → pipeline y usage). */
export interface CostSettingsDto {
  strategy: CostStrategyDto;
  workModel: string;
  /** El modelo de trabajo que se usa de verdad (vacío si el proveedor no tiene uno más barato). */
  effectiveWorkModel?: string;
  mainModel: string;
  provider: string;
  thinkingTokens?: number;
  maxRetries: number;
  dailyBudgetUsd?: number;
  taskBudgetUsd?: number;
  /** Tope diario por agente (cada agente puede tener uno propio más bajo). */
  agentDailyBudgetUsd?: number;
  monthlyBudgetUsd?: number;
}

/** null o 0 quita el tope. */
export interface CostSettingsUpdateDto {
  strategy?: CostStrategyDto;
  workModel?: string;
  thinkingTokens?: number | null;
  dailyBudgetUsd?: number | null;
  taskBudgetUsd?: number | null;
  agentDailyBudgetUsd?: number | null;
  monthlyBudgetUsd?: number | null;
  maxRetries?: number;
}

export interface UsageTipDto {
  id: 'reintentos' | 'duplicados' | 'salida' | 'modelo' | 'tope-diario' | 'tope-tarea' | 'cache' | 'rechazos';
  level: 'alta' | 'media' | 'info';
  title: string;
  detail: string;
  savingUsd?: number;
  apply?: CostSettingsUpdateDto;
}

export interface UsageInsightsDto {
  retries: { calls: number; costUsd: number; pct: number };
  duplicates: { title: string; runs: number; costUsd: number; extraUsd: number }[];
  outputPct: number;
  avgOutputTokens: number;
  cache: { readPct: number; writePct: number };
  automation: { calls: number; costUsd: number; onMainModel: number };
  rejections: { code: string; count: number }[];
  top: { title: string; kind: UsageKindDto; calls: number; costUsd: number; attempts: number }[];
  tips: UsageTipDto[];
}

// ── Rendimiento (benchmark) ──
export interface BenchmarkIssueDto {
  code: string;
  /** invalida: la medición no sirve · falla: midió bien y no cumple · aviso */
  level: 'invalida' | 'falla' | 'aviso';
  message: string;
  /** Tarea para Guardian si el arreglo está en la app. */
  task?: string;
}

export interface BenchmarkRunDto {
  requests: number;
  rps: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  errors: number;
  errorRate: number;
  byStatus: Record<string, number>;
  byScenario: { name: string; requests: number; p95Ms: number; errors: number; byStatus?: Record<string, number> }[];
  minMs?: number;
}

export interface BenchmarkProbeDto {
  name: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  ok: boolean;
  note?: string;
}

export interface BenchmarkResultDto {
  id: string;
  at: string;
  source: 'guardian' | 'k6';
  target: { url: string; environment: string };
  environment: { platform: string; cpus: number; cpuModel: string; memGb: number; node: string; loadBefore: number; network: { name: string; latencyMs: number; jitterMs: number; lossPct: number } };
  config: { users: number; durationSeconds: number; warmupSeconds: number; runs: number; thresholds: { p95Ms: number; p99Ms: number; maxErrorRate: number; minRps: number }; regressionPct: number; maxVariancePct: number };
  runs: BenchmarkRunDto[];
  summary: BenchmarkRunDto;
  variancePct: number;
  resources: { t: number; rssMb?: number; cpuPct?: number; runnerCpuPct: number }[];
  memoryGrowthPct?: number;
  baseline?: { id: string; at: string; p95Ms: number; p99Ms: number; rps: number; deltaP95Pct: number; deltaRpsPct: number };
  issues: BenchmarkIssueDto[];
  valid: boolean;
  passed: boolean;
  preflight?: BenchmarkProbeDto[];
  networkMode?: 'real' | 'simulada' | 'ninguna';
}

export interface BenchmarkSettingsDto {
  url?: string;
  environment?: 'local' | 'staging';
  confirmedStaging?: boolean;
  engine?: 'auto' | 'k6' | 'guardian';
  network?: 'ninguna' | 'wifi' | '4g' | '3g';
  users?: number;
  durationSeconds?: number;
  warmupSeconds?: number;
  runs?: number;
  thresholds?: { p95Ms?: number; p99Ms?: number; maxErrorRate?: number; minRps?: number };
  datasetRecords?: number;
  scenarios?: { name?: string; weight: number; method: string; path: string; body?: unknown }[];
}

export interface BenchmarkOverviewDto {
  configured: boolean;
  /** k6 instalado: «Correr benchmark» lo usa solo. */
  k6?: boolean;
  configError?: string;
  config?: {
    target: { url: string; environment: string; authEnv?: string };
    network: string | { latencyMs: number; jitterMs: number; lossPct: number };
    users: number;
    durationSeconds: number;
    warmupSeconds: number;
    runs: number;
    maxVariancePct: number;
    thresholds: { p95Ms: number; p99Ms: number; maxErrorRate: number; minRps: number };
    regressionPct: number;
    scenarios: { name: string; weight: number; method: string; path: string; body?: unknown }[];
    dataset?: { records?: number; minRecords?: number; description?: string };
    maxAgeDays: number;
    engine?: 'auto' | 'k6' | 'guardian';
    k6Script?: string;
  };
  /** Motor de la próxima corrida y por qué. */
  engine?: { use: 'k6' | 'guardian'; reason: string };
  /** Endpoints detectados en la API, para elegir escenarios. */
  endpoints?: { method: string; path: string; protected?: boolean }[];
  /** Antes de medir, en orden: qué está listo y qué falta (con tarea si el arreglo es de la app). */
  readiness?: { id: string; ok: boolean | 'aviso'; title: string; detail: string; task?: string }[];
  /** Revisión de toda la API, endpoint por endpoint. */
  sweep?: {
    running?: { done: number; total: number };
    last?: {
      at: string;
      url: string;
      auth: boolean;
      total: number;
      paceMs: number;
      rows: { method: string; path: string; file?: string; status: number; p50Ms: number; p95Ms: number; maxMs: number; samples: number; verdict: 'ok' | 'lento' | 'error' | 'sesion' | 'no-existe' | 'rechazado'; error?: string }[];
      params?: { found: { name: string; value: string; from: string }[]; missing: string[] };
      unreachable?: string;
      skipped: { method: string; path: string; reason: string }[];
      tasks: { id: string; title: string; task: string }[];
    };
    params: string[];
    values: Record<string, string>;
    error?: string;
  };
  latest?: BenchmarkResultDto;
  baseline?: BenchmarkResultDto;
  history: { id: string; at: string; source: 'guardian' | 'k6'; valid: boolean; passed: boolean; summary: BenchmarkRunDto; variancePct: number }[];
  running?: { startedAt: string; progress?: { run: number; of: number; phase: string; elapsedS: number } };
  lastError?: string;
  /** Última prueba de escenarios (una petición por escenario, sin carga). */
  probe?: { at: string; url: string; auth: boolean; results: BenchmarkProbeDto[] };
  /** Sesión de prueba: si hace falta, si está guardada y de dónde sale. */
  auth?: { env?: string; ready: boolean; source?: 'entorno' | 'llavero'; error?: string };
  probing?: boolean;
}

export interface UsageRangeDto {
  from?: string;
  to?: string;
}

export interface ViolationDto {
  code: string;
  message: string;
  file?: string;
  line?: number;
}

export interface TaskRequestDto {
  task: string;
  files: { path: string; content: string }[];
  /** Capturas adjuntas al encargo (la IA las ve junto al texto). */
  images?: { name: string; mediaType: string; base64: string }[];
}

export interface StrategicSummaryDto {
  totals: { tasks: number; approved: number; applied: number; rolledBack: number; rejectedByHuman: number; rejectedByGuardian: number; pending: number };
  byControl: { id: string; title: string; tasks: number; cumple: number; riesgoAceptado: number; bloqueos: number }[];
  topViolations: { code: string; count: number }[];
  uncoveredZones: { folder: string; files: string[]; tasks: number }[];
}

/** Historial legible: quién hizo qué (tú, la IA o Guardian), sobre qué archivos y con qué contexto. */
export type HistoryActorDto = 'tu' | 'ia' | 'guardian';
export type HistoryOutcomeDto = 'pending' | 'approved' | 'applied' | 'rolled_back' | 'rejected_by_human' | 'rejected_by_guardian';
export interface HistoryStepDto { at: string; actor: HistoryActorDto; title: string; detail?: string; tone: 'ok' | 'warn' | 'bad' | 'info'; files?: string[] }
export interface HistoryTaskDto {
  taskId: string;
  at: string;
  title: string;
  task: string;
  outcome: HistoryOutcomeDto;
  files: { file: string; action: 'create' | 'modify' | 'delete'; explanation?: string; applied: boolean }[];
  context: { attached: string[]; autoAttached: string[]; skipped: string[]; hidden: { path: string; reason: string }[]; designRefs: string[]; redactions: number; promptKb?: number };
  ai?: { plan: string; reasoning: string; businessImpact: string; risks: { risk: string; mitigation: string }[]; followUps: string[] };
  rules: { id: string; title: string; criticality: string }[];
  controls: { id: string; title: string; status?: string; evidence?: string }[];
  attempts: number;
  aiMs: number;
  /** Tokens y costo de la IA en esta tarea. */
  usage?: UsageSummaryDto;
  rejected: { attempt: number; violations: { code: string; message: string; file?: string }[] }[];
  outOfRules: string[];
  steps: HistoryStepDto[];
  /** Hecha por una IA en la terminal (claude, codex…), fuera del flujo de propuestas. */
  source?: 'terminal';
  /** Problemas que Guardian encontró en lo que cambió esa sesión de terminal. */
  findings?: { code: string; message: string; file?: string }[];
}
export interface HistoryTimelineDto {
  generatedAt: string;
  totals: StrategicSummaryDto['totals'];
  tasks: HistoryTaskDto[];
  manual: { at: string; kind: 'archivo' | 'terminal'; title: string; detail?: string; ok: boolean }[];
  controls: StrategicSummaryDto['byControl'];
  acceptedRisks: { control: string; taskId: string; task: string; evidence: string }[];
  topViolations: StrategicSummaryDto['topViolations'];
  uncoveredZones: StrategicSummaryDto['uncoveredZones'];
}

export interface PolicySummaryDto {
  securityControls: { id: string; title: string }[];
  rules: { id: string; title: string; criticality: string }[];
  design?: { components: number; references: number };
}

export interface AssessmentDto {
  createdAt: string;
  guardianVersion?: string;
  filesScanned: number;
  filesWithIssues: number;
  findings: number;
  score: number;
  groups: { code: string; label: string; count: number; files: string[]; task: string }[];
  topFiles: { file: string; count: number }[];
  uncoveredFolders: { folder: string; files: number }[];
  endpoints?: {
    total: number;
    tested: number;
    untested: { endpoint: string; file: string; line: number; protected: boolean }[];
    missingAuthTests: { endpoint: string; file: string; line: number }[];
  };
  /** Cómo está conectado el app (cliente ↔ API, rutas, módulos, paquetes, CORS). */
  integrity?: {
    clients: string[];
    findings: { code: string; label: string; message: string; file: string; line?: number }[];
    blocking: number;
  };
  truncated: boolean;
  reportPath: string;
}

/** Ajustes → Seguridad: controles del catálogo y pruebas de endpoints. */
export interface SecurityOptionsDto {
  controls: { id: string; title: string; enabled: boolean; locked: boolean; requirements: string[]; mode: 'siempre' | 'ruta' | 'detectado' }[];
  endpointTesting: { enabled: boolean; requireAuthTests: boolean };
}

export interface SecurityOptionsUpdateDto {
  disabledControls?: string[];
  endpointTesting?: { enabled?: boolean; requireAuthTests?: boolean };
  reason: string;
}

/** Explorador y editor de archivos (solo escritorio). */
export interface TreeEntryDto {
  name: string;
  path: string;
  type: 'dir' | 'file';
  size?: number;
  locked?: boolean;
}

export interface DiagnosticDto {
  code: string;
  message: string;
  file?: string;
  line?: number;
}

export interface OpenedFileDto {
  path: string;
  content: string;
  hash: string;
  language: string;
  diagnostics: DiagnosticDto[];
  endpoints: { method: string; path: string; line: number; protected: boolean }[];
  size: number;
  /** Archivo grande abierto por partes, solo lectura. */
  readOnly?: boolean;
  range?: { start: number; end: number; total: number };
}

export interface SaveResultDto {
  saved: boolean;
  hash?: string;
  diagnostics: DiagnosticDto[];
  blocked?: string;
}

export interface GuardianVersionsDto {
  current?: string;
  pendingChanges: boolean;
  versions: { version: string; createdAt: string; note: string; files: string[] }[];
}

/** Proveedores de IA (escritorio). */
export interface LlmPresetDto {
  id: string;
  label: string;
  description: string;
  auth: 'api-key' | 'session' | 'none';
  customBaseUrl?: boolean;
  /** Regiones a elegir (Qwen): la clave solo sirve en la región donde se creó. */
  regions?: Array<{ id: string; label: string; baseUrl: string }>;
  defaultModel?: string;
  modelHint: string;
  docsUrl: string;
}
export interface LlmStatusDto {
  presets: LlmPresetDto[];
  selected?: { id: string; model?: string; baseUrl?: string };
  /** Qué proveedores tienen clave guardada (nunca se devuelve la clave). */
  keys: Record<string, boolean>;
}
export interface LlmSaveDto {
  id: string;
  model?: string;
  baseUrl?: string;
  /** Solo de escritura: se cifra y no vuelve a la UI. */
  apiKey?: string;
}
export interface LlmTestDto {
  ok: boolean;
  reply?: string;
  error?: string;
  ms?: number;
  claudeCode?: { installed: boolean; version?: string; loggedIn: boolean };
}

/** Estado del proyecto abierto en el escritorio. */
export interface ProjectStatusDto {
  path?: string;
  name?: string;
  ready: boolean;
  /** true si Guardian se acaba de preparar en este proyecto (mostrar el diagnóstico). */
  initialized?: boolean;
  stack?: string[];
  error?: string;
}

/** Progreso del proyecto: hecho / falta (lo mantiene Guardian con datos verificables). */
export type ProgressStatusDto = 'pending' | 'in-progress' | 'blocked' | 'done' | 'accepted-risk' | 'discarded';
export interface ProgressItemDto {
  id: string;
  source: 'task' | 'control' | 'endpoint' | 'production' | 'manual';
  ref?: string;
  title: string;
  detail?: string;
  status: ProgressStatusDto;
  files?: string[];
  task?: string;
  taskId?: string;
  pinned?: boolean;
  evidence: { at: string; kind: string; note: string; ref?: string }[];
  createdAt: string;
  updatedAt: string;
}
export interface ProgressReportDto {
  updatedAt: string;
  lastAssessmentAt?: string;
  items: ProgressItemDto[];
  log: { at: string; kind: 'new' | 'done' | 'reopened' | 'status' | 'note'; text: string; itemId?: string }[];
  summary: { total: number; done: number; pending: number; inProgress: number; blocked: number; acceptedRisk: number; percent: number };
  next: ProgressItemDto[];
}

/** Automatización: cadenas de solicitudes que avanzan cuando el paso anterior se completa. */
export type FollowUpCheckDto = { kind: 'file-exists'; path: string } | { kind: 'endpoint-tested'; endpoint: string } | { kind: 'progress-done'; id: string } | { kind: 'skill-step'; skill: string; step: string };
export interface FollowUpDto {
  title: string;
  task: string;
  check: FollowUpCheckDto[];
}
export type ChainStepStatusDto = 'waiting' | 'running' | 'proposed' | 'approved' | 'applied' | 'done' | 'blocked' | 'rejected' | 'skipped';
export interface ChainDto {
  id: string;
  title: string;
  status: 'active' | 'paused' | 'done' | 'cancelled';
  everyMinutes: number;
  nextCheckAt: string;
  lastCheckAt?: string;
  createdAt: string;
  updatedAt: string;
  origin: { kind: 'proposal'; taskId: string } | { kind: 'progress' } | { kind: 'manual' };
  steps: { id: string; title: string; task: string; checks: FollowUpCheckDto[]; status: ChainStepStatusDto; taskId?: string; attempts: number; note?: string; progressId?: string; startedAt?: string; doneAt?: string; fix?: string[]; fixes?: number; waitUntil?: string }[];
  /** Aprueba y aplica sola lo que cumple todos los controles. */
  autoApprove?: boolean;
  aiCalls: string[];
  reason?: string;
  log: { at: string; text: string }[];
  /** Guardian la está revisando ahora (o la IA prepara su paso). No se guarda: lo calcula el servidor. */
  checking?: boolean;
  /** Lugar en la fila (1 = primero). */
  priority?: number;
  /** Turno en la fila, calculado por el servidor: solo las «en curso» avanzan con la IA. */
  queue?: { state: 'en-curso' | 'en-fila' | 'pausada' | 'terminada' | 'cancelada'; position?: number; after?: string };
}
export type ChainActionDto = 'pause' | 'resume' | 'cancel' | 'skip-step' | 'interval' | 'check-now' | 'auto-on' | 'auto-off' | 'priority-up' | 'priority-down' | 'priority-first';
export interface AutomationListDto {
  config?: { enabled: boolean; autoCreate: boolean; everyMinutes: number; maxAiCallsPerHour: number; maxSteps: number; maxActiveChains?: number };
  chains: ChainDto[];
  /** Llamadas a la IA en la última hora (todas las cadenas) y cuándo se libera un cupo si se alcanzó el límite. */
  ai?: { used: number; limit: number; freeAt?: string };
}

/** Pase a producción (controles deterministas antes de desplegar). */
export interface ProductionCheckDto {
  id: string;
  title: string;
  description: string;
  status: 'pass' | 'fail' | 'warn' | 'na';
  evidence: string[];
  files?: string[];
  fix?: string;
}
export interface ProductionReportDto {
  generatedAt: string;
  ready: boolean;
  score: number;
  checks: ProductionCheckDto[];
  disabled: string[];
}
export interface ProductionPolicyDto {
  enabled: boolean;
  disabledChecks: string[];
  botProtection: string[];
  edgeProviders: string[];
  maxAssessmentAgeDays: number;
  catalog: { id: string; title: string; description: string }[];
}

/** Progreso de una tarea de la IA, paso a paso. */
export type TaskProgressDto =
  | { stage: 'context'; at: string; files: number; autoAttached: string[]; skipped: string[]; removed: number; redactions: number; promptKb: number; ms: number }
  | { stage: 'controls'; at: string; controls: string[]; rules: string[]; production: boolean; designRefs: number }
  | { stage: 'model'; at: string; attempt: number; of: number; phase?: 'esperando' | 'pensando' | 'escribiendo'; chars?: number; updatedAt?: string }
  | { stage: 'validated'; at: string; attempt: number; ms: number; responseKb: number; ok: boolean; violations: { code: string; message: string; file?: string }[]; controls: { id: string; status?: string }[] }
  | { stage: 'done'; at: string; status: 'pending_approval' | 'rejected_by_guardian'; taskId: string; ms: number };
export interface TaskJobDto {
  id: string;
  title: string;
  /** queued: espera su turno; la IA trabaja una tarea a la vez. */
  status: 'queued' | 'running' | 'done' | 'error';
  startedAt: string;
  runningAt?: string;
  position?: number;
  waitingFor?: string;
  finishedAt?: string;
  events: TaskProgressDto[];
  result?: { status: 'pending_approval' | 'rejected_by_guardian'; taskId: string; attempts: number; violations?: { code: string; message: string; file?: string }[]; followUps?: number };
  error?: string;
}

/** Qué está haciendo Guardian ahora: carril de la IA, cola, automatizaciones y producción. */
export type LaneSourceDto = 'tarea' | 'automatizacion' | 'directa';
/** Construcción de una app nueva, por fases (estructura, arquitectura, backend, datos, diseño, web, pantallas). */
export interface BuildPhaseDto {
  id: string;
  title: string;
  /** «Creando el backend», «Construyendo las pantallas»… */
  action: string;
  /** Estándares de Guardian que sigue esta fase. */
  standards: string;
  status: 'hecho' | 'en-curso' | 'pendiente';
  done: number;
  total: number;
  items: { title: string; done: boolean; waiting?: boolean }[];
  next?: BuildNextDto;
  /** Lo que Guardian ya validó en esta fase: tareas, archivos y controles. */
  validated: { taskId: string; title: string; outcome: string; at: string; files: string[]; controlsOk: number; controlsTotal: number; designRefs: string[]; retries: number }[];
}
export interface BuildNextDto {
  title: string;
  /** terminal: comando para la terminal (con permiso); ia: encargo para la IA. */
  kind: 'terminal' | 'ia';
  command?: string;
  task?: string;
}
export interface BuildProgressDto {
  /** true mientras la app nueva no tenga su base completa. */
  active: boolean;
  phases: BuildPhaseDto[];
  current?: string;
  action?: string;
  next?: BuildNextDto;
  percent: number;
  /** La app que funciona: base conectada, cuentas, módulos y pantallas que se pueden ver. */
  appPercent?: number;
  /** Base técnica: estructura, configuración y compilación. */
  basePercent?: number;
  /** Cómo ver la app corriendo (script y URLs). */
  run?: { script: string; web?: string; api?: string; webs?: { name: string; url: string }[] };
  /** Verificación real: compilación de cada parte (último resultado). */
  compile?: CompileStatusDto;
}
export interface CompileStatusDto {
  at?: string;
  running: boolean;
  parts: { path: string; name: string; kind: string; status: 'ok' | 'error' | 'skipped' | 'sin-verificar'; stale: boolean; errorCount: number; tool?: string; reason?: string; errors: { file: string; line: number; code: string; message: string }[] }[];
}

export interface PipelineStatusDto {
  at: string;
  current?: { id: string; title: string; source: LaneSourceDto; startedAt: string; jobId?: string; stage?: TaskProgressDto['stage']; attempt?: number; of?: number; phase?: 'esperando' | 'pensando' | 'escribiendo'; chars?: number };
  queue: { id: string; title: string; source: LaneSourceDto; enqueuedAt: string; jobId?: string }[];
  recent: { title: string; source: LaneSourceDto; finishedAt: string; result: 'pending_approval' | 'rejected_by_guardian' | 'error' | 'ok'; taskId?: string; jobId?: string; /** Qué pasó después con la propuesta (aprobada, aplicada, rechazada…). */ decided?: 'approved' | 'applied' | 'rejected' | 'rolled-back' }[];
  automations: { id: string; title: string; status: ChainDto['status']; done: number; total: number; step?: { title: string; status: ChainStepStatusDto; note?: string }; nextCheckAt: string; reason?: string }[];
  proposals: { pending: number; approvedNotApplied: number };
  production?: { ready: boolean; score: number; passed: number; total: number; failing: { id: string; title: string; fix?: string }[]; checkedAt: string };
  /** App nueva en construcción: se muestra en lugar de producción hasta que la base esté completa. */
  build?: BuildProgressDto;
}


// ── Arquitectura ──────────────────────────────────────────────────────────
export type ArchitecturePartKindDto = 'angular' | 'nestjs' | 'contracts' | 'capacitor' | 'electron';
export type ChargeKindDto = 'recurrentes' | 'mora' | 'impuestos' | 'descuentos' | 'comisiones';
export interface DataDesignDto {
  domain: string;
  entities: string[];
  multiTenant: boolean;
  money: 'ninguno' | 'simple' | 'libro';
  currency: string;
  charges: ChargeKindDto[];
  scale: 'pequena' | 'mediana' | 'grande';
  reports: boolean;
  audit: boolean;
}
export interface ArchitecturePartDto {
  name: string;
  path: string;
  kind: ArchitecturePartKindDto;
}
export interface ArchitectureConfigDto {
  blueprint: string;
  mode: 'nueva' | 'existente';
  parts: ArchitecturePartDto[];
  database: 'postgres' | 'ninguna';
  auth: 'sesion-cookie' | 'jwt-rotativo' | 'ninguna';
  data?: DataDesignDto;
  /** Públicos de la app: cada uno con su web y su parte de la API (/api/<id>). */
  facciones?: { id: string; title: string; web?: string }[];
}
export interface BlueprintDto {
  id: string;
  title: string;
  summary: string;
  recommended?: boolean;
  stack: string[];
  parts: ArchitecturePartDto[];
}
export interface ArchitectureCheckDto {
  id: string;
  part: string;
  title: string;
  status: 'pass' | 'fail' | 'pendiente';
  fix?: string;
  detail?: string;
}
export interface CreationStepDto {
  id: string;
  kind: 'terminal' | 'ia';
  title: string;
  command: string;
  task?: string;
  done: boolean;
  why: string;
}
export interface ArchitectureStatusDto {
  config?: ArchitectureConfigDto;
  blueprint?: BlueprintDto;
  suggestion?: { blueprint: string; parts: ArchitecturePartDto[] };
  blueprints: BlueprintDto[];
  checks: ArchitectureCheckDto[];
  plan: CreationStepDto[];
  score: number;
  /** Tecnologías elegidas, con la versión instalada (o la base de Guardian). */
  technologies?: TechnologyDto[];
}
export interface TechnologyDto {
  id: string;
  name: string;
  version?: string;
  role: string;
}
/** Catálogo de arquitecturas para el asistente de app nueva (coincide con BLUEPRINTS del núcleo). */
export const BLUEPRINT_CATALOG: readonly { id: string; title: string; summary: string; recommended?: boolean; stack: string[]; api: boolean }[] = [
  { id: 'web-api', title: 'Web + API', summary: 'Angular para la interfaz, NestJS para la API y PostgreSQL, con contratos de tipos compartidos. Monorepo con workspaces.', recommended: true, stack: ['Angular 22 zoneless + Signals', 'NestJS', 'PostgreSQL + Drizzle', 'Contratos TS'], api: true },
  { id: 'facciones', title: 'Webs por facción + API', summary: 'Una web por cada público (clientes, negocios y administración) y una sola API dividida por facción sobre un dominio compartido. Ideal para marketplaces.', stack: ['Angular 22 por facción', 'NestJS por facción + dominio', 'PostgreSQL + Drizzle', 'Contratos TS'], api: true },
  { id: 'web', title: 'Solo web (PWA)', summary: 'Aplicación Angular instalable (PWA) que consume una API existente.', stack: ['Angular 22 zoneless + Signals', 'PWA'], api: false },
  { id: 'api', title: 'Solo API', summary: 'API NestJS por módulos de dominio, con PostgreSQL y validación estricta.', stack: ['NestJS', 'PostgreSQL + Drizzle'], api: true },
  { id: 'movil', title: 'Móvil + API', summary: 'La misma app Angular empaquetada para Android/iOS con Capacitor, más la API NestJS.', stack: ['Angular 22', 'Capacitor', 'NestJS', 'PostgreSQL + Drizzle'], api: true },
  { id: 'escritorio', title: 'Escritorio', summary: 'Angular dentro de Electron con proceso principal aislado (contextIsolation, sandbox, IPC con lista blanca).', stack: ['Angular 22', 'Electron'], api: false },
];

export interface ArchitectureAdoptDto {
  blueprint: string;
  mode: 'nueva' | 'existente';
  parts?: ArchitecturePartDto[];
  database?: ArchitectureConfigDto['database'];
  auth?: ArchitectureConfigDto['auth'];
  data?: Partial<DataDesignDto>;
}
export interface CreateAppDto {
  name: string;
  blueprint: string;
  database?: ArchitectureConfigDto['database'];
  auth?: ArchitectureConfigDto['auth'];
  data?: Partial<DataDesignDto>;
  /** Diseño inicial: marca, colores, forma, tipografía y pantallas con referencias. */
  design?: DesignSetupDto;
  /** Empaquetar además como app móvil (Capacitor) o de escritorio (Electron). */
  platforms?: ('movil' | 'escritorio')[];
}

// ── Control remoto desde el teléfono (relay) ───────────────────────────────
/**
 * Métodos que un teléfono vinculado puede pedir a la app de escritorio a través del
 * relay. Lo que no está aquí (terminal, archivos, ajustes, seguridad, deshacer…) solo
 * se hace en la computadora. El escritorio y el relay comprueban esta lista.
 */
export const REMOTE_METHODS = [
  'remoteInfo',
  'skillsOverview',
  'health',
  'activity',
  'progress',
  // Progreso desde el teléfono: añadir pendientes y cambiar su estado (el core valida título,
  // estados permitidos y el motivo al descartar o aceptar un riesgo).
  'progressAdd',
  'progressUpdate',
  // Comprobar si compila: si ya hay una verificación en curso, se reutiliza (no se apilan).
  'verifyCompile',
  'pipelineStatus',
  'listPending',
  'approve',
  'reject',
  'apply',
  'submitTask',
  'taskStart',
  'taskJobs',
  'taskJob',
  'taskCancel',
  'historyReport',
  'historyTimeline',
  'historyMarkdown',
  // Consumo de la IA: solo lectura (tokens, costo y CSV).
  'usageReport',
  'usageCsv',
  'policy',
  'automationList',
  'automationGet',
  'automationCreate',
  'automationUpdate',
  'chatList',
  'chatGet',
  'chatCurrent',
  'chatSetCurrent',
  'terminalAiList',
  'terminalAiScreen',
  'terminalAiSend',
  'chatSend',
  'chatAddTask',
  'chatUpdateTask',
  'chatApplyBlock',
  'chatImage',
  // Agentes: ver el equipo del proyecto, quién hace una tarea y su última revisión; asignar o
  // quitar un agente del proyecto (se anuncia en la conversación). Crear, editar, revisar con IA
  // y borrar agentes solo en la computadora.
  'agentsOverview',
  'agentSuggest',
  'agentLastReview',
  'agentReuse',
  'agentAssign',
  'runState',
  'runPreview',
  // Estado de la app, pase a producción y rendimiento: solo lectura (y re-escanear sin IA).
  'readiness',
  'readinessCheck',
  'production',
  'benchmark',
  // Cambiar de proyecto: solo entre los recientes que abriste en la computadora.
  'projectRecent',
  'projectOpenRecent',
  // Despliegue: ver destinos y ejecuciones; desplegar o revertir con confirmación en el
  // teléfono (código de un solo uso) y solo si lo permitiste en la computadora.
  'deployList',
  'deployRuns',
  'deployCurrent',
  'deployPrepare',
  'deployConfirm',
  'deployCancel',
] as const;
export type RemoteMethod = (typeof REMOTE_METHODS)[number];
export function isRemoteMethod(m: unknown): m is RemoteMethod {
  return typeof m === 'string' && (REMOTE_METHODS as readonly string[]).includes(m);
}

/* ------------------- Auditoría de seguridad (Cloudflare) ------------------- */
/** Despliegue a producción: destinos (sin secretos), plan y ejecuciones. */
export type DeployKindDto = 'vps' | 'static' | 'agent' | 'cloud';
export type DeployAuthDto = 'llave' | 'contrasena' | 'agente';
export interface DeployTargetDto {
  id: string;
  name: string;
  kind: DeployKindDto;
  /** Servidor (vps, agente o el creado en la nube). */
  host?: string;
  port?: number;
  user?: string;
  auth?: DeployAuthDto;
  keyPath?: string;
  /** Carpeta de la app en el servidor (por defecto /srv/<nombre>). */
  appDir?: string;
  /** Webs del proyecto y su dominio. */
  webs: { path: string; domain: string }[];
  /** API Node (NestJS) con PM2 detrás de nginx. */
  api?: { path: string; port: number; healthPath: string; instances: number; migrate: boolean };
  /** Correo para el certificado SSL (Let's Encrypt). */
  email?: string;
  /** Hosting: protocolo, carpeta pública y la web que se sube. */
  protocol?: 'sftp' | 'ftps';
  remoteDir?: string;
  staticWeb?: string;
  /** Agente: URL https del agente en el servidor. */
  agentUrl?: string;
  cloud?: { provider: 'digitalocean' | 'aws'; region: string; size: string; sshKey?: string; securityGroup?: string; serverId?: string; ip?: string; status?: string };
  hasSecret?: boolean;
  hasAgentKey?: boolean;
  hasCloudToken?: boolean;
  lastRun?: { id: string; status: DeployRunStatusDto; action: DeployActionDto; at: string; release?: string };
}
export type DeployRunStatusDto = 'running' | 'ok' | 'failed' | 'cancelled';
/** test = verificación completa (no cambia nada); rehearsal = ensayo: compila y empaqueta sin subir. */
export type DeployActionDto = 'deploy' | 'rollback' | 'test' | 'create-server' | 'rehearsal';
export interface DeployPlanStepDto {
  id: string;
  title: string;
  where: 'local' | 'servidor' | 'nube';
  detail: string;
  commands?: string[];
}
export interface DeployPlanDto {
  steps: DeployPlanStepDto[];
  /** Permisos que necesita este destino, en claro. */
  permissions: string[];
  warnings: string[];
}
export interface DeployRunDto {
  id: string;
  targetId: string;
  targetName: string;
  action: DeployActionDto;
  status: DeployRunStatusDto;
  startedAt: string;
  endedAt?: string;
  release?: string;
  steps: { id: string; title: string; status: 'pending' | 'running' | 'ok' | 'warn' | 'failed' | 'skipped'; startedAt?: string; endedAt?: string; detail?: string; /** Qué hacer si falló o quedó en aviso. */ hint?: string }[];
  log: string[];
  error?: string;
  url?: string;
}
/** Lo que Guardian usa de verdad con este destino (para comprobar que tus datos se aplican). */
export interface DeployConfigDto {
  /** Dónde está guardado el destino (fuera del repositorio). */
  storedIn: string;
  /** Datos sensibles: en el llavero del sistema, con su nombre. */
  secrets: { label: string; name: string; present: boolean; needed: boolean }[];
  /** Cómo se conecta (resuelto: alias de ~/.ssh/config, llave que se usará…). */
  connection: { label: string; value: string; warn?: string }[];
  /** Carpetas y direcciones en el servidor. */
  paths: { label: string; value: string }[];
  /** Archivos que Guardian genera y sube con estos datos. */
  files: { name: string; where: string; content: string }[];
}
export interface DeployLayoutDto {
  webs: { path: string; name: string; output: string }[];
  api?: { path: string; name: string };
  workspaces: boolean;
}

export type SecurityAuditSeverityDto = 'informational' | 'low' | 'medium' | 'high' | 'critical';
export interface SecurityAuditStatusDto {
  running: boolean;
  runId?: string;
  profile?: string;
  startedAt?: string;
  finishedAt?: string;
  /** Agentes aislados lanzados y herramientas usadas (avance). */
  agents?: number;
  tools?: number;
  phases?: { id: string; title: string; done: boolean }[];
  lastAction?: string;
  error?: string;
  cancelled?: boolean;
  /** Archivos del proyecto que cambiaron durante la auditoría (no debería pasar). */
  targetChanged?: string[];
}
export interface SecurityAuditFindingDto {
  verdict: 'confirmed' | 'needs_validation' | 'rejected';
  fingerprint: string;
  title: string;
  description: string;
  rootCause?: string;
  severity?: SecurityAuditSeverityDto;
  confidence?: string;
  trace: { kind: string; file: string; line: number; description: string }[];
  remediation?: string;
  codeChanges?: { file: string; code: string }[];
  blockers?: string[];
  validationPlan?: string;
  reason?: string;
}
export interface SecurityAuditRunDto {
  id: string;
  profile?: string;
  status: 'in_progress' | 'complete' | 'incomplete' | 'unknown';
  incompleteReason?: string;
  sourceRef?: string;
  startedAt?: string;
  updatedAt: string;
  phases: { id: string; title: string; done: boolean }[];
  coverage: { total: number; byStatus: Record<string, number> };
  findings: SecurityAuditFindingDto[];
  counts: { confirmed: number; needsValidation: number; rejected: number; bySeverity: Record<SecurityAuditSeverityDto, number> };
  report?: string;
}

/* ----------------------------- Datos y API ----------------------------- */
export interface DataColumnDto {
  name: string;
  prop: string;
  type: string;
  pk: boolean;
  notNull: boolean;
  unique: boolean;
  default?: string;
  identity?: boolean;
  references?: { table: string; column: string; onDelete?: string };
}
export interface DbPolicyDto { name: string; command: string; roles?: string; permissive: boolean; using?: string; withCheck?: string; file: string; line: number }
export interface DbTriggerDto { name: string; table: string; timing: string; events: string[]; level: 'row' | 'statement'; fn: string; when?: string; file: string; line: number }
export interface DataTableDto {
  name: string;
  symbol: string;
  file: string;
  line: number;
  columns: DataColumnDto[];
  indexes: { name: string; columns: string[]; unique: boolean; where?: string; method?: string; source?: 'drizzle' | 'sql' }[];
  foreignKeys?: { name?: string; columns: string[]; table: string; toColumns: string[]; onDelete?: string }[];
  checks?: { name?: string; expr: string }[];
  rls?: { enabled: boolean; forced: boolean };
  policies?: DbPolicyDto[];
  triggers?: DbTriggerDto[];
  partitionBy?: string;
  partitions?: string[];
  comment?: string;
  defined?: ('drizzle' | 'sql')[];
  sqlSource?: string;
  duplicates?: string[];
}
export interface DbFindingDto {
  id: string;
  level: 'alta' | 'media' | 'baja';
  area: 'rendimiento' | 'integridad' | 'seguridad' | 'mantenimiento';
  title: string;
  detail: string;
  objects: string[];
  task: string;
  /** Trabajo ya encargado para este hallazgo (desde aquí u otra sección). */
  status?: WorkStatusDto;
}
export interface DataModelDto {
  tables: DataTableDto[];
  enums: { name: string; values: string[]; file: string }[];
  relations: { from: string; column: string; to: string; toColumn: string; onDelete?: string; columns?: string[]; toColumns?: string[]; name?: string }[];
  files: string[];
  views?: { name: string; materialized: boolean; columns: string[]; sql: string; file: string; line: number; dependsOn: string[]; defined: 'drizzle' | 'sql' }[];
  routines?: { name: string; kind: 'function' | 'procedure'; args: string; returns?: string; language?: string; security: 'definer' | 'invoker'; volatility?: 'immutable' | 'stable' | 'volatile'; searchPath?: string; body: string; file: string; line: number; usedBy: string[] }[];
  triggers?: DbTriggerDto[];
  policies?: (DbPolicyDto & { table: string })[];
  roles?: { name: string; login: boolean; bypassRls: boolean; superuser: boolean; file: string }[];
  extensions?: string[];
  migrations?: string[];
  /** Revisión de rendimiento y arquitectura (leyendo el código, sin conectarse a la base). */
  health?: { score: number; findings: DbFindingDto[]; strengths: string[]; ignored?: IgnoredFindingDto[] };
}
export interface BackendOverviewDto {
  api?: string;
  globalPrefix?: string;
  modules: { faccion?: string; name: string; path: string; endpoints: { method: string; path: string; protected: boolean; tested: boolean; authTested: boolean; file: string; line: number }[] }[];
  totals: { modules: number; endpoints: number; tested: number; protected: number };
}
/** Versión nueva de Guardian (página oficial o GitHub). */
export interface AppUpdateDto {
  current: string;
  latest?: string;
  available: boolean;
  checkedAt?: string;
  source?: 'github' | 'github-main' | 'pagina';
  download?: { url: string; name: string; bytes?: number; sha256?: string; label: string };
  page: string;
  github: string;
  publishedAt?: string;
  error?: string;
}
/** ¿En qué va la app y cuándo está lista? (une Progreso, Automatización, Propuestas y Producción). */
export interface ReadinessItemDto {
  id: string;
  title: string;
  detail?: string;
  where: string;
  whereLabel: string;
  stage?: 'correcciones' | 'pruebas' | 'produccion';
  chain?: { id: string; title: string; step: string; position: string };
}
export interface ReadinessDto {
  state: 'lista' | 'en-curso' | 'esperando-ti' | 'falta';
  headline: string;
  detail: string;
  percent: number;
  stages: { id: 'correcciones' | 'pruebas' | 'produccion'; label: string; status: 'hecho' | 'en-curso' | 'esperando' | 'pendiente' | 'sin-datos'; done: number; total: number; detail: string }[];
  waitingYou: ReadinessItemDto[];
  inProgress: ReadinessItemDto[];
  missing: ReadinessItemDto[];
  recentDone: { title: string; at: string; how?: string }[];
  checkedAt?: string;
  stale: boolean;
}
/** API que usa el app cuando no la trae consigo: una carpeta local u otra URL (.guardian/api.yaml). */
export interface ApiLinkDto {
  id: string;
  kind: 'folder' | 'url';
  name: string;
  path?: string;
  url?: string;
  script?: string;
  addedAt: string;
}
/** API de carpeta conectada, lista para ejecutarse junto al app. */
export interface LinkedApiDto {
  id: string;
  name: string;
  path?: string;
  script?: string;
  scripts: string[];
  available: boolean;
}
export interface NewApiLinkDto {
  kind: 'folder' | 'url';
  path?: string;
  url?: string;
  name?: string;
}
export interface ApiBaseDto {
  key: string;
  value: string;
  kind: 'environment' | 'env' | 'proxy' | 'config';
  file: string;
  line: number;
  port?: number;
}
export interface ApiSourceEndpointDto {
  method: string;
  path: string;
  protected: boolean;
  file?: string;
  line?: number;
}
export interface ApiSourceDto {
  id: string;
  kind: 'propia' | 'folder' | 'url';
  name: string;
  location: string;
  dir?: string;
  globalPrefix?: string;
  port?: number;
  scripts?: string[];
  script?: string;
  hasNodeModules?: boolean;
  docsUrl?: string;
  endpoints: ApiSourceEndpointDto[];
  error?: string;
}
export interface ApiCallDto {
  method: string;
  path: string;
  base?: string;
  file: string;
  line: number;
  status: 'ok' | 'falta' | 'sin-api';
  source?: string;
  endpoint?: ApiSourceEndpointDto;
}
export interface ApiLinksOverviewDto {
  app: string;
  ownApi: boolean;
  bases: ApiBaseDto[];
  links: ApiLinkDto[];
  sources: ApiSourceDto[];
  calls: ApiCallDto[];
  unused: (ApiSourceEndpointDto & { source: string })[];
  suggestions: { path: string; name: string; reason: string; port?: number; inside: boolean }[];
  totals: { calls: number; ok: number; missing: number; unused: number };
}
/** Documento OpenAPI 3.1 (se muestra tipo Swagger y se exporta como openapi.json). */
export type OpenApiDto = Record<string, unknown> & { openapi: string; info: { title: string; version: string; description?: string }; paths: Record<string, Record<string, unknown>> };

/** Conexión a una base de datos (sin secretos: las contraseñas van al Llavero). */
export interface DbConnectionDto {
  id: string;
  name: string;
  /** Motor: PostgreSQL (por defecto), MySQL o MariaDB. */
  engine?: 'postgres' | 'mysql' | 'mariadb';
  /** local: conexión directa (esta computadora o un servidor de tu red); ssh: a través de un túnel SSH. */
  kind: 'local' | 'ssh';
  /** Usa DATABASE_URL de .guardian/secrets.map (Llavero) en lugar de host/usuario. */
  fromProject?: boolean;
  host: string;
  port: number;
  database: string;
  user: string;
  ssl: boolean;
  /** Las conexiones externas empiezan en solo lectura; editar se habilita por conexión. */
  allowWrite: boolean;
  ssh?: { host: string; port: number; user: string; auth: 'agente' | 'llave' | 'contrasena'; keyPath?: string };
  /** Qué secretos hay guardados (nunca sus valores). */
  hasPassword?: boolean;
  hasSshSecret?: boolean;
}
export interface DbTestDto {
  ok: true;
  version: string;
  database: string;
  ms: number;
  /** Bases que ve ese usuario (para elegir en el explorador). */
  databases: string[];
}
export interface DbTableInfoDto {
  schema: string;
  name: string;
  rows: number;
  size: string;
  columns: { name: string; type: string; nullable: boolean; default?: string; pk: boolean; unique?: boolean; fk?: { table: string; column: string; onDelete?: string; onUpdate?: string } }[];
}
/** Recorrido de un registro real siguiendo sus claves foráneas (padres e hijos). */
export interface DbTraceDto {
  table: string;
  schema: string;
  key: Record<string, unknown>;
  row: Record<string, unknown> | null;
  /** Registros a los que apunta (sus FK). */
  parents: { via: string; table: string; schema: string; column: string; row: Record<string, unknown> | null }[];
  /** Registros que apuntan a él. */
  children: { via: string; table: string; schema: string; column: string; rows: Record<string, unknown>[]; total: number; pk: string[] }[];
  ms: number;
}
export interface DbRowsDto {
  columns: string[];
  rows: Record<string, unknown>[];
  total: number;
  offset: number;
  limit: number;
  pk: string[];
}
export interface DbQueryResultDto {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  ms: number;
  command: string;
  truncated: boolean;
}

/** La app del proyecto corriendo en la computadora, vista desde el teléfono. */
export interface RemoteRunDto {
  running: boolean;
  /** La web respondió y ya se puede ver. */
  ready: boolean;
  script?: string;
  startedAt?: string;
  /** Webs en marcha (una por facción): nombre y URL local de la computadora. */
  webs: { name: string; url: string }[];
  /** Problemas detectados al ejecutar; `task` permite pedir la corrección a Guardian. */
  issues: { id: string; severity: 'error' | 'warning'; title: string; detail: string; evidence?: string; task?: string }[];
}

/** Captura de la app corriendo en la computadora, a tamaño de teléfono. */
export interface RunPreviewDto {
  /** data:image/jpeg;base64,… */
  image: string;
  url: string;
  width: number;
  height: number;
  at: string;
}

/** Lo que el teléfono sabe de la computadora a la que está vinculado. */
export interface RemoteInfoDto {
  device: string;
  project?: { name?: string; path?: string; ready: boolean };
}

/** Estado del enlace remoto en el escritorio. */
export interface RemoteStatusDto {
  enabled: boolean;
  state: 'apagado' | 'conectando' | 'conectado' | 'sin-conexion';
  relay: string;
  device: string;
  error?: string;
  phones: { id: string; label: string; createdAt: string; lastSeen: string }[];
  recent?: { at: string; phone: string; method: string; ok: boolean; error?: string }[];
  /** Permitir desplegar y revertir desde el teléfono (apagado por defecto). */
  allowDeploy?: boolean;
}

/** Teléfono: lo que se va a desplegar, para confirmarlo allí (código de un solo uso, 2 min). */
export interface PhoneDeployPrepareDto {
  token: string;
  expiresAt: string;
  action: 'deploy' | 'rollback';
  targetId: string;
  target: string;
  lines: string[];
  production: { ready: boolean; score: number; failing: string[] };
  warnings: string[];
  okLabel: string;
}

/** Teléfono: proyectos recientes de la computadora. */
export interface PhoneProjectDto {
  path: string;
  name: string;
  available: boolean;
  current: boolean;
}

export interface RemotePairingDto {
  code: string;
  url: string;
  /** QR como imagen PNG (data:image/png;base64,…). */
  qrImage: string;
  expiresAt: string;
}

/** API que la UI consume: por IPC en escritorio o por HTTP en PWA/móvil. */
export interface GuardianApi {
  listPending(): Promise<PendingProposalDto[]>;
  submitTask(req: TaskRequestDto): Promise<unknown>;
  /** Tarea en segundo plano: devuelve el registro al instante; el progreso se consulta con taskJob. */
  taskStart(req: TaskRequestDto): Promise<TaskJobDto>;
  taskJobs(): Promise<TaskJobDto[]>;
  taskJob(id: string): Promise<TaskJobDto>;
  approve(taskId: string, note?: string): Promise<unknown>;
  reject(taskId: string, note?: string): Promise<unknown>;
  apply(taskId: string, commit: boolean): Promise<unknown>;
  rollback(taskId: string, force: boolean): Promise<unknown>;
  historyMarkdown(): Promise<string>;
  historyReport(): Promise<StrategicSummaryDto>;
  historyTimeline(): Promise<HistoryTimelineDto>;
  usageReport(range?: UsageRangeDto): Promise<UsageReportDto>;
  usageCsv(range?: UsageRangeDto): Promise<string>;
  costSettings(): Promise<CostSettingsDto>;
  benchmark(): Promise<BenchmarkOverviewDto>;
  benchmarkStart(): Promise<BenchmarkOverviewDto>;
  benchmarkCancel(): Promise<BenchmarkOverviewDto>;
  benchmarkInit(input: { url?: string }): Promise<BenchmarkOverviewDto>;
  benchmarkBaseline(id: string): Promise<BenchmarkOverviewDto>;
  benchmarkProbe(): Promise<BenchmarkOverviewDto>;
  benchmarkAuth(input: { value: string }): Promise<BenchmarkOverviewDto>;
  benchmarkUrl(input: { url: string }): Promise<BenchmarkOverviewDto>;
  benchmarkImportK6(json: string): Promise<BenchmarkResultDto>;
  benchmarkSettings(input: BenchmarkSettingsDto): Promise<BenchmarkOverviewDto>;
  benchmarkK6Export(): Promise<{ path: string; command: string }>;
  benchmarkK6Script(text: string): Promise<BenchmarkOverviewDto & { warnings: string[] }>;
  benchmarkK6Clear(): Promise<BenchmarkOverviewDto>;
  benchmarkSweep(): Promise<BenchmarkOverviewDto>;
  benchmarkSweepCancel(): Promise<BenchmarkOverviewDto>;
  benchmarkParams(params: Record<string, string>): Promise<BenchmarkOverviewDto>;
  setCostSettings(update: CostSettingsUpdateDto): Promise<CostSettingsDto>;
  pipelineStatus(): Promise<PipelineStatusDto>;
  taskCancel(id: string): Promise<TaskJobDto>;
  architecture(): Promise<ArchitectureStatusDto>;
  architectureAdopt(input: ArchitectureAdoptDto): Promise<ArchitectureStatusDto>;
  /** Crea una cadena de automatización con los pasos que faltan (diseño primero). */
  architectureHardening(): Promise<unknown>;
  designOverview(): Promise<DesignOverviewDto>;
  /** Lo elegido en el asistente (para editarlo); undefined si el proyecto no tiene diseño. */
  designSetupGet(): Promise<DesignSetupDto | null>;
  designSetup(input: DesignSetupDto): Promise<DesignOverviewDto>;
  designReferenceAdd(input: { folder: string; name: string; base64?: string; text?: string; note?: string }): Promise<DesignRefDto>;
  designReferenceRemove(path: string): Promise<DesignOverviewDto>;
  designReferenceImage(path: string): Promise<{ mediaType: string; base64: string }>;
  policy(): Promise<PolicySummaryDto>;
  assessProject(): Promise<AssessmentDto>;
  guardianVersions(): Promise<GuardianVersionsDto>;
  saveGuardianVersion(note?: string): Promise<{ version: string; changed: boolean }>;
  health(): Promise<{ ok: boolean; mode: 'local' | 'server'; version: string }>;
  activity(): Promise<ActivityDto>;
  progress(): Promise<ProgressReportDto>;
  automationList(): Promise<AutomationListDto>;
  production(): Promise<ProductionReportDto>;
  verifyCompile(): Promise<CompileStatusDto>;
  setLanguage(lang: string): Promise<{ lang: string }>;
  auditStatus(): Promise<{ ok: boolean; entries: number; brokenAt?: number; reason?: string }>;
  auditRepair(): Promise<{ repaired: boolean; relinked: number[]; backup?: string }>;
  productionPolicy(): Promise<ProductionPolicyDto>;
  setProductionPolicy(input: { disabledChecks?: string[]; enabled?: boolean; reason: string }): Promise<ProductionPolicyDto & { version: string }>;
  automationGet(id: string): Promise<ChainDto>;
  automationCreate(input: { fromTaskId?: string; fromProgress?: string[]; fromSkill?: string; title?: string; everyMinutes?: number }): Promise<ChainDto>;
  skillsOverview(): Promise<SkillsOverviewDto>;
  dataModel(): Promise<DataModelDto>;
  backendOverview(): Promise<BackendOverviewDto>;
  apiLinks(): Promise<ApiLinksOverviewDto>;
  readiness(): Promise<ReadinessDto>;
  readinessCheck(): Promise<ReadinessDto>;
  apiLinkAdd(input: NewApiLinkDto): Promise<ApiLinkDto>;
  apiLinkRemove(id: string): Promise<{ ok: true }>;
  openApi(): Promise<OpenApiDto>;
  skillInstall(id: string): Promise<SkillsOverviewDto>;
  skillRemove(id: string): Promise<SkillsOverviewDto>;
  skillGet(id: string): Promise<SkillDto>;
  skillSave(input: { skill: SkillDto; global?: boolean; previousId?: string; isNew?: boolean }): Promise<SkillsOverviewDto>;
  skillStepSave(input: { skillId: string; step: SkillStepDto; previousId?: string }): Promise<SkillsOverviewDto>;
  skillStepRemove(input: { skillId: string; stepId: string }): Promise<SkillsOverviewDto>;
  skillStepMove(input: { skillId: string; stepId: string; delta: -1 | 1 }): Promise<SkillsOverviewDto>;
  skillShare(input: { id: string; global: boolean }): Promise<SkillsOverviewDto>;
  skillExport(id: string): Promise<{ file: string; yaml: string }>;
  skillImport(input: { yaml: string; global?: boolean }): Promise<SkillsOverviewDto>;
  /** La IA propone un skill a partir de una descripción; no se guarda hasta que lo revises. */
  skillDraft(description: string): Promise<SkillDto>;
  agentsOverview(): Promise<AgentsOverviewDto>;
  agentSave(input: { agent: Partial<AgentDto> & { role: string }; global?: boolean; previousId?: string }): Promise<AgentsOverviewDto>;
  agentRemove(input: { id: string; global?: boolean }): Promise<AgentsOverviewDto>;
  /** Asigna (o quita) un agente a todo el proyecto y lo anuncia en la conversación. */
  agentAssign(input: { id: string; assigned: boolean; chatId?: string }): Promise<AgentsOverviewDto>;
  /** Qué agente debería hacer una tarea: el asignado, las reglas o, si dudan, la IA. */
  agentSuggest(input: { task: string; files?: string[]; ai?: boolean }): Promise<AgentSuggestionDto>;
  /** Revisión de solo lectura: hallazgos; reutiliza lo que no cambió desde la última vez. */
  agentReview(input: { id: string }): Promise<AgentReviewDto>;
  agentLastReview(id: string): Promise<AgentReviewDto | null>;
  /** La IA propone el perfil de un agente a partir de una descripción; no se guarda hasta que lo revises. */
  agentDraft(description: string): Promise<AgentDto>;
  /** ¿Esta tarea ya se hizo y sus archivos siguen igual? */
  agentReuse(task: string): Promise<AgentReuseDto>;
  automationUpdate(input: { id: string; action: ChainActionDto; everyMinutes?: number }): Promise<ChainDto>;
  progressAdd(input: { title: string; detail?: string }): Promise<ProgressReportDto>;
  progressUpdate(input: { id: string; status?: ProgressStatusDto; note?: string }): Promise<ProgressReportDto>;
  chatList(): Promise<ChatListItemDto[]>;
  chatGet(id: string): Promise<ChatSessionDto>;
  chatSend(input: ChatSendDto): Promise<{ session: ChatSessionDto; reply: ChatMessageDto }>;
  /** Registra en la conversación una sesión de IA de la terminal (lo que se pidió y lo que cambió). */
  chatTerminalSession(input: { chatId?: string; sessionId: string }): Promise<ChatSessionDto | undefined>;
  /** Guarda en la conversación un mensaje que le escribiste a la IA de la terminal. */
  chatTerminalMessage(input: { chatId?: string; sessionId: string; tool: string; text: string; from?: string }): Promise<ChatSessionDto | undefined>;
  /** Conversación activa compartida entre dispositivos, y cuándo cambió. */
  chatCurrent(): Promise<{ id: string | null; updatedAt: string | null }>;
  chatSetCurrent(id: string | null): Promise<void>;
  /** Registra una tarea en la conversación (Nueva tarea y chat son la misma conversación). */
  pentestOverview(): Promise<PentestOverviewDto>;
  /** Pruebas automáticas seguras contra tu app (local o un servidor tuyo confirmado). */
  pentestRun(input: { baseUrl: string; apiPrefix?: string }): Promise<PentestReportDto>;
  /** La IA arma un plan de ataque leyendo el código; no ejecuta nada. */
  pentestPlan(input: { baseUrl: string }): Promise<PentestPlanDto>;
  /** Ejecuta UN paso del plan (con tu permiso). */
  pentestStep(input: { planId: string; index: number }): Promise<PentestPlanDto>;
  pentestHost(input: { host: string; allow: boolean }): Promise<string[]>;
  chatAddTask(input: { chatId?: string; task: string; title?: string; jobId?: string }): Promise<ChatSessionDto>;
  chatUpdateTask(input: { chatId: string; jobId: string; status: ChatTaskInfoDto['status']; taskId?: string; detail?: string }): Promise<ChatSessionDto>;
  chatApplyBlock(input: { chatId: string; at: string; block: number }): Promise<ChatApplyResultDto>;
  chatImage(id: string, file: string): Promise<{ mediaType: string; base64: string }>;
  securityOptions(): Promise<SecurityOptionsDto>;
  setSecurityOptions(update: SecurityOptionsUpdateDto): Promise<SecurityOptionsDto & { version: string }>;
}

/** Inspector del editor: contrato de cada endpoint e historial de la IA en el archivo. */
export interface FieldDto { name: string; type: string; required: boolean; rules: string[] }
export interface SchemaDto { name: string; file?: string; fields: FieldDto[]; example: unknown }
export interface EndpointDetailDto {
  method: string;
  path: string;
  line: number;
  handler?: string;
  protected: boolean;
  guards: string[];
  params: { name: string; in: 'path' | 'query' | 'header'; type?: string }[];
  body?: SchemaDto;
  bodyFields: string[];
  response: { status: number; type?: string; schema?: SchemaDto };
  errors: { status: number; reason: string }[];
  rateLimited: boolean;
  idempotent: boolean;
  tests: { file: string; authTested: boolean }[];
}
export interface AiChangeDto {
  taskId: string;
  at: string;
  task: string;
  plan: string;
  reasoning: string;
  businessImpact: string;
  action: string;
  explanation: string;
  rulesAffected: string[];
  controls: { id: string; status?: string; evidence?: string }[];
  risks: { risk: string; mitigation: string }[];
  approvalLevel?: string;
  guardianVersion?: string;
  status: 'pendiente' | 'aprobada' | 'rechazada' | 'aplicada' | 'revertida';
  decidedAt?: string;
  note?: string;
}
export interface FileInspectionDto {
  path: string;
  endpoints: EndpointDetailDto[];
  controls: { id: string; title: string; reason: string }[];
  aiChanges: AiChangeDto[];
  humanEdits: { at: string; saved: boolean; warnings: string[] }[];
}
export interface EndpointIndexDto {
  file: string;
  endpoints: { method: string; path: string; line: number; protected: boolean }[];
}

/** Métodos adicionales del escritorio (archivos del proyecto). */
export interface WorkspaceApi {
  workspaceTree(dir?: string): Promise<TreeEntryDto[]>;
  workspaceRead(path: string, offset?: number): Promise<OpenedFileDto>;
  workspaceDiagnose(path: string, content: string): Promise<Pick<OpenedFileDto, 'diagnostics' | 'endpoints'>>;
  workspaceWrite(path: string, content: string, expectedHash?: string): Promise<SaveResultDto>;
  workspaceFind(query: string): Promise<string[]>;
  workspaceInspect(path: string, content: string): Promise<FileInspectionDto>;
  workspaceEndpoints(): Promise<EndpointIndexDto[]>;
  workspaceCreate(path: string, kind: 'file' | 'dir'): Promise<TreeEntryDto>;
  /** Renombra o mueve (destino relativo a la raíz del proyecto). */
  workspaceRename(from: string, to: string): Promise<TreeEntryDto>;
  /** Copia junto al original («nombre copia.ext»). */
  workspaceDuplicate(path: string): Promise<TreeEntryDto>;
  /** Mueve a .guardian/papelera (recuperable); nunca borra. */
  workspaceTrash(path: string): Promise<{ path: string; trashedTo: string }>;
  /** Imagen (íconos, logo) en base64; solo escritorio. */
  workspaceWriteAsset(path: string, base64: string): Promise<{ saved: true; path: string; bytes: number }>;
  /** Configuración de Guardian que puedes editar: reglas, políticas, configuración, skills. */
  workspaceGuardianFiles(): Promise<GuardianFileGroupDto[]>;
  workspaceCreateRule(input: { title: string; id?: string; criticality?: 'low' | 'medium' | 'high' | 'critical'; paths?: string[] }): Promise<{ path: string; id: string }>;
  workspaceCreateControl(input: NewSecurityControlDto): Promise<{ path: string; id: string; line?: number }>;
  /** Línea (1-based) de una clave con puntos (resources.pid) en un YAML; null si no está. */
  workspaceKeyLine(path: string, key: string): Promise<number | null>;
  /** «Analizar con Guardian»: relaciones de un fragmento en el proyecto (sin IA) y el pedido para el chat. */
  workspaceRelations(path: string, text: string, startLine: number): Promise<SelectionRelationsDto>;
  /** Estado del trabajo encargado para cada sugerencia (texto del encargo → estado o null). */
  workStatus(tasks: string[]): Promise<Record<string, WorkStatusDto | null>>;
  /** Descarta un hallazgo de la base (no se muestra ni se encarga) o lo restaura. */
  dbFindingIgnore(id: string, title: string, reason?: string): Promise<IgnoredFindingDto[]>;
  dbFindingRestore(id: string): Promise<IgnoredFindingDto[]>;
}

export interface GuardianFileGroupDto {
  id: 'reglas' | 'politicas' | 'configuracion' | 'skills';
  label: string;
  files: { path: string; label: string; id?: string; hint?: string }[];
}

/** Chat de desarrollo. */
/** Relaciones de un fragmento seleccionado en el editor (búsqueda real en el proyecto). */
export interface SelectionHitDto {
  path: string;
  line: number;
  text: string;
}
export interface SelectionRelationsDto {
  file: string;
  startLine: number;
  endLine: number;
  declared: { name: string; kind: string; line: number }[];
  usedBy: { name: string; total: number; hits: SelectionHitDto[] }[];
  uses: { name: string; definedAt?: SelectionHitDto }[];
  importers: SelectionHitDto[];
  endpoints: string[];
  tests: SelectionHitDto[];
  partial: boolean;
  /** Pedido listo para el chat (incluye lo encontrado, con rutas para adjuntar los archivos). */
  prompt: string;
}
export interface ChatContextDto {
  route?: string;
  file?: string;
  line?: number;
  snippet?: string;
  endpoint?: string;
  note?: string;
}
export interface ChatReviewDto {
  blocks: { index: number; lang: string; file?: string; violations: { code: string; message: string; line?: number }[] }[];
  cited: string[];
  unknown: string[];
  detected: string[];
  missing: string[];
  ok: boolean;
  corrected?: boolean;
  structure?: string[];
  checks?: { id: string; label: string; ok: boolean; detail?: string }[];
}
export interface ChatMessageDto {
  role: 'user' | 'assistant';
  content: string;
  at: string;
  review?: ChatReviewDto;
  images?: { name: string; mediaType: string; file: string }[];
  context?: ChatContextDto;
  /** Mensaje que representa una tarea (Nueva tarea o «Pedir un cambio» en el chat). */
  task?: ChatTaskInfoDto;
  /** Aviso de un agente (se unió a la conversación, dejó hallazgos…). */
  agent?: { id: string; name: string; avatar: AgentAvatarDto };
  /** Sesión de una IA en la terminal (claude, codex…) que Guardian registró y revisó. */
  terminal?: { sessionId: string; tool: string; files: number; commits: number; findings: number };
}
export interface PentestFindingDto {
  id: string;
  severity: 'alta' | 'media' | 'baja' | 'info';
  title: string;
  detail: string;
  evidence: string[];
  fix: string;
  category: string;
}
export interface PentestReportDto {
  id: string;
  createdAt: string;
  baseUrl: string;
  apiPrefix: string;
  requests: number;
  ms: number;
  findings: PentestFindingDto[];
  passed: string[];
  skipped: string[];
  score: number;
}
export interface PentestPlanStepDto {
  title: string;
  why: string;
  request: { method: string; path: string; headers?: Record<string, string>; body?: unknown };
  expect: string;
  expectStatus?: number[];
  result?: { at: string; status: number; ok: boolean; verdict: string; snippet: string; ms: number };
}
export interface PentestPlanDto {
  id: string;
  createdAt: string;
  baseUrl: string;
  summary: string;
  steps: PentestPlanStepDto[];
}
export interface PentestOverviewDto {
  reports: PentestReportDto[];
  plan?: PentestPlanDto;
  hosts: string[];
  apiPrefix: string;
}
export interface ChatTaskInfoDto {
  jobId?: string;
  taskId?: string;
  title: string;
  status: 'enviada' | 'propuesta' | 'rechazada' | 'error' | 'aplicada';
  detail?: string;
}
export interface ChatSessionDto {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  providerSession?: string;
  /** Conversación aparte con este agente. */
  agent?: string;
  messages: ChatMessageDto[];
}
/** «Aplicar con Guardian» de un bloque del chat, tal cual (sin volver a llamar a la IA). */
export type ChatApplyResultDto =
  | { status: 'pending_approval'; taskId: string; file: string; mode: 'completo' | 'reemplazar'; approvalLevel: ApprovalLevel; files: string[] }
  | { status: 'rejected_by_guardian'; taskId: string; file: string; mode: 'completo' | 'reemplazar'; violations: ViolationDto[] }
  /** El bloque no se puede aplicar tal cual (fragmento, reemplazo que no cuadra, ⚠ del chat…): que la IA lo integre. */
  | { status: 'not_applicable'; reason: 'fragmento' | 'reemplazo' | 'riesgo' | 'mensaje' | 'ruta'; message: string };

export interface ChatSendDto {
  sessionId?: string;
  /** Crear una conversación aparte con este agente. */
  agentId?: string;
  text: string;
  images?: { name: string; mediaType: string; base64: string }[];
  context?: ChatContextDto;
}
export interface ChatListItemDto {
  id: string;
  title: string;
  updatedAt: string;
  messages: number;
}

/** Actividad acumulada del proyecto (dashboard). */
export interface ActivityItemDto {
  at: string;
  kind: string;
  title: string;
  detail?: string;
  taskId?: string;
  file?: string;
}
export interface ActivityDto {
  items: ActivityItemDto[];
  perDay: { day: string; count: number }[];
  totals: { tasks: number; applied: number; files: number; chats: number; versions: number };
}

/** Ejecutar el proyecto (escritorio). */
// ── Git ───────────────────────────────────────────────────────────────────
/** Control de seguridad propio, con el formato de los del catálogo. */
export interface NewSecurityControlDto {
  title: string;
  id?: string;
  always?: boolean;
  appliesToPaths?: string[];
  triggers?: string[];
  requirements: string[];
  forbid?: { pattern: string; message: string }[];
  requireWhenTriggered?: { pattern: string; message: string }[];
}

export interface GitFileChangeDto {
  path: string;
  from?: string;
  status: 'A' | 'M' | 'D' | 'R' | 'U' | '?';
  staged: boolean;
  added?: number;
  removed?: number;
  binary?: boolean;
}
export interface GitRemoteDto {
  name: string;
  url: string;
  github?: string;
}
export interface GitStatusDto {
  repo: boolean;
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  changes: GitFileChangeDto[];
  remotes: GitRemoteDto[];
  head?: { hash: string; subject: string; date: string };
  /** Carpeta del proyecto dentro del repositorio ('' si es la raíz). */
  prefix: string;
  /** Datos de Guardian (.guardian): ocultos en los cambios; `tracked` = carpetas que ya están en git. */
  guardian?: { hidden: number; tracked: string[] };
  /** Carpetas generadas (cachés, compilados) sin ignorar: inflan los cambios. */
  generated?: { dir: string; files: number }[];
  /** Monorepo publicado por carpetas (git subtree): rama split → remoto, y la carpeta. */
  splits?: { branch: string; remote: string; remoteBranch: string; prefix?: string }[];
  /** Lo que Guardian aplicó sin commit (rutas del repositorio), por propuesta. */
  applied?: { taskId: string; title: string; at: string; files: string[] }[];
}
export interface GitCommitDto {
  hash: string;
  short: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  subject: string;
  refs: string[];
  guardian: boolean;
}
export interface GitCommitDetailDto extends GitCommitDto {
  body: string;
  files: GitFileChangeDto[];
}
export interface GitDiffLineDto {
  kind: 'ctx' | 'add' | 'del';
  text: string;
  oldNo?: number;
  newNo?: number;
}
export interface GitDiffDto {
  path: string;
  from?: string;
  binary: boolean;
  truncated: boolean;
  added: number;
  removed: number;
  hunks: { header: string; lines: GitDiffLineDto[] }[];
}
export type GitActionDto =
  | { kind: 'commit'; message: string; files: string[]; push?: boolean; remote?: string }
  | { kind: 'push'; remote?: string }
  | { kind: 'publish'; prefix: string; remote: string; branch: string; remoteBranch: string }
  /** Publicar cuando el remoto divergió pero ya tiene el mismo código: une las historias y sube. */
  | { kind: 'publish-join'; prefix: string; remote: string; branch: string; remoteBranch: string }
  | { kind: 'ignore'; dirs: string[] }
  | { kind: 'checkout'; branch: string; remote?: boolean }
  | { kind: 'new-branch'; name: string; from?: string }
  | { kind: 'checkout-rev'; ref: string }
  | { kind: 'pull' }
  | { kind: 'fetch' }
  | { kind: 'remote'; url: string }
  | { kind: 'init' }
  | { kind: 'untrack-guardian' };
/** Gráfico de commits (estilo GitKraken): carriles ya calculados. */
export interface GitGraphSegmentDto {
  from: number;
  to: number;
  color: number;
}
export interface GitGraphRowDto {
  hash: string;
  short: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  subject: string;
  refs: { name: string; kind: 'head' | 'local' | 'remote' | 'tag' }[];
  guardian: boolean;
  lane: number;
  color: number;
  top: GitGraphSegmentDto[];
  bottom: GitGraphSegmentDto[];
  width: number;
}
export interface GitBranchDto {
  name: string;
  kind: 'local' | 'remote';
  remote?: string;
  hash: string;
  current?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  date?: string;
}
export interface GitGraphDto {
  rows: GitGraphRowDto[];
  branches: GitBranchDto[];
  /** ¿Hay más commits que los mostrados? */
  more: boolean;
}
export interface GitPullRequestDto {
  provider: 'github' | 'gitea';
  remote: string;
  number: number;
  title: string;
  author: string;
  head: string;
  base: string;
  headSha?: string;
  url: string;
  draft: boolean;
  updatedAt?: string;
  review: 'aprobada' | 'cambios' | 'pendiente';
  checks: 'bien' | 'mal' | 'en-curso' | 'ninguna';
  mergeable?: boolean;
}
export interface GitPullRequestsDto {
  prs: GitPullRequestDto[];
  errors: { remote: string; message: string }[];
}

/** Script de build o despliegue que el proyecto ya tiene (package.json, deploy/*.sh…). */
export interface ProjectScriptDto {
  id: string;
  kind: 'build' | 'deploy' | 'release' | 'test';
  label: string;
  command: string;
  where: string;
  source: string;
  note?: string;
}
export type ProjectScriptRunDto = { kind: 'started'; id: string; command: string; where: string } | { kind: 'denied' } | { kind: 'error'; message: string };

export interface GitActionResultDto {
  ok: boolean;
  output: string;
  status: GitStatusDto;
  /** Cuando falló y Guardian sabe arreglarlo con seguridad: botón con la acción que lo resuelve. */
  fix?: { label: string; detail: string; action: GitActionDto };
}

/** Una app del proyecto: cada carpeta con package.json (la raíz o una subcarpeta). */
export interface RunAppDto {
  path: string;
  name: string;
  scripts: string[];
  stack: string[];
  hasNodeModules: boolean;
  canServe: boolean;
}

export interface RunScriptDto {
  name: string;
  command: string;
}
export interface RunFixDto {
  kind: 'install' | 'install-package' | 'port' | 'task' | 'chat' | 'terminal';
  label: string;
  command?: string;
  pkg?: string;
  port?: number;
  task?: string;
  /** 'terminal': el comando sugerido necesita administrador. */
  admin?: boolean;
}
export interface RunIssueDto {
  id: string;
  severity: 'error' | 'warning';
  title: string;
  detail: string;
  evidence?: string;
  fixes: RunFixDto[];
}
/** Permisos de escritura del proyecto (ver @guardian/core write-access). */
export interface WriteAccessDto {
  ok: boolean;
  checked: number;
  /** Agrupados: una carpeta puede reunir varios archivos bloqueados (count). */
  blocked: { path: string; kind: 'file' | 'dir'; foreign: boolean; owner?: string; count?: number; generated?: boolean }[];
  needsAdmin: boolean;
  /** Todo lo bloqueado es salida generada (dist, logs, correos de prueba): el código se puede cambiar. */
  onlyGenerated?: boolean;
  /** Elementos bloqueados antes de agrupar. */
  total?: number;
  fixes: { label: string; command: string; admin: boolean }[];
  truncated?: boolean;
}

export interface RunStatusDto {
  running: boolean;
  task?: 'script' | 'fix';
  app?: string;
  script?: string;
  url?: string;
  ready?: boolean;
  port?: number;
  startedAt?: string;
  exitCode?: number | null;
  log: string[];
  issues?: RunIssueDto[];
}

export interface RecentProjectDto {
  path: string;
  name: string;
  available: boolean;
  /** Etapa, camino a producción y tiempo estimado de revisión (de lo que Guardian ya guardó). */
  summary?: ProjectCardDto;
}
export interface ProjectCardDto {
  stage: 'desarrollo' | 'lista' | 'publicada';
  progress: { closed: number; total: number; pct: number };
  production?: { ready: boolean; score: number; failing: number; at: string };
  audit?: { score: number; findings: number; at: string };
  pentest?: { score: number; high: number; findings: number; at: string };
  remainingMinutes: number;
  remainingItems: number;
  lastActivity?: string;
  published?: { at: string; target: string; url?: string };
}

export type BuildTarget = 'pwa' | 'desktop-mac' | 'desktop-win' | 'desktop-linux' | 'android' | 'ios' | 'server';

// ── Diseño del proyecto: marca, colores, forma, tipografía y pantallas ─────

/** Pantallas típicas que el asistente ofrece; cada una tiene su carpeta de referencias. */
export const SCREEN_CATALOG: readonly { id: string; title: string; summary: string; keywords: string[]; detect: string[]; rules: string[] }[] = [
  {
    id: 'login',
    title: 'Inicio de sesión',
    summary: 'Correo y contraseña, recordar sesión, enlace a recuperar y a crear cuenta.',
    keywords: ['login', 'inicio de sesión', 'iniciar sesión', 'sign in', 'acceso', 'autenticación'],
    detect: ["path:\\s*['\"]login['\"]", "selector:\\s*['\"]app-login", 'class="[^"]*\\blogin\\b'],
    rules: ['Formulario centrado y corto: logo, correo, contraseña con mostrar/ocultar, botón primario a lo ancho; errores bajo cada campo; enlaces a recuperar y crear cuenta.'],
  },
  {
    id: 'registro',
    title: 'Crear cuenta',
    summary: 'Registro con validación en vivo y aceptación de términos.',
    keywords: ['registro', 'crear cuenta', 'sign up', 'registrarse'],
    detect: ["path:\\s*['\"](registro|signup|register)['\"]", "selector:\\s*['\"]app-(registro|signup|register)"],
    rules: ['Pocos campos, validación en vivo, requisitos de contraseña visibles, términos con casilla.'],
  },
  {
    id: 'recuperar',
    title: 'Recuperar contraseña',
    summary: 'Pedir el enlace y definir la nueva contraseña.',
    keywords: ['recuperar', 'olvidé', 'restablecer', 'reset password', 'contraseña olvidada'],
    detect: ["path:\\s*['\"](recuperar|reset|forgot)[a-z-]*['\"]"],
    rules: ['Mensaje neutro al enviar ("si el correo existe…"); no revelar si la cuenta existe.'],
  },
  {
    id: 'inicio',
    title: 'Inicio / dashboard',
    summary: 'Resumen con indicadores, accesos rápidos y actividad reciente.',
    keywords: ['dashboard', 'inicio', 'panel', 'resumen', 'home'],
    detect: ["path:\\s*['\"](inicio|dashboard|home)['\"]", "selector:\\s*['\"]app-(inicio|dashboard|home)"],
    rules: ['Indicadores arriba, acciones frecuentes a un toque, lo reciente abajo.'],
  },
  {
    id: 'listado',
    title: 'Listados y tablas',
    summary: 'Búsqueda, filtros, orden, paginación y estado vacío.',
    keywords: ['listado', 'lista', 'tabla', 'table', 'filtros', 'buscar'],
    detect: ['<table\\b', 'mat-table|cdk-table', 'class="[^"]*\\b(list|tabla|listado)\\b'],
    rules: ['En móvil, la tabla se convierte en tarjetas; búsqueda y filtros siempre visibles; estado vacío con acción.'],
  },
  {
    id: 'detalle',
    title: 'Detalle',
    summary: 'Ficha de un registro con acciones y secciones.',
    keywords: ['detalle', 'ficha', 'ver registro', 'detail'],
    detect: ["path:\\s*['\"][a-z-]*/:id['\"]"],
    rules: ['Título y estado arriba, acciones principales visibles, secciones plegables en móvil.'],
  },
  {
    id: 'formulario',
    title: 'Formularios',
    summary: 'Crear y editar con validación, pasos y guardado.',
    keywords: ['formulario', 'form', 'crear', 'editar', 'wizard', 'pasos'],
    detect: ['<form\\b', 'formGroup|FormBuilder|form\\(\\s*\\{'],
    rules: ['Etiquetas visibles (no solo placeholder), errores junto al campo, botón de guardar fijo en móvil, aviso al salir sin guardar.'],
  },
  {
    id: 'perfil',
    title: 'Perfil y cuenta',
    summary: 'Datos del usuario, foto, contraseña y sesiones.',
    keywords: ['perfil', 'mi cuenta', 'profile', 'account'],
    detect: ["path:\\s*['\"](perfil|profile|cuenta|account)['\"]"],
    rules: ['Cambios sensibles (correo, contraseña) piden la contraseña actual.'],
  },
  {
    id: 'ajustes',
    title: 'Ajustes',
    summary: 'Preferencias agrupadas por tema.',
    keywords: ['ajustes', 'configuración', 'settings', 'preferencias'],
    detect: ["path:\\s*['\"](ajustes|settings|configuracion)['\"]"],
    rules: ['Grupos con título, interruptores para sí/no, cambios guardados con confirmación visible.'],
  },
  {
    id: 'pagos',
    title: 'Pagos y checkout',
    summary: 'Resumen del cobro, método de pago y confirmación.',
    keywords: ['pago', 'checkout', 'cobro', 'factura', 'carrito'],
    detect: ["path:\\s*['\"](checkout|pago|pagos|carrito)['\"]"],
    rules: ['Total y desglose siempre visibles; botón de pagar con el monto; nunca pedir datos de tarjeta fuera del proveedor.'],
  },
  {
    id: 'estados',
    title: 'Estados vacíos y errores',
    summary: 'Sin datos, sin conexión, 404 y errores del servidor.',
    keywords: ['vacío', 'vacio', 'error', '404', 'sin conexión', 'empty state'],
    detect: ["path:\\s*['\"]\\*\\*['\"]", 'class="[^"]*\\b(empty|vacio|error-page)\\b'],
    rules: ['Ilustración o icono, mensaje humano, una acción para salir del estado.'],
  },
];

export const FONT_OPTIONS: readonly { id: string; label: string; stack: string }[] = [
  { id: 'sistema', label: 'Del sistema', stack: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" },
  { id: 'inter', label: 'Inter', stack: "'Inter', system-ui, sans-serif" },
  { id: 'roboto', label: 'Roboto', stack: "'Roboto', system-ui, sans-serif" },
  { id: 'poppins', label: 'Poppins', stack: "'Poppins', system-ui, sans-serif" },
  { id: 'montserrat', label: 'Montserrat', stack: "'Montserrat', system-ui, sans-serif" },
  { id: 'nunito', label: 'Nunito', stack: "'Nunito', system-ui, sans-serif" },
  { id: 'lato', label: 'Lato', stack: "'Lato', system-ui, sans-serif" },
  { id: 'dm-sans', label: 'DM Sans', stack: "'DM Sans', system-ui, sans-serif" },
  { id: 'serif', label: 'Serif clásica', stack: "Georgia, 'Times New Roman', serif" },
];

export type DesignShape = 'recto' | 'suave' | 'redondeado';
export type DesignNeutral = 'frio' | 'neutro' | 'calido';
export type DesignThemes = 'claro' | 'oscuro' | 'ambos';

/** Radios por forma (tokens radii). */
export const SHAPE_RADII: Record<DesignShape, Record<string, string>> = {
  recto: { sm: '2px', md: '4px', lg: '6px', xl: '8px', full: '999px' },
  suave: { sm: '6px', md: '10px', lg: '14px', xl: '20px', full: '999px' },
  redondeado: { sm: '8px', md: '14px', lg: '22px', xl: '28px', full: '999px' },
};

export interface DesignScreenInput {
  id: string;
  /** Para pantallas propias (no del catálogo). */
  title?: string;
  /** Cómo debe verse o comportarse (se guarda como referencia de texto). */
  notes?: string;
  /** Imágenes de referencia (capturas, mockups). */
  images?: { name: string; base64: string }[];
}

export interface DesignSetupDto {
  /** Nombre visible de la app (marca). */
  name?: string;
  primary: string;
  accent?: string;
  neutral?: DesignNeutral;
  themes?: DesignThemes;
  shape?: DesignShape;
  font?: string;
  headingFont?: string;
  /** Reglas propias de diseño (una por línea). */
  notes?: string;
  logo?: { name: string; base64: string };
  screens?: DesignScreenInput[];
  /** Ejemplos e indicaciones propias para los componentes (botones, campos, tarjetas…). */
  components?: DesignComponentInput[];
}

export interface DesignRefDto {
  path: string;
  folder: string;
  kind: 'image' | 'text' | 'code';
  bytes: number;
}

export interface DesignOverviewDto {
  exists: boolean;
  brand?: { name?: string; logo?: string; font?: string; headingFont?: string; shape?: DesignShape; neutral?: DesignNeutral; themes?: DesignThemes; primary?: string; accent?: string };
  colors: Record<string, string>;
  dark?: Record<string, string>;
  radii: Record<string, string>;
  fonts: Record<string, string>;
  rules: string[];
  screens: { id: string; kind: string; title: string; folder: string; summary?: string; refs: DesignRefDto[] }[];
  components: { kind: string; title: string; folder: string; summary?: string; pattern: boolean; refs: DesignRefDto[] }[];
  shared: DesignRefDto[];
  /** Encargo para que la IA aplique el diseño (tokens, tema y pantallas). */
  applyTask: string;
  /** La web sigue mostrando la página de ejemplo de Angular (ng new): el diseño aún no se construyó. */
  appPlaceholder?: boolean;
}



/**
 * Componentes base con la técnica recomendada por Guardian. Al definir el diseño se
 * crea en cada carpeta «patron-guardian.md» (referencia de texto): así la IA nunca
 * parte de cero y Guardian puede exigir que cada componente cite su referencia.
 * Los ejemplos propios (imágenes, notas) se suman en la misma carpeta.
 */
export const COMPONENT_PATTERNS: readonly {
  kind: string;
  title: string;
  folder: string;
  summary: string;
  keywords: string[];
  detect: string[];
  technique: string[];
  mobile: string;
  desktop: string;
}[] = [
  {
    kind: 'button',
    title: 'Botones',
    folder: 'buttons',
    summary: 'Primario, secundario, de texto y peligro; con carga y deshabilitado.',
    keywords: ['botón', 'boton', 'button', 'cta'],
    detect: ['<button\\b', 'class="[^"]*\\bbtn\\b', '\\.btn\\b\\s*\\{'],
    technique: [
      'Forma píldora (radio var(--radius-full)), alto 48–52px, texto var(--font-sm) o var(--font-base) en peso 700, icono o flecha a la derecha en las acciones de avance.',
      'Primario: fondo var(--color-primary), texto var(--color-primary-contrast) y relieve inferior (sombra sólida de 3–4px con var(--color-primary-strong)); uno solo por vista.',
      'Oscuro (avanzar, «Continuar»): fondo var(--color-text) y texto var(--color-surface). Secundario: fondo var(--color-surface) con borde suave var(--color-border) y sombra var(--color-shadow-soft); con logo/icono para accesos sociales.',
      'De texto: sin fondo, color var(--color-primary) y subrayado al pasar. Peligro: fondo var(--color-danger-soft) y texto var(--color-danger).',
      'Estados: hover (eleva 1px y oscurece), active (baja el relieve y escala 0.98), foco visible (halo 3px var(--color-primary-soft)), deshabilitado (opacidad 0.5) y cargando (spinner y aria-busy).',
      'Transiciones con var(--dur-fast) y var(--ease-standard); sin movimiento con prefers-reduced-motion.',
    ],
    mobile: 'Acción principal a lo ancho y fija abajo; debajo, enlace de texto secundario («¿Ya tienes cuenta? Inicia sesión»).',
    desktop: 'Ancho según el texto; acciones alineadas a la derecha (primaria al final).',
  },
  {
    kind: 'input',
    title: 'Campos de formulario',
    folder: 'inputs',
    summary: 'Texto, selección, fecha, contraseña y áreas de texto con validación.',
    keywords: ['campo', 'input', 'formulario', 'select', 'textarea', 'contraseña'],
    detect: ['<input\\b(?![^>]*type="(checkbox|radio|file|hidden)")', '<select\\b', '<textarea\\b', 'class="[^"]*\\bfield\\b'],
    technique: [
      'Etiqueta visible siempre, flotante dentro del campo (sube y se achica al escribir o enfocar); nunca solo placeholder. Campo relleno: fondo var(--color-surface-alt), sin borde visible en reposo, alto 52–56px y radio var(--radius-md).',
      'Icono opcional a la izquierda y acción a la derecha (mostrar contraseña, limpiar).',
      'Foco: fondo var(--color-surface), borde 2px var(--color-primary) y halo de 4px var(--color-primary-soft) con transición var(--dur-fast); error: borde var(--color-danger), halo var(--color-danger-soft), icono y mensaje debajo con aria-invalid + aria-describedby.',
      'Complementos del mismo estilo: control segmentado en píldora, interruptores, chips seleccionables y selector de fecha en rejilla.',
      'Tipos correctos (email, tel, number con inputmode) y autocomplete; contraseña con mostrar/ocultar.',
    ],
    mobile: 'Un campo por fila; teclado adecuado al tipo; botón principal visible sobre el teclado.',
    desktop: 'Hasta dos columnas en formularios largos; grupos con título.',
  },
  {
    kind: 'card',
    title: 'Tarjetas',
    folder: 'cards',
    summary: 'Contenedor de información con imagen, título, datos y acción.',
    keywords: ['card', 'tarjeta'],
    detect: ['class="[^"]*\\bcard\\b', '\\.card\\b\\s*\\{', '<app-card\\b', "selector:\\s*['\"]app-[a-z-]*card"],
    technique: [
      'Tarjetas con tinte pastel por tipo o estado (var(--color-primary-soft), var(--color-accent-soft), var(--color-success-soft), var(--color-warning-soft), var(--color-info-soft)) o blancas sobre fondo var(--color-surface-alt); radio var(--radius-xl), relleno var(--space-4) a var(--space-6), sin bordes duros.',
      'Orden: icono en una baldosa blanca redonda, título (var(--font-base) 700), chips de estado en píldora blanca, barra de progreso suave, avatares apilados y acción en botón redondo.',
      'Tarjeta destacada (hero): fondo pastel con una ilustración o tarjeta oscura interior (var(--color-text)) para el dato principal.',
      'Interactivas: elevan 2px con sombra var(--color-shadow-soft) al pasar; toda la tarjeta clicable cuando lleva a un detalle, con foco visible.',
    ],
    mobile: 'Una columna a lo ancho; listas largas en tarjetas en lugar de tablas.',
    desktop: 'Rejilla responsive (auto-fill, mínimo 260px).',
  },
  {
    kind: 'header',
    title: 'Cabecera',
    folder: 'headers',
    summary: 'Logo, título de la sección, búsqueda y menú de usuario.',
    keywords: ['header', 'encabezado', 'cabecera', 'barra superior'],
    detect: ['<header\\b', '<app-header\\b', "selector:\\s*['\"]app-[a-z-]*header"],
    technique: [
      'Logo de la marca a la izquierda, título de la sección, acciones a la derecha (búsqueda, notificaciones, usuario).',
      'Alto 56–64px, fondo var(--color-surface), borde inferior var(--color-border).',
      'Respeta safe-area (env(safe-area-inset-top)) en móvil.',
    ],
    mobile: 'Título corto y una o dos acciones; el resto pasa al menú.',
    desktop: 'Navegación lateral o superior según la app; búsqueda visible.',
  },
  {
    kind: 'mobile-nav',
    title: 'Menú inferior (móvil)',
    folder: 'mobile-nav',
    summary: 'Barra inferior con 3 a 5 destinos principales.',
    keywords: ['menú', 'menu', 'navegación inferior', 'tab bar', 'bottom'],
    detect: ['bottom-nav|tab-bar|app-bottom-nav'],
    technique: [
      'Cápsula flotante (no barra pegada al borde): fondo var(--color-text), radio var(--radius-full), separada del borde inferior y con sombra; 3 a 5 destinos como botones redondos.',
      'El activo con fondo var(--color-surface) e icono oscuro; la acción principal (crear) como botón redondo aparte a la derecha.',
      'Áreas táctiles de 44px o más; respeta env(safe-area-inset-bottom) y deja espacio al final del contenido para que no lo tape.',
    ],
    mobile: 'Siempre visible en las pantallas principales.',
    desktop: 'Se reemplaza por navegación lateral o superior.',
  },
  {
    kind: 'table',
    title: 'Tablas y listados',
    folder: 'tables',
    summary: 'Datos tabulares con orden, filtros, paginación y estado vacío.',
    keywords: ['tabla', 'table', 'listado', 'lista'],
    detect: ['<table\\b', 'mat-table|cdk-table'],
    technique: [
      'Cabecera fija, filas de 48px, números alineados a la derecha con tabular-nums, estados con color y texto.',
      'Orden y filtros visibles; paginación por cursor en listados largos; estado vacío con acción.',
    ],
    mobile: 'Cada fila se muestra como tarjeta con los 3–4 datos clave.',
    desktop: 'Tabla completa con acciones por fila al final.',
  },
  {
    kind: 'modal',
    title: 'Diálogos',
    folder: 'modals',
    summary: 'Confirmaciones y formularios cortos sobre la pantalla.',
    keywords: ['modal', 'diálogo', 'dialogo', 'confirmación', 'popup'],
    detect: ['<dialog\\b', 'role="dialog"', 'MatDialog|cdk-dialog'],
    technique: [
      '<dialog> nativo o CDK con foco atrapado, Escape para cerrar y foco de vuelta al origen.',
      'Título, texto breve y acciones (cancelar a la izquierda de la confirmación); acciones destructivas en var(--color-danger).',
    ],
    mobile: 'Hoja inferior a lo ancho.',
    desktop: 'Centrado, ancho máximo 520px.',
  },
  {
    kind: 'alert',
    title: 'Avisos y mensajes',
    folder: 'alerts',
    summary: 'Avisos en línea, toasts y estados de éxito, error o advertencia.',
    keywords: ['aviso', 'alerta', 'toast', 'mensaje', 'notificación'],
    detect: ['role="(alert|status)"', 'class="[^"]*\\b(alert|toast|snackbar)\\b'],
    technique: [
      'Color de fondo suave y texto del tono (success/warning/danger/info con su -soft), icono y mensaje humano con la acción para resolver.',
      'role="alert" para errores, role="status" para confirmaciones; los toasts se cierran solos salvo los errores.',
    ],
    mobile: 'Toast abajo, sobre el menú inferior.',
    desktop: 'Toast arriba a la derecha.',
  },
  {
    kind: 'skeleton',
    title: 'Esqueletos de carga',
    folder: 'skeletons',
    summary: 'Marcadores con la forma del contenido mientras llegan los datos (en lugar de spinners de pantalla completa).',
    keywords: ['skeleton', 'esqueleto', 'carga', 'cargando', 'placeholder', 'loading'],
    detect: ['<app-skeleton\\b', 'class="[^"]*\\bskeleton\\b', "selector:\\s*['\"]app-[a-z-]*skeleton"],
    technique: [
      'Un componente `app-skeleton` reutilizable (variantes: línea de texto, título, avatar, imagen, tarjeta, fila de tabla) que imita la forma y el tamaño del contenido real: sin saltos de diseño al llegar los datos.',
      'Fondo var(--color-surface-alt) (o el neutro más suave de los tokens), radio de los tokens y brillo (shimmer) con var(--dur-slow) y var(--ease-standard); con `prefers-reduced-motion` queda estático.',
      'Cada vista con datos muestra el esqueleto mientras `isLoading()` (httpResource/resource) y luego el contenido, el estado vacío o el error; los bloques `@defer` usan el esqueleto en `@placeholder`/`@loading`.',
      'Accesible: el contenedor lleva `aria-busy="true"` mientras carga y los esqueletos `aria-hidden="true"`; un texto solo para lectores («Cargando…»). Nada de spinners que tapen toda la pantalla.',
    ],
    mobile: 'Tantas tarjetas o filas esqueleto como quepan en la pantalla (3–5).',
    desktop: 'Esqueletos con la misma rejilla que el contenido final (columnas, tabla, paneles).',
  },
];

export interface DesignComponentInput {
  kind: string;
  notes?: string;
  images?: { name: string; base64: string }[];
}

export * from './design-tokens.js';

// ── Skills de desarrollo ────────────────────────────────────────────────
/**
 * Skill: una funcionalidad completa (p. ej. «Cuenta y acceso») dividida en pasos. Cada paso
 * dice exactamente qué endpoints, pantallas, datos, seguridad y pruebas lleva por facción,
 * y qué archivos puede tocar la IA. Guardian lo entrega acotado y lo verifica en el código.
 * Facción '*' = todas las del proyecto; '_' = API común (sin facción, p. ej. webhooks).
 */
export type SkillHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface SkillEndpointDto {
  method: SkillHttpMethod;
  /** Ruta dentro de la facción (sin /api/<facción>), p. ej. cuenta/login o pagos/:id/reembolso. */
  path: string;
  facciones: string[];
  /** publico · sesion (usuario de la facción) · rol (permiso específico). */
  auth: 'publico' | 'sesion' | 'rol';
  summary: string;
}
export interface SkillScreenDto {
  /** Ruta de la web de la facción (p. ej. login, perfil/eliminar). */
  route: string;
  facciones: string[];
  title: string;
  summary: string;
}
export interface SkillStepDto {
  id: string;
  title: string;
  summary: string;
  /** Módulo de dominio (src/modules/<module>/, features/<module>/). */
  module: string;
  facciones: string[];
  endpoints: SkillEndpointDto[];
  screens: SkillScreenDto[];
  /** Tablas que deben existir en el esquema. */
  tables: string[];
  security: string[];
  tests: string[];
  acceptance: string[];
  /** Además puede tocar core/ de la web y common/ de la API (guards, interceptores). */
  shared?: boolean;
  /** Archivos que deben existir (relativos a la API), para pasos sin endpoints. */
  files?: string[];
  dependsOn?: string[];
}
export interface SkillDto {
  id: string;
  title: string;
  summary: string;
  icon: string;
  /** Reglas que aplican a todos los pasos del skill. */
  rules: string[];
  /** Controles de seguridad de Guardian que siempre aplican. */
  controls: string[];
  steps: SkillStepDto[];
}
export interface SkillStepStatusDto {
  id: string;
  title: string;
  summary: string;
  module: string;
  status: 'hecho' | 'en-curso' | 'pendiente';
  facciones: { id: string; done: boolean; missing: string[] }[];
  /** Encargo listo para la IA (acotado a este paso). */
  task: string;
  /** Archivos que la IA puede tocar en este paso. */
  scope: string[];
}
export interface SkillStatusDto {
  id: string;
  title: string;
  summary: string;
  icon: string;
  installed: boolean;
  /** De dónde viene: catálogo de Guardian, creado en este proyecto o de tus skills globales. */
  origin?: 'guardian' | 'proyecto' | 'global';
  /** También está en tus skills globales (para todos tus proyectos). */
  global?: boolean;
  /** Instalado y editado por el equipo (difiere del catálogo). */
  custom?: boolean;
  done: number;
  total: number;
  steps: SkillStepStatusDto[];
}
export interface SkillsOverviewDto {
  facciones: { id: string; title: string; web?: string }[];
  skills: SkillStatusDto[];
}

// ── Agentes por rol ──────────────────────────────────────────────────────
/**
 * Un agente es un perfil de rol (Backend, QA, Seguridad…) encima de los skills: misión, alcance,
 * controles extra y presupuesto. No aprueba, no aplica ni despliega: lo que propone pasa por la
 * misma revisión de Guardian que cualquier otra respuesta de la IA.
 */
export type AgentStageDto = 'definicion' | 'construccion' | 'validacion' | 'escala';
/** propone: entrega cambios (propuestas). revisa: deja hallazgos que se vuelven tareas. informa: solo resúmenes. */
export type AgentModeDto = 'propone' | 'revisa' | 'informa';
export type AgentSideDto = 'web' | 'api' | 'movil' | 'datos' | 'pruebas' | 'infra' | 'diseno' | 'docs';
export type AgentModelDto = 'calidad' | 'equilibrado' | 'ahorro';

/** El perrito de cada agente: distinto al de Guardian y derivado de su rol. */
export interface AgentAvatarDto {
  breed: 'labrador' | 'pastor' | 'beagle' | 'husky' | 'corgi' | 'dalmata' | 'caniche' | 'boxer';
  /** Índice de la paleta de pelaje (0–5). */
  coat: number;
  accessory: 'gafas' | 'casco' | 'lupa' | 'escudo' | 'lapiz' | 'grafica' | 'llave' | 'auriculares' | 'portapapeles' | 'megafono' | 'chip' | 'pincel' | 'ninguno';
}

export interface AgentDto {
  id: string;
  name: string;
  /** Plantilla de rol de la que viene (p. ej. «backend») o «personalizado». */
  role: string;
  mission: string;
  stage: AgentStageDto;
  mode: AgentModeDto;
  sides: AgentSideDto[];
  /** Rutas extra que puede tocar (globs relativos a la raíz). */
  paths: string[];
  /** Skills que puede seguir. */
  skills: string[];
  /** Controles que debe cumplir además de los del proyecto. */
  controls: string[];
  /** Comprobaciones que cierran su trabajo. */
  doneWhen: string[];
  /** Agentes o roles que reciben el trabajo al terminar. */
  handoffTo: string[];
  model?: AgentModelDto;
  /** Tope de gasto diario (USD) de este agente; vacío = el de Ajustes. */
  dailyBudgetUsd?: number;
  /**
   * auto (por defecto): asignado al proyecto, revisa solo cuando cambian sus archivos, avisa en la
   * conversación y deja sus hallazgos como tareas para el rol que propone cambios.
   * manual: solo cuando lo pides.
   */
  autonomy?: 'auto' | 'manual';
  avatar: AgentAvatarDto;
}

/** Qué hace un agente en automático ahora mismo. */
export interface AgentAutoDto {
  enabled: boolean;
  state: 'esperando' | 'revisando' | 'sin-cambios' | 'al-dia' | 'tope' | 'error';
  at?: string;
  nextAt?: string;
  note?: string;
  /** Archivos de su alcance que ya revisó al menos una vez. */
  covered?: number;
}

export interface AgentStatusDto extends AgentDto {
  origin: 'proyecto' | 'global';
  global: boolean;
  /** Asignado a todo el proyecto. */
  assigned: boolean;
  /** Archivos (globs) que puede tocar en este proyecto. */
  scope: string[];
  scopeFiles: number;
  spentTodayUsd: number;
  /** Tope diario que se aplica (el suyo o el de Ajustes). */
  budgetUsd?: number;
  lastReview?: { at: string; findings: number };
  auto?: AgentAutoDto;
  /** Qué tiene entre manos: propuestas esperando, automatizaciones y su conversación aparte. */
  activity?: AgentActivityDto;
}

export interface AgentActivityDto {
  pending: { taskId: string; title: string; createdAt: string }[];
  chains: { id: string; title: string; status: string; done: number; total: number; current?: string }[];
  /** Conversación aparte con este agente (si ya hablaste con él). */
  direct?: string;
  /** Conversación del equipo donde avisa lo que hace. */
  team?: string;
  /** Su última propuesta que decidiste en las últimas horas (para su cara: contento o triste). */
  lastDecision?: { taskId: string; status: 'aplicada' | 'rechazada'; at: string };
}

export interface AgentTemplateDto {
  role: string;
  name: string;
  stage: AgentStageDto;
  mode: AgentModeDto;
  mission: string;
  sides: AgentSideDto[];
  controls: string[];
  doneWhen: string[];
  handoffTo: string[];
  avatar: AgentAvatarDto;
  fit: 'alto' | 'medio' | 'bajo';
  /** Encaja con lo que tiene el proyecto abierto (p. ej. sin lado móvil, Mobile no se recomienda). */
  recommended: boolean;
  /** Ya hay un agente creado con este rol. */
  created: boolean;
}

export interface AgentsOverviewDto {
  agents: AgentStatusDto[];
  templates: AgentTemplateDto[];
  /** Ids de los agentes asignados a todo el proyecto. */
  assigned: string[];
  /** Tope diario por agente de Ajustes → Consumo de IA. */
  defaultDailyBudgetUsd?: number;
}

export interface AgentSuggestionDto {
  /** Agente existente sugerido (vacío si hay que crearlo desde la plantilla). */
  agentId?: string;
  role: string;
  name: string;
  reason: string;
  /** asignado: lo asignaste al proyecto · reglas: archivos y palabras de la tarea · ia: lo eligió la IA. */
  source: 'asignado' | 'reglas' | 'ia';
  confidence: number;
  needsCreate: boolean;
  alternatives: { agentId?: string; role: string; name: string }[];
}

export interface AgentFindingDto {
  file?: string;
  line?: number;
  severity: 'alta' | 'media' | 'baja';
  title: string;
  detail: string;
  /** Encargo listo para crear una tarea con el rol que corresponde. */
  task?: string;
}

export interface AgentReviewDto {
  agentId: string;
  at: string;
  /** Archivos dentro de su alcance. */
  files: number;
  /** Enviados a la IA en esta revisión (cambiaron o son nuevos). */
  reviewed: number;
  /** Reutilizados sin llamar a la IA (sin cambios desde la última revisión). */
  reused: number;
  /** Quedan para la próxima revisión (límite de tamaño por revisión). */
  deferred: number;
  findings: AgentFindingDto[];
  costUsd?: number;
  note?: string;
}

/** Si una tarea ya se hizo y sus archivos no cambiaron, no hace falta volver a llamar a la IA. */
export interface AgentReuseDto {
  reusable: boolean;
  taskId?: string;
  at?: string;
  files?: string[];
  /** El mismo trabajo (o uno que cubre lo mismo, desde otra sección) ya está en marcha o por aprobar. */
  inProgress?: WorkStatusDto;
}
/** Estado del trabajo ya encargado que corresponde a una sugerencia (de cualquier sección). */
export interface IgnoredFindingDto {
  id: string;
  title: string;
  reason?: string;
  at: string;
}
export interface WorkStatusDto {
  state: 'en-curso' | 'por-aprobar' | 'aplicada' | 'ya-cumplida';
  id: string;
  taskId?: string;
  title: string;
  at: string;
  /** Vino de otro encargo (otra sección), no de este mismo texto. */
  related: boolean;
}

// ── Equipo: colaboración entre desarrolladores (cada uno con su Guardian) ──
// El código viaja solo por Git; el relay ordena y reenvía estos eventos firmados.

export type TeamRole = 'owner' | 'member';
export type TeamTaskStatus = 'open' | 'claimed' | 'in_progress' | 'published' | 'in_review' | 'validated' | 'conflicted' | 'rejected' | 'merged';
export type TeamReviewResult = 'validated' | 'improvement' | 'rejected';
export type TeamEventType = 'team.join' | 'task.upsert' | 'task.claim' | 'task.release' | 'task.publish' | 'review.result' | 'task.merge';

export interface TeamMemberDto {
  devId: string;
  name: string;
  /** Clave pública Ed25519 (SPKI, base64). La privada vive en la keychain. */
  publicKey: string;
  role: TeamRole;
  joinedAt: string;
}

export interface TeamDto {
  id: string;
  name: string;
  /** Huella del repo: remoto normalizado + commit raíz. */
  repo: string;
  members: TeamMemberDto[];
  /** Última secuencia del relay aplicada en este Guardian. */
  lastSeq: number;
}

export interface TeamInviteDto {
  code: string;
  teamId: string;
  expiresAt: string;
}

export interface TeamTaskDto {
  id: string;
  title: string;
  detail: string;
  status: TeamTaskStatus;
  createdBy: string;
  assignee: string | null;
  /** Archivos o carpetas que la tarea va a tocar (rutas del repo). */
  scope: string[];
  /** La reserva caduca si nadie la renueva. */
  leaseUntil: string | null;
  updatedAt: string;
  /** Publicación vigente de la tarea, si hay. */
  publication: TeamPublicationDto | null;
  reviews: TeamReviewDto[];
  /** Tarea que ganó la precedencia cuando esta quedó en conflicto. */
  conflictWith: string | null;
  /** Integración en la rama principal (solo tras la validación de otro miembro). */
  merged?: { sha: string; target: string; by: string; at: string } | null;
}

export interface TeamPublicationDto {
  taskId: string;
  devId: string;
  branch: string;
  baseSha: string;
  headSha: string;
  files: string[];
  summary: string;
  /** Commits de otras publicaciones sobre los que se construyó (base incluida). */
  builtOn?: string[];
  /** Secuencia que asignó el relay: decide quién publicó primero. */
  seq: number;
  at: string;
}

export interface TeamReviewDto {
  taskId: string;
  reviewer: string;
  headSha: string;
  result: TeamReviewResult;
  notes: string[];
  /** Ref de Git con el parche propuesto (solo en 'improvement'). */
  patchRef: string | null;
  at: string;
}

/** Sobre firmado que pasa por el relay. `seq` lo pone el relay. */
export interface TeamEventDto {
  id: string;
  type: TeamEventType;
  teamId: string;
  devId: string;
  at: string;
  data: Record<string, unknown>;
  seq?: number;
  /** Firma Ed25519 (base64) del sobre sin `seq` ni `sig`. */
  sig: string;
}

/** Estado del equipo del proyecto abierto, tal como lo ve este Guardian. */
export interface TeamStatusDto {
  /** Identidad de este desarrollador (null hasta que elige su nombre). */
  me: { devId: string; name: string } | null;
  /** Huella del repo del proyecto abierto (null si no tiene remoto de Git). */
  repo: string | null;
  /** Conexión con el relay (la misma del teléfono). */
  connected: boolean;
  team: TeamDto | null;
  tasks: TeamTaskDto[];
  /** Eventos que esperan conexión para enviarse. */
  pending: number;
}

export interface TeamTaskInputDto {
  id?: string;
  title: string;
  detail?: string;
  scope?: string[];
}

/** Borrador de revisión de la IA (segunda capa), antes de que la persona lo confirme. */
export interface TeamAiReviewDto {
  result: TeamReviewResult;
  notes: string[];
  /** Rama con la mejora ya aplicada (guardian-review/<tarea>/<revisor>), si la IA propuso un parche. */
  patchRef: string | null;
  truncated: boolean;
  costUsd?: number;
}

/** Resultado de adaptar una tarea en conflicto sobre la publicación ganadora. */
export interface TeamAdaptDto {
  status: TeamStatusDto;
  /** La rama quedó al día con la ganadora sin conflictos: ya se puede volver a publicar. */
  ready: boolean;
  /** Archivos con conflicto que hay que resolver (la fusión queda en curso en tu proyecto). */
  conflicts: string[];
}
