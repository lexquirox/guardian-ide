import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assessProject, initProject, loadProject, readVersions, restoreGuardianVersion, runTask, snapshotGuardian, versionStatus } from '../src/core/index.js';

function freshProject() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return dir;
}

test('versiones: 1.0.0, sin cambios no versiona, cambios suben versión', () => {
  const dir = freshProject();
  const a = snapshotGuardian(dir, { note: 'inicio' });
  assert.deepEqual([a.version, a.changed], ['1.0.0', true]);
  assert.equal(snapshotGuardian(dir).changed, false);
  assert.equal(versionStatus(dir).pendingChanges, false);
  writeFileSync(join(dir, '.guardian', 'rules', 'BR-020-NUEVA.yaml'), 'id: BR-020-NUEVA\ntitle: N\ndescription: d\ncriticality: low\npaths: ["src/x/**"]\n');
  assert.equal(versionStatus(dir).pendingChanges, true);
  const b = snapshotGuardian(dir, { note: 'regla nueva' });
  assert.equal(b.version, '1.1.0');
  assert.ok(existsSync(join(dir, '.guardian', 'versions', 'v1.1.0', 'rules', 'BR-020-NUEVA.yaml')));
  assert.ok(!b.entry.files.some((f) => f.startsWith('audit/') || f.startsWith('versions/')));
});

test('restaurar una versión no pierde el estado actual', () => {
  const dir = freshProject();
  snapshotGuardian(dir);
  const rule = join(dir, '.guardian', 'rules', 'BR-020-NUEVA.yaml');
  writeFileSync(rule, 'id: BR-020-NUEVA\ntitle: N\ndescription: d\ncriticality: low\npaths: ["src/x/**"]\n');
  restoreGuardianVersion(dir, '1.0.0');
  assert.ok(!existsSync(rule), 'vuelve a la 1.0.0');
  const versions = readVersions(dir).versions.map((v) => v.note);
  assert.ok(versions.includes('Antes de restaurar 1.0.0'), 'el estado previo quedó guardado');
  assert.equal(loadProject(dir).rules.length, 2);
});

test('init crea la versión 1.0.0 y la tarea queda ligada a la versión', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-'));
  writeFileSync(join(dir, 'angular.json'), '{}');
  const r = initProject(dir);
  assert.equal(r.guardianVersion, '1.0.0');
  const p = loadProject(dir);
  await runTask(p, { complete: async () => 'x' }, 'tarea', []);
  const audit = readFileSync(join(dir, '.guardian', 'audit', 'audit.jsonl'), 'utf8');
  assert.ok(audit.length > 0);
  assert.equal(readVersions(dir).current, '1.0.0', 'sin cambios no crea versión nueva');
});

test('diagnóstico de adecuación: encuentra problemas, propone tareas y no modifica el código', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-'));
  writeFileSync(join(dir, 'angular.json'), '{}');
  initProject(dir);
  mkdirSync(join(dir, 'src', 'app'), { recursive: true });
  mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true });
  const bad = `el.innerHTML = html;\nlocalStorage.setItem('token', t);\nconst k = "sk-ant-api03-${'A'.repeat(40)}";`;
  writeFileSync(join(dir, 'src', 'app', 'login.component.ts'), bad);
  writeFileSync(join(dir, 'src', 'app', 'ok.ts'), 'export const a = 1;\n');
  writeFileSync(join(dir, 'node_modules', 'x', 'i.js'), 'eval(x)');
  const a = assessProject(loadProject(dir));
  assert.equal(a.filesScanned, 2, 'ignora node_modules');
  assert.equal(a.filesWithIssues, 1);
  assert.ok(a.score < 100);
  const codes = a.groups.map((g) => g.code);
  assert.ok(codes.includes('secreto-detectado'));
  assert.ok(codes.includes('control:SEC-XSS'));
  assert.ok(codes.includes('control:SEC-COOKIE'));
  assert.equal(a.groups[0]?.code, 'secreto-detectado', 'lo más grave primero');
  assert.ok(a.groups.find((g) => g.code === 'control:SEC-XSS')!.task.includes('src/app/login.component.ts'));
  assert.equal(readFileSync(join(dir, 'src', 'app', 'login.component.ts'), 'utf8'), bad, 'no modifica');
  assert.ok(existsSync(join(dir, a.reportPath)));
  assert.equal(a.guardianVersion, '1.0.0');
});
