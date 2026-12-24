import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  assessProject,
  addProgressItem,
  getTaskJob,
  listTaskJobs,
  startTaskJob,
  cancelTaskJob,
  architectureStatus,
  readArchitecture,
  designOverview,
  installSkill,
  exportSkill,
  getSkill,
  importSkill,
  moveSkillStep,
  parseSkillDraft,
  removeGlobalSkill,
  removeSkillStep,
  saveSkill,
  saveSkillStep,
  shareSkillGlobally,
  skillDraftPrompt,
  removeSkill,
  SkillError,
  skillsOverview,
  projectDataModel,
  databaseHealth,
  backendOverview,
  apiLinksOverview,
  projectReadiness,
  recheckReadiness,
  addApiLink,
  removeApiLink,
  ApiLinkError,
  type NewApiLink,
  buildOpenApi,
  designSetupFrom,
  applyDesignSetup,
  addDesignReference,
  removeDesignReference,
  designReferenceImage,
  DesignSetupError,
  buildProgress,
  compileStatus,
  isVerifying,
  verifyProject,
  setUiLanguage,
  loadProject,
  writeArchitecture,
  hardeningSteps,
  ArchitectureError,
  applyChatBlock,
  ChatApplyError,
  BLUEPRINTS,
  laneStatus,
  runInLane,
  taskTitle,
  type TaskResult,
  checkProduction,
  createRule,
  createSecurityControl,
  type NewSecurityControl,
  guardianConfigFiles,
  yamlKeyLine,
  benchmarkOverview,
  benchmarkReadiness,
  saveBenchmarkSettings,
  exportK6Script,
  importK6Script,
  clearK6Script,
  sweepApi,
  sweepParams,
  lastSweep,
  saveBenchmarkParams,
  benchHeaders,
  readBenchmarkConfig,
  importK6Summary,
  initBenchmark,
  projectSnapshot,
  runBenchmark,
  probeBenchmark,
  lastProbe,
  resolveBenchAuth,
  setBenchAuth,
  setBenchmarkUrl,
  setBaseline,
  type BenchmarkResult,
  PRODUCTION_CHECKS,
  readProductionPolicy,
  updateProductionPolicy,
  writeWorkspaceAsset,
  AutomationError,
  createChain,
  createChainFromProposal,
  getChain,
  listChains,
  isChainBusy,
  chainQueue,
  type Chain,
  aiUsage,
  startAutomation,
  tickChain,
  updateChain,
  readProgress,
  syncProgress,
  updateProgressItem,
  type ProgressStatus,
  chatImage,
  createWorkspaceEntry,
  renameWorkspaceEntry,
  duplicateWorkspaceEntry,
  trashWorkspaceEntry,
  getChat,
  listChats,
  projectActivity,
  sendChat,
  addChatTask,
  allowPentestHost,
  detectApiPrefix,
  latestPentestPlan,
  listPentestReports,
  pentestAllowedHosts,
  pentestPlanPrompt,
  PentestError,
  removePentestHost,
  runPentest,
  runPentestStep,
  savePentestPlan,
  updateChatTask,
  diagnose,
  endpointIndex,
  inspectFile,
  selectionPrompt,
  selectionRelations,
  findFiles,
  listTree,
  LOCKED_CONTROLS,
  readWorkspaceFile,
  securityOptions,
  updateSecurityOptions,
  writeWorkspaceFile,
  snapshotGuardian,
  versionStatus,
  AuditLog,
  applyProposal,
  auditFile,
  buildStrategicReport,
  decide,
  listPending,
  proposalState,
  renderReportMarkdown,
  buildHistoryTimeline,
  rollbackProposal,
  runTask,
  type GuardianProject,
  type InputFile,
  type LlmProvider,
  usageCsv,
  costSettings,
  updateCostSettings,
  type CostSettingsUpdate,
  usageReport,
  AgentError,
  runAgentReview,
  runTeamReview,
  type TeamReviewDraft,
  type TeamReviewInput,
  teamChatId,
  agentActivity,
  startAgentAutopilot,
  addChatAgentNotice,
  addChatTerminalSession, addChatTerminalMessage,
  getCurrentChat,
  setCurrentChat,
  agentDraftPrompt,
  agentSuggestPrompt,
  agentsOverview,
  findReusableTask,
  taskFingerprint,
  workStatus,
  readIgnoredFindings,
  ignoreFinding,
  restoreFinding,
  getAgent,
  lastAgentReview,
  parseAgentDraft,
  parseAgentSuggestion,
  recordUsage,
  removeAgent,
  saveAgent,
  setAssigned,
  setAgentChat,
  suggestAgentByRules,
} from '@guardian/core';
import type { AgentDto, AgentReviewDto, AgentSuggestionDto, SkillDto, SkillStepDto, ChainActionDto, ChatApplyResultDto, PipelineStatusDto, ChatSendDto, GuardianApi, PendingProposalDto, SecurityOptionsDto, SecurityOptionsUpdateDto, OpenApiDto, TaskProgressDto, TaskRequestDto, WorkspaceApi } from '@guardian/contracts';
import type { Database } from '@guardian/db';

export const GUARDIAN_DEPS = Symbol('GUARDIAN_DEPS');

export interface GuardianDeps {
  project: GuardianProject;
  provider: LlmProvider;
  database?: Database;
  version: string;
}

/**
 * Misma lógica para el servidor (HTTP) y el escritorio (IPC, sin red).
 * Implementa el contrato GuardianApi que consume la UI.
 */
/** Fechas YYYY-MM-DD (hora local) → límites ISO del período; `to` incluye todo ese día. */
function usageRange(r: { from?: string; to?: string }): { from?: string; to?: string } {
  const day = (v: string | undefined, end: boolean) => {
    if (!v) return undefined;
    // Una hora exacta (p. ej. «últimas 5 horas», la ventana del límite de Claude Max).
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(v)) {
      const t = new Date(v);
      if (Number.isNaN(t.getTime())) throw new Error('Fecha inválida: usa AAAA-MM-DD.');
      return t.toISOString();
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('Fecha inválida: usa AAAA-MM-DD.');
    const d = new Date(`${v}T${end ? '23:59:59.999' : '00:00:00.000'}`);
    if (Number.isNaN(d.getTime())) throw new Error('Fecha inválida: usa AAAA-MM-DD.');
    return d.toISOString();
  };
  return { from: day(r.from, false), to: day(r.to, true) };
}

@Injectable()
export class GuardianService implements GuardianApi, WorkspaceApi {
  constructor(@Inject(GUARDIAN_DEPS) private readonly deps: GuardianDeps) {}

  private get project(): GuardianProject {
    return this.deps.project;
  }

  async listPending(): Promise<PendingProposalDto[]> {
    return listPending(this.project.root) as PendingProposalDto[];
  }

  async submitTask(req: TaskRequestDto) {
    // También por el carril de la IA: de a una, aunque la pida otra pantalla.
    const result = await runInLane({ title: taskTitle(req.task), source: 'directa' }, () => runTask(this.project, this.deps.provider, req.task, req.files as InputFile[]));
    this.afterTask(result, req.task);
    return result;
  }

