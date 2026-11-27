import assert from 'node:assert/strict';
import { chmodSync, chownSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { classifyCommand, groupBlocked, isGeneratedPath, unwritableTargets, writeAccess } from '../src/core/index.js';

const isRoot = process.getuid?.() === 0;

test('permisos: proyecto sano', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-wa-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/a.ts'), 'x');
  const wa = writeAccess(dir);
  assert.equal(wa.ok, true);
  assert.deepEqual(wa.fixes, []);
  assert.ok(wa.checked >= 3);
});

test('permisos: carpeta de otro usuario (p. ej. tras sudo npm install) → administrador, con comando revisado', { skip: !isRoot && 'requiere poder cambiar el dueño' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-wa-'));
  mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
  mkdirSync(join(dir, 'src'));
  chownSync(join(dir, 'node_modules'), 54321, 54321);
  const wa = writeAccess(dir);
  assert.equal(wa.ok, false);
  assert.equal(wa.needsAdmin, true);
  assert.deepEqual(wa.blocked.map((b) => b.path), ['node_modules']);
  const fix = wa.fixes[0]!;
  assert.equal(fix.admin, true);
  assert.match(fix.command, /^sudo chown -R \S+ "node_modules"$/);
  // El comando pasa por la terminal de Guardian como comando de administrador (no bloqueado).
  assert.equal(classifyCommand(fix.command, { forbiddenPaths: [] }).level, 'admin');
});

test('permisos: archivo de solo lectura → la propuesta se detiene antes de escribir', { skip: isRoot && 'root siempre puede escribir' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-wa-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/a.ts'), 'x');
  chmodSync(join(dir, 'src/a.ts'), 0o444);
  const wa = writeAccess(dir);
  assert.equal(wa.needsAdmin, false);
  assert.match(wa.fixes[0]!.command, /^chmod -R u\+w "src\/a\.ts"$/);
  assert.deepEqual(unwritableTargets(dir, ['src/a.ts', 'src/nuevo.ts']), ['src/a.ts']);
});

test('permisos: muchos archivos de root en la misma carpeta → una carpeta en el comando, corto', () => {
  const items = [
    { path: 'api/dist', kind: 'dir' as const, foreign: true, owner: 'root', generated: true },
    { path: 'api/tsconfig.build.tsbuildinfo', kind: 'file' as const, foreign: true, owner: 'root', generated: true },
    ...Array.from({ length: 38 }, (_, i) => ({ path: `api/var/mail/2026-10-${i}-notificacion-larga-con-correo@ejemplo.com.html`, kind: 'file' as const, foreign: true, owner: 'root', generated: true })),
  ];
  const g = groupBlocked(items);
  assert.ok(g.length <= 3, JSON.stringify(g.map((x) => x.path)));
  assert.ok(g.some((x) => x.path === 'api/var/mail' && x.count === 38));
  assert.ok(g.every((x) => x.generated));
  assert.equal(isGeneratedPath('src/app/main.ts'), false);
  assert.equal(isGeneratedPath('api/var/mail/x.html'), true);
});

test('permisos: proyecto real con archivos de root agrupados y marcados como generados', { skip: !isRoot && 'requiere poder cambiar el dueño' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-wa-'));
  mkdirSync(join(dir, 'api/var/mail'), { recursive: true });
  mkdirSync(join(dir, 'api/src'), { recursive: true });
  writeFileSync(join(dir, 'api/src/main.ts'), 'x');
  for (let i = 0; i < 30; i++) {
    const f = join(dir, `api/var/mail/correo-${i}@ejemplo.com.html`);
    writeFileSync(f, 'x');
    chownSync(f, 54321, 54321);
  }
  mkdirSync(join(dir, 'node_modules'));
  chownSync(join(dir, 'node_modules'), 54321, 54321);
  const wa = writeAccess(dir);
  // Como root todo es escribible: solo cuenta node_modules ajeno.
  assert.deepEqual(wa.blocked.map((b) => b.path), ['node_modules']);
  assert.ok(wa.fixes[0]!.command.length < 200);
});
