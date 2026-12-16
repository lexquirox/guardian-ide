import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { normalizePath } from './paths.js';
import { AuditLog, sha256Of } from './audit.js';
import { auditFile, pendingDir } from './config.js';
import { filterContext, type Redaction, type RemovedFile } from './context-filter.js';
import { buildFeedbackMessage, buildSystemPrompt, buildUserMessage } from './prompt.js';
import { loadProjectTests } from './endpoints.js';
import { referencedFiles } from './workspace.js';
import { checkProposal, projectReader, type ApprovalLevel, type Proposal } from './proposal.js';
import { checkBrokenImports, checkImportTargets } from './import-check.js';
import { checkAppImpact } from './impact.js';
import { checkSkillProposal, resolveSkillStep, skillPromptBlock, stepScope } from './skills.js';
import { agentBudgetBlock, agentPromptBlock, agentScope, checkAgentProposal, parseAgentMarker, resolveAgent } from './agents.js';
import { componentsForTask, designPromptBlock, detectComponents, referencesFor } from './design.js';
import { productionPromptBlock } from './production.js';
import { compilePromptBlock } from './verify.js';
import { languagePromptBlock } from './language.js';
import { architecturePromptBlock, architectureContext, checkArchitecture, checkImplicitArchitecture, implicitArchitecturePromptBlock, readArchitecture } from './architecture.js';
import { applicableControls, mergeControls } from './controls.js';
import { rulesForPaths } from './rules.js';
import { redactSecrets } from './secrets.js';
import { snapshotGuardian } from './versions.js';
import type { GuardianProject, InputFile, Violation } from './types.js';
import { currentLane, noteLane } from './ai-lane.js';
import { chooseModel, mergePartialRetry } from './cost-strategy.js';
import { addToSummary, emptySummary, recordUsage, type LlmCallUsage, type UsageKind, type UsageSummary } from './usage.js';
import { projectDataModel } from './data-model.js';
import { databasePromptBlock } from './db-health.js';

const DB_TASK = /base de datos|\btablas?\b|esquema|migraci[oó]n|[ií]ndices?|schema|drizzle|\bsql\b|vistas?\b|triggers?|\brls\b|postgres|consultas?\b|particion|procedimiento|funci[oó]n de la base/i;
const DB_FILE = /\/(database|drizzle|migrations|db)\/|\.sql$|schema\.ts$/;

/** Estándar de base de datos + hallazgos del esquema actual, si la tarea toca la base. */
export function databaseBlockFor(root: string, task: string, paths: string[]): string | undefined {
  if (!DB_TASK.test(task) && !paths.some((p) => DB_FILE.test(p))) return undefined;
  try {
    const model = projectDataModel(root, readArchitecture(root) ?? undefined);
    if (!model.tables.length && !model.migrations?.length) return undefined;
    return databasePromptBlock(model);
  } catch {
    return undefined; // el análisis nunca frena una tarea
  }
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Imágenes adjuntas a este mensaje (chat). */
  images?: ImageAttachment[];
}

/** Cualquier proveedor de modelos (Claude, OpenAI, local) implementa esto. */
export interface ImageAttachment {
  label: string;
  mediaType: string;
  base64: string;
}

export interface LlmRequest {
  system: string;
  messages: ChatMessage[];
  /** Imágenes de referencia (diseño) que acompañan al primer mensaje. */
  attachments?: ImageAttachment[];
  /** Avance mientras la IA responde (si el proveedor lo informa). */
  onProgress?: (p: { phase: 'esperando' | 'pensando' | 'escribiendo'; chars: number }) => void;
  /** Tokens (y costo, si el proveedor lo da) de esta llamada, cuando el proveedor los informa. */
  onUsage?: (u: LlmCallUsage) => void;
  /** Modelo para esta llamada (estrategia de costo); sin valor, el principal del proveedor. */
  model?: string;
  /** Límite de tokens de razonamiento para esta llamada (si el proveedor lo admite). */
  thinkingTokens?: number;
  /**
   * Reintentos baratos: el proveedor guarda la sesión (onId) y en el siguiente intento la reanuda
   * (resume) enviando solo el último mensaje; lo anterior se lee de la caché en vez de pagarse de nuevo.
   * Los proveedores sin sesión lo ignoran y usan messages completos.
   */
  session?: { resume?: string; onId?: (id: string) => void };
}

