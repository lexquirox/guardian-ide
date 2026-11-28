import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ApplyBlockedError,
  AuditLog,
  applicableControls,
  applyProposal,
  auditFile,
  buildStrategicReport,
  checkProposal,
  decide,
  loadProject,
  pendingPath,
  renderReportMarkdown,
  rollbackProposal,
  runTask,
  scanFile,
  type GuardianProject,
  type LlmProvider,
} from '../src/core/index.js';

function freshProject(): GuardianProject {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

const BASE_CHECKLIST = [
  { control: 'SEC-INPUT', status: 'cumple', evidence: 'Entradas validadas con DTO y whitelist' },
  { control: 'SEC-ERRORS', status: 'cumple', evidence: 'Errores genéricos al cliente' },
  { control: 'SEC-SECRETS', status: 'cumple', evidence: 'Sin secretos en el código' },
];

function proposalWith(file: string, content: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    plan: 'Cambio de prueba para verificar controles',
    reasoning: 'Necesario para validar el comportamiento de Guardian',
    businessImpact: 'Sin impacto real; es una prueba automatizada',
    rulesAffected: [],
    securityRisks: [{ risk: 'Ninguno relevante', mitigation: 'No aplica a la prueba' }],
    changes: [{ file, action: 'create', content, explanation: 'archivo de prueba' }],
    tests: [],
    securityChecklist: BASE_CHECKLIST,
    requiresApproval: false,
    ...extra,
  });
}

const provider = (responses: string[]): LlmProvider => {
  let i = 0;
  return { complete: async () => responses[Math.min(i++, responses.length - 1)] as string };
};

// ── Controles de seguridad ────────────────────────────────────────────────

test('SEC-COOKIE: cookie sin httpOnly/secure/sameSite se bloquea; bien configurada pasa', () => {
  const p = freshProject();
  const bad = scanFile('src/auth/login.controller.ts', `res.cookie('sid', id, { maxAge: 3600 });`, p.policy);
  const msgs = bad.filter((v) => v.code === 'control:SEC-COOKIE').map((v) => v.message);
  assert.equal(msgs.length, 3, msgs.join(' | '));

  const good = scanFile(
    'src/auth/login.controller.ts',
    `res.cookie('__Host-sid', id, { httpOnly: true, secure: true, sameSite: 'strict', maxAge: 3600 });`,
    p.policy,
  );
  assert.deepEqual(good.filter((v) => v.code === 'control:SEC-COOKIE'), []);

  const ls = scanFile('src/app/auth.service.ts', `localStorage.setItem('access_token', t);`, p.policy);
  assert.ok(ls.some((v) => v.code === 'control:SEC-COOKIE'));
});

test('SEC-XSS: innerHTML y bypassSecurityTrust se bloquean', () => {
  const p = freshProject();
  const v = scanFile('src/app/view.component.ts', `el.innerHTML = html;\nthis.s.bypassSecurityTrustHtml(x);`, p.policy);
  assert.equal(v.filter((x) => x.code === 'control:SEC-XSS').length, 2);
});

test('SEC-HEADERS: bootstrap de Nest sin helmet se bloquea', () => {
  const p = freshProject();
  const without = scanFile('src/main.ts', `const app = await NestFactory.create(AppModule);\nawait app.listen(3000);`, p.policy);
  assert.ok(without.some((v) => v.code === 'control:SEC-HEADERS'));
  const withHelmet = scanFile('src/main.ts', `import helmet from 'helmet';\nconst app = await NestFactory.create(AppModule);\napp.use(helmet());`, p.policy);
  assert.ok(!withHelmet.some((v) => v.code === 'control:SEC-HEADERS'));
});

test('SEC-AUTHZ y SEC-DDOS: controller sin guard y paginación sin máximo', () => {
  const p = freshProject();
  const code = `@Controller('orders')\nexport class OrdersController {\n  @Get()\n  list(@Query() q) { return this.repo.find({ take: q.limit }); }\n}`;
  const codes = scanFile('src/orders/orders.controller.ts', code.replace('q.limit', 'query.limit'), p.policy).map((v) => v.code);
  assert.ok(codes.includes('control:SEC-AUTHZ'));
  assert.ok(codes.includes('control:SEC-DDOS'));
  const guarded = scanFile('src/orders/orders.controller.ts', `@UseGuards(AuthGuard)\n@Controller('orders')\nexport class C {}`, p.policy);
  assert.ok(!guarded.some((v) => v.code === 'control:SEC-AUTHZ'));
});

