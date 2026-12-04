import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diagnoseRun, permissionTerminalFixes, portArgs, versionConflicts } from '../src/core/index.js';

test('sin node_modules → instalar dependencias (con permiso)', () => {
  const [i] = diagnoseRun({ log: ['$ npm run start', 'sh: ng: command not found'], running: false, exitCode: 127, script: 'start', hasNodeModules: false });
  assert.equal(i?.id, 'deps');
  assert.equal(i?.fixes[0]?.command, 'npm install');
});

test('puerto ocupado → siguiente puerto con argumentos correctos', () => {
  const [i] = diagnoseRun({ log: ['Port 4550 is already in use.'], running: false, exitCode: 1, script: 'start', url: 'http://localhost:4550/' });
  assert.equal(i?.id, 'port');
  assert.equal(i?.fixes[0]?.port, 4551);
  assert.deepEqual(portArgs('ng serve', 4551).args, ['--', '--port', '4551']);
  assert.deepEqual(portArgs('node server.js', 4551), { args: [], env: { PORT: '4551' } });
});

test('paquete que falta y errores de compilación → soluciones por Guardian', () => {
  const a = diagnoseRun({ log: ["✘ [ERROR] Could not resolve \"@angular/cdk/drag-drop\""], running: true, script: 'start' });
  assert.equal(a[0]?.id, 'missing-package');
  assert.equal(a[0]?.fixes[0]?.command, 'npm install @angular/cdk');
  assert.ok(a[0]?.fixes.some((f) => f.kind === 'task' && f.task?.includes('Could not resolve')));
  const b = diagnoseRun({ log: ['src/app/x.ts:3:5 - error TS2322: Type string is not assignable'], running: true, script: 'start' });
  assert.equal(b[0]?.id, 'compile');
});

test('servidor activo pero la vista previa no responde (ERR_CONNECTION_REFUSED)', () => {
  const [i] = diagnoseRun({ log: ['Local: http://localhost:4550/'], running: true, url: 'http://localhost:4550/', ready: false, elapsedMs: 60_000, script: 'start' });
  assert.equal(i?.id, 'not-responding');
  assert.equal(diagnoseRun({ log: [], running: true, url: 'http://localhost:4550/', ready: false, elapsedMs: 5_000 }).length, 0, 'espera antes de alarmar');
});

test('permiso denegado → propone la terminal (con administrador si es la caché de npm)', () => {
  const [i] = diagnoseRun({ log: ["npm ERR! Error: EACCES: permission denied, mkdir '/Users/a/.npm/_cacache/tmp'"], running: false, exitCode: 243, script: 'start' });
  assert.equal(i?.id, 'permissions');
  assert.equal(i?.fixes[0]?.kind, 'terminal');
  assert.equal(i?.fixes[0]?.admin, true);
  assert.match(i?.fixes[0]?.command ?? '', /^sudo chown/);
});

test('versiones incompatibles entre web y API: se detectan y no se ofrece instalar a ciegas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-conf-'));
  const pkg = (d: string, json: object) => {
    mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, d, 'package.json'), JSON.stringify(json));
  };
  pkg('.', { name: 'm', workspaces: ['apps/web', 'apps/api'] });
  pkg('apps/web', { devDependencies: { vitest: '^5.0.0', typescript: '~6.0.2' } });
  pkg('apps/api', { devDependencies: { vitest: '^4.1.2', typescript: '^6.0.2', 'some-peer': '>=4.8' } });
  const conflicts = versionConflicts(dir);
  assert.deepEqual(conflicts.map((c) => c.name), ['vitest']);

  const issues = diagnoseRun({ log: ['npm error Cannot read properties of null (reading \'edgesOut\')'], running: false, exitCode: 1, conflicts, missingDeps: ['@nestjs/cli'] });
  const conf = issues.find((i) => i.id === 'deps-conflict')!;
  assert.match(conf.detail, /vitest: apps\/web \^5\.0\.0 · apps\/api \^4\.1\.2/);
  assert.match(conf.fixes[0]!.task!, /--legacy-peer-deps/);
  assert.deepEqual(issues.find((i) => i.id === 'deps')!.fixes, [], 'instalar fallaría: primero se alinean');

  // Sin conflicto declarado, el fallo de npm igual se explica.
  assert.ok(diagnoseRun({ log: ['npm error code ERESOLVE'], running: false }).some((i) => i.id === 'deps-conflict'));
});

test('lanzador de varias partes: cada web con su PORT fijo y sin «cambiar de puerto»', async () => {
  const { runFiles } = await import('../src/core/index.js');
  const dev = runFiles([{ path: 'apps/web-cliente', port: 4200, tag: 'web-cliente' }, { path: 'apps/web-negocio', port: 4201, tag: 'web-negocio' }], 'apps/api', true)['scripts/dev.mjs']!;
  assert.match(dev, /'4201'\],/);
  assert.match(dev, /PORT: port/);
  assert.doesNotMatch(dev, /process\.env\.PORT/);
  const r = diagnoseRun({ log: ['[web-cliente] An unhandled exception occurred: Port 4200 is already in use'], running: false, exitCode: 1, script: 'dev', command: 'node scripts/dev.mjs' });
  const port = r.find((i) => i.id === 'port')!;
  assert.equal(port.fixes[0]!.kind, 'terminal');
  assert.match(port.fixes[0]!.command ?? '', /lsof -nP -iTCP:4200/);
});

test('permiso denegado al borrar dentro de dist: se ofrece borrar la carpeta generada con sudo', () => {
  const line = "Error EACCES: permission denied, unlink '/Users/a/Sites/school/api/dist/app.module.d.ts'";
  const fixes = permissionTerminalFixes(line, 'darwin');
  assert.equal(fixes[0]?.admin, true);
  assert.equal(fixes[0]?.command, "sudo chflags -R nouchg '/Users/a/Sites/school/api/dist' && sudo rm -rf '/Users/a/Sites/school/api/dist'");
  assert.match(fixes[0]?.label ?? '', /dist/);
  assert.equal(fixes[1]?.command, "ls -leO '/Users/a/Sites/school/api/dist/app.module.d.ts'");
  const [issue] = diagnoseRun({ log: [line], running: false, exitCode: 1, script: 'start:dev' });
  assert.equal(issue?.id, 'permissions');
  assert.match(issue?.fixes[0]?.command ?? '', /rm -rf/);
});

test('permiso denegado fuera de carpetas generadas: se devuelve la propiedad sin borrar nada', () => {
  const fixes = permissionTerminalFixes("EACCES: permission denied, unlink '/Users/a/app/src/main.ts'", 'linux');
  assert.equal(fixes[0]?.command, `sudo chown -R "$(whoami)" '/Users/a/app/src' && chmod -R u+rwX '/Users/a/app/src'`);
  assert.doesNotMatch(fixes[0]?.command ?? '', /rm /);
});
