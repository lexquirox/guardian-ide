import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkProposal, relatedWork, workKind, workLedger, workStatus } from '../src/core/index.js';

function root() {
  const r = mkdtempSync(join(tmpdir(), 'g-work-'));
  mkdirSync(join(r, '.guardian', 'pending'), { recursive: true });
  mkdirSync(join(r, '.guardian', 'runs', 'jobs'), { recursive: true });
  return r;
}
const rec = (r: string, id: string, task: string, extra: Record<string, unknown>) =>
  writeFileSync(join(r, '.guardian', 'pending', `${id}.json`), JSON.stringify({ taskId: id, task, createdAt: '2026-12-14T10:00:00Z', status: 'pending', proposal: { changes: [] }, ...extra }));

test('el mismo trabajo desde otra sección se reconoce (mismo tipo y mismos archivos)', () => {
  const r = root();
  // Pase a producción lanzó las pruebas de users.controller.ts y la propuesta espera aprobación.
  rec(r, 't1', '# Pase a producción: pruebas de src/users/users.controller.ts\n\nEscribe las pruebas e2e que faltan…', { proposal: { changes: [{ file: 'test/users.e2e-spec.ts' }] } });
  // Adecuación sugiere lo mismo con otro texto.
  const adec = '# Adecuación: Endpoints sin pruebas que los llamen\n\n## Archivos\n- src/users/users.controller.ts';
  const s = workStatus(r, [adec])[adec];
  assert.equal(s?.state, 'por-aprobar');
  assert.equal(s?.related, true);
  // Otro tipo de trabajo sobre el mismo archivo no cuenta.
  const sec = '# Adecuación: Autorización por recurso\n\n- src/users/users.controller.ts: permisos';
  assert.equal(workStatus(r, [sec])[sec], null);
});

test('tareas en marcha cuentan; las huérfanas (más de 3 h) no; rechazadas o revertidas tampoco', () => {
  const r = root();
  const task = 'Renumera las migraciones de migrations/0102_a.sql con números únicos';
  writeFileSync(join(r, '.guardian', 'runs', 'jobs', 'j1.json'), JSON.stringify({ id: 'j1', title: 'x', status: 'running', startedAt: new Date().toISOString(), task }));
  writeFileSync(join(r, '.guardian', 'runs', 'jobs', 'j2.json'), JSON.stringify({ id: 'j2', title: 'y', status: 'running', startedAt: '2026-01-01T00:00:00Z', task: 'otra cosa vieja con migrations/0001_x.sql' }));
  rec(r, 't2', task, { status: 'rejected' });
  rec(r, 't3', task, { status: 'approved', applied: { at: '2026-12-14T11:00:00Z' }, rolledBackAt: '2026-12-14T12:00:00Z' });
  const l = workLedger(r);
  assert.deepEqual(l.map((w) => w.id), ['j1']);
  assert.equal(relatedWork(l, task)?.state, 'en-curso');
});

test('«ya estaba hecho» aprobado queda como ya-cumplida', () => {
  const r = root();
  rec(r, 't4', 'Agrega índice a reports.school_id en db/migrations/0101_x.sql', { status: 'approved', applied: { at: '2026-12-14T11:00:00Z', files: [] }, proposal: { changes: [], alreadyDone: { evidence: 'El índice ya existe en 0101', files: ['db/migrations/0101_x.sql'] } } });
  assert.equal(workLedger(r)[0]!.state, 'ya-cumplida');
  assert.equal(workKind('Agrega índice a reports'), 'base-de-datos');
});

test('propuesta sin cambios: con alreadyDone y evidencia real no se rechaza; sin ella sí', () => {
  const base = { plan: 'plan de prueba', reasoning: 'razonamiento', businessImpact: 'ninguno real', rulesAffected: [], securityRisks: [], changes: [], tests: [], securityChecklist: [], requiresApproval: false };
  const policy = { directives: [], forbiddenPaths: [], blockedPatterns: [], securityControls: [], requiredChecklist: [] } as never;
  const read = (f: string) => (f === 'src/a.ts' ? 'x' : undefined);
  const ok = checkProposal(JSON.stringify({ ...base, alreadyDone: { evidence: 'src/a.ts ya valida el correo en la línea 10', files: ['src/a.ts'] } }), policy, [], undefined, { readFile: read });
  assert.ok(!ok.violations.some((v) => v.code === 'sin-cambios' || v.code === 'ya-hecho-sin-evidencia'), JSON.stringify(ok.violations));
  const fake = checkProposal(JSON.stringify({ ...base, alreadyDone: { evidence: 'src/b.ts ya valida el correo en la línea 10', files: ['src/b.ts'] } }), policy, [], undefined, { readFile: read });
  assert.ok(fake.violations.some((v) => v.code === 'ya-hecho-sin-evidencia'));
  const none = checkProposal(JSON.stringify(base), policy, [], undefined, { readFile: read });
  assert.ok(none.violations.some((v) => v.code === 'sin-cambios'));
});

test('el tipo sale del título: «Autorización por recurso» no es «pruebas» aunque el texto las mencione', () => {
  assert.equal(workKind('# Adecuación: Autenticación y autorización por recurso\n\n- Incluye pruebas si tocas reglas de negocio.'), 'seguridad');
  assert.equal(workKind('# Adecuación: Endpoints protegidos sin prueba 401/403\n\n- ...'), 'pruebas');
});
