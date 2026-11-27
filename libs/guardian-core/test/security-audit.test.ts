import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { auditBaseDir, auditClaudeArgs, auditFixTask, auditPrompt, auditSummary, checkProduction, installAuditSkill, latestAuditSummary, listAuditRuns, loadProject, nextRunDir, readAuditRun, saveAuditSummary } from '../src/core/index.js';

const CONFIRMED = {
  verdict: 'confirmed', fingerprint: 'auth/idor/pedidos', title: 'Un cliente lee pedidos de otro', description: 'GET /pedidos/:id no filtra por dueño.',
  root_cause: 'La consulta usa solo el id.', intended_behavior: 'Solo el dueño ve su pedido.',
  trace: [{ kind: 'entrypoint', file: 'apps/api/src/pedidos.controller.ts', line: 12, scope: 'uno', description: 'Ruta' }, { kind: 'sink', file: 'apps/api/src/pedidos.service.ts', line: 30, scope: 'find', description: 'Consulta' }],
  evidence: [{ file: 'apps/api/src/pedidos.service.ts', line: 30, description: 'where id' }], conditions: [],
  execution: { attacker_perspective: 'cliente', payloads: ['x'], instructions: ['y'], observed_result: 'z' },
  remediation: { strategy: 'Filtrar por clienteId de la sesión.', code_changes: [{ file_name: 'apps/api/src/pedidos.service.ts', fixed_code: '...' }] },
  severity: { likelihood: { score: 'high', reason: 'r' }, impact: { score: 'high', reason: 'r' }, overall_severity: 'high' }, confidence: 'high',
};

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-audit-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

test('auditoría de seguridad: skill instalado fuera del proyecto, permisos mínimos y resultados', () => {
  const data = mkdtempSync(join(tmpdir(), 'guardian-data-'));
  const p = project();
  const skill = installAuditSkill(data);
  for (const f of ['SKILL.md', 'LICENSE', 'report-schema.json', 'validate-findings.cjs', 'validate-coverage-ledger.cjs', 'ORIGEN.md']) assert.ok(existsSync(join(skill, f)), f);
  const base = auditBaseDir(data, p.root);
  assert.ok(!base.startsWith(p.root), 'resultados fuera del proyecto');
  const run = nextRunDir(base);
  assert.equal(run.id, 'run-1');
  assert.equal(nextRunDir(base).id, 'run-2');

  const args = auditClaudeArgs({ target: p.root, outputDir: run.dir, skillDir: skill });
  assert.ok(args.includes('dontAsk'));
  assert.ok(args.includes(`Write(/${run.dir}/**)`));
  assert.ok(args.includes(`Write(/${p.root}/**)`) && args.indexOf(`Write(/${p.root}/**)`) > args.indexOf('--disallowedTools'), 'el proyecto no se puede escribir');
  assert.ok(!args.some((a) => /^Bash\((npm|npx|node \*|sh|bash)/.test(a)), 'sin ejecutar código del proyecto');
  const prompt = auditPrompt({ target: p.root, outputDir: run.dir, skillDir: skill, profile: 'quick', priorRuns: [] });
  assert.match(prompt, /NO ejecutes código del proyecto/);
  assert.match(prompt, /Profile: quick/);

  writeFileSync(join(run.dir, 'run-metadata.json'), JSON.stringify({ run_status: 'complete', profile: 'quick', source_ref: 'abc123' }));
  writeFileSync(join(run.dir, 'architecture.md'), '# Arquitectura');
  writeFileSync(join(run.dir, 'coverage-ledger.json'), JSON.stringify([{ status: 'covered' }, { status: 'covered' }, { status: 'deferred' }]));
  writeFileSync(join(run.dir, 'findings.json'), JSON.stringify([CONFIRMED, { verdict: 'needs_validation', fingerprint: 'cfg/cors', title: 'CORS en producción', description: 'd', claimed_root_cause: 'c', trace: [], evidence: [], blockers: ['Configuración del proxy'], validation_plan: 'Revisar nginx' }, { verdict: 'rejected', fingerprint: 'x', title: 'Falso', description: 'd', claimed_root_cause: 'c', trace: [], evidence: [], reason: 'Hay guard' }]));
  writeFileSync(join(run.dir, 'REPORT.md'), '# Reporte');
  const r = readAuditRun(run.dir);
  assert.equal(r.status, 'complete');
  assert.deepEqual([r.counts.confirmed, r.counts.needsValidation, r.counts.rejected], [1, 1, 1]);
  assert.equal(r.counts.bySeverity.high, 1);
  assert.equal(r.coverage.total, 3);
  assert.equal(r.phases.find((x) => x.id === 'reporte')!.done, true);
  assert.equal(listAuditRuns(base)[0]!.id, 'run-2');

  const task = auditFixTask(r.findings[0]!);
  assert.match(task, /# Seguridad: Un cliente lee pedidos de otro/);
  assert.match(task, /prueba de regresión/);

  // Producción: sin auditoría → aviso; con un alto confirmado → bloquea.
  const status = (id: string) => checkProduction(p, { save: false }).checks.find((c) => c.id === id)!.status;
  assert.equal(status('PROD-SECURITY-AUDIT'), 'warn');
  const sum = auditSummary(r);
  assert.ok(!JSON.stringify(sum).includes('payloads') && !JSON.stringify(sum).includes('observed_result'), 'el resumen del repositorio no lleva cómo explotarlo');
  saveAuditSummary(p.root, sum);
  assert.equal(latestAuditSummary(p.root)!.runId, 'run-1');
  assert.equal(status('PROD-SECURITY-AUDIT'), 'fail');
  mkdirSync(join(p.root, '.guardian', 'reports'), { recursive: true });
  saveAuditSummary(p.root, { ...sum, at: new Date(Date.now() + 1000).toISOString(), counts: { ...sum.counts, confirmed: 0, needsValidation: 0, bySeverity: { ...sum.counts.bySeverity, high: 0 } }, confirmed: [], needsValidation: [] });
  assert.equal(status('PROD-SECURITY-AUDIT'), 'pass');
});
