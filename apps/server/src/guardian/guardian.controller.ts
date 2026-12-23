import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z, type ZodTypeAny } from 'zod';
import { ApplyBlockedError, ProductionPolicyError, ProgressError } from '@guardian/core';
import { GuardianService } from './guardian.service.js';

const TaskBody = z
  .object({
    task: z.string().min(3).max(20_000),
    files: z.array(z.object({ path: z.string().min(1).max(500), content: z.string().max(400_000) }).strict()).max(50).default([]),
    images: z.array(z.object({ name: z.string().max(200), mediaType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), base64: z.string().max(7_000_000) }).strict()).max(6).optional(),
  })
  .strict();
const NoteBody = z.object({ note: z.string().max(2000).optional() }).strict();
const ApplyBody = z.object({ commit: z.boolean().default(false), force: z.boolean().default(false) }).strict();
const Id = z.string().uuid();
const ApiLinkBody = z.object({ kind: z.enum(['folder', 'url']), path: z.string().max(1024).optional(), url: z.string().max(2048).optional(), name: z.string().max(80).optional() });
const ApiLinkId = z.string().regex(/^[a-z0-9-]{1,48}$/);
const ChatApplyBody = z.object({ chatId: z.string().uuid(), at: z.string().min(10).max(40), block: z.number().int().min(0).max(200) }).strict();
const ChatBody = z
  .object({
    sessionId: z.string().uuid().optional(),
    agentId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/).optional(),
    text: z.string().max(20_000).default(''),
    images: z
      .array(z.object({ name: z.string().max(200), mediaType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), base64: z.string().max(7_000_000) }).strict())
      .max(6)
      .optional(),
    context: z
      .object({
        route: z.string().max(200).optional(),
        file: z.string().max(500).optional(),
        line: z.number().int().positive().optional(),
        snippet: z.string().max(6000).optional(),
        endpoint: z.string().max(200).optional(),
        note: z.string().max(2000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const BenchInitBody = z.object({ url: z.string().max(300).optional() }).strict();
const BenchBaselineBody = z.object({ id: z.string().uuid() }).strict();
const BenchAuthBody = z.object({ value: z.string().min(1).max(8000) }).strict();
const BenchUrlBody = z.object({ url: z.string().min(8).max(500) }).strict();
const BenchK6Body = z.object({ json: z.string().min(2).max(2_000_000) }).strict();
const BenchParamsBody = z.object({ params: z.record(z.string().max(60), z.string().max(200)) }).strict();
const BenchK6ScriptBody = z.object({ text: z.string().min(10).max(500_000) }).strict();
const BenchSettingsBody = z
  .object({
    url: z.string().max(500).optional(),
    environment: z.enum(['local', 'staging']).optional(),
    confirmedStaging: z.boolean().optional(),
    engine: z.enum(['auto', 'k6', 'guardian']).optional(),
    network: z.enum(['ninguna', 'wifi', '4g', '3g']).optional(),
    users: z.number().optional(),
    durationSeconds: z.number().optional(),
    warmupSeconds: z.number().optional(),
    runs: z.number().optional(),
    thresholds: z.object({ p95Ms: z.number().optional(), p99Ms: z.number().optional(), maxErrorRate: z.number().optional(), minRps: z.number().optional() }).strict().optional(),
    datasetRecords: z.number().optional(),
    scenarios: z.array(z.object({ name: z.string().max(120).optional(), weight: z.number(), method: z.string().max(10), path: z.string().max(300), body: z.unknown().optional() }).strict()).max(40).optional(),
  })
  .strict();

const money = z.number().min(0).max(100_000).nullable().optional();
const CostBody = z
  .object({
    strategy: z.enum(['calidad', 'equilibrado', 'ahorro']).optional(),
    workModel: z.string().max(80).optional(),
    thinkingTokens: z.number().int().min(0).max(64000).nullable().optional(),
    dailyBudgetUsd: money,
    taskBudgetUsd: money,
    agentDailyBudgetUsd: money,
    monthlyBudgetUsd: money,
    maxRetries: z.number().int().min(0).max(5).optional(),
  })
  .strict();

const SecurityBody = z
  .object({
    disabledControls: z.array(z.string().regex(/^SEC-[A-Z0-9-]+$/)).max(100).optional(),
    endpointTesting: z.object({ enabled: z.boolean().optional(), requireAuthTests: z.boolean().optional() }).strict().optional(),
    reason: z.string().min(10).max(500),
  })
  .strict();

const AutomationCreateBody = z
  .object({
    fromTaskId: z.string().uuid().optional(),
    fromProgress: z.array(z.string().min(3).max(200)).min(1).max(12).optional(),
    fromSkill: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/).optional(),
    title: z.string().min(3).max(140).optional(),
    everyMinutes: z.number().int().min(1).max(1440).optional(),
  })
  .strict()
  .refine((b) => [b.fromTaskId, b.fromProgress, b.fromSkill].filter(Boolean).length === 1, 'Indica fromTaskId, fromProgress o fromSkill');
const AutomationUpdateBody = z
  .object({ action: z.enum(['pause', 'resume', 'cancel', 'skip-step', 'interval', 'check-now', 'auto-on', 'auto-off', 'priority-up', 'priority-down', 'priority-first']), everyMinutes: z.number().int().min(1).max(1440).optional() })
  .strict();
const ChainId = z.string().uuid();
const PartBody = z.object({ name: z.string().min(1).max(40), path: z.string().min(1).max(200), kind: z.enum(['angular', 'nestjs', 'contracts', 'capacitor', 'electron']) }).strict();
const DataBody = z
  .object({
    domain: z.string().max(2000).optional(),
    entities: z.array(z.string().max(60)).max(40).optional(),
    multiTenant: z.boolean().optional(),
    money: z.enum(['ninguno', 'simple', 'libro']).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
    charges: z.array(z.enum(['recurrentes', 'mora', 'impuestos', 'descuentos', 'comisiones'])).max(5).optional(),
    scale: z.enum(['pequena', 'mediana', 'grande']).optional(),
    reports: z.boolean().optional(),
    audit: z.boolean().optional(),
  })
  .strict();
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const Img = z.object({ name: z.string().min(1).max(120), base64: z.string().min(8).max(5_000_000) }).strict();
const DesignBody = z
  .object({
    name: z.string().max(60).optional(),
    primary: Hex,
    accent: Hex.optional(),
    neutral: z.enum(['frio', 'neutro', 'calido']).optional(),
    themes: z.enum(['claro', 'oscuro', 'ambos']).optional(),
    shape: z.enum(['recto', 'suave', 'redondeado']).optional(),
    font: z.string().max(30).optional(),
    headingFont: z.string().max(30).optional(),
    notes: z.string().max(6000).optional(),
    logo: Img.optional(),
    screens: z
      .array(z.object({ id: z.string().min(1).max(40), title: z.string().max(60).optional(), notes: z.string().max(6000).optional(), images: z.array(Img).max(8).optional() }).strict())
      .max(30)
      .optional(),
    components: z
      .array(z.object({ kind: z.string().min(1).max(40), notes: z.string().max(6000).optional(), images: z.array(Img).max(8).optional() }).strict())
      .max(20)
      .optional(),
  })
  .strict();
const DesignRefBody = z
  .object({ folder: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/), name: z.string().min(1).max(120), base64: z.string().max(5_000_000).optional(), text: z.string().max(20_000).optional(), note: z.string().max(2000).optional() })
  .strict();
const DesignPathBody = z.object({ path: z.string().min(3).max(200) }).strict();
const ArchitectureBody = z
  .object({
    blueprint: z.string().min(1).max(40),
    mode: z.enum(['nueva', 'existente']),
    parts: z.array(PartBody).max(12).optional(),
    database: z.enum(['postgres', 'ninguna']).optional(),
    auth: z.enum(['sesion-cookie', 'jwt-rotativo', 'ninguna']).optional(),
    data: DataBody.optional(),
  })
  .strict();

const ProductionPolicyBody = z
  .object({ disabledChecks: z.array(z.string().regex(/^PROD-[A-Z-]+$/)).max(30).optional(), enabled: z.boolean().optional(), reason: z.string().min(10).max(500) })
  .strict();

const ProgressAddBody = z.object({ title: z.string().min(3).max(200), detail: z.string().max(2000).optional() }).strict();
const ProgressUpdateBody = z
  .object({
    status: z.enum(['pending', 'in-progress', 'done', 'accepted-risk', 'discarded']).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

const ChatTaskBody = z.object({ chatId: z.string().uuid().optional(), task: z.string().min(3).max(40_000), title: z.string().max(200).optional(), jobId: z.string().max(80).optional() }).strict();
const ChatTaskUpdateBody = z.object({ chatId: z.string().uuid(), jobId: z.string().max(80), status: z.enum(['enviada', 'propuesta', 'rechazada', 'error', 'aplicada']), taskId: z.string().max(120).optional(), detail: z.string().max(2000).optional() }).strict();
const SkillId = z.string().regex(/^[a-z][a-z0-9-]{1,40}$/);
const SkillSaveBody = z.object({ skill: z.record(z.string(), z.unknown()), global: z.boolean().optional(), previousId: SkillId.optional(), isNew: z.boolean().optional() }).strict();
const SkillStepBody = z.object({ skillId: SkillId, step: z.record(z.string(), z.unknown()), previousId: SkillId.optional() }).strict();
const SkillStepRefBody = z.object({ skillId: SkillId, stepId: SkillId }).strict();
const SkillStepMoveBody = SkillStepRefBody.extend({ delta: z.union([z.literal(-1), z.literal(1)]) }).strict();
const SkillShareBody = z.object({ id: SkillId, global: z.boolean() }).strict();
const SkillImportBody = z.object({ yaml: z.string().min(1).max(400_000), global: z.boolean().optional() }).strict();
const SkillDraftBody = z.object({ description: z.string().min(10).max(4000) }).strict();
const AGENT_ID = z.string().regex(/^[a-z][a-z0-9-]{1,40}$/);
const AgentSaveBody = z.object({ agent: z.record(z.string(), z.unknown()).and(z.object({ role: z.string().min(2).max(40) })), global: z.boolean().optional(), previousId: AGENT_ID.optional() }).strict();
const AgentRefBody = z.object({ id: AGENT_ID, global: z.boolean().optional() }).strict();
const AgentAssignBody = z.object({ id: AGENT_ID, assigned: z.boolean(), chatId: z.string().uuid().optional() }).strict();
const AgentSuggestBody = z.object({ task: z.string().min(5).max(20_000), files: z.array(z.string().max(400)).max(40).optional(), ai: z.boolean().optional() }).strict();
const AgentTaskBody = z.object({ task: z.string().min(3).max(20_000) }).strict();

function parse<S extends ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  const r = schema.safeParse(value ?? {});
  if (!r.success) throw new BadRequestException({ error: 'entrada inválida', issues: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
  return r.data;
}

function mapError(e: unknown): never {
  if (e instanceof ApplyBlockedError) throw new ConflictException({ error: e.message, violations: e.violations });
  if (e instanceof Error && /no encontrada|ya fue/.test(e.message)) throw new NotFoundException({ error: e.message });
  throw e;
}

const SENSITIVE = { default: { limit: 10, ttl: 60_000 } };

// Protegido por TokenGuard global (no lleva @Public).
// guardian: global-guard
@Controller('api/guardian')
export class GuardianController {
  constructor(private readonly guardian: GuardianService) {}

  @Get('pending')
  pending() {
    return this.guardian.listPending();
  }

  @Throttle(SENSITIVE)
  @Post('tasks')
  submit(@Body() body: unknown) {
    return this.guardian.submitTask(parse(TaskBody, body));
  }

  @Throttle(SENSITIVE)
  @Post('proposals/:id/approve')
  @HttpCode(200)
  async approve(@Param('id') id: string, @Body() body: unknown) {
    try {
      return await this.guardian.approve(parse(Id, id), parse(NoteBody, body).note);
    } catch (e) {
      mapError(e);
    }
  }

  @Throttle(SENSITIVE)
  @Post('proposals/:id/reject')
  @HttpCode(200)
  async reject(@Param('id') id: string, @Body() body: unknown) {
    try {
      return await this.guardian.reject(parse(Id, id), parse(NoteBody, body).note);
    } catch (e) {
      mapError(e);
    }
  }

  @Throttle(SENSITIVE)
  @Post('proposals/:id/apply')
  @HttpCode(200)
  async apply(@Param('id') id: string, @Body() body: unknown) {
    try {
      return await this.guardian.apply(parse(Id, id), parse(ApplyBody, body).commit);
    } catch (e) {
      mapError(e);
    }
  }

  @Throttle(SENSITIVE)
  @Post('proposals/:id/rollback')
  @HttpCode(200)
  async rollback(@Param('id') id: string, @Body() body: unknown) {
    try {
      return await this.guardian.rollback(parse(Id, id), parse(ApplyBody, body).force);
    } catch (e) {
      mapError(e);
    }
  }

  @Get('history')
  history(@Query('format') format?: string) {
    return format === 'markdown' ? this.guardian.historyMarkdown() : this.guardian.report();
  }

  @Get('architecture')
  architecture() {
    return this.guardian.architecture();
  }

  @Put('architecture')
  async architectureAdopt(@Body() body: unknown) {
    try {
      return await this.guardian.architectureAdopt(parse(ArchitectureBody, body));
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException({ error: (e as Error).message });
    }
  }

  @Post('architecture/hardening')
  @HttpCode(200)
  async architectureHardening() {
    try {
      return await this.guardian.architectureHardening();
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException({ error: (e as Error).message });
    }
  }

  @Get('skills')
  skillsOverview() {
    return this.guardian.skillsOverview();
  }

  @Get('data-model')
  dataModel() {
    return this.guardian.dataModel();
  }

  @Get('backend')
  backendOverview() {
    return this.guardian.backendOverview();
  }

  @Get('readiness')
  readiness() {
    return this.guardian.readiness();
  }

  @Post('readiness/check')
  readinessCheck() {
    return this.guardian.readinessCheck();
  }

  @Get('api-links')
  apiLinks() {
    return this.guardian.apiLinks();
  }

  @Post('api-links')
  async apiLinkAdd(@Body() body: unknown) {
    try {
      return await this.guardian.apiLinkAdd(parse(ApiLinkBody, body));
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException((e as Error).message);
    }
  }

  @Delete('api-links/:id')
  async apiLinkRemove(@Param('id') id: string) {
    try {
      return await this.guardian.apiLinkRemove(parse(ApiLinkId, id));
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException((e as Error).message);
    }
  }

  @Get('openapi')
  openApi() {
    return this.guardian.openApi();
  }

  @Post('skills/:id')
  @HttpCode(200)
  async skillInstall(@Param('id') id: string) {
    if (!/^[a-z][a-z0-9-]{1,40}$/.test(id)) throw new BadRequestException({ error: 'Skill inválido.' });
    return this.bad(() => this.guardian.skillInstall(id));
  }

  @Get('skill/:id')
  async skillGet(@Param('id') id: string) {
    if (!/^[a-z][a-z0-9-]{1,40}$/.test(id)) throw new BadRequestException({ error: 'Skill inválido.' });
    return this.bad(() => this.guardian.skillGet(id));
  }

  @Get('skill/:id/export')
  async skillExport(@Param('id') id: string) {
    if (!/^[a-z][a-z0-9-]{1,40}$/.test(id)) throw new BadRequestException({ error: 'Skill inválido.' });
    return this.bad(() => this.guardian.skillExport(id));
  }

  @Post('skill/save')
  @HttpCode(200)
  async skillSave(@Body() body: unknown) {
    const b = parse(SkillSaveBody, body);
    return this.bad(() => this.guardian.skillSave(b as never));
  }

  @Post('skill/step')
  @HttpCode(200)
  async skillStepSave(@Body() body: unknown) {
    const b = parse(SkillStepBody, body);
    return this.bad(() => this.guardian.skillStepSave(b as never));
  }

  @Post('skill/step/remove')
  @HttpCode(200)
  async skillStepRemove(@Body() body: unknown) {
    return this.bad(() => this.guardian.skillStepRemove(parse(SkillStepRefBody, body)));
  }

  @Post('skill/step/move')
  @HttpCode(200)
  async skillStepMove(@Body() body: unknown) {
    return this.bad(() => this.guardian.skillStepMove(parse(SkillStepMoveBody, body)));
  }

  @Post('skill/share')
  @HttpCode(200)
  async skillShare(@Body() body: unknown) {
    return this.bad(() => this.guardian.skillShare(parse(SkillShareBody, body)));
  }

  @Post('skill/import')
  @HttpCode(200)
  async skillImport(@Body() body: unknown) {
    return this.bad(() => this.guardian.skillImport(parse(SkillImportBody, body)));
  }

  @Throttle(SENSITIVE)
  @Post('skill/draft')
  @HttpCode(200)
  async skillDraft(@Body() body: unknown) {
    return this.bad(() => this.guardian.skillDraft(parse(SkillDraftBody, body).description));
  }

  @Get('agents')
  agentsOverview() {
    return this.bad(() => this.guardian.agentsOverview());
  }

  @Post('agents/save')
  @HttpCode(200)
  async agentSave(@Body() body: unknown) {
    const b = parse(AgentSaveBody, body);
    return this.bad(() => this.guardian.agentSave({ ...b, agent: b.agent as { role: string } }));
  }

  @Post('agents/remove')
  @HttpCode(200)
  async agentRemove(@Body() body: unknown) {
    return this.bad(() => this.guardian.agentRemove(parse(AgentRefBody, body)));
  }

  @Post('agents/assign')
  @HttpCode(200)
  async agentAssign(@Body() body: unknown) {
    return this.bad(() => this.guardian.agentAssign(parse(AgentAssignBody, body)));
  }

  @Post('agents/suggest')
  @HttpCode(200)
  async agentSuggest(@Body() body: unknown) {
    return this.bad(() => this.guardian.agentSuggest(parse(AgentSuggestBody, body)));
  }

  @Throttle(SENSITIVE)
  @Post('agents/review')
  @HttpCode(200)
  async agentReview(@Body() body: unknown) {
    return this.bad(() => this.guardian.agentReview(parse(AgentRefBody, body)));
  }

  @Get('agents/review/:id')
  async agentLastReview(@Param('id') id: string) {
    if (!/^[a-z][a-z0-9-]{1,40}$/.test(id)) throw new BadRequestException({ error: 'Agente inválido.' });
    return this.bad(() => this.guardian.agentLastReview(id));
  }

  @Throttle(SENSITIVE)
  @Post('agents/draft')
  @HttpCode(200)
  async agentDraft(@Body() body: unknown) {
    return this.bad(() => this.guardian.agentDraft(parse(SkillDraftBody, body).description));
  }

  @Post('data/findings/ignore')
  @HttpCode(200)
  dbFindingIgnore(@Body() body: unknown) {
    const b = (body ?? {}) as { id?: unknown; title?: unknown; reason?: unknown };
    return this.bad(() => this.guardian.dbFindingIgnore(String(b.id ?? ''), String(b.title ?? ''), typeof b.reason === 'string' ? b.reason : undefined));
  }

  @Post('data/findings/restore')
  @HttpCode(200)
  dbFindingRestore(@Body() body: unknown) {
    return this.bad(() => this.guardian.dbFindingRestore(String((body as { id?: unknown })?.id ?? '')));
  }

  @Post('work/status')
  @HttpCode(200)
  async workStatus(@Body() body: unknown) {
    const tasks = (body as { tasks?: unknown })?.tasks;
    if (!Array.isArray(tasks) || tasks.length > 200 || !tasks.every((t) => typeof t === 'string' && t.length <= 8000)) throw new BadRequestException({ error: 'tasks inválido.' });
    return this.guardian.workStatus(tasks as string[]);
  }

  @Post('agents/reuse')
  @HttpCode(200)
  async agentReuse(@Body() body: unknown) {
    return this.bad(() => this.guardian.agentReuse(parse(AgentTaskBody, body).task));
  }

  @Delete('skills/:id')
  async skillRemove(@Param('id') id: string) {
    if (!/^[a-z][a-z0-9-]{1,40}$/.test(id)) throw new BadRequestException({ error: 'Skill inválido.' });
    return this.bad(() => this.guardian.skillRemove(id));
  }

  @Get('design')
  designOverview() {
    return this.guardian.designOverview();
  }

  @Get('design/setup')
  designSetupGet() {
    return this.guardian.designSetupGet();
  }

  @Put('design')
  async designSetup(@Body() body: unknown) {
    return this.bad(() => this.guardian.designSetup(parse(DesignBody, body)));
  }

  @Post('design/references')
  @HttpCode(200)
  async designReferenceAdd(@Body() body: unknown) {
    return this.bad(() => this.guardian.designReferenceAdd(parse(DesignRefBody, body)));
  }

  @Post('design/references/remove')
  @HttpCode(200)
  async designReferenceRemove(@Body() body: unknown) {
    return this.bad(() => this.guardian.designReferenceRemove(parse(DesignPathBody, body).path));
  }

  @Post('design/references/image')
  @HttpCode(200)
  async designReferenceImage(@Body() body: unknown) {
    return this.bad(() => this.guardian.designReferenceImage(parse(DesignPathBody, body).path));
  }

  /** Errores de validación del servicio → 400 con el motivo. */
  private async bad<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException({ error: (e as Error).message });
    }
  }

  @Get('history/timeline')
  historyTimeline() {
    return this.guardian.historyTimeline();
  }

  @Get('usage')
  usage(@Query('from') from?: string, @Query('to') to?: string) {
    return this.badDates(() => this.guardian.usageReport({ from, to }));
  }

  @Get('cost-settings')
  costSettings() {
    return this.guardian.costSettings();
  }

  @Throttle(SENSITIVE)
  @Put('cost-settings')
  async setCostSettings(@Body() body: unknown) {
    try {
      return await this.guardian.setCostSettings(parse(CostBody, body));
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException((e as Error).message);
    }
  }

  @Get('usage.csv')
  @Header('content-type', 'text/csv; charset=utf-8')
  usageCsv(@Query('from') from?: string, @Query('to') to?: string) {
    return this.badDates(() => this.guardian.usageCsv({ from, to }));
  }

  /** Una fecha mal escrita es un error de quien pide (400), no del servidor. */
  private async badDates<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (/^Fecha inválida/.test((e as Error).message)) throw new BadRequestException((e as Error).message);
      throw e;
    }
  }

  @Get('history.md')
  @Header('content-type', 'text/markdown; charset=utf-8')
  historyMd() {
    return this.guardian.historyMarkdown();
  }

  @Get('policy')
  policy() {
    return this.guardian.policy();
  }

  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('assess')
  @HttpCode(200)
  assess() {
    return this.guardian.assessProject();
  }

  @Get('versions')
  versions() {
    return this.guardian.guardianVersions();
  }

  @Throttle(SENSITIVE)
  @Post('versions')
  @HttpCode(200)
  saveVersion(@Body() body: unknown) {
    return this.guardian.saveGuardianVersion(parse(NoteBody, body).note);
  }

  @Get('activity')
  activity() {
    return this.guardian.activity();
  }

  @Throttle(SENSITIVE)
  @Post('tasks/jobs')
  @HttpCode(202)
  async taskStart(@Body() body: unknown) {
    return this.guardian.taskStart(parse(TaskBody, body));
  }

  @Get('tasks/jobs')
  taskJobs() {
    return this.guardian.taskJobs();
  }

  @Post('tasks/jobs/:id/cancel')
  @HttpCode(200)
  async taskCancel(@Param('id') id: string) {
    try {
      return await this.guardian.taskCancel(parse(Id, id));
    } catch (e) {
      throw new ConflictException((e as Error).message);
    }
  }

  @Get('pipeline')
  pipeline() {
    return this.guardian.pipelineStatus();
  }

  @Get('tasks/jobs/:id')
  async taskJob(@Param('id') id: string) {
    try {
      return await this.guardian.taskJob(id);
    } catch {
      throw new NotFoundException('Esa tarea no existe.');
    }
  }

  @Get('audit')
  auditStatus() {
    return this.guardian.auditStatus();
  }

  @Post('audit/repair')
  @HttpCode(200)
  async auditRepair() {
    try {
      return await this.guardian.auditRepair();
    } catch (e) {
      throw new ConflictException((e as Error).message);
    }
  }

  @Post('language')
  setLanguage(@Body() body: { lang?: string }) {
    return this.guardian.setLanguage(typeof body?.lang === 'string' ? body.lang : 'es');
  }

  @Post('verify/compile')
  verifyCompile() {
    return this.guardian.verifyCompile();
  }

  @Get('benchmark')
  benchmark() {
    return this.guardian.benchmark();
  }

  @Throttle(SENSITIVE)
  @Post('benchmark/start')
  async benchmarkStart() {
    return this.bad(() => this.guardian.benchmarkStart());
  }

  @Post('benchmark/cancel')
  benchmarkCancel() {
    return this.guardian.benchmarkCancel();
  }

  @Post('benchmark/init')
  async benchmarkInit(@Body() body: unknown) {
    return this.bad(() => this.guardian.benchmarkInit(parse(BenchInitBody, body ?? {})));
  }

  @Post('benchmark/baseline')
  async benchmarkBaseline(@Body() body: unknown) {
    return this.bad(() => this.guardian.benchmarkBaseline(parse(BenchBaselineBody, body).id));
  }

  @Post('benchmark/probe')
  async benchmarkProbe() {
    return this.bad(() => this.guardian.benchmarkProbe());
  }

  @Post('benchmark/auth')
  async benchmarkAuth(@Body() body: unknown) {
    return this.bad(() => this.guardian.benchmarkAuth(parse(BenchAuthBody, body)));
  }

  @Post('benchmark/url')
  async benchmarkUrl(@Body() body: unknown) {
    return this.bad(() => this.guardian.benchmarkUrl(parse(BenchUrlBody, body)));
  }

  @Post('benchmark/settings')
  async benchmarkSettings(@Body() body: unknown) {
    return this.bad(() => this.guardian.benchmarkSettings(parse(BenchSettingsBody, body)));
  }

  @Post('benchmark/sweep')
  async benchmarkSweep() {
    return this.bad(() => this.guardian.benchmarkSweep());
  }

  @Post('benchmark/sweep/cancel')
  async benchmarkSweepCancel() {
    return this.bad(() => this.guardian.benchmarkSweepCancel());
  }

  @Post('benchmark/params')
  async benchmarkParams(@Body() body: unknown) {
    return this.bad(() => this.guardian.benchmarkParams(parse(BenchParamsBody, body).params));
  }

  @Post('benchmark/k6/export')
  async benchmarkK6Export() {
    return this.bad(() => this.guardian.benchmarkK6Export());
  }

  @Post('benchmark/k6/script')
  async benchmarkK6Script(@Body() body: unknown) {
    return this.bad(() => this.guardian.benchmarkK6Script(parse(BenchK6ScriptBody, body).text));
  }

  @Post('benchmark/k6/clear')
  async benchmarkK6Clear() {
    return this.bad(() => this.guardian.benchmarkK6Clear());
  }

  @Post('benchmark/k6')
  async benchmarkImportK6(@Body() body: unknown) {
    return this.bad(() => this.guardian.benchmarkImportK6(parse(BenchK6Body, body).json));
  }

  @Get('production')
  production() {
    return this.guardian.production();
  }

  @Get('production/policy')
  productionPolicy() {
    return this.guardian.productionPolicy();
  }

  @Put('production/policy')
  async setProductionPolicy(@Body() body: unknown) {
    try {
      return await this.guardian.setProductionPolicy(parse(ProductionPolicyBody, body));
    } catch (e) {
      if (e instanceof ProductionPolicyError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  @Get('automation')
  automationList() {
    return this.guardian.automationList();
  }

  @Get('automation/:id')
  async automationGet(@Param('id') id: string) {
    if (!ChainId.safeParse(id).success) throw new BadRequestException('Cadena inválida.');
    try {
      return await this.guardian.automationGet(id);
    } catch {
      throw new NotFoundException('Esa cadena no existe.');
    }
  }

  @Post('automation')
  @HttpCode(201)
  async automationCreate(@Body() body: unknown) {
    const input = parse(AutomationCreateBody, body);
    try {
      return await this.guardian.automationCreate(input);
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException((e as Error).message);
    }
  }

  @Put('automation/:id')
  async automationUpdate(@Param('id') id: string, @Body() body: unknown) {
    if (!ChainId.safeParse(id).success) throw new BadRequestException('Cadena inválida.');
    const input = parse(AutomationUpdateBody, body);
    try {
      return await this.guardian.automationUpdate({ id, ...input });
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException((e as Error).message);
    }
  }

  @Get('progress')
  progress() {
    return this.guardian.progress();
  }

  @Post('progress')
  @HttpCode(201)
  async progressAdd(@Body() body: unknown) {
    try {
      return await this.guardian.progressAdd(parse(ProgressAddBody, body));
    } catch (e) {
      if (e instanceof ProgressError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  @Put('progress/:id')
  async progressUpdate(@Param('id') id: string, @Body() body: unknown) {
    if (!/^[a-z-]+:[^\0]{1,200}$/i.test(id)) throw new BadRequestException('Pendiente inválido.');
    try {
      return await this.guardian.progressUpdate({ id, ...parse(ProgressUpdateBody, body) });
    } catch (e) {
      if (e instanceof ProgressError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  @Get('chats')
  chats() {
    return this.guardian.chatList();
  }

  /** Conversación activa compartida entre dispositivos. */
  @Get('chat/current')
  chatCurrent() {
    return this.guardian.chatCurrent();
  }

  @Post('chat/current')
  @HttpCode(204)
  async chatSetCurrent(@Body() body: unknown) {
    const id = (body as { id?: unknown } | null)?.id;
    if (id !== null && (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id))) throw new BadRequestException('Conversación inválida.');
    await this.guardian.chatSetCurrent(id as string | null);
  }

  @Get('chats/:id')
  async chat(@Param('id') id: string) {
    try {
      return await this.guardian.chatGet(parse(Id, id));
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new NotFoundException('La conversación no existe.');
    }
  }

  @Throttle(SENSITIVE)
  @Post('chat')
  @HttpCode(200)
  async chatSend(@Body() body: unknown) {
    try {
      return await this.guardian.chatSend(parse(ChatBody, body));
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException((e as Error).message);
    }
  }

  @Get('pentest')
  async pentestOverview() {
    return this.guardian.pentestOverview();
  }

  @Throttle(SENSITIVE)
  @Post('pentest/run')
  @HttpCode(200)
  async pentestRun(@Body() body: unknown) {
    const b = parse(z.object({ baseUrl: z.string().url().max(500), apiPrefix: z.string().max(60).optional() }).strict(), body);
    return this.bad(() => this.guardian.pentestRun(b));
  }

  @Throttle(SENSITIVE)
  @Post('pentest/plan')
  @HttpCode(200)
  async pentestPlan(@Body() body: unknown) {
    const b = parse(z.object({ baseUrl: z.string().url().max(500) }).strict(), body);
    return this.bad(() => this.guardian.pentestPlan(b));
  }

  @Throttle(SENSITIVE)
  @Post('pentest/step')
  @HttpCode(200)
  async pentestStep(@Body() body: unknown) {
    const b = parse(z.object({ planId: z.string().uuid(), index: z.number().int().min(0).max(50) }).strict(), body);
    return this.bad(() => this.guardian.pentestStep(b));
  }

  @Post('pentest/host')
  @HttpCode(200)
  async pentestHost(@Body() body: unknown) {
    const b = parse(z.object({ host: z.string().min(3).max(260), allow: z.boolean() }).strict(), body);
    return this.bad(() => this.guardian.pentestHost(b));
  }

  @Post('chat/task')
  @HttpCode(200)
  async chatAddTask(@Body() body: unknown) {
    const b = parse(ChatTaskBody, body);
    try {
      return await this.guardian.chatAddTask(b);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }

  @Post('chat/task/update')
  @HttpCode(200)
  async chatUpdateTask(@Body() body: unknown) {
    const b = parse(ChatTaskUpdateBody, body);
    try {
      return await this.guardian.chatUpdateTask(b);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }

  @Throttle(SENSITIVE)
  @Post('chat/apply-block')
  @HttpCode(200)
  async chatApplyBlock(@Body() body: unknown) {
    try {
      return await this.guardian.chatApplyBlock(parse(ChatApplyBody, body));
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException((e as Error).message);
    }
  }

  @Get('security')
  security() {
    return this.guardian.securityOptions();
  }

  @Throttle(SENSITIVE)
  @Put('security')
  async setSecurity(@Body() body: unknown) {
    try {
      return await this.guardian.setSecurityOptions(parse(SecurityBody, body));
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException((e as Error).message);
    }
  }

  @Get('audit/verify')
  verify() {
    return this.guardian.verifyAudit();
  }
}
