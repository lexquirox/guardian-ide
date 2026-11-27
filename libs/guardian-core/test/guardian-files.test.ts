import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRule, findFiles, findRuleFile, guardianConfigFiles, isGuardianEditable, listTree, loadProject, readWorkspaceFile, writeWorkspaceFile, yamlKeyLine } from '../src/core/index.js';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-gf-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

test('configuración editable por la persona; nunca auditoría, secretos ni pendientes', () => {
  assert.equal(isGuardianEditable('.guardian/rules/BR-001.yaml'), true);
  assert.equal(isGuardianEditable('.guardian/policies/security.yaml'), true);
  assert.equal(isGuardianEditable('.guardian/benchmark.yaml'), true);
  assert.equal(isGuardianEditable('.guardian/skills/x.yaml'), true);
  for (const p of ['.guardian/secrets.map', '.guardian/audit/log.jsonl', '.guardian/pending/a.json', '.guardian/backups/x.ts', '.guardian/benchmarks/runs/a.json', 'src/a.ts']) assert.equal(isGuardianEditable(p), false, p);
});

test('el editor abre y guarda la política (prohibida para la IA), la valida y la audita', () => {
  const p = project();
  const f = readWorkspaceFile(p, '.guardian/policies/security.yaml');
  const ok = writeWorkspaceFile(p, '.guardian/policies/security.yaml', `${f.content}\n# comentario de la persona\n`, { expectedHash: f.hash });
  assert.equal(ok.saved, true, ok.blocked);
  // YAML que deja el proyecto inválido: no se guarda y el archivo queda como estaba.
  const before = readFileSync(join(p.root, '.guardian/policies/security.yaml'), 'utf8');
  const bad = writeWorkspaceFile(p, '.guardian/policies/security.yaml', 'securityControls:\n  - id: MAL\n');
  assert.equal(bad.saved, false);
  assert.match(bad.blocked!, /inválida/);
  assert.equal(readFileSync(join(p.root, '.guardian/policies/security.yaml'), 'utf8'), before);
  const audit = readFileSync(join(p.root, '.guardian/audit/audit.jsonl'), 'utf8');
  assert.match(audit, /policy\.updated/);
  // Lo que sigue protegido para el editor.
  assert.equal(writeWorkspaceFile(p, '.guardian/secrets.map', 'X=1').saved, false);
  assert.throws(() => readWorkspaceFile(p, '.guardian/audit/audit.jsonl'));
  assert.ok(!listTree(p, '.guardian').find((e) => e.name === 'policies')?.locked);
});

test('reglas de negocio: crear desde plantilla, encontrar por id y listar', () => {
  const p = project();
  const r = createRule(p, { title: 'Límite de crédito por cliente', criticality: 'high' });
  assert.match(r.id, /^BR-\d{3}-LIMITE-DE-CREDITO-POR-CLIENTE$/);
  assert.ok(loadProject(p.root).rules.some((x) => x.id === r.id), 'la plantilla es una regla válida');
  assert.throws(() => createRule(loadProject(p.root), { title: 'Otra', id: '14' }), /Ya existe/);
  assert.equal(findRuleFile(p.root, 'BR-014'), '.guardian/rules/BR-014-LIMITES-TRANSACCION.yaml');
  const groups = guardianConfigFiles(p.root);
  assert.ok(groups[0]!.files.length >= 3);
  assert.ok(groups[1]!.files.some((f) => f.path === '.guardian/policies/security.yaml'));
  assert.ok(findFiles(p, 'BR-014').includes('.guardian/rules/BR-014-LIMITES-TRANSACCION.yaml'), 'Ir a archivo encuentra la regla por id');
});

test('clave YAML con puntos (también comentada)', () => {
  const y = 'target:\n  url: x\n# resources: { pid: 12345 }\nusage:\n  dailyBudgetUsd: 5\n';
  assert.equal(yamlKeyLine(y, 'resources.pid'), 3);
  assert.equal(yamlKeyLine(y, 'usage.dailyBudgetUsd'), 5);
  assert.equal(yamlKeyLine(y, 'nada.aqui'), undefined);
  writeFileSync('/dev/null', '');
});
