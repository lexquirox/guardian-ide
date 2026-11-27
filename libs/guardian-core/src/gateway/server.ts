import { createHash, timingSafeEqual } from 'node:crypto';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApplyBlockedError, applyProposal, rollbackProposal } from '../core/apply.js';
import { AuditLog } from '../core/audit.js';
import { auditFile } from '../core/config.js';
import { buildStrategicReport, renderReportMarkdown } from '../core/history.js';
import { decide, listPending, runTask, type LlmProvider } from '../core/pipeline.js';
import type { GuardianProject } from '../core/types.js';

const TaskBody = z.object({
  task: z.string().min(3).max(20_000),
  files: z.array(z.object({ path: z.string().min(1).max(500), content: z.string().max(400_000) })).max(50).default([]),
});
const DecisionBody = z.object({ note: z.string().max(2000).optional() });

function sameToken(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function createGateway(project: GuardianProject, provider: LlmProvider, token: string): FastifyInstance {
  const app = Fastify({
    logger: { level: 'info', redact: ['req.headers["x-guardian-token"]', 'req.headers.authorization'] },
    bodyLimit: 5 * 1024 * 1024,
  });
  // API local: sin HTML, sin marcos, sin caché.
  void app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    hsts: false, // solo escucha en localhost por HTTP
  });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });
  const port = project.config.server.port;
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);

  app.addHook('onRequest', async (req, reply) => {
    // Evita DNS rebinding: solo se acepta Host local.
    if (!allowedHosts.has(String(req.headers.host ?? ''))) return reply.code(403).send({ error: 'host no permitido' });
    const t = req.headers['x-guardian-token'];
    if (typeof t !== 'string' || !sameToken(t, token)) return reply.code(401).send({ error: 'no autorizado' });
  });

  app.post('/v1/guardian/task', async (req, reply) => {
    const body = TaskBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'cuerpo inválido', issues: body.error.issues });
    return runTask(project, provider, body.data.task, body.data.files);
  });

  app.get('/v1/guardian/pending', async () => listPending(project.root));

  app.post<{ Params: { id: string } }>('/v1/guardian/proposals/:id/approve', async (req, reply) => {
    const body = DecisionBody.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'cuerpo inválido' });
    try {
      return decide(project.root, req.params.id, 'approved', body.data.note);
    } catch (e) {
      return reply.code(404).send({ error: (e as Error).message });
    }
  });

  app.post<{ Params: { id: string } }>('/v1/guardian/proposals/:id/reject', async (req, reply) => {
    const body = DecisionBody.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'cuerpo inválido' });
    try {
      return decide(project.root, req.params.id, 'rejected', body.data.note);
    } catch (e) {
      return reply.code(404).send({ error: (e as Error).message });
    }
  });

  const ApplyBody = z.object({ commit: z.boolean().default(false), force: z.boolean().default(false) });

  app.post<{ Params: { id: string } }>('/v1/guardian/proposals/:id/apply', async (req, reply) => {
    const body = ApplyBody.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'cuerpo inválido' });
    try {
      return await applyProposal(project, req.params.id, { commit: body.data.commit });
    } catch (e) {
      if (e instanceof ApplyBlockedError) return reply.code(409).send({ error: e.message, violations: e.violations });
      throw e;
    }
  });

  app.post<{ Params: { id: string } }>('/v1/guardian/proposals/:id/rollback', async (req, reply) => {
    const body = ApplyBody.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'cuerpo inválido' });
    try {
      return rollbackProposal(project, req.params.id, { force: body.data.force });
    } catch (e) {
      if (e instanceof ApplyBlockedError) return reply.code(409).send({ error: e.message, violations: e.violations });
      throw e;
    }
  });

  app.get('/v1/guardian/history', async (req) => {
    const report = buildStrategicReport(new AuditLog(auditFile(project.root)).readAll(), project.rules, project.policy.securityControls);
    const q = req.query as { format?: string };
    return q.format === 'markdown' ? renderReportMarkdown(report) : report;
  });

  // Política activa: lo que Guardian revisa siempre (para mostrarlo en tu IDE).
  app.get('/v1/guardian/policy', async () => ({
    forbiddenPaths: project.policy.forbiddenPaths,
    approvalRequiredPaths: project.policy.approvalRequiredPaths,
    directives: project.policy.directives,
    securityControls: project.policy.securityControls,
    blockedCodePatterns: project.policy.blockedCodePatterns,
    rules: project.rules,
  }));

  app.get('/v1/guardian/audit/verify', async () => new AuditLog(auditFile(project.root)).verify());

  return app;
}
