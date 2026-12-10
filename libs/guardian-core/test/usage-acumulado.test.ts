import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { perCallUsage } from '../src/adapters/claude-code.js';
import { AuditLog, perCallItems, usageReport } from '../src/core/index.js';

const cum = (n: number, cost: number) => ({ provider: 'claude-code', model: 'claude-opus-5-5', inputTokens: 30 + n * 4, outputTokens: 1000 * n, cacheReadTokens: 100_000 * n, cacheWriteTokens: 50_000 * n, costUsd: cost });

test('Claude Code reanudado: el adaptador guarda el acumulado por sesión y devuelve solo la llamada', () => {
  const dir = mkdtempSync(join(tmpdir(), 'g-uso-'));
  const a = perCallUsage(dir, 'ses-1', cum(1, 2), false);
  assert.equal(a.costUsd, 2);
  assert.equal(a.perCall, true);
  const b = perCallUsage(dir, 'ses-1', cum(3, 5.5), true);
  assert.equal(b.costUsd, 3.5);
  assert.equal(b.outputTokens, 2000);
  assert.equal(b.cacheReadTokens, 200_000);
  // Otra sesión no se mezcla; sin sesión ya es por llamada.
  assert.equal(perCallUsage(dir, 'ses-2', cum(1, 1), true).costUsd, 1);
  assert.equal(perCallUsage(undefined, undefined, cum(1, 1), false).costUsd, 1);
});

test('informe: los registros viejos con el acumulado de la sesión se cuentan por llamada (sin tocar la auditoría)', () => {
  const root = mkdtempSync(join(tmpdir(), 'g-uso-'));
  const log = new AuditLog(join(root, 'audit.jsonl'));
  const rec = (n: number, cost: number) => ({ kind: 'chat', title: 'Corregir', ...cum(n, cost), costSource: 'proveedor' });
  log.append('model.usage', 'chat-1', rec(1, 2));
  log.append('model.usage', 'chat-1', rec(2, 2.5));
  log.append('model.usage', 'chat-1', rec(5, 9.4));
  // Una llamada nueva (ya por llamada) no se resta.
  log.append('model.usage', 'chat-1', { ...rec(1, 0.3), perCall: true });
  const items = perCallItems(log.readAll());
  assert.deepEqual(items.map((i) => i.costUsd), [2, 0.5, 6.9, 0.3]);
  assert.equal(items[2]!.corrected?.costUsd, 9.4);
  assert.equal(log.verify().ok, true);
});

test('informe: usageReport suma el costo real de la conversación', () => {
  const root = mkdtempSync(join(tmpdir(), 'g-uso-'));
  const { auditFile } = { auditFile: (r: string) => join(r, '.guardian', 'audit', 'audit.jsonl') };
  const log = new AuditLog(auditFile(root));
  for (const [n, c] of [[1, 2], [2, 2.5], [3, 4], [4, 6], [5, 9.4]] as const) log.append('model.usage', 'chat-1', { kind: 'chat', title: 'Corregir', ...cum(n, c), costSource: 'proveedor' });
  const r = usageReport(root);
  assert.equal(Math.round(r.totals.costUsd * 100) / 100, 9.4, 'el último acumulado, no la suma (23,9)');
});