  /** Igual que submitTask, pero en segundo plano: devuelve el id al instante. */
  async taskStart(req: TaskRequestDto) {
    return startTaskJob(this.project, this.deps.provider, req.task, req.files as InputFile[], (r) => this.afterTask(r, req.task), { images: (req.images ?? []).map((i) => ({ label: i.name, mediaType: i.mediaType, base64: i.base64 })) });
  }

  async taskCancel(id: string) {
    return cancelTaskJob(this.project.root, id);
  }

  /** Arquitectura del proyecto: plantilla, comprobaciones de la base y plan de creación. */
  async architecture() {
    return { ...architectureStatus(this.project.root), blueprints: BLUEPRINTS };
  }

  async architectureAdopt(input: { blueprint: string; mode: 'nueva' | 'existente'; parts?: { name: string; path: string; kind: string }[]; database?: 'postgres' | 'ninguna'; auth?: 'sesion-cookie' | 'jwt-rotativo' | 'ninguna'; data?: Record<string, unknown> }) {
    try {
      writeArchitecture(this.project.root, { ...input, parts: input.parts as never, data: input.data as never, reason: 'Adoptada desde Guardian' });
    } catch (e) {
      if (e instanceof ArchitectureError) throw new Error(e.message);
      throw e;
    }
    return this.architecture();
  }

  // ── Diseño: marca, colores, forma, tipografía y pantallas ──
  private webPath(): string | undefined {
    return readArchitecture(this.project.root)?.parts.find((p) => p.kind === 'angular')?.path;
  }