export interface LlmProvider {
  /** Qué proveedor y modelo principal es de verdad (en escritorio se elige en Ajustes, no en el YAML). */
  readonly info?: { name: GuardianProject['config']['provider']['name']; model?: string };
  complete(req: LlmRequest): Promise<string>;
  /**
   * Conversación con sesión propia del proveedor (Claude Code: `--resume`).
   * Si no existe, el chat reenvía el historial con complete().
   */
  converse?(req: LlmRequest & { sessionId?: string; sessionDir: string }): Promise<{ text: string; sessionId?: string }>;
}

export type TaskResult =
  | {
      status: 'pending_approval';
      taskId: string;
      proposal: Proposal;
      approvalLevel: ApprovalLevel;
      uncoveredFiles: string[];
      attempts: number;
      removedFiles: RemovedFile[];
      redactions: Redaction[];
    }
  | {
      status: 'rejected_by_guardian';
      taskId: string;
      violations: Violation[];
      attempts: number;
      removedFiles: RemovedFile[];
      redactions: Redaction[];
    };

/** Progreso de una tarea, paso a paso (para mostrarlo mientras la IA trabaja). */
export type TaskProgress =
  | { stage: 'context'; at: string; files: number; autoAttached: string[]; skipped: string[]; removed: number; redactions: number; promptKb: number; ms: number }
  | { stage: 'controls'; at: string; controls: string[]; rules: string[]; production: boolean; designRefs: number }
  | { stage: 'model'; at: string; attempt: number; of: number; model?: string; modelReason?: 'principal' | 'trabajo' | 'escalado'; phase?: 'esperando' | 'pensando' | 'escribiendo'; chars?: number; updatedAt?: string }
  | { stage: 'validated'; at: string; attempt: number; ms: number; responseKb: number; ok: boolean; violations: { code: string; message: string; file?: string }[]; controls: { id: string; status?: string }[] }
  | { stage: 'done'; at: string; status: 'pending_approval' | 'rejected_by_guardian'; taskId: string; ms: number };

/** Límites de contexto: más archivos = respuestas más lentas y más cortes. */
export const CONTEXT_BUDGET = { maxFiles: 8, maxBytes: 160_000, maxDesignImages: 6 };

export interface PendingRecord {
  taskId: string;
  createdAt: string;
  task: string;
  proposal: Proposal;
  approvalLevel: ApprovalLevel;
  uncoveredFiles: string[];
  /** Endpoints de la propuesta y las pruebas que los llaman. */
  endpoints?: { endpoint: string; protected: boolean; tests: string[]; authTested: boolean }[];
  /** Efectos en el resto del app que la tarea pidió (aprobación reforzada). */
  impact?: { code: string; message: string; file?: string; line?: number }[];
  status: 'pending' | 'approved' | 'rejected';
  decidedAt?: string;
  applied?: { at: string; files: string[]; backupDir: string; commit?: string };
  rolledBackAt?: string;
  /** La cancelaste después de aprobarla (sin aplicarla): sale de la lista de pendientes. */
  cancelledAt?: string;
  /**
   * Huella de cada archivo que la propuesta toca, tal como estaba cuando la IA trabajó
   * (null = no existía). Al aplicar, si un archivo ya no coincide, Guardian no lo pisa.
   */
  base?: { file: string; hash: string | null }[];
  /** Calculado al listar (no se guarda): archivos que cambiaron desde que se generó. */
  stale?: string[];
  /** Quién escribió la propuesta si no fue la IA de Guardian (p. ej. «claude-code», «vscode»). */
  source?: string;
  /** Lo que costó generarla: tokens y USD de todos sus intentos (los detalles están en la auditoría). */
  usage?: UsageSummary;
}

/**
 * Flujo completo: contexto → modelo → validación → (reintento) → pendiente de
 * aprobación. Cada paso queda en la auditoría.
 */
