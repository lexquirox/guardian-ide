export interface GuardianConfig {
  server: { host: string; port: number };
  provider: {
    name: 'anthropic' | 'claude-code' | 'openai' | 'gemini' | 'qwen' | 'ollama' | 'openai-compatible';
    model: string;
    baseUrl?: string;
    maxTokens: number;
    /** Servicio del Keychain donde viven los secretos de Guardian. */
    keychainService: string;
    /** Cuenta del Keychain con la API key del proveedor. */
    keychainAccount: string;
  };
  pipeline: PipelineConfig;
  /** Opcional en tipos para no romper configuraciones creadas a mano; loadProject rellena los valores. */
  automation?: AutomationConfig;
  verify?: { compileOnApply: boolean };
  /** Consumo de la IA: tarifas propias y presupuesto mensual. */
  usage?: UsageConfig;
}

/**
 * Estrategia de costo de la IA.
 * - calidad: siempre el modelo principal.
 * - equilibrado (por defecto): las automatizaciones usan el modelo de trabajo y suben al principal en el último intento.
 * - ahorro: todo usa el modelo de trabajo; el principal solo en el último intento.
 */
export type CostStrategy = 'calidad' | 'equilibrado' | 'ahorro';

export interface PipelineConfig {
  maxRetries: number;
  strategy?: CostStrategy;
  /** Modelo de trabajo (más barato). Vacío: Guardian elige uno según el proveedor (Claude Code → sonnet). */
  workModel?: string;
  /** Límite de tokens de razonamiento por llamada (Claude Code: MAX_THINKING_TOKENS). 0 o vacío: el del proveedor. */
  thinkingTokens?: number;
}

export interface UsageConfig {
  /** Presupuesto mensual en USD (aviso al acercarse; no bloquea). */
  monthlyBudgetUsd?: number;
  /** Tope diario en USD: al alcanzarlo, las automatizaciones se pausan (las tareas que lanzas tú siguen). */
  dailyBudgetUsd?: number;
  /** Tope por tarea en USD: Guardian deja de reintentar cuando una tarea lo alcanza. */
  taskBudgetUsd?: number;
  /** Tope diario en USD por agente (cada agente puede tener uno propio más bajo). */
  agentDailyBudgetUsd?: number;
  /** Tarifas propias por modelo (USD por millón de tokens); tienen prioridad sobre la tabla de Guardian. */
  prices?: Record<string, { input: number; output: number; cacheRead?: number; cacheWrite?: number }>;
}

export interface AutomationConfig {
  enabled: boolean;
  autoCreate: boolean;
  everyMinutes: number;
  maxAiCallsPerHour: number;
  maxSteps: number;
  /** Cuántas cadenas avanzan a la vez con la IA; las demás esperan su turno en la fila. */
  maxActiveChains?: number;
}

export interface BlockedCodePattern {
  id: string;
  pattern: string;
  flags?: string;
  message: string;
}

export interface PatternRule {
  pattern: string;
  flags?: string;
  message: string;
}

/** Control de seguridad del catálogo (XSS, cookies, DDoS, etc.). */
export interface SecurityControl {
  id: string;
  title: string;
  /** Aplica a todo archivo de código. */
  always?: boolean;
  /** Aplica a estas rutas (globs). */
  appliesToPaths?: string[];
  /** Regex: si el contenido coincide, el control aplica ("detectado"). */
  triggers?: string[];
  /** Requisitos que se inyectan al modelo y debe cumplir. */
  requirements: string[];
  /** Patrones prohibidos en cualquier archivo de código. */
  forbid?: PatternRule[];
  /** Patrones obligatorios cuando el control se detecta en el archivo. */
  requireWhenTriggered?: PatternRule[];
}

export interface SecurityPolicy {
  /** Archivos que la IA nunca puede leer ni escribir (globs). */
  forbiddenPaths: string[];
  /** Archivos cuyo cambio exige aprobación reforzada (globs). */
  approvalRequiredPaths: string[];
  /** Patrones de código inseguro que bloquean una propuesta. */
  blockedCodePatterns: BlockedCodePattern[];
  /** Directivas de seguridad inyectadas en cada tarea. */
  directives: string[];
  /** Controles activos (el catálogo menos los apagados). */
  securityControls: SecurityControl[];
  /** Catálogo completo, incluidos los apagados. */
  catalog?: SecurityControl[];
  /** Ids de controles apagados en este proyecto. */
  disabledControls?: string[];
  /** Pruebas de endpoints obligatorias (por defecto activas). */
  endpointTesting?: import('./endpoints.js').EndpointTestingPolicy;
}

export type Criticality = 'low' | 'medium' | 'high' | 'critical';

export interface BusinessRule {
  id: string;
  title: string;
  description: string;
  criticality: Criticality;
  /** Archivos que implementan la regla (globs). */
  paths: string[];
  requirements: string[];
}

export interface InputFile {
  path: string;
  content: string;
}

export interface Violation {
  code: string;
  message: string;
  file?: string;
  line?: number;
}

export interface GuardianProject {
  root: string;
  /** Sistema de diseño (.guardian/design), si existe. */
  design?: import('./design.js').DesignSystem;
  config: GuardianConfig;
  policy: SecurityPolicy;
  rules: BusinessRule[];
}
