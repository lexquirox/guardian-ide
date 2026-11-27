import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AuditLog } from '../src/core/index.js';

test('auditoría: varias instancias intercaladas no rompen la cadena', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'guardian-audit-')), 'audit.jsonl');
  const a = new AuditLog(file);
  const b = new AuditLog(file);
  a.append('task.received', 't1', { task: 'x' });
  b.append('chat.message', 'c1', {});
  a.append('proposal.pending', 't1', {}); // antes usaba el hash guardado en memoria → cadena rota
  b.append('file.saved', 'f', {});
  assert.equal(a.verify().ok, true);
});

test('auditoría: repara enlaces rotos por concurrencia, pero no contenido alterado', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'guardian-audit-')), 'audit.jsonl');
  const log = new AuditLog(file);
  log.append('task.received', 't1', { task: 'x' });
  log.append('proposal.pending', 't1', { proposalHash: 'h' });
  // Simula el fallo antiguo: un evento escrito con un prevHash viejo.
  const lines = readFileSync(file, 'utf8').trim().split('\n');
  const first = JSON.parse(lines[0]!);
  const stale = new AuditLog(join(mkdtempSync(join(tmpdir(), 'x-')), 'a.jsonl'));
  const ghost = stale.append('chat.message', 'c1', { n: 1 }); // prevHash = génesis (como una escritura concurrente)
  writeFileSync(file, `${lines.join('\n')}\n${JSON.stringify(ghost)}\n`);
  void first;
  assert.equal(log.verify().ok, false);
  const r = log.repair();
  assert.equal(r.repaired, true);
  assert.deepEqual(r.relinked, [3]);
  assert.equal(log.verify().ok, true);
  assert.equal(log.readAll().at(-1)?.type, 'audit.repaired');
  assert.equal(log.readAll().find((e) => e.type === 'proposal.pending')?.taskId, 't1');

  // Contenido alterado → no se repara.
  const text = readFileSync(file, 'utf8').replace('"task":"x"', '"task":"y"');
  writeFileSync(file, text);
  assert.throws(() => log.repair(), /contenido alterado/);
});
