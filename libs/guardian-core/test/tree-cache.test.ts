import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadProject, initProject, memoByStamp, projectSnapshot, sourceStamp } from '../src/core/index.js';

test('la huella cambia con el código y no con .guardian ni node_modules', () => {
  const root = mkdtempSync(join(tmpdir(), 'stamp-'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  const s1 = sourceStamp(root);
  mkdirSync(join(root, '.guardian'));
  writeFileSync(join(root, '.guardian', 'x.json'), '{}');
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, 'node_modules', 'y.js'), '1');
  assert.equal(sourceStamp(root), s1);
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 22;\n');
  assert.notEqual(sourceStamp(root), s1);
  let n = 0;
  memoByStamp('t', 'k1', () => ++n);
  memoByStamp('t', 'k1', () => ++n);
  assert.equal(n, 1);
  memoByStamp('t', 'k2', () => ++n);
  assert.equal(n, 2);
});

test('la radiografía reutiliza el análisis pero ve los endpoints nuevos', () => {
  const root = mkdtempSync(join(tmpdir(), 'snap-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'api', dependencies: { '@nestjs/core': '11' } }));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.controller.ts'), "import { Controller, Get } from '@nestjs/common';\n@Controller('a')\nexport class A { @Get() list() { return []; } }\n");
  initProject(root);
  const p = loadProject(root);
  const first = projectSnapshot(p);
  assert.equal(first.endpoints.length, 1);
  assert.deepEqual(projectSnapshot(p).endpoints, first.endpoints);
  writeFileSync(join(root, 'src', 'b.controller.ts'), "import { Controller, Post } from '@nestjs/common';\n@Controller('b')\nexport class B { @Post() create() { return 1; } }\n");
  assert.equal(projectSnapshot(p).endpoints.length, 2);
});
