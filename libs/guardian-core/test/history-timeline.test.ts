import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildHistoryTimeline, taskTitle, type AuditEntry } from '../src/core/index.js';

let n = 0;
const e = (type: string, taskId: string, data: unknown): AuditEntry =>
  ({ id: String(++n), ts: `2026-11-20T10:00:${String(n).padStart(2, '0')}.000Z`, type, taskId, data, prevHash: '', hash: '' }) as AuditEntry;

const proposal = {
  plan: 'Proteger el panel de admin',
  reasoning: 'r',
  businessImpact: 'Solo admins',
  rulesAffected: [],
  securityRisks: [{ risk: 'Cerrar ruta pública', mitigation: 'Prueba 200' }],
  changes: [
    { file: 'src/app/core/admin/admin.service.ts', action: 'modify', explanation: 'Tipado', content: 'x' },
    { file: 'src/app/core/admin/guard.ts', action: 'create', explanation: 'Guard', content: 'x' },
  ],
  tests: [],
  securityChecklist: [],
  requiresApproval: true,
  followUps: [{ title: 'Registrar auditoría en el API PHP', task: 'xxxxxxxxxxxx', check: [] }],
};

test('historial legible: separa lo que hizo la IA, Guardian y tú, con archivos y contexto', () => {
  const t = buildHistoryTimeline(
    [
      e('task.received', 't1', { task: '# Adecuación: Admin\n\ndetalle', files: ['src/app/core/admin/admin.service.ts'] }),
      e('context.filtered', 't1', { autoAttached: ['src/app/app.routes.ts'], skipped: ['src/x.ts'], removedFiles: [{ path: '.env', reason: 'secreto' }], redactions: [{ where: 'a', id: 'k', count: 2 }], promptKb: 42 }),
      e('model.attempt', 't1', { attempt: 1, ms: 20_000, violations: [{ code: 'design:color', message: 'hex', file: 'a.ts' }] }),
      e('model.attempt', 't1', { attempt: 2, ms: 15_000, violations: [] }),
      e('proposal.pending', 't1', { proposal, uncoveredFiles: ['src/app/core/admin/guard.ts'], controls: [{ id: 'SEC-AUTHZ', title: 'Authz', status: 'cumple', evidence: 'guard' }, { id: 'SEC-AUDIT-TRAIL', title: 'Audit', status: 'riesgo-aceptado', evidence: 'en el PHP' }] }),
      e('proposal.approved', 't1', { note: 'dale' }),
      e('proposal.applied', 't1', { files: ['src/app/core/admin/admin.service.ts'], commit: 'abcdef123456' }),
      e('file.saved', 'src/main.ts', { saved: true, source: 'editor' }),
      e('terminal.command', 'terminal', { phase: 'start', command: 'npm test' }),
      e('terminal.command', 'terminal', { phase: 'exit', command: 'npm test', code: 1, durationMs: 1500 }),
    ],
    [],
  );
  const task = t.tasks[0]!;
  assert.equal(task.title, 'Adecuación: Admin');
  assert.equal(task.outcome, 'applied');
  assert.equal(task.aiMs, 35_000);
  assert.deepEqual(task.context.autoAttached, ['src/app/app.routes.ts']);
  assert.equal(task.context.redactions, 2);
  assert.deepEqual(task.files.map((f) => [f.file, f.applied]), [['src/app/core/admin/admin.service.ts', true], ['src/app/core/admin/guard.ts', false]]);
  assert.deepEqual(task.steps.map((s) => s.actor), ['tu', 'guardian', 'ia', 'guardian', 'ia', 'guardian', 'tu', 'tu']);
  assert.equal(task.rejected[0]!.violations[0]!.code, 'design:color');
  assert.deepEqual(task.ai?.followUps, ['Registrar auditoría en el API PHP']);
  assert.equal(t.acceptedRisks[0]!.control, 'SEC-AUDIT-TRAIL');
  assert.deepEqual(t.manual.map((m) => [m.kind, m.ok]), [['terminal', false], ['archivo', true]], 'solo el final del comando y el más reciente primero');
});

test('título de la tarea: primera línea sin marcas y acotada', () => {
  assert.equal(taskTitle('\n## **Hola** mundo\nresto'), 'Hola mundo');
  assert.equal(taskTitle('a'.repeat(200)).length, 118);
});
