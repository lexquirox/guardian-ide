import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildStrategicReport } from '@guardian/core';
import { migrate, openDatabase, PgAuditStore, proposals } from '../src/index.js';

test('PGlite en disco: migra, persiste y reabre', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'gdb-')), 'pgdata');
  const a = await openDatabase({ mode: 'local', dataDir: dir });
  assert.deepEqual(await migrate(a), ['0001_guardian_base.sql']);
  await new PgAuditStore(a).append('task.received', 't1', { task: 'hola' });
  await a.close();

  const b = await openDatabase({ mode: 'local', dataDir: dir });
  assert.deepEqual(await migrate(b), [], 'no repite migraciones');
  const store = new PgAuditStore(b);
  assert.equal((await store.readAll()).length, 1);
  assert.equal((await store.verify()).ok, true);
  await b.close();
});

test('la base rechaza UPDATE, DELETE y TRUNCATE en la auditoría', async () => {
  const d = await openDatabase({ mode: 'local' });
  await migrate(d);
  const store = new PgAuditStore(d);
  await store.append('task.received', 't1', { task: 'x' });
  await assert.rejects(d.exec(`UPDATE audit_events SET data = '{}'::jsonb`), /solo anexar/);
  await assert.rejects(d.exec('DELETE FROM audit_events'), /solo anexar/);
  await assert.rejects(d.exec('TRUNCATE audit_events'), /solo anexar/);
  assert.equal((await store.readAll()).length, 1);
  await d.close();
});

test('la base rechaza eventos que rompen la cadena', async () => {
  const d = await openDatabase({ mode: 'local' });
  await migrate(d);
  await new PgAuditStore(d).append('task.received', 't1', {});
  await assert.rejects(
    d.query(
      `INSERT INTO audit_events (id, ts, type, task_id, data, prev_hash, hash) VALUES (gen_random_uuid(), 'x', 'task.received', 't2', '{}', $1, $2)`,
      ['0'.repeat(64), 'f'.repeat(64)],
    ),
    /cadena de auditoría rota/,
  );
  await d.close();
});

test('append concurrente mantiene la cadena íntegra', async () => {
  const d = await openDatabase({ mode: 'local' });
  await migrate(d);
  const store = new PgAuditStore(d);
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.append('model.attempt', `t${i % 3}`, { attempt: i })));
  const v = await store.verify();
  assert.equal(v.ok, true);
  assert.equal(v.entries, 20);
  await d.close();
});

test('Drizzle consulta y el historial estratégico funciona sobre la base', async () => {
  const d = await openDatabase({ mode: 'local' });
  await migrate(d);
  const store = new PgAuditStore(d);
  await store.append('task.received', 'abc', { task: 'Crear reporte', files: [] });
  await store.append('proposal.pending', 'abc', {
    proposal: { plan: 'p', reasoning: 'r', businessImpact: 'b', rulesAffected: [], securityRisks: [], changes: [], tests: [], securityChecklist: [], requiresApproval: false },
    uncoveredFiles: ['src/reports/x.ts'],
    controls: [{ id: 'SEC-INPUT', title: 'Validación', reason: 'siempre', status: 'cumple', evidence: 'dto' }],
  });
  const report = buildStrategicReport(await store.readAll(), [], [{ id: 'SEC-INPUT', title: 'Validación', requirements: ['x'] }]);
  assert.equal(report.totals.tasks, 1);
  assert.equal(report.byControl[0]?.cumple, 1);
  assert.equal(report.uncoveredZones[0]?.folder, 'src/reports');

  const rows = await (d.db as any).select().from(proposals);
  assert.deepEqual(rows, []);
  await d.close();
});

test('modo servidor exige TLS para hosts remotos', async () => {
  await assert.rejects(
    openDatabase({ mode: 'server', host: 'db.ejemplo.com', database: 'g', user: 'u', password: 'p' }),
    /exige TLS/,
  );
});

test('rol de servidor: guardian_app solo puede leer y anexar la auditoría', async () => {
  const { applyServerRoles } = await import('../src/index.js');
  const d = await openDatabase({ mode: 'local' });
  await migrate(d);
  await new PgAuditStore(d).append('task.received', 't1', {});
  await applyServerRoles(d, 'una-clave-larga-de-prueba');
  await d.exec('SET ROLE guardian_app');
  await new PgAuditStore(d).append('task.received', 't2', {});
  await assert.rejects(d.exec('ALTER TABLE audit_events DISABLE TRIGGER audit_events_no_update'), /must be owner|permiso|permission/i);
  await assert.rejects(d.exec('DROP TABLE audit_events'), /must be owner|permiso|permission/i);
  await assert.rejects(d.exec('CREATE TABLE x (a int)'), /permission|permiso/i);
  await d.exec('RESET ROLE');
  await assert.rejects(applyServerRoles(d, 'corta'), /16 caracteres/);
  await d.close();
});
