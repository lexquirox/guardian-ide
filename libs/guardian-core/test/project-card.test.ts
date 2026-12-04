import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { projectCardSummary } from '../src/core/index.js';

test('tarjeta del proyecto: etapa, camino a producción y tiempo estimado sin escanear el código', () => {
  const root = mkdtempSync(join(tmpdir(), 'card-'));
  const g = join(root, '.guardian');
  mkdirSync(join(g, 'progress'), { recursive: true });
  mkdirSync(join(g, 'reports'), { recursive: true });
  mkdirSync(join(g, 'pentest'), { recursive: true });
  const item = (id: string, status: string) => ({ id, source: 'manual', title: id, status, createdAt: '', updatedAt: '' });
  writeFileSync(join(g, 'progress', 'progreso.json'), JSON.stringify({ version: 1, updatedAt: '', items: [item('a', 'done'), item('b', 'pending'), item('c', 'in-progress'), item('d', 'discarded')], log: [] }));
  writeFileSync(join(g, 'reports', 'produccion-2026-12-01.json'), JSON.stringify({ ready: false, score: 70, generatedAt: '2026-12-01', checks: [{ status: 'fail' }, { status: 'pass' }] }));
  writeFileSync(join(g, 'reports', 'adecuacion-2026-12-01.json'), JSON.stringify({ score: 80, findings: 5, createdAt: '2026-12-01', groups: [{}, {}] }));
  writeFileSync(join(g, 'pentest', 'pentest-2026-12-02.json'), JSON.stringify({ score: 60, createdAt: '2026-12-02', findings: [{ severity: 'alta' }, { severity: 'media' }] }));
  const s = projectCardSummary(root);
  assert.equal(s.stage, 'desarrollo');
  assert.deepEqual(s.progress, { closed: 1, total: 3, pct: 33 });
  assert.equal(s.production?.failing, 1);
  assert.equal(s.audit?.score, 80);
  assert.equal(s.pentest?.high, 1);
  // 2 pendientes × 35 + 1 alta × 60 + 1 media × 30 = 160 → redondeado a 15 min.
  assert.equal(s.remainingMinutes, 165);
  assert.equal(s.remainingItems, 4);
  assert.ok(s.lastActivity);
  assert.equal(projectCardSummary(root, { at: '2026-12-03', target: 'web' }).stage, 'publicada');
  assert.equal(projectCardSummary(mkdtempSync(join(tmpdir(), 'empty-'))).remainingMinutes, 0);
});
