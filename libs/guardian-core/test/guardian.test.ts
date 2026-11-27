import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AuditLog,
  auditFile,
  buildStrategicReport,
  checkProposal,
  decide,
  filterContext,
  listPending,
  loadProject,
  matchesAny,
  redactSecrets,
  renderReportMarkdown,
  runTask,
  scanFile,
  type LlmProvider,
} from '../src/core/index.js';
import { createGateway } from '../src/gateway/server.js';

function freshProject() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

const FAKE_KEY = 'sk-ant-api03-' + 'A'.repeat(40);

function proposal(over: Record<string, unknown> = {}) {
  return JSON.stringify({
    plan: 'Agregar validación del límite diario en el servicio de pagos',
    reasoning: 'El límite debe validarse en el servidor según BR-014',
    businessImpact: 'Evita que clientes superen su plan; reduce riesgo de fraude',
    rulesAffected: ['BR-014-LIMITES-TRANSACCION'],
    securityRisks: [{ risk: 'Condición de carrera en transacciones simultáneas', mitigation: 'Bloqueo por cliente en la transacción de BD' }],
    changes: [
      {
        file: 'src/payments/limits.service.ts',
        action: 'modify',
        content: 'export class LimitsService { canTransact(a: number, b: number, c: number) { return a + b <= c; } }',
        explanation: 'Validación en servidor',
      },
      {
        file: 'src/payments/limits.service.spec.ts',
        action: 'create',
        content: "import { LimitsService } from './limits.service';\nit('respeta el límite', () => { expect(new LimitsService().canTransact(1, 2, 3)).toBe(true); });",
        explanation: 'Prueba de la regla BR-014',
      },
    ],
    tests: [{ file: 'src/payments/limits.service.spec.ts', covers: ['BR-014-LIMITES-TRANSACCION'] }],
    securityChecklist: [
      { control: 'SEC-INPUT', status: 'cumple', evidence: 'Los montos llegan validados por el DTO con class-validator' },
      { control: 'SEC-ERRORS', status: 'cumple', evidence: 'No se devuelven errores internos al cliente' },
      { control: 'SEC-SECRETS', status: 'cumple', evidence: 'No se usan secretos en este archivo' },
    ],
    requiresApproval: true,
    ...over,
  });
}

class ScriptedProvider implements LlmProvider {
  calls: { system: string; messages: { role: string; content: string }[] }[] = [];
  constructor(private readonly responses: string[]) {}
  async complete(req: { system: string; messages: { role: 'user' | 'assistant'; content: string }[] }) {
    this.calls.push({ system: req.system, messages: [...req.messages] });
    return this.responses[Math.min(this.calls.length - 1, this.responses.length - 1)] as string;
  }
}

test('globs: .env bloquea en cualquier carpeta', () => {
  assert.ok(matchesAny('apps/api/.env', ['.env']));
  assert.ok(matchesAny('.env.local', ['.env.*']));
  assert.ok(matchesAny('src/payments/x/y.ts', ['src/payments/**']));
  assert.ok(!matchesAny('src/paymentsx/y.ts', ['src/payments/**']));
});

test('contexto: oculta .env, rutas peligrosas y secretos antes de llegar al modelo', () => {
  const p = freshProject();
  const ctx = filterContext(`usa esta key ${FAKE_KEY}`, [
    { path: '.env', content: 'DB=postgres://u:p@h/db' },
    { path: '../../etc/passwd', content: 'x' },
    { path: 'src/db.ts', content: 'const url = "postgres://admin:SuperSecreta1@db.local:5432/app";' },
  ], p.policy);
  assert.deepEqual(ctx.files.map((f) => f.path), ['src/db.ts']);
  assert.equal(ctx.removedFiles.length, 2);
  assert.ok(!ctx.task.includes(FAKE_KEY));
  assert.ok(!ctx.files[0]!.content.includes('SuperSecreta1'));
  assert.ok(ctx.redactions.length >= 2);
});

test('escaneo: detecta secretos, eval y SQL interpolado', () => {
  const p = freshProject();
  const v = scanFile('src/a.ts', `const k = "${FAKE_KEY}";\neval(x);\ndb.query(\`select * from u where id=\${id}\`)`, p.policy);
  const codes = v.map((x) => x.code);
  assert.ok(codes.includes('secreto-detectado'));
  assert.ok(codes.includes('patron-bloqueado:eval'));
  assert.ok(codes.includes('control:SEC-SQLI'));
  assert.ok(!JSON.stringify(v).includes(FAKE_KEY), 'nunca se devuelve el valor del secreto');
});

test('propuesta válida pasa; marca aprobación reforzada', () => {
  const p = freshProject();
  const r = checkProposal(proposal(), p.policy, p.rules);
  assert.deepEqual(r.violations, []);
  assert.equal(r.approvalLevel, 'elevated');
});

