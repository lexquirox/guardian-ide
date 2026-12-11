import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { declaredIn, endpointsIn, initProject, loadProject, selectionPrompt, selectionRelations } from '../src/core/index.js';

function project(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-sel-'));
  initProject(dir);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  return loadProject(dir);
}

const SERVICE = `import { hashPassword } from '../auth/hash';

export class UsersService {
  async deleteAccount(userId: string) {
    const user = await this.repo.findById(userId);
    await purgeSessions(userId);
    return this.repo.remove(user);
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }
}
`;

test('relaciones de un fragmento: dónde se usa, qué usa, quién importa el archivo y qué pruebas lo tocan', () => {
  const p = project({
    'src/users/users.service.ts': SERVICE,
    'src/users/users.controller.ts': `import { Controller, Delete } from '@nestjs/common';\nimport { UsersService } from './users.service';\n\n@Controller('users')\nexport class UsersController {\n  @Delete('me')\n  remove() {\n    return this.users.deleteAccount(this.me);\n  }\n}\n`,
    'src/auth/sessions.ts': `export async function purgeSessions(userId: string) {\n  return db.sessions.delete({ userId });\n}\n`,
    'test/users.e2e-spec.ts': `it('borra la cuenta', async () => {\n  await service.deleteAccount('u1');\n});\n`,
  });
  // Selección: el método deleteAccount (líneas 4–8).
  const text = SERVICE.split('\n').slice(3, 8).join('\n');
  const r = selectionRelations(p, 'src/users/users.service.ts', text, 4, SERVICE);
  assert.deepEqual(r.declared.map((d) => [d.name, d.kind, d.line]), [['deleteAccount', 'método', 4]]);
  const used = r.usedBy.find((u) => u.name === 'deleteAccount')!;
  assert.equal(used.total, 2);
  assert.deepEqual(used.hits.map((h) => h.path).sort(), ['src/users/users.controller.ts', 'test/users.e2e-spec.ts']);
  assert.deepEqual(r.uses.map((u) => [u.name, u.definedAt?.path]), [['purgeSessions', 'src/auth/sessions.ts']]);
  assert.deepEqual(r.importers.map((i) => i.path), ['src/users/users.controller.ts']);
  assert.deepEqual(r.tests.map((t) => t.path), ['test/users.e2e-spec.ts']);
  const prompt = selectionPrompt(r);
  assert.match(prompt, /src\/users\/users\.service\.ts \(líneas 4–8\)/);
  assert.match(prompt, /deleteAccount se usa en 2 lugar/);
  assert.match(prompt, /purgeSessions \(src\/auth\/sessions\.ts:1\)/);
  assert.match(prompt, /No cambies archivos/);
});

test('un fragmento sin usos lo dice; endpoints con el prefijo del controlador', () => {
  const p = project({ 'src/users/users.service.ts': SERVICE });
  const text = SERVICE.split('\n').slice(9, 12).join('\n');
  const r = selectionRelations(p, 'src/users/users.service.ts', text, 10, SERVICE);
  assert.equal(r.declared[0]?.name, 'normalizeEmail');
  assert.match(selectionPrompt(r), /normalizeEmail: no se usa en otro lugar/);
  assert.deepEqual(endpointsIn(`@Delete('me')\nremove() {}`, `@Controller('users')`), ['DELETE /users/me']);
  assert.deepEqual(endpointsIn(`router.post('/login', handler)`), ['POST /login']);
  assert.deepEqual(declaredIn('export const MAX_RETRIES = 3;\nexport function retry() {}\ndef limpiar(x):\n  pass').map((d) => d.name), ['MAX_RETRIES', 'retry', 'limpiar']);
});

test('no sale del proyecto ni lee rutas bloqueadas', () => {
  const p = project({ 'src/a.ts': 'export function alfa() {}\n', '.env': 'alfa=secreto\n' });
  assert.throws(() => selectionRelations(p, '../fuera.ts', 'x', 1));
  const r = selectionRelations(p, 'src/a.ts', 'export function alfa() {}', 1);
  assert.ok(r.usedBy.every((u) => u.hits.every((h) => h.path !== '.env')));
});