  private design<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof DesignSetupError) throw new Error(e.message);
      throw e;
    }
  }

  async skillsOverview() {
    return skillsOverview(this.project.root);
  }

  private dbHealthNow() {
    const model = projectDataModel(this.project.root, readArchitecture(this.project.root));
    const root = this.project.root;
    const health = databaseHealth(model, {
      readFile: (f) => {
        try {
          return readFileSync(join(root, f), 'utf8');
        } catch {
          return undefined;
        }
      },
    });
    return { model, health };
  }

  async dataModel() {
    const { model, health } = this.dbHealthNow();
    // Cada hallazgo con el estado de su encargo: pendiente de aprobar, o aplicado y sigue abierto.
    // Descartados por la persona: no se muestran ni se encargan (se pueden restaurar).
    const ignored = readIgnoredFindings(this.project.root);
    const skip = new Set(ignored.map((x) => x.id));
    const open = health.findings.filter((f) => !skip.has(f.id));
    const st = workStatus(this.project.root, open.map((f) => f.task));
    return { ...model, health: { ...health, findings: open.map((f) => (st[f.task] ? { ...f, status: st[f.task]! } : f)), ignored: ignored.filter((x) => health.findings.some((f) => f.id === x.id)) } };
  }

  async dbFindingIgnore(id: string, title: string, reason?: string) {
    return ignoreFinding(this.project.root, String(id ?? ''), String(title ?? ''), reason ? String(reason) : undefined);
  }

  async dbFindingRestore(id: string) {
    return restoreFinding(this.project.root, String(id ?? ''));
  }

  async backendOverview() {
    return backendOverview(this.project.root, readArchitecture(this.project.root));
  }

  /** En qué va la app y qué le falta (lo mismo que dicen Progreso y Automatización). */
  async readiness() {
    return projectReadiness(this.project);
  }

  /** Re-escanea el código sin IA y responde el estado actualizado. */
  async readinessCheck() {
    return recheckReadiness(this.project);
  }

  /** A dónde llama el app, la API conectada (carpeta o URL) y qué llamadas tienen endpoint. */
  async apiLinks() {
    return apiLinksOverview(this.project.root, readArchitecture(this.project.root));
  }

  async apiLinkAdd(input: NewApiLink) {
    if (!input || (input.kind !== 'folder' && input.kind !== 'url')) throw new Error('Indica una carpeta o una URL.');
    try {
      return addApiLink(this.project.root, { kind: input.kind, path: typeof input.path === 'string' ? input.path : undefined, url: typeof input.url === 'string' ? input.url : undefined, name: typeof input.name === 'string' ? input.name.slice(0, 80) : undefined });
    } catch (e) {
      if (e instanceof ApiLinkError) throw new Error(e.message);
      throw e;
    }
  }

  async apiLinkRemove(id: string) {
    try {
      removeApiLink(this.project.root, String(id));
      return { ok: true as const };
    } catch (e) {
      if (e instanceof ApiLinkError) throw new Error(e.message);
      throw e;
    }
  }

  async openApi() {
    const root = this.project.root;
    let title = 'API';
    let version = '0.1.0';
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: string; version?: string };
      title = `${pkg.name ?? 'API'} · API`;
      version = pkg.version ?? version;
    } catch {
      /* sin package.json */
    }
    return buildOpenApi(root, readArchitecture(root), { title, version }) as unknown as OpenApiDto;
  }

  async skillInstall(id: string) {
    try {
      installSkill(this.project.root, String(id));
    } catch (e) {
      if (e instanceof SkillError) throw new Error(e.message);
      throw e;
    }
    return skillsOverview(this.project.root);
  }

  async skillRemove(id: string) {
    try {
      removeSkill(this.project.root, String(id));
    } catch (e) {
      if (e instanceof SkillError) throw new Error(e.message);
      throw e;
    }
    return skillsOverview(this.project.root);
  }

  private skillOp<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof SkillError) throw new Error(e.message);
      throw e;
    }
  }

  async skillGet(id: string): Promise<SkillDto> {
    return this.skillOp(() => getSkill(this.project.root, String(id)));
  }

  async skillSave(input: { skill: SkillDto; global?: boolean; previousId?: string; isNew?: boolean }) {
    this.skillOp(() => saveSkill(this.project.root, input?.skill, { global: !!input?.global, previousId: input?.previousId, isNew: !!input?.isNew }));
    return skillsOverview(this.project.root);
  }

  async skillStepSave(input: { skillId: string; step: SkillStepDto; previousId?: string }) {
    this.skillOp(() => saveSkillStep(this.project.root, String(input?.skillId), input?.step, { previousId: input?.previousId }));
    return skillsOverview(this.project.root);
  }

  async skillStepRemove(input: { skillId: string; stepId: string }) {
    this.skillOp(() => removeSkillStep(this.project.root, String(input?.skillId), String(input?.stepId)));
    return skillsOverview(this.project.root);
  }

  async skillStepMove(input: { skillId: string; stepId: string; delta: -1 | 1 }) {
    this.skillOp(() => moveSkillStep(this.project.root, String(input?.skillId), String(input?.stepId), input?.delta === -1 ? -1 : 1));
    return skillsOverview(this.project.root);
  }

  async skillShare(input: { id: string; global: boolean }) {
    this.skillOp(() => (input?.global ? shareSkillGlobally(this.project.root, String(input.id)) : removeGlobalSkill(String(input?.id))));
    return skillsOverview(this.project.root);
  }

  async skillExport(id: string) {
    return this.skillOp(() => exportSkill(this.project.root, String(id)));
  }

  async skillImport(input: { yaml: string; global?: boolean }) {
    this.skillOp(() => importSkill(this.project.root, String(input?.yaml ?? ''), { global: !!input?.global }));
    return skillsOverview(this.project.root);
  }

  async skillDraft(description: string): Promise<SkillDto> {
    const text = String(description ?? '').trim();
    if (text.length < 10) throw new Error('Describe la funcionalidad con al menos una frase.');
    const prompt = skillDraftPrompt(text, readArchitecture(this.project.root));
    const reply = await runInLane({ title: `Skill nuevo: ${text.slice(0, 60)}`, source: 'directa' }, () =>
      this.deps.provider.complete({ system: prompt.system, messages: [{ role: 'user', content: prompt.user }] }),
    );
    return this.skillOp(() => parseSkillDraft(reply));
  }

  // ── Agentes por rol ──

  private agentOp<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof AgentError) throw new Error(e.message);
      throw e;
    }
  }

  /** Añade a cada agente lo que tiene entre manos (propuestas, automatizaciones, conversación). */
  private withActivity<T extends { agents: { id: string }[] }>(o: T): T {
    let act: ReturnType<typeof agentActivity> = {};
    try {
      act = agentActivity(this.project);
    } catch {
      /* la actividad es informativa */
    }
    return { ...o, agents: o.agents.map((a) => ({ ...a, activity: act[a.id] ?? { pending: [], chains: [] } })) };
  }

  async agentsOverview() {
    return this.withActivity(agentsOverview(this.project));
  }

  async agentSave(input: { agent: Partial<AgentDto> & { role: string }; global?: boolean; previousId?: string }) {
    this.agentOp(() => saveAgent(this.project.root, input?.agent, { global: !!input?.global, previousId: input?.previousId }));
    return this.withActivity(agentsOverview(this.project));
  }

  async agentRemove(input: { id: string; global?: boolean }) {
    this.agentOp(() => removeAgent(this.project.root, String(input?.id), { global: !!input?.global }));
    return this.withActivity(agentsOverview(this.project));
  }

  /** Asignar un agente a todo el proyecto: queda en .guardian/agents y se anuncia en la conversación. */
  async agentAssign(input: { id: string; assigned: boolean; chatId?: string }) {
    const agent = this.agentOp(() => getAgent(this.project.root, String(input?.id)));
    setAssigned(this.project.root, agent.id, !!input?.assigned);
    const text = input?.assigned
      ? `Me uní a este proyecto como ${agent.name}. ${agent.mission}

Puedo tocar: ${agent.sides.join(', ') || agent.paths.join(', ')}. Todo lo que proponga pasa por la revisión de Guardian y por tu aprobación.`
      : `${agent.name} dejó de estar asignado a este proyecto. Sus propuestas y revisiones anteriores se conservan.`;
    try {
      const session = addChatAgentNotice(this.project, { chatId: input?.chatId ?? teamChatId(this.project), title: 'Equipo del proyecto', agent, text: input?.assigned && agent.autonomy !== 'manual' ? `${text}\n\nTrabajo en automático: reviso cuando cambian mis archivos y te aviso aquí. Empiezo ahora.` : text });
      if (input?.assigned) setAgentChat(this.project.root, agent.id, session.id);
    } catch {
      /* el aviso es informativo: la asignación ya quedó guardada */
    }
    // Asignado en automático: empieza a trabajar ya (sin esperar la siguiente vuelta).
    if (input?.assigned && agent.autonomy !== 'manual') this.agentPilot?.kick([agent.id]);
    return this.withActivity(agentsOverview(this.project));
  }

  /** Sugerencias por tarea ya resueltas por la IA (no se repite la llamada para la misma tarea). */
  private readonly suggestCache = new Map<string, AgentSuggestionDto>();

  /**
   * Quién debería hacer la tarea: un agente asignado o las reglas (sin IA). Solo si las reglas
   * dudan se le pregunta a la IA, con una llamada corta y solo entre agentes y roles que existen.
   */
  async agentSuggest(input: { task: string; files?: string[]; ai?: boolean }): Promise<AgentSuggestionDto> {
    const task = String(input?.task ?? '').trim();
    if (task.length < 5) throw new Error('Describe la tarea para sugerir quién la hace.');
    const files = Array.isArray(input?.files) ? input.files.map(String).slice(0, 40) : [];
    const { ranked: _r, ...rules } = suggestAgentByRules(this.project.root, task, files);
    // ai:false = solo reglas (la vista previa mientras escribes no gasta IA).
    if (rules.source === 'asignado' || rules.confidence >= 0.5 || input?.ai === false) return rules;
    const key = `${this.project.root}\0${task}`;
    const cached = this.suggestCache.get(key);
    if (cached) return cached;
    try {
      const prompt = agentSuggestPrompt(this.project.root, task);
      const reply = await this.deps.provider.complete({
        system: prompt.system,
        messages: [{ role: 'user', content: prompt.user }],
        onUsage: (u) => recordUsage(this.project.root, 'agente-sugerencia', u, { kind: 'directa', title: 'Sugerir agente' }, this.project.config.usage),
      });
      const ai = parseAgentSuggestion(this.project.root, reply);
      if (!ai) return rules;
      const agents = (await this.agentsOverview()).agents;
      const existing = ai.agentId ? agents.find((a) => a.id === ai.agentId) : agents.find((a) => a.role === ai.role);
      const out: AgentSuggestionDto = {
        ...(existing ? { agentId: existing.id } : {}),
        role: ai.role,
        name: existing?.name ?? rules.alternatives.find((x) => x.role === ai.role)?.name ?? ai.role,
        reason: ai.reason,
        source: 'ia',
        confidence: 0.6,
        needsCreate: !existing,
        alternatives: [{ ...(rules.agentId ? { agentId: rules.agentId } : {}), role: rules.role, name: rules.name }, ...rules.alternatives].filter((x) => x.role !== ai.role).slice(0, 3),
      };
      if (this.suggestCache.size > 200) this.suggestCache.clear();
      this.suggestCache.set(key, out);
      return out;
    } catch {
      return rules;
    }
  }

  /**
   * Segunda capa del equipo: la IA de este proyecto revisa el diff que publicó otro miembro.
   * Solo lee el diff (sin secretos); no aplica nada: devuelve una propuesta que la persona confirma.
   */
  async teamReview(input: TeamReviewInput): Promise<TeamReviewDraft> {
    if (!input || typeof input.diff !== 'string' || typeof input.taskId !== 'string') throw new Error('Datos de revisión inválidos.');
    return runTeamReview(this.project, this.deps.provider, {
      taskId: String(input.taskId).slice(0, 80),
      title: String(input.title ?? '').slice(0, 200),
      detail: String(input.detail ?? '').slice(0, 4000),
      summary: String(input.summary ?? '').slice(0, 2000),
      author: String(input.author ?? '').slice(0, 60),
      branch: String(input.branch ?? '').slice(0, 200),
      headSha: String(input.headSha ?? '').slice(0, 64),
      files: Array.isArray(input.files) ? input.files.map(String).slice(0, 500) : [],
      diff: input.diff.slice(0, 2_000_000),
    });
  }

  /**
   * Revisión de solo lectura de un agente: solo los archivos de su alcance que cambiaron desde
   * su última revisión van a la IA; el resto se reutiliza. No pasa por el carril de la IA (no
   * propone cambios), así que puede correr en paralelo con otras revisiones.
   */
  async agentReview(input: { id: string }): Promise<AgentReviewDto> {
    const { fresh: _fresh, ...r } = await this.agentOpAsync(() => runAgentReview(this.project, this.deps.provider, String(input?.id)));
    return r;
  }

  private async agentOpAsync<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AgentError) throw new Error(e.message);
      throw e;
    }
  }

  async agentLastReview(id: string): Promise<AgentReviewDto | null> {
    return lastAgentReview(this.project.root, String(id));
  }

  async agentDraft(description: string): Promise<AgentDto> {
    const text = String(description ?? '').trim();
    if (text.length < 10) throw new Error('Describe el rol del agente con al menos una frase.');
    const prompt = agentDraftPrompt(text);
    const reply = await runInLane({ title: `Agente nuevo: ${text.slice(0, 60)}`, source: 'directa' }, () =>
      this.deps.provider.complete({ system: prompt.system, messages: [{ role: 'user', content: prompt.user }] }),
    );
    return this.agentOp(() => parseAgentDraft(reply));
  }

  async agentReuse(task: string) {
    const text = String(task ?? '');
    // El mismo trabajo (aunque venga de otra sección) ya está en marcha o por aprobar: no se repite.
    const busy = workStatus(this.project.root, [text])[text];
    if (busy && (busy.state === 'en-curso' || busy.state === 'por-aprobar')) return { reusable: false, inProgress: busy };
    // Si es el encargo de un hallazgo de la base que sigue abierto, se vuelve a encargar.
    return findReusableTask(this.project.root, text, {
      stillOpen: (t) => /migraci|tabla|índice|indice|columna|esquema|base de datos|RLS|SQL/i.test(t) && this.dbHealthNow().health.findings.some((f) => taskFingerprint(f.task) === taskFingerprint(t)),
    });
  }

  /** Estado del trabajo ya encargado para cada sugerencia de cualquier sección. */
  async workStatus(tasks: string[]) {
    const list = (Array.isArray(tasks) ? tasks : []).filter((t) => typeof t === 'string' && t.length >= 10).slice(0, 200);
    return workStatus(this.project.root, list);
  }

  async designOverview() {
    return designOverview(this.project.root, this.webPath());
  }

  async designSetupGet() {
    return designSetupFrom(this.project.root) ?? null;
  }

  async designSetup(input: Parameters<typeof applyDesignSetup>[1]) {
    this.design(() => applyDesignSetup(this.project.root, input, { reason: 'Diseño editado desde Guardian' }));
    // La IA y los controles leen el diseño del proyecto cargado: se recarga.
    this.deps.project = loadProject(this.project.root);
    return this.designOverview();
  }

  async designReferenceAdd(input: { folder: string; name: string; base64?: string; text?: string; note?: string }) {
    const r = this.design(() => addDesignReference(this.project.root, input));
    this.deps.project = loadProject(this.project.root);
    return r;
  }

  async designReferenceRemove(path: string) {
    this.design(() => removeDesignReference(this.project.root, path));
    this.deps.project = loadProject(this.project.root);
    return this.designOverview();
  }

  async designReferenceImage(path: string) {
    return this.design(() => designReferenceImage(this.project.root, path));
  }

  /** Lo que falta de la arquitectura, como cadena de automatización (el diseño primero). */
  async architectureHardening() {
    const steps = hardeningSteps(architectureStatus(this.project.root));
    if (!steps.length) throw new Error('La arquitectura ya cumple todas las comprobaciones disponibles.');
    try {
      const chain = createChain(this.project, { title: `Arquitectura: ${steps.length} paso(s)`, steps: steps.slice(0, 20) });
      this.automation?.kick();
      return chain;
    } catch (e) {
      if (e instanceof AutomationError) throw new Error(e.message);
      throw e;
    }
  }

  private productionCache?: { at: number; value: NonNullable<PipelineStatusDto['production']> };
  private buildCache?: { at: number; value: PipelineStatusDto['build'] | undefined };

  /** Lo que pasa ahora mismo: una tarea en la IA, la cola, las automatizaciones y si está lista para producción. */
  async pipelineStatus(): Promise<PipelineStatusDto> {
    const root = this.project.root;
    const lane = laneStatus();
    const jobs = listTaskJobs(root, 15);
    const jobById = new Map(jobs.map((j) => [j.id, j]));

    let current: PipelineStatusDto['current'];
    if (lane.current) {
      const job = jobById.get(lane.current.id);
      const last = job?.events.at(-1);
      const model = [...(job?.events ?? [])].reverse().find((e) => e.stage === 'model');
      current = {
        id: lane.current.id,
        title: lane.current.title,
        source: lane.current.source,
        startedAt: lane.current.startedAt ?? lane.current.enqueuedAt,
        jobId: job?.id,
        // Sin trabajo guardado (adecuaciones, automatizaciones): la etapa que anota el carril.
        stage: last?.stage ?? (lane.current.stage as TaskProgressDto['stage'] | undefined),
        attempt: model && model.stage === 'model' ? model.attempt : lane.current.attempt,
        of: model && model.stage === 'model' ? model.of : lane.current.of,
        phase: lane.current.phase,
        chars: lane.current.chars,
      };
    }

    const recent: PipelineStatusDto['recent'] = [];
    for (const j of jobs) {
      if (j.status !== 'done' && j.status !== 'error') continue;
      recent.push({ title: j.title, source: j.source ?? 'tarea', finishedAt: j.finishedAt ?? j.startedAt, result: j.status === 'error' ? 'error' : (j.result?.status ?? 'ok'), taskId: j.result?.taskId, jobId: j.id });
    }
    for (const r of lane.recent) {
      if (jobById.has(r.id) || !r.finishedAt) continue;
      recent.push({ title: r.title, source: r.source, finishedAt: r.finishedAt, result: r.outcome === 'error' ? 'error' : 'ok' });
    }
    for (const r of recent) {
      if (r.result !== 'pending_approval' || !r.taskId) continue;
      const state = proposalState(root, r.taskId);
      if (state && state !== 'pending') r.decided = state;
    }
    recent.sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));

    const automations = listChains(root)
      .filter((c) => c.status === 'active' || c.status === 'paused')
      .map((c) => {
        const open = c.steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
        return {
          id: c.id,
          title: c.title,
          status: c.status,
          done: c.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length,
          total: c.steps.length,
          step: open ? { title: open.title, status: open.status, note: open.note } : undefined,
          nextCheckAt: c.nextCheckAt,
          reason: c.reason,
        };
      });

    const pending = listPending(root);

    // App nueva en construcción: se muestra su avance por fases en lugar de producción.
    // Verificación real en segundo plano: si el código cambió desde la última compilación.
    this.maybeVerify(root);
    let build = this.buildCache && Date.now() - this.buildCache.at < 15_000 ? this.buildCache.value : undefined;
    if (!build) {
      try {
        build = buildProgress(root);
      } catch {
        build = undefined;
      }
      this.buildCache = { at: Date.now(), value: build };
    }

    let production = this.productionCache && Date.now() - this.productionCache.at < 60_000 ? this.productionCache.value : undefined;
    if (!production && !build?.active) {
      try {
        const r = checkProduction(this.project);
        const active = r.checks.filter((c) => c.status !== 'na');
        production = {
          ready: r.ready,
          score: r.score,
          passed: active.filter((c) => c.status === 'pass').length,
          total: active.length,
          failing: active.filter((c) => c.status === 'fail').slice(0, 6).map((c) => ({ id: c.id, title: c.title, fix: c.fix })),
          checkedAt: r.generatedAt,
        };
        this.productionCache = { at: Date.now(), value: production };
      } catch {
        production = undefined;
      }
    }

    return {
      at: new Date().toISOString(),
      current,
      queue: lane.waiting.map((w) => ({ id: w.id, title: w.title, source: w.source, enqueuedAt: w.enqueuedAt, jobId: jobById.has(w.id) ? w.id : undefined })),
      recent: recent.slice(0, 6),
      automations,
      proposals: { pending: pending.filter((p) => p.status === 'pending').length, approvedNotApplied: pending.filter((p) => p.status === 'approved').length },
      production: build?.active ? undefined : production,
      build: build?.active ? build : undefined,
    };
  }

  async taskJobs() {
    return listTaskJobs(this.project.root);
  }

  async taskJob(id: string) {
    const job = getTaskJob(this.project.root, id);
    if (!job) throw new Error('Esa tarea no existe.');
    return job;
  }

  /** Si la IA dejó solicitudes siguientes, Guardian crea la cadena (no en tareas que ya vienen de una). */
  private afterTask(result: TaskResult, task: string): void {
    const auto = this.project.config.automation;
    if (result.status === 'pending_approval' && result.proposal.followUps?.length && auto?.autoCreate !== false && !/\[cadena:/.test(task)) {
      try {
        createChainFromProposal(this.project, result.taskId);
      } catch {
        /* la tarea sigue su curso aunque no se cree la cadena */
      }
    }
  }

  async approve(taskId: string, note?: string) {
    const r = decide(this.project.root, taskId, 'approved', note);
    this.automation?.kick();
    return r;
  }

  async reject(taskId: string, note?: string) {
    const r = decide(this.project.root, taskId, 'rejected', note);
    this.automation?.kick();
    return r;
  }

  async apply(taskId: string, commit: boolean) {
    const r = await applyProposal(this.project, taskId, { commit });
    this.syncQuietly();
    // Al completar un paso se revisan las cadenas en el acto (sin esperar al intervalo).
    this.automation?.kick();
    return r;
  }

  /** Repara enlaces de la auditoría rotos por escrituras concurrentes (nunca contenido alterado). */
  async auditRepair() {
    const r = new AuditLog(auditFile(this.project.root)).repair();
    return { repaired: r.repaired, relinked: r.relinked, backup: r.backup?.split(/[\\/]/).pop() };
  }

  async auditStatus() {
    const v = new AuditLog(auditFile(this.project.root)).verify();
    return { ok: v.ok, entries: v.entries, brokenAt: v.brokenAt, reason: v.reason };
  }

  async rollback(taskId: string, force: boolean) {
    const r = rollbackProposal(this.project, taskId, { force });
    this.automation?.kick();
    return r;
  }

  // ── Automatización: cadenas de solicitudes ───────────────────────────────
  private automation?: { kick: () => void; stop: () => void };

  /** Arranca el programador (escritorio y servidor). Revisa sin IA; la IA solo al completarse un paso. */
  startAutomation(tickMs?: number): void {
    // Agentes asignados en automático: miran sin IA si cambió el código y solo entonces revisan.
    if (!this.agentPilot) this.agentPilot = startAgentAutopilot(() => this.project, () => this.deps.provider);
    if (this.automation || this.project.config.automation?.enabled === false) return;
    this.automation = startAutomation(() => this.project, () => this.deps.provider, tickMs);
  }

  stopAutomation(): void {
    this.automation?.stop();
    this.automation = undefined;
    this.agentPilot?.stop();
    this.agentPilot = undefined;
  }

  private agentPilot?: { kick: (ids?: string[]) => void; stop: () => void };

  async automationList() {
    return {
      config: this.project.config.automation,
      chains: this.withQueue(listChains(this.project.root)),
      ai: aiUsage(this.project),
    };
  }

  async automationCreate(input: { fromTaskId?: string; fromProgress?: string[]; fromSkill?: string; title?: string; everyMinutes?: number }) {
    try {
      if (input.fromTaskId) return createChainFromProposal(this.project, input.fromTaskId, { everyMinutes: input.everyMinutes });
      if (input.fromSkill) {
        // Un paso por entrega, en orden; cada uno se da por hecho cuando Guardian lo encuentra en el código.
        const sk = skillsOverview(this.project.root).skills.find((x) => x.id === input.fromSkill && x.installed);
        if (!sk) throw new Error('Ese skill no está instalado en el proyecto.');
        const pending = sk.steps.filter((st) => st.status !== 'hecho');
        if (!pending.length) throw new Error(`«${sk.title}» ya está completo.`);
        const chain = createChain(this.project, {
          title: input.title ?? `Skill: ${sk.title}`,
          everyMinutes: input.everyMinutes,
          steps: pending.map((st) => ({ title: `${sk.title}: ${st.title}`, task: st.task, checks: [{ kind: 'skill-step' as const, skill: sk.id, step: st.id }] })),
        });
        this.automation?.kick();
        return chain;
      }
      const ids = input.fromProgress ?? [];
      const items = readProgress(this.project.root).items.filter((i) => ids.includes(i.id) && i.task && ['pending', 'in-progress', 'blocked'].includes(i.status));
      items.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
      const chain = createChain(this.project, {
        title: input.title ?? `Siguientes pasos (${items.length})`,
        everyMinutes: input.everyMinutes,
        steps: items.map((i) => ({ title: i.title, task: i.task!, progressId: i.id })),
      });
      this.automation?.kick();
      return chain;
    } catch (e) {
      if (e instanceof AutomationError) throw new Error(e.message);
      throw e;
    }
  }

  /** Cadenas con su turno en la fila (en curso / en fila / …) y si Guardian las está revisando. */
  private withQueue<T extends Chain>(chains: T[]) {
    const queue = chainQueue(this.project, chains);
    return chains.map((c) => ({ ...c, checking: isChainBusy(c.id), queue: queue.get(c.id) }));
  }

  private chainView(chain: Chain) {
    return this.withQueue(listChains(this.project.root)).find((c) => c.id === chain.id) ?? chain;
  }

  async automationUpdate(input: { id: string; action: ChainActionDto; everyMinutes?: number }) {
    try {
      if (input.action === 'check-now') {
        // La revisión sin IA tarda milisegundos; si además la IA prepara el paso (minutos), se
        // responde enseguida con la cadena «revisando» y la pantalla sigue el avance.
        const tick = tickChain(this.project, this.deps.provider, input.id, { force: false });
        const quick = await Promise.race([tick.then((r) => r.chain), new Promise<undefined>((r) => setTimeout(() => r(undefined), 1500))]);
        if (quick) return quick;
        tick.catch((e) => console.error('[automatización]', e instanceof Error ? e.message : e));
        return { ...getChain(this.project.root, input.id), checking: true };
      }
      const chain = updateChain(this.project, input.id, { action: input.action, everyMinutes: input.everyMinutes });
      // Reanudar, saltar, cancelar o reordenar puede darle el turno a otra cadena: se revisa ya.
      if (['resume', 'skip-step', 'auto-on', 'cancel', 'pause', 'priority-up', 'priority-down', 'priority-first'].includes(input.action)) this.automation?.kick();
      return this.chainView(chain);
    } catch (e) {
      if (e instanceof AutomationError) throw new Error(e.message);
      throw e;
    }
  }

  async automationGet(id: string) {
    return this.chainView(getChain(this.project.root, id));
  }

  report() {
    return buildStrategicReport(new AuditLog(auditFile(this.project.root)).readAll(), this.project.rules, this.project.policy.securityControls);
  }

  async assessProject() {
    const assessment = assessProject(this.project);
    this.syncQuietly(assessment);
    return assessment;
  }

  /** Progreso del proyecto: hecho / falta (lo mantiene Guardian). */
  async progress() {
    return syncProgress(this.project);
  }

  async progressAdd(input: { title: string; detail?: string }) {
    return addProgressItem(this.project, input);
  }

  async progressUpdate(input: { id: string; status?: string; note?: string }) {
    return updateProgressItem(this.project, { id: input.id, status: input.status as ProgressStatus | undefined, note: input.note });
  }

  private syncQuietly(assessment?: ReturnType<typeof assessProject>): void {
    try {
      syncProgress(this.project, { assessment });
    } catch {
      /* el progreso no debe impedir aplicar ni diagnosticar */
    }
  }

  async guardianVersions() {
    const s = versionStatus(this.project.root);
    return { ...s, versions: s.versions.map(({ version, createdAt, note, files }) => ({ version, createdAt, note, files })) };
  }

  async saveGuardianVersion(note?: string) {
    const r = snapshotGuardian(this.project.root, { note });
    return { version: r.version, changed: r.changed };
  }

  async historyReport() {
    return this.report();
  }

  async historyTimeline() {
    return buildHistoryTimeline(new AuditLog(auditFile(this.project.root)).readAll(), this.project.rules, this.project.policy.securityControls);
  }

  /** Consumo de la IA: tokens y costo por día, tipo, modelo y tarea (fechas YYYY-MM-DD, incluidas). */
  async usageReport(range: { from?: string; to?: string } = {}) {
    return usageReport(this.project.root, {
      ...usageRange(range),
      budget: this.project.config.usage?.monthlyBudgetUsd,
      settings: costSettings(this.project, this.deps.provider),
      prices: this.project.config.usage?.prices,
    });
  }

  /** Estrategia de costo: modelo de trabajo, razonamiento, reintentos y topes. */
  async costSettings() {
    return costSettings(this.project, this.deps.provider);
  }

  async setCostSettings(update: CostSettingsUpdate) {
    const r = updateCostSettings(this.project, update, this.deps.provider);
    this.deps.project = r.project;
    return r.settings;
  }

  async usageCsv(range: { from?: string; to?: string } = {}): Promise<string> {
    return usageCsv(this.project.root, usageRange(range));
  }

  async historyMarkdown(): Promise<string> {
    return renderReportMarkdown(this.report());
  }

  async policy() {
    const p = this.project.policy;
    const d = this.project.design;
    return {
      design: d ? { components: d.components.length, references: d.references.length } : undefined,
      forbiddenPaths: p.forbiddenPaths,
      approvalRequiredPaths: p.approvalRequiredPaths,
      directives: p.directives,
      securityControls: p.securityControls,
      rules: this.project.rules,
    };
  }

  async activity() {
    return projectActivity(this.project);
  }

  async chatList() {
    return listChats(this.project);
  }

  async chatGet(id: string) {
    return getChat(this.project, id);
  }

  /** Conversación activa compartida entre la computadora y el teléfono. */
  async chatCurrent() {
    return getCurrentChat(this.project);
  }

  async chatSetCurrent(id: string | null) {
    if (id !== null && typeof id !== 'string') throw new Error('Conversación inválida.');
    setCurrentChat(this.project, id);
  }

  /** Una sesión de IA de la terminal entra en la conversación (se lee de la auditoría). */
  async chatTerminalSession(input: { chatId?: string; sessionId: string }) {
    if (!input || typeof input.sessionId !== 'string' || !/^terminal-[a-z]+-[0-9a-f]{6,32}$/.test(input.sessionId)) throw new Error('Sesión inválida.');
    return addChatTerminalSession(this.project, { chatId: typeof input.chatId === 'string' ? input.chatId : undefined, sessionId: input.sessionId });
  }

  /** Mensaje para la IA de la terminal, guardado en la conversación (el envío a la terminal lo hace el escritorio). */
  async chatTerminalMessage(input: { chatId?: string; sessionId: string; tool: string; text: string; from?: string }) {
    if (!input || typeof input.sessionId !== 'string' || !/^terminal-[a-z]+-[0-9a-f]{6,32}$/.test(input.sessionId)) throw new Error('Sesión inválida.');
    return addChatTerminalMessage(this.project, {
      chatId: typeof input.chatId === 'string' ? input.chatId : undefined,
      sessionId: input.sessionId,
      tool: typeof input.tool === 'string' ? input.tool : 'IA',
      text: typeof input.text === 'string' ? input.text : '',
      from: typeof input.from === 'string' ? input.from : undefined,
    });
  }

  /** Chat con la IA del proyecto: mismas reglas, sin escribir archivos. */
  async chatSend(input: ChatSendDto) {
    return sendChat(this.project, this.deps.provider, input);
  }

  private async pentestOp<T>(fn: () => Promise<T> | T): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof PentestError) throw new Error(e.message);
      throw e;
    }
  }

  async pentestOverview() {
    const root = this.project.root;
    return { reports: listPentestReports(root, 10), plan: latestPentestPlan(root), hosts: pentestAllowedHosts(root), apiPrefix: detectApiPrefix(root) };
  }

  async pentestRun(input: { baseUrl: string; apiPrefix?: string }) {
    return this.pentestOp(() => runPentest(this.project, { baseUrl: String(input?.baseUrl ?? ''), apiPrefix: input?.apiPrefix }));
  }

  async pentestPlan(input: { baseUrl: string }) {
    const root = this.project.root;
    const baseUrl = String(input?.baseUrl ?? '');
    return this.pentestOp(async () => {
      const prompt = pentestPlanPrompt(this.project, baseUrl, listPentestReports(root, 1)[0]);
      const reply = await runInLane({ title: 'Plan de pen testing', source: 'directa' }, () =>
        this.deps.provider.complete({ system: prompt.system, messages: [{ role: 'user', content: prompt.user }] }),
      );
      return savePentestPlan(root, baseUrl, reply);
    });
  }

  async pentestStep(input: { planId: string; index: number }) {
    return this.pentestOp(() => runPentestStep(this.project.root, String(input?.planId), Number(input?.index)));
  }

  async pentestHost(input: { host: string; allow: boolean }) {
    return this.pentestOp(() => (input?.allow ? allowPentestHost(this.project.root, String(input.host)) : removePentestHost(this.project.root, String(input?.host))));
  }

  async chatAddTask(input: { chatId?: string; task: string; title?: string; jobId?: string }) {
    return addChatTask(this.project, input);
  }

  async chatUpdateTask(input: { chatId: string; jobId: string; status: 'enviada' | 'propuesta' | 'rechazada' | 'error' | 'aplicada'; taskId?: string; detail?: string }) {
    return updateChatTask(this.project, input);
  }

  /** Aplica TAL CUAL un bloque del chat: lo convierte en propuesta sin IA y espera tu aprobación. */
  async chatApplyBlock(input: { chatId: string; at: string; block: number }): Promise<ChatApplyResultDto> {
    try {
      return applyChatBlock(this.project, input) as ChatApplyResultDto;
    } catch (e) {
      if (e instanceof ChatApplyError) return { status: 'not_applicable', reason: e.reason, message: e.message };
      throw e;
    }
  }

  async chatImage(id: string, file: string) {
    return chatImage(this.project, id, file);
  }

  async securityOptions(): Promise<SecurityOptionsDto> {
    const o = securityOptions(this.project);
    return { ...o, controls: o.controls.map((c) => ({ ...c, locked: LOCKED_CONTROLS.has(c.id) })) };
  }

  /** Cambia la política del proyecto, la recarga y crea una versión de Guardian. */
  async setSecurityOptions(update: SecurityOptionsUpdateDto) {
    const r = updateSecurityOptions(this.project, update);
    this.deps.project = r.project;
    return { ...(await this.securityOptions()), version: r.version };
  }

  // ── Archivos del proyecto (el escritorio los expone por IPC; no hay rutas HTTP) ──
  async workspaceTree(dir = '') {
    return listTree(this.project, dir);
  }

  async workspaceRead(path: string, offset?: number) {
    return readWorkspaceFile(this.project, path, typeof offset === 'number' ? { offset } : {});
  }

  async workspaceDiagnose(path: string, content: string) {
    return diagnose(this.project, path, content);
  }

  async workspaceWrite(path: string, content: string, expectedHash?: string) {
    const r = writeWorkspaceFile(this.project, path, content, { expectedHash });
    // Reglas, política o configuración editadas a mano: se recargan para que apliquen ya.
    if (r.saved && path.startsWith('.guardian/')) {
      this.deps.project = loadProject(this.project.root);
      this.productionCache = undefined;
    }
    return r;
  }

  /** Sección «Guardian» del explorador: reglas, políticas, configuración y skills. */
  async workspaceGuardianFiles() {
    return guardianConfigFiles(this.project.root);
  }

  /** Nueva regla de negocio desde plantilla; devuelve la ruta para abrirla en el editor. */
  async workspaceCreateRule(input: { title: string; id?: string; criticality?: 'low' | 'medium' | 'high' | 'critical'; paths?: string[] }) {
    const r = createRule(this.project, input);
    this.deps.project = loadProject(this.project.root);
    return r;
  }

  /** Nuevo control de seguridad propio (mismo formato que los del catálogo) en la política. */
  async workspaceCreateControl(input: NewSecurityControl) {
    const r = createSecurityControl(this.project, input);
    this.deps.project = loadProject(this.project.root);
    return r;
  }

  /** Línea de una clave (resources.pid) en un archivo de configuración, para abrirlo ahí. */
  async workspaceKeyLine(path: string, key: string) {
    const f = readWorkspaceFile(this.project, path);
    return yamlKeyLine(f.content, key) ?? null;
  }

  /** Relaciones del fragmento seleccionado (sin IA) y el pedido para el chat. */
  async workspaceRelations(path: string, text: string, startLine: number) {
    const f = readWorkspaceFile(this.project, path, { offset: 0 }); // valida ruta y bloqueos
    const fragment = String(text ?? '').slice(0, 20_000);
    if (!fragment.trim()) throw new Error('Selecciona el código que quieres analizar.');
    const r = selectionRelations(this.project, path, fragment, Math.max(1, Math.floor(Number(startLine) || 1)), f.content);
    return { ...r, prompt: selectionPrompt(r) };
  }

  async workspaceFind(query: string) {
    return findFiles(this.project, query);
  }

  async workspaceInspect(path: string, content: string) {
    readWorkspaceFile(this.project, path, { offset: 0 }); // valida ruta y bloqueos sin cargar archivos grandes
    return inspectFile(this.project, path, content);
  }

  async workspaceWriteAsset(path: string, base64: string) {
    return writeWorkspaceAsset(this.project, path, base64);
  }

  /** Idioma de la persona: la IA responde en ese idioma. */
  async setLanguage(lang: string) {
    return { lang: setUiLanguage(lang) };
  }

  // ── Verificación real (compilación) ────────────────────────────────────
  private lastVerifyKick = 0;
  private maybeVerify(root: string): void {
    if (Date.now() - this.lastVerifyKick < 20_000 || isVerifying(root)) return;
    let stale = false;
    try {
      stale = compileStatus(root).some((c) => c.stale);
    } catch {
      return;
    }
    if (!stale) return;
    this.lastVerifyKick = Date.now();
    void verifyProject(root, { onlyStale: true })
      .then(() => {
        this.buildCache = undefined;
        this.productionCache = undefined;
      })
      .catch(() => undefined);
  }

  /** «Verificar ahora»: compila todas las partes (sin generar archivos) y devuelve el estado. */
  async verifyCompile() {
    const root = this.project.root;
    await verifyProject(root);
    this.buildCache = undefined;
    this.productionCache = undefined;
    return buildProgress(root).compile ?? { running: false, parts: [] };
  }

  // ── Rendimiento (benchmark confiable) ───────────────────────────────────
  private bench?: { startedAt: string; progress?: { run: number; of: number; phase: string; elapsedS: number }; controller: AbortController };
  private benchError?: string;

  async benchmark() {
    const o = benchmarkOverview(this.project.root);
    const env = o.config?.target.authEnv;
    let auth: { env?: string; ready: boolean; source?: 'entorno' | 'llavero'; error?: string } | undefined;
    if (env) {
      const a = await resolveBenchAuth(this.project, env).catch((e: Error) => ({ error: e.message }) as { value?: string; source?: 'entorno' | 'llavero'; error?: string });
      auth = { env, ready: !!a.value, source: a.source, error: a.error };
    }
    let endpoints: { method: string; path: string; protected?: boolean }[] = [];
    try {
      endpoints = projectSnapshot(this.project).endpoints.map((e: { method: string; path: string; protected?: boolean }) => ({ method: e.method, path: e.path, protected: e.protected })).slice(0, 400);
    } catch {
      /* sin análisis */
    }
    const probe = lastProbe(this.project.root);
    return {
      ...o,
      endpoints,
      sweep: { running: this.sweep ? { done: this.sweep.done, total: this.sweep.total } : undefined, last: lastSweep(this.project.root), params: sweepParams(endpoints), values: o.config?.params ?? {}, error: this.sweepError },
      readiness: benchmarkReadiness(this.project.root, o.config, { authReady: auth?.ready, probe, engine: o.engine }),
      running: this.bench ? { startedAt: this.bench.startedAt, progress: this.bench.progress } : undefined,
      lastError: this.benchError,
      probe,
      auth,
      probing: this.probing,
    };
  }

  private probing = false;

  /** Una petición por escenario, sin carga: ¿responde lo esperado? (rápido, antes de medir). */
  async benchmarkProbe() {
    if (this.probing) return this.benchmark();
    this.probing = true;
    try {
      await probeBenchmark(this.project);
      this.benchError = undefined;
    } catch (e) {
      this.benchError = (e as Error).message;
    } finally {
      this.probing = false;
    }
    return this.benchmark();
  }

  /** Sesión de prueba (token, cookie o cabecera) al llavero; benchmark.yaml solo guarda el nombre. */
  async benchmarkAuth(input: { value: string }) {
    await setBenchAuth(this.project, String(input?.value ?? ''));
    return this.benchmark();
  }

  async benchmarkSettings(input: Parameters<typeof saveBenchmarkSettings>[1]) {
    saveBenchmarkSettings(this.project.root, input ?? {});
    return this.benchmark();
  }

  private sweep?: { done: number; total: number; controller: AbortController };
  private sweepError?: string;

  /** Revisa cada endpoint GET de la API (sin carga) en segundo plano. */
  async benchmarkSweep() {
    if (this.sweep) return this.benchmark();
    const cfg = readBenchmarkConfig(this.project.root);
    if (!cfg) throw new Error('Crea primero la configuración del benchmark.');
    const endpoints = projectSnapshot(this.project).endpoints.map((e: { method: string; path: string; file: string }) => ({ method: e.method, path: e.path, file: e.file }));
    const headers = await benchHeaders(this.project, cfg, {});
    const job = { done: 0, total: endpoints.length, controller: new AbortController() };
    this.sweep = job;
    this.sweepError = undefined;
    void sweepApi(this.project.root, endpoints, headers, { signal: job.controller.signal, onProgress: (d, t) => ((job.done = d), (job.total = t)) })
      .catch((e: Error) => (this.sweepError = e.message))
      .finally(() => {
        if (this.sweep === job) this.sweep = undefined;
      });
    return this.benchmark();
  }

  async benchmarkSweepCancel() {
    this.sweep?.controller.abort();
    return this.benchmark();
  }

  async benchmarkParams(params: Record<string, string>) {
    saveBenchmarkParams(this.project.root, params ?? {});
    return this.benchmark();
  }

  async benchmarkK6Export() {
    return exportK6Script(this.project.root);
  }

  async benchmarkK6Script(text: string) {
    const r = importK6Script(this.project.root, String(text ?? ''));
    return { ...(await this.benchmark()), warnings: r.warnings };
  }

  async benchmarkK6Clear() {
    clearK6Script(this.project.root);
    return this.benchmark();
  }

  async benchmarkUrl(input: { url: string }) {
    setBenchmarkUrl(this.project.root, String(input?.url ?? ''));
    return this.benchmark();
  }

  /** Empieza a medir en segundo plano; la página consulta benchmark() para ver el avance. */
  async benchmarkStart() {
    if (this.bench) throw new Error('Ya hay un benchmark en curso.');
    const controller = new AbortController();
    this.bench = { startedAt: new Date().toISOString(), controller };
    this.benchError = undefined;
    const job = this.bench;
    void runBenchmark(this.project, { signal: controller.signal, onProgress: (p) => (job.progress = p) })
      .then(() => {
        this.productionCache = undefined;
      })
      .catch((e: Error) => {
        this.benchError = e.message;
      })
      .finally(() => {
        if (this.bench === job) this.bench = undefined;
      });
    return this.benchmark();
  }

  async benchmarkCancel() {
    this.bench?.controller.abort();
    return this.benchmark();
  }

  async benchmarkInit(input: { url?: string } = {}) {
    initBenchmark(this.project.root, projectSnapshot(this.project).endpoints, input.url?.trim() || undefined);
    return this.benchmark();
  }

  async benchmarkBaseline(id: string) {
    setBaseline(this.project.root, id);
    this.productionCache = undefined;
    return this.benchmark();
  }

  async benchmarkImportK6(json: string): Promise<BenchmarkResult> {
    const r = importK6Summary(this.project, json);
    this.productionCache = undefined;
    return r;
  }

  // ── Pase a producción ────────────────────────────────────────────────────
  async production() {
    return checkProduction(this.project);
  }

  async productionPolicy() {
    return { ...readProductionPolicy(this.project.root), catalog: PRODUCTION_CHECKS };
  }

  async setProductionPolicy(input: { disabledChecks?: string[]; enabled?: boolean; reason: string }) {
    const r = updateProductionPolicy(this.project, input);
    return { ...r, catalog: PRODUCTION_CHECKS };
  }

  async workspaceCreate(path: string, kind: 'file' | 'dir') {
    return createWorkspaceEntry(this.project, path, kind === 'dir' ? 'dir' : 'file');
  }

  async workspaceRename(from: string, to: string) {
    return renameWorkspaceEntry(this.project, String(from), String(to));
  }

  async workspaceDuplicate(path: string) {
    return duplicateWorkspaceEntry(this.project, String(path));
  }

  async workspaceTrash(path: string) {
    return trashWorkspaceEntry(this.project, String(path));
  }

  async workspaceEndpoints() {
    return endpointIndex(this.project);
  }

  verifyAudit() {
    return new AuditLog(auditFile(this.project.root)).verify();
  }

  async health() {
    if (this.deps.database) await this.deps.database.query('SELECT 1');
    return { ok: true, mode: this.deps.database?.mode ?? 'local', version: this.deps.version } as const;
  }
}
