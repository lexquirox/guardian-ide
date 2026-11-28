import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultRunApp, ensureRunSetup, findRunApps, missingDependencies, resolveRunApp, runScripts, suggestBlueprint, writeArchitecture } from '../src/core/index.js';

function pkg(dir: string, body: Record<string, unknown>) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify(body));
}

/** Como module-school-projects: la raíz casi vacía y las apps en subcarpetas, cada una con su node_modules. */
function multiApp() {
  const root = mkdtempSync(join(tmpdir(), 'apps-'));
  pkg(root, { name: 'backend', dependencies: { pg: '^8' } });
  const web = join(root, 'producto', 'producto-app');
  pkg(web, { name: 'producto-app', scripts: { ng: 'ng', start: 'ng serve', build: 'ng build' }, dependencies: { '@angular/core': '^21' } });
  mkdirSync(join(web, 'node_modules', '@angular', 'core'), { recursive: true });
  const api = join(root, 'producto', 'producto-api');
  pkg(api, { name: 'producto-api', scripts: { 'start:dev': 'nest start --watch' }, dependencies: { '@nestjs/core': '^11' } });
  mkdirSync(join(api, 'node_modules', '@nestjs', 'core'), { recursive: true });
  pkg(join(root, 'producto', 'producto-app', 'node_modules', 'algo'), { name: 'algo', scripts: { start: 'x' } });
  return { root, web, api };
}

test('encuentra las apps en subcarpetas (sin entrar en node_modules) y elige la web con dependencias', () => {
  const { root } = multiApp();
  const apps = findRunApps(root);
  assert.deepEqual(apps.map((a) => a.path), ['.', 'producto/producto-api', 'producto/producto-app']);
  assert.equal(apps.find((a) => a.path === '.')!.hasNodeModules, false);
  assert.equal(apps.find((a) => a.path === 'producto/producto-app')!.hasNodeModules, true);
  assert.deepEqual(apps.find((a) => a.path === 'producto/producto-app')!.stack, ['angular']);
  assert.equal(defaultRunApp(apps, root)!.path, 'producto/producto-app', 'no la raíz sin dependencias');
  assert.equal(resolveRunApp(root, '../fuera'), undefined, 'solo rutas detectadas');
});

test('node_modules elevado por workspaces cuenta para la app (no pide instalar de nuevo)', () => {
  const root = mkdtempSync(join(tmpdir(), 'ws-'));
  pkg(root, { name: 'mono', workspaces: ['apps/web'], scripts: { dev: 'npm run start -w apps/web' } });
  pkg(join(root, 'apps', 'web'), { name: 'web', scripts: { start: 'ng serve' }, dependencies: { '@angular/core': '^22' } });
  mkdirSync(join(root, 'node_modules', '@angular', 'core'), { recursive: true });
  const apps = findRunApps(root);
  assert.equal(apps.find((a) => a.path === 'apps/web')!.hasNodeModules, true);
  assert.deepEqual(missingDependencies(join(root, 'apps', 'web'), 40, root), []);
  assert.equal(defaultRunApp(apps, root)!.path, '.', 'la raíz con workspaces');
});

test('la arquitectura sugerida usa las carpetas reales y los scripts usan --prefix sin workspaces', () => {
  const { root } = multiApp();
  const s = suggestBlueprint(root);
  assert.deepEqual(s.parts.map((p) => `${p.kind}:${p.path}`).sort(), ['angular:producto/producto-app', 'nestjs:producto/producto-api']);
  const scripts = runScripts(s.parts, false);
  assert.match(scripts['dev:web']!, /--prefix producto\/producto-app/);
  assert.doesNotMatch(JSON.stringify(scripts), / -w /);
});

test('ensureRunSetup no genera scripts hacia carpetas que no existen y renueva los que quedaron rotos', () => {
  const { root } = multiApp();
  writeArchitecture(root, { blueprint: 'web', mode: 'existente', parts: [{ name: 'web', path: 'apps/web', kind: 'angular' }] });
  assert.throws(() => ensureRunSetup(root), /no existen en este proyecto \(apps\/web\)/);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'backend', scripts: { dev: 'npm run start -w apps/web -- --port 4200' } }));
  writeArchitecture(root, { blueprint: 'web', mode: 'existente', parts: [{ name: 'web', path: 'producto/producto-app', kind: 'angular' }] });
  const r = ensureRunSetup(root);
  assert.ok(r.added.includes('dev'));
  const scripts = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
  assert.equal(scripts.dev, 'npm run start --prefix producto/producto-app -- --port 4200');
});