test('SEC-CORS: origin "*" se bloquea', () => {
  const p = freshProject();
  const v = scanFile('src/main.ts', `app.enableCors({ origin: '*' });\napp.use(helmet());`, p.policy);
  assert.ok(v.some((x) => x.code === 'control:SEC-CORS'));
});

test('los controles no se aplican a archivos que no son código', () => {
  const p = freshProject();
  assert.deepEqual(applicableControls('docs/notas.md', 'res.cookie(', p.policy), []);
  assert.deepEqual(scanFile('docs/notas.md', 'el.innerHTML = x', p.policy), []);
});

test('checklist: control detectado sin evaluar o descartado se rechaza; riesgo aceptado eleva la aprobación', () => {
  const p = freshProject();
  const cookieCode = `res.cookie('sid', id, { httpOnly: true, secure: true, sameSite: 'lax' });`;

  const missing = checkProposal(proposalWith('src/session/session.ts', cookieCode), p.policy, p.rules);
  assert.ok(missing.violations.some((v) => v.code === 'control-sin-evaluar' && v.message.includes('SEC-COOKIE')));

  const dismissed = checkProposal(
    proposalWith('src/session/session.ts', cookieCode, {
      securityChecklist: [...BASE_CHECKLIST, { control: 'SEC-COOKIE', status: 'no-aplica', evidence: 'No uso cookies en este cambio' }],
    }),
    p.policy,
    p.rules,
  );
  assert.ok(dismissed.violations.some((v) => v.code === 'control-mal-descartado'));

  const accepted = checkProposal(
    proposalWith('src/session/session.ts', cookieCode, {
      securityChecklist: [
        ...BASE_CHECKLIST,
        { control: 'SEC-COOKIE', status: 'riesgo-aceptado', evidence: 'Falta rotación de sesión; se hará en la tarea siguiente' },
      ],
    }),
    p.policy,
    p.rules,
  );
  assert.deepEqual(accepted.violations, []);
  assert.equal(accepted.approvalLevel, 'elevated');
  assert.equal(accepted.controls.find((c) => c.id === 'SEC-COOKIE')?.reason, 'detectado');
});

test('el prompt incluye siempre el catálogo de controles', async () => {
  const p = freshProject();
  let system = '';
  await runTask(p, { complete: async (r) => ((system = r.system), 'x') }, 'tarea', [
    { path: 'src/main.ts', content: 'const app = await NestFactory.create(AppModule);' },
  ]);
  for (const id of ['SEC-XSS', 'SEC-COOKIE', 'SEC-DDOS', 'SEC-CSRF', 'SEC-HEADERS']) assert.ok(system.includes(id), id);
  assert.ok(system.includes('SEC-HEADERS (detectado)'));
});

// ── apply / rollback ─────────────────────────────────────────────────────

async function approvedTask(p: GuardianProject, file = 'src/reports/export.ts', content = 'export const total = 1;\n') {
  const r = await runTask(p, provider([proposalWith(file, content)]), 'Crear reporte', []);
  assert.equal(r.status, 'pending_approval');
  return r.taskId;
}

test('apply: no aplica sin aprobación', async () => {
  const p = freshProject();
  const id = await approvedTask(p);
  await assert.rejects(() => applyProposal(p, id), ApplyBlockedError);
});

test('apply + rollback: escribe, respalda y restaura; el historial lo registra', async () => {
  const p = freshProject();
  const target = join(p.root, 'src/payments/limits.service.ts');
  const original = readFileSync(target, 'utf8');
  const r = await runTask(
    p,
    provider([
      JSON.stringify({
        ...JSON.parse(proposalWith('src/payments/limits.service.ts', 'export class LimitsService { ok() { return true; } }\n')),
        rulesAffected: ['BR-014-LIMITES-TRANSACCION'],
        tests: [{ file: 'src/payments/limits.service.spec.ts', covers: ['BR-014-LIMITES-TRANSACCION'] }],
        changes: [
          { file: 'src/payments/limits.service.ts', action: 'modify', content: 'export class LimitsService { ok() { return true; } }\n', explanation: 'cambio' },
          { file: 'src/payments/limits.service.spec.ts', action: 'create', content: "it('ok', () => { expect(true).toBe(true); });\n", explanation: 'prueba' },
        ],
      }),
    ]),
    'Modificar límites',
    [],
  );
  assert.equal(r.status, 'pending_approval');
  decide(p.root, r.taskId, 'approved', 'revisado');
  const applied = await applyProposal(p, r.taskId);
  assert.notEqual(readFileSync(target, 'utf8'), original);
  await assert.rejects(() => applyProposal(p, r.taskId), /ya fue aplicada/);

  rollbackProposal(p, r.taskId);
  assert.equal(readFileSync(target, 'utf8'), original);
  assert.ok(existsSync(applied.backupDir));

  const report = buildStrategicReport(new AuditLog(auditFile(p.root)).readAll(), p.rules, p.policy.securityControls);
  assert.equal(report.totals.rolledBack, 1);
  assert.ok(renderReportMarkdown(report).includes('Controles de seguridad'));
});