test('propuesta que toca una regla sin declararla ni testearla se rechaza', () => {
  const p = freshProject();
  const r = checkProposal(proposal({ rulesAffected: [], tests: [] }), p.policy, p.rules);
  assert.ok(r.violations.some((v) => v.code === 'regla-no-declarada'));
  const r2 = checkProposal(proposal({ tests: [] }), p.policy, p.rules);
  assert.ok(r2.violations.some((v) => v.code === 'test-faltante'));
});

test('propuesta que intenta crear un .env se rechaza', () => {
  const p = freshProject();
  const r = checkProposal(
    proposal({ changes: [{ file: 'config/.env', action: 'create', content: 'A=1', explanation: 'config' }] }),
    p.policy,
    p.rules,
  );
  assert.ok(r.violations.some((v) => v.code === 'ruta-prohibida'));
});

test('archivos fuera de reglas quedan identificados', () => {
  const p = freshProject();
  const r = checkProposal(
    proposal({
      changes: [
        ...JSON.parse(proposal()).changes,
        { file: 'src/reports/export.ts', action: 'create', content: 'export const x = 1;', explanation: 'reporte' },
      ],
    }),
    p.policy,
    p.rules,
  );
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.uncoveredFiles, ['src/reports/export.ts']);
});

test('pipeline: rechaza, devuelve el motivo al modelo y acepta la corrección', async () => {
  const p = freshProject();
  const bad = proposal({ changes: [{ file: 'src/x.ts', action: 'create', content: 'eval(a)', explanation: 'prueba de eval' }] });
  const provider = new ScriptedProvider(['no es json', bad, '```json\n' + proposal() + '\n```']);
  const r = await runTask(p, provider, 'Valida el límite diario', [
    { path: 'src/payments/limits.service.ts', content: readFileSync(join(p.root, 'src/payments/limits.service.ts'), 'utf8') },
  ]);
  assert.equal(r.status, 'pending_approval');
  assert.equal(r.attempts, 3);
  assert.ok(provider.calls[0]!.system.includes('BR-014-LIMITES-TRANSACCION'), 'inyecta la regla afectada');
  assert.ok(provider.calls[2]!.messages.at(-1)!.content.includes('patron-bloqueado:eval'), 'devuelve el motivo del rechazo');
  assert.equal(listPending(p.root).length, 1);
});

test('pipeline: si nunca corrige, Guardian rechaza', async () => {
  const p = freshProject();
  const r = await runTask(p, new ScriptedProvider(['nada']), 'tarea', []);
  assert.equal(r.status, 'rejected_by_guardian');
});

test('auditoría + historial estratégico + detección de alteraciones', async () => {
  const p = freshProject();
  const withExtra = proposal({
    changes: [
      ...JSON.parse(proposal()).changes,
      { file: 'src/reports/export.ts', action: 'create', content: 'export const x = 1;', explanation: 'reporte' },
    ],
  });
  const r = await runTask(p, new ScriptedProvider([withExtra]), 'Límite diario + reporte', []);
  assert.equal(r.status, 'pending_approval');
  decide(p.root, r.taskId, 'approved', 'Ok, revisado el test');
  await runTask(p, new ScriptedProvider(['x']), 'Tarea que falla', []);

  const log = new AuditLog(auditFile(p.root));
  assert.equal(log.verify().ok, true);

  const report = buildStrategicReport(log.readAll(), p.rules);
  assert.equal(report.totals.tasks, 2);
  assert.equal(report.totals.approved, 1);
  assert.equal(report.totals.rejectedByGuardian, 1);
  assert.equal(report.byRule.find((b) => b.id === 'BR-014-LIMITES-TRANSACCION')!.approved, 1);
  assert.equal(report.uncoveredZones[0]!.folder, 'src/reports');
  const md = renderReportMarkdown(report);
  assert.ok(md.includes('Zonas fuera de las reglas'));
  assert.ok(md.includes('Impacto en el negocio'));

  // Alterar una línea rompe la cadena
  const file = auditFile(p.root);
  const lines = readFileSync(file, 'utf8').split('\n');
  const i = lines.findIndex((l) => l.includes('Límite diario'));
  assert.ok(i >= 0);
  lines[i] = lines[i]!.replace('Límite diario', 'Otra cosa');
  writeFileSync(file, lines.join('\n'));
  assert.equal(new AuditLog(file).verify().ok, false);
});

