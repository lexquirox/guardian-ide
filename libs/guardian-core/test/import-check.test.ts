import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkBrokenImports, exportedNames } from '../src/core/index.js';

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-imp-'));
  mkdirSync(join(dir, 'apps/api/src'), { recursive: true });
  writeFileSync(join(dir, 'apps/api/src/app.module.ts'), "import { Module } from '@nestjs/common';\nexport const ObserveInstrument = {};\n@Module({})\nexport class AppModule {}\n");
  writeFileSync(join(dir, 'apps/api/src/main.ts'), "import { NestFactory } from '@nestjs/core';\nimport { AppModule, ObserveInstrument } from './app.module.js';\nawait NestFactory.create(AppModule, { instrument: ObserveInstrument });\n");
  return dir;
}

test('exports: declaraciones, listas y default', () => {
  const { names } = exportedNames('export const a = 1;\nexport class B {}\nexport { c as d };\nexport type T = 1;\nexport default 1;\n// export const z = 1;');
  assert.deepEqual([...names].sort(), ['B', 'T', 'a', 'd', 'default']);
});

test('import roto: la propuesta quita un export que main.ts usa → se rechaza', () => {
  const dir = project();
  const newModule = "import { Module } from '@nestjs/common';\n@Module({})\nexport class AppModule {}\n";
  const v = checkBrokenImports(dir, [{ file: 'apps/api/src/app.module.ts', action: 'modify', content: newModule }]);
  assert.equal(v.length, 1);
  assert.equal(v[0]!.code, 'import-roto');
  assert.match(v[0]!.message, /main\.ts importa ObserveInstrument/);

  // Si la misma propuesta corrige main.ts, pasa.
  const fixedMain = "import { NestFactory } from '@nestjs/core';\nimport { AppModule } from './app.module.js';\nawait NestFactory.create(AppModule);\n";
  assert.deepEqual(
    checkBrokenImports(dir, [
      { file: 'apps/api/src/app.module.ts', action: 'modify', content: newModule },
      { file: 'apps/api/src/main.ts', action: 'modify', content: fixedMain },
    ]),
    [],
  );
});

test('import roto: borrar un archivo que otro importa', () => {
  const dir = project();
  const v = checkBrokenImports(dir, [{ file: 'apps/api/src/app.module.ts', action: 'delete' }]);
  assert.match(v[0]!.message, /borra/);
});

test('sin cambios de exports no hay falsos positivos', () => {
  const dir = project();
  const same = "import { Module } from '@nestjs/common';\nexport const ObserveInstrument = { x: 1 };\n@Module({ imports: [] })\nexport class AppModule {}\n";
  assert.deepEqual(checkBrokenImports(dir, [{ file: 'apps/api/src/app.module.ts', action: 'modify', content: same }]), []);
  assert.deepEqual(checkBrokenImports(dir, [{ file: 'apps/api/src/nuevo.ts', action: 'create', content: 'export const n = 1;' }]), []);
});
