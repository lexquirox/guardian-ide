import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectFinalReport } from '../src/core/final-report.js';

test('informe final: condición del proyecto, sin HTML inyectado', () => {
  const r = mkdtempSync(join(tmpdir(), 'mi-app-'));
  mkdirSync(join(r, '.guardian/reports'), { recursive: true });
  writeFileSync(join(r, '.guardian/reports/produccion-2026-12-16T10-00-00-000Z.json'), JSON.stringify({ generatedAt: '2026-12-16T10:00:00Z', ready: false, score: 40, checks: [{ title: 'Cabeceras <script>', status: 'fail', evidence: ['falta CSP'] }, { title: 'Build', status: 'pass' }] }));
  const rep = projectFinalReport(r, { reason: 'quitar', guardianVersion: '0.2.42' });
  assert.match(rep.html, /Informe final del proyecto/);
  assert.match(rep.html, /Cabeceras &lt;script&gt;/);
  assert.doesNotMatch(rep.html, /<script>/);
  assert.match(rep.html, /Tu código no se tocó/);
  assert.equal(rep.summary.stage, 'En desarrollo');
});
