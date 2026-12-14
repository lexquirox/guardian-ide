import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkHygiene } from '../src/core/impact.js';

function proj() {
  const r = mkdtempSync(join(tmpdir(), 'hyg-'));
  mkdirSync(join(r, 'prisma/migrations/20261205100000_x'), { recursive: true });
  writeFileSync(join(r, 'prisma/schema.prisma'), 'model U { id String @id @default(uuid()) }');
  return r;
}
const codes = (v: { code: string }[]) => v.map((x) => x.code).sort();

test('higiene: migración suelta, .env, carga a producción, id numérico, sin conectar', () => {
  const r = proj();
  const v = checkHygiene(r, [
    { file: 'migrations/0105_idx.sql', action: 'create', content: 'CREATE INDEX a ON b(c);' },
    { file: 'docs/runbook.md', action: 'create', content: '1. borra el .env y reinicia' },
    { file: 'k6.js', action: 'create', content: "import http from 'k6/http';\nconst U = __ENV.URL || 'https://api.module.school';" },
    { file: 'src/a/a.controller.ts', action: 'create', content: "@Controller('a')\nexport class AController { get(@Param('id', ParseIntPipe) id: number) {} }" },
  ]);
  assert.deepEqual(codes(v), ['impacto:carga-a-produccion', 'impacto:id-numerico', 'impacto:instruccion-peligrosa', 'impacto:migracion-fuera-del-runner', 'impacto:sin-conectar']);
});

test('higiene: lo correcto pasa', () => {
  const r = proj();
  const v = checkHygiene(r, [
    { file: 'prisma/migrations/20261206000000_idx/migration.sql', action: 'create', content: 'CREATE INDEX a ON b(c);' },
    { file: 'k6.js', action: 'create', content: "import http from 'k6/http';\nconst U = __ENV.URL || 'http://localhost:3000';" },
    { file: 'src/a/a.service.ts', action: 'create', content: '@Injectable()\nexport class AService {}' },
    { file: 'src/a/a.module.ts', action: 'modify', content: "import { AService } from './a.service';" },
  ]);
  assert.deepEqual(v, []);
});
