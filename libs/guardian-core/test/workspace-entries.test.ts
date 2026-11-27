import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AuditLog,
  auditFile,
  duplicateWorkspaceEntry,
  loadProject,
  renameWorkspaceEntry,
  trashWorkspaceEntry,
  WorkspaceError,
  type GuardianProject,
} from '../src/core/index.js';

function project(): GuardianProject {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-ent-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  mkdirSync(join(dir, 'notas', 'sub'), { recursive: true });
  writeFileSync(join(dir, 'notas', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(dir, 'notas', 'sub', 'b.ts'), 'export const b = 2;\n');
  writeFileSync(join(dir, 'conf'), '');
  mkdirSync(join(dir, 'cfg'));
  writeFileSync(join(dir, 'cfg', '.env'), 'SECRET=1\n');
  return loadProject(dir);
}

const events = (p: GuardianProject) => new AuditLog(auditFile(p.root)).readAll().map((e) => e.type);

test('renombrar archivo y carpeta queda auditado', () => {
  const p = project();
  const f = renameWorkspaceEntry(p, 'notas/a.ts', 'notas/alfa.ts');
  assert.equal(f.path, 'notas/alfa.ts');
  assert.ok(existsSync(join(p.root, 'notas', 'alfa.ts')));
  const d = renameWorkspaceEntry(p, 'notas/sub', 'notas/otra');
  assert.equal(d.type, 'dir');
  assert.ok(existsSync(join(p.root, 'notas', 'otra', 'b.ts')));
  assert.ok(events(p).filter((t) => t === 'file.renamed').length >= 2);
});

test('renombrar: mover a otra carpeta, choques y rutas protegidas', () => {
  const p = project();
  assert.equal(renameWorkspaceEntry(p, 'notas/a.ts', 'src/a.ts').path, 'src/a.ts');
  assert.throws(() => renameWorkspaceEntry(p, 'conf', 'notas'), WorkspaceError); // ya existe
  assert.throws(() => renameWorkspaceEntry(p, 'notas', 'notas/sub/x'), WorkspaceError); // dentro de sí misma
  assert.throws(() => renameWorkspaceEntry(p, 'conf', '.env'), WorkspaceError); // destino prohibido
  assert.throws(() => renameWorkspaceEntry(p, 'cfg', 'config'), WorkspaceError); // contiene .env
  assert.throws(() => renameWorkspaceEntry(p, 'conf', '../fuera'), WorkspaceError); // fuera del proyecto
  assert.throws(() => renameWorkspaceEntry(p, 'conf', '.guardian/x'), WorkspaceError);
  assert.throws(() => renameWorkspaceEntry(p, 'conf', 'mal|nombre'), WorkspaceError);
});

test('duplicar genera «copia», «copia 2» sin pisar nada', () => {
  const p = project();
  assert.equal(duplicateWorkspaceEntry(p, 'notas/a.ts').path, 'notas/a copia.ts');
  assert.equal(duplicateWorkspaceEntry(p, 'notas/a.ts').path, 'notas/a copia 2.ts');
  assert.equal(readFileSync(join(p.root, 'notas', 'a copia.ts'), 'utf8'), 'export const a = 1;\n');
  const d = duplicateWorkspaceEntry(p, 'notas/sub');
  assert.equal(d.path, 'notas/sub copia');
  assert.ok(existsSync(join(p.root, 'notas', 'sub copia', 'b.ts')));
  assert.throws(() => duplicateWorkspaceEntry(p, 'cfg'), WorkspaceError);
});

test('eliminar mueve a .guardian/papelera (recuperable) y nunca toca lo protegido', () => {
  const p = project();
  const r = trashWorkspaceEntry(p, 'notas/sub');
  assert.ok(!existsSync(join(p.root, 'notas', 'sub')));
  assert.match(r.trashedTo, /^\.guardian\/papelera\/.+\/notas\/sub$/);
  assert.ok(existsSync(join(p.root, ...r.trashedTo.split('/'), 'b.ts')));
  assert.ok(events(p).includes('file.trashed'));
  assert.throws(() => trashWorkspaceEntry(p, 'cfg'), WorkspaceError);
  assert.throws(() => trashWorkspaceEntry(p, ''), WorkspaceError);
  assert.throws(() => trashWorkspaceEntry(p, '.guardian'), WorkspaceError);
  assert.throws(() => trashWorkspaceEntry(p, 'no-existe'), WorkspaceError);
});