export async function runTask(project: GuardianProject, provider: LlmProvider, task: string, files: InputFile[], onProgress?: (e: TaskProgress) => void, images: ImageAttachment[] = []): Promise<TaskResult> {
  const t0 = Date.now();
  const now = () => new Date().toISOString();
  const emit = (e: TaskProgress) => {
    noteLane(e.stage === 'model' ? { stage: e.stage, attempt: e.attempt, of: e.of, phase: e.phase, chars: e.chars } : { stage: e.stage });
    try {
      onProgress?.(e);
    } catch {
      /* el progreso nunca frena la tarea */
    }
  };
  const audit = new AuditLog(auditFile(project.root));
  const taskId = randomUUID();
  // Cada tarea queda ligada a una versión exacta de las reglas: si cambiaron, se guarda una nueva.
  const guardianVersion = snapshotGuardian(project.root, { note: 'Cambios detectados antes de una tarea', bump: 'patch' }).version;

  // Los archivos que la tarea menciona por ruta se adjuntan solos (p. ej. tareas de adecuación).
  // Presupuesto: se adjuntan los primeros archivos hasta el límite; el resto se pide en followUps.
  const referenced = referencedFiles(project, task, files.map((f) => f.path), 40);
  const autoAttached: typeof referenced = [];
  const skipped: string[] = [];
  let bytes = files.reduce((n, f) => n + f.content.length, 0);
  for (const f of referenced) {
    if (autoAttached.length + files.length >= CONTEXT_BUDGET.maxFiles || bytes + f.content.length > CONTEXT_BUDGET.maxBytes) skipped.push(f.path);
    else {
      autoAttached.push(f);
      bytes += f.content.length;
    }
  }
  files = [...files, ...autoAttached];
  if (skipped.length) {
    task = `${task}\n\n## Alcance de esta entrega (Guardian)\nTrabaja SOLO los archivos adjuntos. Estos ${skipped.length} archivo(s) no se adjuntaron para mantener la respuesta rápida y completa; déjalos en followUps (en grupos de hasta ${CONTEXT_BUDGET.maxFiles}):\n${skipped.map((s) => `- ${s}`).join('\n')}`;
  }
  // Cómo estaban en disco los archivos que la IA va a leer: si cambian mientras trabaja, se detecta al aplicar.
  const seen = diskHashes(project.root, files.map((f) => f.path));
  const ctx = filterContext(task, files, project.policy);
  audit.append('task.received', taskId, { task: ctx.task, files: files.map((f) => f.path) });

  const affected = rulesForPaths(project.rules, ctx.files.map((f) => f.path));
  let system = buildSystemPrompt(project.policy, affected, project.rules, ctx.files);
  const production = productionPromptBlock(project.root);
  if (production) system += `\n\n${production}`;
  // Arquitectura del proyecto: la IA la recibe y Guardian rechaza lo que no la respete.
  const architecture = readArchitecture(project.root);
  const archCtx = architecture ? architectureContext(project.root, architecture) : {};
  if (architecture) system += `\n\n${architecturePromptBlock(architecture, archCtx)}`;
  else {
    const implicit = implicitArchitecturePromptBlock(project.root);
    if (implicit) system += `\n\n${implicit}`;
  }
  const compileBlock = compilePromptBlock(project.root);
  if (compileBlock) system += `\n\n${compileBlock}`;
  const dbBlock = databaseBlockFor(project.root, ctx.task, ctx.files.map((f) => f.path));
  if (dbBlock) system += `\n\n${dbBlock}`;
  const langBlock = languagePromptBlock();
  if (langBlock) system += `\n\n${langBlock}`;
  // Paso de un skill: la IA recibe solo su especificación y sus archivos (contexto acotado).
  const skillStep = resolveSkillStep(project.root, task);
  if (skillStep) system += `\n\n${skillPromptBlock(skillStep.skill, skillStep.step, stepScope(skillStep.cfg, skillStep.step))}`;
  // Agente por rol: su misión, su alcance y sus controles extra (Guardian impone el alcance al revisar).
  const agent = resolveAgent(project.root, task);
  if (agent) system += `\n\n${agentPromptBlock(agent, agentScope(project.root, agent))}`;
  // Capturas adjuntas al encargo (un error, una pantalla): la IA las ve junto al texto.
  const shots = images.filter((i) => /^image\/(png|jpeg|gif|webp)$/.test(i.mediaType) && i.base64.length < 7_000_000).slice(0, 6);
  const messages: ChatMessage[] = [{ role: 'user', content: buildUserMessage(ctx.task, ctx.files), ...(shots.length ? { images: shots } : {}) }];

  // Diseño: referencias de los componentes mencionados en la tarea o presentes en el contexto.
  let attachments: ImageAttachment[] = [];
  let designRefsSent: string[] = [];
  const design = project.design;
  if (design) {
    const kinds = [...componentsForTask(ctx.task, design), ...ctx.files.flatMap((f) => detectComponents(f.path, f.content, design))];
    const refs = referencesFor(kinds, design, ctx.task);
    system += `\n\n${designPromptBlock(design, refs)}`;
    attachments = refs
      .filter((r) => r.kind === 'image' && r.base64 && r.mediaType)
      .slice(0, CONTEXT_BUDGET.maxDesignImages)
      .map((r) => ({ label: r.path, mediaType: r.mediaType as string, base64: r.base64 as string }));
    designRefsSent = refs.map((r) => r.path);
  }
  const promptKb = Math.round((system.length + messages[0]!.content.length) / 1024);
  emit({ stage: 'context', at: now(), files: ctx.files.length, autoAttached: autoAttached.map((f) => f.path), skipped, removed: ctx.removedFiles.length, redactions: ctx.redactions.length, promptKb, ms: Date.now() - t0 });
  const ctxControls = mergeControls(ctx.files.flatMap((f) => applicableControls(f.path, f.content, project.policy)));
  emit({
    stage: 'controls',
    at: now(),
    controls: [...new Set([...project.policy.securityControls.filter((c) => c.always).map((c) => c.id), ...ctxControls.map((m) => m.control.id)])],
    rules: affected.map((r) => r.id),
    production: !!production,
    designRefs: attachments.length,
  });
  audit.append('context.filtered', taskId, {
    promptKb,
    skipped,
    autoAttached: autoAttached.map((f) => f.path),
    removedFiles: ctx.removedFiles,
    redactions: ctx.redactions,
    designReferencesSent: designRefsSent,
  });

  const existingTests = project.policy.endpointTesting?.enabled === false ? [] : loadProjectTests(project.root, project.policy.endpointTesting);
  const maxAttempts = project.config.pipeline.maxRetries + 1;
  let lastViolations: Violation[] = [];
  // Consumo: cada intento queda en la auditoría con sus tokens y su costo.
  const lane = currentLane();
  const usageMeta = { kind: (lane?.source ?? 'externa') as UsageKind, title: lane?.title ?? task.split('\n')[0]!.slice(0, 120), ref: lane?.ref, ...(agent ? { agent: agent.id } : {}) };
  const spent: UsageSummary = emptySummary();

  // Estrategia de costo: sesión reanudable para reintentar sin reenviar todo, respuesta anterior
  // para completar reintentos parciales y tope de gasto por tarea.
  let sessionId: string | undefined;
  let previousRaw: string | undefined;
  const taskBudget = project.config.usage?.taskBudgetUsd;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // Tope diario del agente: no se llama a la IA si ya lo alcanzó (ni en el primer intento).
    const agentBlocked = agent ? agentBudgetBlock(project, agent) : undefined;
    if (agentBlocked) {
      lastViolations = [...lastViolations, { code: 'presupuesto-agente', message: agentBlocked }];
      break;
    }
    if (attempt > 1 && taskBudget && spent.costUsd >= taskBudget) {
      lastViolations = [
        ...lastViolations,
        { code: 'presupuesto-tarea', message: `Guardian dejó de reintentar: esta tarea ya costó $${spent.costUsd.toFixed(2)} (tope por tarea $${taskBudget.toFixed(2)} en usage.taskBudgetUsd).` },
      ];
      break;
    }
    const choice = chooseModel(effectiveConfig(project, provider), usageMeta.kind, attempt, maxAttempts);
    const modelEv: Extract<TaskProgress, { stage: 'model' }> = { stage: 'model', at: now(), attempt, of: maxAttempts, model: choice.model, modelReason: choice.reason };
    emit(modelEv);
    const ta = Date.now();
    // El mismo evento se actualiza con el avance (no se acumulan eventos).
    const onModelProgress = (p: { phase: 'esperando' | 'pensando' | 'escribiendo'; chars: number }) => {
      modelEv.phase = p.phase;
      modelEv.chars = p.chars;
      modelEv.updatedAt = now();
      emit(modelEv);
    };
    let used: LlmCallUsage | undefined;
    // Al subir de modelo (escalado) no se reanuda: la sesión es del otro modelo.
    const resume = choice.reason === 'escalado' ? undefined : sessionId;
    const reply = await provider.complete({
      system,
      messages,
      attachments,
      onProgress: onModelProgress,
      onUsage: (u) => (used = u),
      model: choice.model,
      thinkingTokens: project.config.pipeline.thinkingTokens,
      session: { resume, onId: (id) => (sessionId = id) },
    });
    // Reintento parcial: se completa con la respuesta anterior antes de revisar.
    const raw = previousRaw ? mergePartialRetry(previousRaw, reply) : reply;
    previousRaw = raw;
    const ms = Date.now() - ta;
    if (used) addToSummary(spent, recordUsage(project.root, taskId, used, { ...usageMeta, attempt, ms }, project.config.usage));
    const check = validateProposalText(project, raw, task, { existingTests, architecture, archCtx, skillStep: !!skillStep });
    // Respuesta cortada (límite de tokens): pedir menos archivos y el resto en followUps.
    if (check.violations.some((v) => v.code === 'formato-invalido') && /^\s*[{`]/.test(raw) && !/}\s*`*\s*$/.test(raw)) {
      check.violations.push({ code: 'respuesta-cortada', message: 'Tu respuesta se cortó por longitud. Entrega menos archivos en changes (los más importantes) y deja el resto en followUps.' });
    }
    lastViolations = check.violations;
    emit({
      stage: 'validated',
      at: now(),
      attempt,
      ms,
      responseKb: Math.round(raw.length / 1024),
      ok: check.violations.length === 0 && !!check.proposal,
      violations: check.violations.slice(0, 12).map((v) => ({ code: v.code, message: v.message, file: v.file })),
      controls: (check.controls ?? []).map((c) => ({ id: c.id, status: c.status })),
    });

    audit.append('model.attempt', taskId, {
      attempt,
      ms,
      violations: check.violations,
      response: redactSecrets(raw).text,
    });

    if (check.violations.length === 0 && check.proposal) {
      recordPending(project.root, taskId, ctx.task, check, guardianVersion, undefined, seen, spent.calls ? spent : undefined);
      emit({ stage: 'done', at: now(), status: 'pending_approval', taskId, ms: Date.now() - t0 });
      return {
        status: 'pending_approval',
        taskId,
        proposal: check.proposal,
        approvalLevel: check.approvalLevel,
        uncoveredFiles: check.uncoveredFiles,
        attempts: attempt,
        removedFiles: ctx.removedFiles,
        redactions: ctx.redactions,
      };
    }

    messages.push({ role: 'assistant', content: raw }, { role: 'user', content: buildFeedbackMessage(check.violations) });
  }

  audit.append('proposal.rejected_by_guardian', taskId, { violations: lastViolations });
  emit({ stage: 'done', at: now(), status: 'rejected_by_guardian', taskId, ms: Date.now() - t0 });
  return {
    status: 'rejected_by_guardian',
    taskId,
    violations: lastViolations,
    attempts: maxAttempts,
    removedFiles: ctx.removedFiles,
    redactions: ctx.redactions,
  };
}

/** La configuración con el proveedor que de verdad se usa (el de Ajustes tiene prioridad sobre el YAML). */
export function effectiveConfig(project: GuardianProject, provider?: LlmProvider): Pick<GuardianProject['config'], 'provider' | 'pipeline'> {
  const info = provider?.info;
  if (!info) return project.config;
  return { pipeline: project.config.pipeline, provider: { ...project.config.provider, name: info.name, model: info.model ?? '' } };
}

// ── Revisión compartida (la IA de Guardian y los agentes externos usan la misma) ──

export interface ValidateOptions {
  existingTests?: { file: string; content: string }[];
  architecture?: ReturnType<typeof readArchitecture>;
  archCtx?: ReturnType<typeof architectureContext>;
  /** La tarea es un paso de un skill: además se revisa su alcance. */
  skillStep?: boolean;
}

/**
 * Todos los controles que Guardian aplica a una respuesta de la IA, sin llamar a ningún modelo:
 * formato, seguridad, reglas de negocio, diseño, arquitectura, imports y alcance del skill.
 */
export function validateProposalText(project: GuardianProject, raw: string, task: string, opts: ValidateOptions = {}): ReturnType<typeof checkProposal> {
  const existingTests =
    opts.existingTests ?? (project.policy.endpointTesting?.enabled === false ? [] : loadProjectTests(project.root, project.policy.endpointTesting));
  const architecture = opts.architecture === undefined ? readArchitecture(project.root) : opts.architecture;
  const archCtx = opts.archCtx ?? (architecture ? architectureContext(project.root, architecture) : {});
  const check = checkProposal(raw, project.policy, project.rules, project.design, { existingTests, readFile: projectReader(project.root) });
  if (architecture && check.proposal) check.violations.push(...checkArchitecture(check.proposal.changes, architecture, archCtx));
  else if (!architecture && check.proposal) check.violations.push(...checkImplicitArchitecture(project.root, check.proposal.changes));
  // Imports entre archivos: lo que la propuesta deja de exportar y otro archivo sigue usando.
  if (check.proposal) check.violations.push(...checkBrokenImports(project.root, check.proposal.changes), ...checkImportTargets(project.root, check.proposal.changes));
  // Impacto en el resto del app: cliente que llama a la API, CORS, rutas repetidas, permisos,
  // tipos compartidos, implementaciones vacías y paquetes no instalados.
  if (check.proposal) {
    try {
      const impact = checkAppImpact(project.root, check.proposal.changes, { task });
      check.violations.push(...impact.violations);
      if (impact.notes.length) {
        check.impact = impact.notes;
        check.approvalLevel = 'elevated';
      }
    } catch {
      /* un archivo ilegible no impide revisar el resto */
    }
  }
  const skill = opts.skillStep ?? !!resolveSkillStep(project.root, task);
  if (check.proposal && skill) check.violations.push(...checkSkillProposal(project.root, task, check.proposal.changes));
  if (check.proposal && parseAgentMarker(task)) check.violations.push(...checkAgentProposal(project.root, task, check.proposal.changes));
  return check;
}

// ── Huella de los archivos (para no pisar cambios posteriores) ──

export function contentHash(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

/** Huella actual de un archivo del proyecto (null si no existe o la ruta sale del proyecto). */
export function diskHash(root: string, file: string): string | null {
  const base = resolve(root);
  const target = resolve(base, normalizePath(file));
  if (target !== base && !target.startsWith(base + sep)) return null;
  try {
    return existsSync(target) ? contentHash(readFileSync(target)) : null;
  } catch {
    return null;
  }
}

function diskHashes(root: string, files: string[]): Map<string, string | null> {
  return new Map(files.map((f) => [normalizePath(f), diskHash(root, f)]));
}

/**
 * Archivos de la propuesta que cambiaron en disco desde que se generó (los editaste, otra
 * propuesta los modificó o aparecieron/desaparecieron). Propuestas antiguas sin huella: [].
 */
export function staleFiles(root: string, record: Pick<PendingRecord, 'base'>): string[] {
  return (record.base ?? []).filter((b) => diskHash(root, b.file) !== b.hash).map((b) => b.file);
}

function recordPending(root: string, taskId: string, task: string, check: ReturnType<typeof checkProposal>, guardianVersion: string, source?: string, seen?: Map<string, string | null>, usage?: UsageSummary): PendingRecord {
  const proposal = check.proposal as Proposal;
  const base = proposal.changes.map((c) => {
    const file = normalizePath(c.file);
    return { file, hash: seen?.has(file) ? seen.get(file)! : diskHash(root, file) };
  });
  const endpoints = check.endpoints?.map((c) => ({
    endpoint: `${c.endpoint.method} ${c.endpoint.path}`,
    protected: c.endpoint.protected,
    tests: c.testFiles,
    authTested: c.authTested,
  }));
  const record: PendingRecord = {
    taskId,
    createdAt: new Date().toISOString(),
    task,
    proposal,
    approvalLevel: check.approvalLevel,
    uncoveredFiles: check.uncoveredFiles,
    endpoints,
    ...(check.impact?.length ? { impact: check.impact } : {}),
    status: 'pending',
    base,
    ...(source ? { source } : {}),
    ...(usage ? { usage } : {}),
  };
  savePending(root, record);
  new AuditLog(auditFile(root)).append('proposal.pending', taskId, {
    proposal,
    proposalHash: sha256Of(proposal),
    guardianVersion,
    controls: check.controls,
    design: check.design,
    endpoints,
    approvalLevel: check.approvalLevel,
    uncoveredFiles: check.uncoveredFiles,
    baseHash: sha256Of(base),
    ...(source ? { source } : {}),
  });
  return record;
}

/** Resultado de revisar una propuesta escrita por un agente externo (Claude Code, VS Code…). */
export type ExternalResult =
  | { status: 'pending_approval'; taskId: string; approvalLevel: ApprovalLevel; uncoveredFiles: string[]; controls: { id: string; status?: string }[]; files: string[] }
  | { status: 'rejected_by_guardian'; taskId: string; violations: Violation[]; controls: { id: string; status?: string }[] };

/**
 * Entrada de propuestas de otras IA. No hay reintentos aquí: el agente externo recibe las
 * violaciones y corrige él mismo. Si pasa, queda pendiente de TU aprobación (nunca se aplica sola).
 */
export function submitExternalProposal(project: GuardianProject, task: string, raw: string, source: string): ExternalResult {
  const audit = new AuditLog(auditFile(project.root));
  const taskId = randomUUID();
  const guardianVersion = snapshotGuardian(project.root, { note: 'Cambios detectados antes de una tarea', bump: 'patch' }).version;
  const cleanTask = redactSecrets(task).text;
  audit.append('task.received', taskId, { task: cleanTask, files: [], source });
  const check = validateProposalText(project, raw, task);
  audit.append('model.attempt', taskId, { attempt: 1, ms: 0, violations: check.violations, response: redactSecrets(raw).text, source });
  const controls = (check.controls ?? []).map((c) => ({ id: c.id, status: c.status }));
  if (check.violations.length === 0 && check.proposal) {
    recordPending(project.root, taskId, cleanTask, check, guardianVersion, source);
    return { status: 'pending_approval', taskId, approvalLevel: check.approvalLevel, uncoveredFiles: check.uncoveredFiles, controls, files: check.proposal.changes.map((c) => c.file) };
  }
  audit.append('proposal.rejected_by_guardian', taskId, { violations: check.violations, source });
  return { status: 'rejected_by_guardian', taskId, violations: check.violations, controls };
}

/**
 * Las mismas instrucciones que recibe la IA de Guardian para una tarea (política, controles,
 * reglas afectadas, arquitectura, diseño, compilación, producción), para un agente externo.
 */
export function taskBrief(project: GuardianProject, task: string, files: InputFile[] = []): { brief: string; controls: string[]; rules: string[] } {
  const ctx = filterContext(task, files, project.policy);
  const affected = rulesForPaths(project.rules, ctx.files.map((f) => f.path));
  let system = buildSystemPrompt(project.policy, affected, project.rules, ctx.files);
  const production = productionPromptBlock(project.root);
  if (production) system += `\n\n${production}`;
  const architecture = readArchitecture(project.root);
  if (architecture) system += `\n\n${architecturePromptBlock(architecture, architectureContext(project.root, architecture))}`;
  else {
    const implicit = implicitArchitecturePromptBlock(project.root);
    if (implicit) system += `\n\n${implicit}`;
  }
  const compileBlock = compilePromptBlock(project.root);
  if (compileBlock) system += `\n\n${compileBlock}`;
  const dbBlock = databaseBlockFor(project.root, ctx.task, ctx.files.map((f) => f.path));
  if (dbBlock) system += `\n\n${dbBlock}`;
  const langBlock = languagePromptBlock();
  if (langBlock) system += `\n\n${langBlock}`;
  const skillStep = resolveSkillStep(project.root, task);
  if (skillStep) system += `\n\n${skillPromptBlock(skillStep.skill, skillStep.step, stepScope(skillStep.cfg, skillStep.step))}`;
  // Agente por rol: su misión, su alcance y sus controles extra (Guardian impone el alcance al revisar).
  const agent = resolveAgent(project.root, task);
  if (agent) system += `\n\n${agentPromptBlock(agent, agentScope(project.root, agent))}`;
  if (project.design) {
    const design = project.design;
    const kinds = [...componentsForTask(ctx.task, design), ...ctx.files.flatMap((f) => detectComponents(f.path, f.content, design))];
    system += `\n\n${designPromptBlock(design, referencesFor(kinds, design, ctx.task))}`;
  }
  const controls = [
    ...new Set([
      ...project.policy.securityControls.filter((c) => c.always).map((c) => c.id),
      ...mergeControls(ctx.files.flatMap((f) => applicableControls(f.path, f.content, project.policy))).map((m) => m.control.id),
    ]),
  ];
  return { brief: system, controls, rules: affected.map((r) => r.id) };
}

export function pendingPath(root: string, taskId: string): string {
  if (!/^[0-9a-f-]{36}$/.test(taskId)) throw new Error('taskId inválido');
  return join(pendingDir(root), `${taskId}.json`);
}

function savePending(root: string, record: PendingRecord): void {
  mkdirSync(pendingDir(root), { recursive: true });
  writeFileSync(pendingPath(root, record.taskId), JSON.stringify(record, null, 2), { mode: 0o600 });
}

export function listPending(root: string): PendingRecord[] {
  const dir = pendingDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as PendingRecord)
    // Pendientes de decidir y aprobadas que aún no se aplicaron (p. ej. si aplicar falló).
    .filter((r) => r.status === 'pending' || (r.status === 'approved' && (!r.applied || !!r.rolledBackAt)))
    .map((r) => {
      const stale = staleFiles(root, r);
      return stale.length ? { ...r, stale } : r;
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * Estado actual de una propuesta (para no mostrar «lista para decidir» cuando ya se decidió).
 * `undefined` si no existe.
 */
export function proposalState(root: string, taskId: string): 'pending' | 'approved' | 'applied' | 'rejected' | 'rolled-back' | undefined {
  let file: string;
  try {
    file = pendingPath(root, taskId);
  } catch {
    return undefined;
  }
  if (!existsSync(file)) return undefined;
  try {
    const r = JSON.parse(readFileSync(file, 'utf8')) as PendingRecord;
    if (r.rolledBackAt) return 'rolled-back';
    if (r.applied) return 'applied';
    if (r.status === 'approved') return 'approved';
    if (r.status === 'rejected') return 'rejected';
    return 'pending';
  } catch {
    return undefined;
  }
}

/** ¿Se puede cancelar? Pendiente, o aprobada que no llegó a aplicarse (o que se deshizo). */
export function isCancellable(record: PendingRecord): boolean {
  return record.status === 'pending' || (record.status === 'approved' && (!record.applied || !!record.rolledBackAt));
}

/**
 * Punto de control humano: solo tú apruebas o rechazas. Rechazar una propuesta ya aprobada
 * que no se aplicó la CANCELA (p. ej. si aplicar falló y ya no la quieres): sale de la lista.
 */
export function decide(root: string, taskId: string, decision: 'approved' | 'rejected', note?: string): PendingRecord {
  const file = pendingPath(root, taskId);
  if (!existsSync(file)) throw new Error('Propuesta no encontrada');
  const record = JSON.parse(readFileSync(file, 'utf8')) as PendingRecord;
  const cancel = decision === 'rejected' && record.status === 'approved' && isCancellable(record);
  if (record.status !== 'pending' && !cancel) {
    if (record.status !== 'approved') throw new Error('La propuesta ya fue rechazada o cancelada.');
    // Aprobada pero sin aplicar (p. ej. aplicar falló): decir que «ya está aplicada» sería falso.
    throw new Error(
      record.applied && !record.rolledBackAt
        ? 'La propuesta ya fue aprobada y aplicada; para quitarla, deshazla.'
        : 'La propuesta ya fue aprobada y aún no se aplicó: aplícala o cancélala.',
    );
  }
  const now = new Date().toISOString();
  record.status = decision;
  record.decidedAt = now;
  if (cancel) record.cancelledAt = now;
  writeFileSync(file, JSON.stringify(record, null, 2), { mode: 0o600 });
  new AuditLog(auditFile(root)).append(decision === 'approved' ? 'proposal.approved' : 'proposal.rejected_by_human', taskId, {
    note: note ? redactSecrets(note).text : undefined,
    ...(cancel ? { cancelled: true } : {}),
  });
  return record;
}

/** Cancela una propuesta que aún no se aplicó (pendiente o aprobada). */
export function cancelProposal(root: string, taskId: string, note = 'Cancelada por ti.'): PendingRecord {
  return decide(root, taskId, 'rejected', note);
}

/**
 * Propuestas decididas desde `since` (aplicadas o rechazadas), con su encargo: para saber qué
 * agente acaba de recibir un sí o un no. Solo lee los registros; nada de IA.
 */
export function recentDecisions(root: string, since: number): { taskId: string; task: string; status: 'aplicada' | 'rechazada'; at: string }[] {
  const dir = pendingDir(root);
  if (!existsSync(dir)) return [];
  const out: { taskId: string; task: string; status: 'aplicada' | 'rechazada'; at: string }[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const r = JSON.parse(readFileSync(join(dir, f), 'utf8')) as PendingRecord;
      if (r.status === 'pending') continue;
      const ok = r.status === 'approved' && !!r.applied && !r.rolledBackAt;
      const at = (ok ? r.applied?.at : (r.rolledBackAt ?? r.decidedAt)) ?? r.decidedAt;
      if (!at || Date.parse(at) < since) continue;
      if (r.status === 'approved' && !ok && !r.rolledBackAt) continue; // aprobada pero aún sin aplicar
      out.push({ taskId: r.taskId, task: r.task, status: ok ? 'aplicada' : 'rechazada', at });
    } catch {
      /* registro dañado: se ignora */
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Cambios que Guardian aplicó sin commit (p. ej. los pasos de una automatización): para que el
 * panel de Git diga de dónde salió cada archivo y puedas guardarlos juntos con un buen mensaje.
 */
export function uncommittedApplied(root: string): { taskId: string; title: string; at: string; files: string[] }[] {
  const dir = pendingDir(root);
  if (!existsSync(dir)) return [];
  const out: { taskId: string; title: string; at: string; files: string[] }[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const r = JSON.parse(readFileSync(join(dir, f), 'utf8')) as PendingRecord;
      if (r.status !== 'approved' || !r.applied || r.applied.commit || r.rolledBackAt) continue;
      out.push({ taskId: r.taskId, title: (r.proposal.plan.split('\n')[0] ?? '').slice(0, 140), at: r.applied.at, files: r.applied.files });
    } catch {
      /* registro dañado: se ignora */
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