test('apply: detecta propuesta manipulada después de validarse', async () => {
  const p = freshProject();
  const id = await approvedTask(p);
  decide(p.root, id, 'approved');
  const file = pendingPath(p.root, id);
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  rec.proposal.changes[0].content = 'export const total = 999; // inyectado';
  writeFileSync(file, JSON.stringify(rec));
  await assert.rejects(() => applyProposal(p, id), /modificada/);
});

test('apply: detecta aprobación falsificada (sin registro en auditoría)', async () => {
  const p = freshProject();
  const id = await approvedTask(p);
  const file = pendingPath(p.root, id);
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  rec.status = 'approved';
  writeFileSync(file, JSON.stringify(rec));
  await assert.rejects(() => applyProposal(p, id), /no registra tu aprobación/);
});

test('apply: bloquea escribir a través de un symlink que sale del proyecto', async () => {
  const p = freshProject();
  const outside = mkdtempSync(join(tmpdir(), 'fuera-'));
  symlinkSync(outside, join(p.root, 'src', 'link'));
  const id = await approvedTask(p, 'src/link/pwn.ts');
  decide(p.root, id, 'approved');
  await assert.rejects(() => applyProposal(p, id), /fuera del proyecto/);
  assert.ok(!existsSync(join(outside, 'pwn.ts')));
});

test('rollback: se detiene si editaste el archivo después de aplicar', async () => {
  const p = freshProject();
  const id = await approvedTask(p);
  decide(p.root, id, 'approved');
  await applyProposal(p, id);
  writeFileSync(join(p.root, 'src/reports/export.ts'), 'export const total = 2; // edición manual\n');
  assert.throws(() => rollbackProposal(p, id), /Editaste/);
  rollbackProposal(p, id, { force: true });
  assert.ok(!existsSync(join(p.root, 'src/reports/export.ts')));
});

function initGit(root: string) {
  const g = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' });
  g('init', '-q');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Test');
  g('add', '-A');
  g('commit', '-qm', 'inicio');
  return g;
}

test('apply --commit: crea commit con trailers de Guardian y hash de auditoría', async () => {
  const p = freshProject();
  const g = initGit(p.root);
  const id = await approvedTask(p);
  decide(p.root, id, 'approved');
  const r = await applyProposal(p, id, { commit: true });
  assert.ok(r.commit);
  const msg = g('log', '-1', '--format=%B');
  assert.ok(msg.includes(`Guardian-Task: ${id}`));
  assert.match(msg, /Guardian-Audit-Head: [0-9a-f]{64}/);
  assert.ok(g('show', '--name-only', '--format=', 'HEAD').includes('src/reports/export.ts'));
});

test('apply --commit: si el pre-commit bloquea, se deshacen los cambios', async () => {
  const p = freshProject();
  initGit(p.root);
  mkdirSync(join(p.root, '.git', 'hooks'), { recursive: true });
  const hook = join(p.root, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, '#!/bin/sh\necho "bloqueado por hook" >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  const id = await approvedTask(p);
  decide(p.root, id, 'approved');
  await assert.rejects(() => applyProposal(p, id, { commit: true }), /commit falló/);
  assert.ok(!existsSync(join(p.root, 'src/reports/export.ts')));
});

test('apply --commit: solo los archivos del cambio; ni .guardian ni tus otros archivos', async () => {
  const p = freshProject();
  const g = initGit(p.root);
  // Un archivo tuyo sin guardar y los datos de .guardian: no deben entrar en el commit de Guardian.
  writeFileSync(join(p.root, 'NOTAS.md'), 'mis notas\n');
  const id = await approvedTask(p);
  decide(p.root, id, 'approved');
  const r = await applyProposal(p, id, { commit: true });
  assert.ok(r.commit);
  const files = g('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean);
  assert.ok(files.includes('src/reports/export.ts'));
  assert.ok(!files.some((f) => f.startsWith('.guardian/')), `sin .guardian: ${files.join(', ')}`);
  assert.ok(!files.includes('NOTAS.md'), 'lo tuyo sigue fuera del commit');
});
