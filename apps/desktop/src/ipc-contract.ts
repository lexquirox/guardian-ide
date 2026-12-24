/** Métodos de GuardianApi que la UI puede invocar por IPC. Cualquier otro se rechaza. */
export const ALLOWED_METHODS = [
  'listPending',
  'submitTask',
  'taskStart',
  'taskJobs',
  'taskJob',
  'approve',
  'reject',
  'apply',
  'rollback',
  'historyMarkdown',
  'historyReport',
  'historyTimeline',
  'usageReport',
  'usageCsv',
  'costSettings',
  'setCostSettings',
  'pipelineStatus',
  'taskCancel',
  'architecture',
  'architectureAdopt',
  'architectureHardening',
  'designOverview',
  'designSetupGet',
  'designSetup',
  'designReferenceAdd',
  'designReferenceRemove',
  'designReferenceImage',
  'policy',
  'assessProject',
  'guardianVersions',
  'saveGuardianVersion',
  'health',
  'securityOptions',
  'setSecurityOptions',
  'workspaceTree',
  'workspaceRead',
  'workspaceDiagnose',
  'workspaceWrite',
  'workspaceFind',
  'workspaceInspect',
  'workspaceEndpoints',
  'workspaceCreate',
  'workspaceRename',
  'workspaceDuplicate',
  'workspaceTrash',
  'workspaceGuardianFiles',
  'workspaceCreateRule',
  'workspaceCreateControl',
  'apiLinks',
  'readiness',
  'readinessCheck',
  'apiLinkAdd',
  'apiLinkRemove',
  'workspaceKeyLine',
  'workspaceRelations',
  'workStatus',
  'dbFindingIgnore',
  'dbFindingRestore',
  'activity',
  'progress',
  'progressAdd',
  'progressUpdate',
  'automationList',
  'production',
  'benchmark',
  'benchmarkStart',
  'benchmarkCancel',
  'benchmarkInit',
  'benchmarkBaseline',
  'benchmarkProbe',
  'benchmarkAuth',
  'benchmarkUrl',
  'benchmarkImportK6',
  'benchmarkSettings',
  'benchmarkK6Export',
  'benchmarkK6Script',
  'benchmarkK6Clear',
  'benchmarkSweep',
  'benchmarkSweepCancel',
  'benchmarkParams',
  'verifyCompile',
  'setLanguage',
  'teamReview',
  'auditStatus',
  'auditRepair',
  'productionPolicy',
  'setProductionPolicy',
  'workspaceWriteAsset',
  'automationCreate',
  'automationUpdate',
  'automationGet',
  'chatList',
  'chatGet',
  'chatSend',
  'chatTerminalSession',
  'chatTerminalMessage',
  'chatCurrent',
  'chatSetCurrent',
  'chatAddTask',
  'pentestOverview',
  'pentestRun',
  'pentestPlan',
  'pentestStep',
  'pentestHost',
  'chatUpdateTask',
  'chatApplyBlock',
  'chatImage',
  'skillsOverview',
  'dataModel',
  'backendOverview',
  'openApi',
  'skillInstall',
  'skillRemove',
  'skillGet',
  'skillSave',
  'skillStepSave',
  'skillStepRemove',
  'skillStepMove',
  'skillShare',
  'skillExport',
  'skillImport',
  'skillDraft',
  'agentsOverview',
  'agentSave',
  'agentRemove',
  'agentAssign',
  'agentSuggest',
  'agentReview',
  'agentLastReview',
  'agentDraft',
  'agentReuse',
] as const;

/** Editores externos que se pueden abrir desde el explorador. */
export const EXTERNAL_EDITORS = ['vscode', 'webstorm', 'finder'] as const;
export type ExternalEditor = (typeof EXTERNAL_EDITORS)[number];

export function isExternalEditor(v: unknown): v is ExternalEditor {
  return typeof v === 'string' && (EXTERNAL_EDITORS as readonly string[]).includes(v);
}

/** Ruta relativa segura (sin "..", sin absoluta, sin bytes nulos). */
export function isSafeRelPath(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 1000 || v.includes('\0')) return false;
  if (v.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(v)) return false;
  return !v.split(/[\\/]/).includes('..');
}

export type AllowedMethod = (typeof ALLOWED_METHODS)[number];

export const APP_ORIGIN = 'app://guardian';

export function isAllowedMethod(m: unknown): m is AllowedMethod {
  return typeof m === 'string' && (ALLOWED_METHODS as readonly string[]).includes(m);
}

/** Solo datos JSON simples, con un tamaño razonable. */
export function isPlainJson(value: unknown, maxBytes = 2_000_000): boolean {
  try {
    const s = JSON.stringify(value);
    return s !== undefined && s.length <= maxBytes;
  } catch {
    return false;
  }
}

export function safePreviewUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

export type HostRequest =
  | {
      type: 'init';
      projectDir: string;
      dataDir: string;
      /** Proveedor elegido en Ajustes (o el de la config del proyecto si no hay). */
      llm?: { id: string; model?: string; baseUrl?: string };
      /** Solo la clave del proveedor elegido, en memoria. */
      keys: Record<string, string>;
      version: string;
    }
  | { type: 'call'; id: number; method: AllowedMethod; args: unknown[] };

export type HostResponse =
  | { type: 'ready'; ok: true }
  | { type: 'ready'; ok: false; error: string }
  | { type: 'result'; id: number; ok: true; value: unknown }
  | { type: 'result'; id: number; ok: false; error: string };