test('gateway: exige token y host local', async () => {
  const p = freshProject();
  const app = createGateway(p, new ScriptedProvider([proposal()]), 'token-de-prueba');
  const host = `127.0.0.1:${p.config.server.port}`;
  const noToken = await app.inject({ method: 'GET', url: '/v1/guardian/pending', headers: { host } });
  assert.equal(noToken.statusCode, 401);
  const badHost = await app.inject({ method: 'GET', url: '/v1/guardian/pending', headers: { host: 'evil.com', 'x-guardian-token': 'token-de-prueba' } });
  assert.equal(badHost.statusCode, 403);
  const ok = await app.inject({
    method: 'POST',
    url: '/v1/guardian/task',
    headers: { host, 'x-guardian-token': 'token-de-prueba' },
    payload: { task: 'Valida el límite', files: [] },
  });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().status, 'pending_approval');
  const hist = await app.inject({ method: 'GET', url: '/v1/guardian/history?format=markdown', headers: { host, 'x-guardian-token': 'token-de-prueba' } });
  assert.ok(hist.body.includes('Historial estratégico'));

  const pol = await app.inject({ method: 'GET', url: '/v1/guardian/policy', headers: { host, 'x-guardian-token': 'token-de-prueba' } });
  assert.equal(pol.statusCode, 200);
  assert.ok(Array.isArray(pol.json().securityControls));
  const polNoToken = await app.inject({ method: 'GET', url: '/v1/guardian/policy', headers: { host } });
  assert.equal(polNoToken.statusCode, 401);

  const ver = await app.inject({ method: 'GET', url: '/v1/guardian/audit/verify', headers: { host, 'x-guardian-token': 'token-de-prueba' } });
  assert.equal(ver.statusCode, 200);
  assert.equal(ver.json().ok, true);
  const verNoToken = await app.inject({ method: 'GET', url: '/v1/guardian/audit/verify', headers: { host } });
  assert.equal(verNoToken.statusCode, 401);
  await app.close();
});

test('redacción no deja el secreto', () => {
  const r = redactSecrets(`password: "Mi$uperClave2026"`);
  assert.ok(!r.text.includes('Mi$uperClave2026'));
});

test('init: prepara un proyecto Angular existente sin tocar su código', async () => {
  const { initProject, detectStack, loadProject } = await import('../src/core/index.js');
  const { mkdtempSync, writeFileSync, readFileSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'ng-'));
  writeFileSync(join(dir, 'angular.json'), '{}');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { '@angular/core': '^22.0.0' } }));
  writeFileSync(join(dir, '.gitignore'), 'node_modules/');
  writeFileSync(join(dir, 'main.ts'), 'console.log(1)');
  assert.deepEqual(detectStack(dir), ['angular']);
  const r = initProject(dir);
  assert.equal(r.created, true);
  assert.equal(readFileSync(join(dir, 'main.ts'), 'utf8'), 'console.log(1)', 'el código no se toca');
  const gi = readFileSync(join(dir, '.gitignore'), 'utf8');
  assert.ok(gi.startsWith('node_modules/\n') && gi.includes('.guardian/audit/'));
  const p = loadProject(dir);
  assert.equal(p.rules.length, 0);
  assert.equal(p.design, undefined, 'sin design.yaml no se valida diseño');
  assert.ok(p.policy.securityControls.length > 5);
  assert.ok(existsSync(join(dir, '.guardian', 'templates', 'negocios.yaml')));
  // Idempotente
  assert.equal(initProject(dir).created, false);
  assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), gi);
});

test('excepciones: solo con motivo, y la IA no puede añadirlas', async () => {
  const p = freshProject();
  const withReason = `// guardian-ignore SEC-XSS — contenido sanitizado por DOMPurify en la línea anterior\nel.innerHTML = limpio;`;
  assert.deepEqual(scanFile('src/a.ts', withReason, p.policy).filter((v) => v.code === 'control:SEC-XSS'), []);
  const noReason = `// guardian-ignore SEC-XSS\nel.innerHTML = x;`;
  assert.equal(scanFile('src/a.ts', noReason, p.policy).filter((v) => v.code === 'control:SEC-XSS').length, 1, 'sin motivo no vale');
  const other = `// guardian-ignore SEC-CORS — motivo suficientemente largo\nel.innerHTML = x;`;
  assert.equal(scanFile('src/a.ts', other, p.policy).filter((v) => v.code === 'control:SEC-XSS').length, 1, 'solo ignora el control indicado');
  const r = checkProposal(proposal({ changes: [{ file: 'src/reports/x.ts', action: 'create', content: withReason, explanation: 'intento de la IA' }] }), p.policy, p.rules);
  assert.ok(r.violations.some((v) => v.code === 'excepcion-reservada'));
});

test('shell-exec solo apunta a child_process; SQL .exec con interpolación lo bloquea SEC-SQLI', () => {
  const p = freshProject();
  const codes = (c: string) => scanFile('src/a.ts', c, p.policy).map((v) => v.code);
  assert.ok(codes("exec(`rm -rf ${dir}`)").includes('patron-bloqueado:shell-exec'));
  assert.ok(codes("cp.execSync(`ls ${d}`)").includes('patron-bloqueado:shell-exec'));
  assert.ok(!codes('await db.exec(`CREATE TABLE x (a int)`)').includes('patron-bloqueado:shell-exec'));
  assert.ok(codes("await db.exec(`INSERT INTO t VALUES ('${v}')`)").includes('control:SEC-SQLI'));
});
