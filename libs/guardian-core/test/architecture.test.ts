import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  BLUEPRINTS,
  architecturePromptBlock,
  architectureStatus,
  checkArchitecture,
  checkImplicitArchitecture,
  implicitArchitecturePromptBlock,
  createApp,
  creationPlan,
  hardeningSteps,
  readArchitecture,
  suggestBlueprint,
  writeArchitecture,
  type ArchitectureConfig,
} from '../src/core/index.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'guardian-arch-'));

test('crear app nueva: monorepo, .guardian con arquitectura y plan con CLIs oficiales', () => {
  const dir = join(tmp(), 'tienda');
  const r = createApp(dir, { name: 'tienda', blueprint: 'web-api' });
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.workspaces, ['apps/web', 'apps/api', 'libs/contracts']);
  assert.ok(existsSync(join(dir, '.guardian', 'architecture.yaml')));
  assert.ok(existsSync(join(dir, 'libs/contracts/src/index.ts')));
  assert.match(readFileSync(join(dir, '.gitignore'), 'utf8'), /\.env/);
  assert.equal(r.config.mode, 'nueva');
  assert.equal(r.config.database, 'postgres');
  const cmds = r.plan.map((s) => s.command).join('\n');
  assert.match(cmds, /@angular\/cli@latest new web --directory apps\/web .*--zoneless/);
  assert.match(cmds, /@nestjs\/cli@latest new api --directory apps\/api .*--strict/);
  assert.match(cmds, /helmet .*@nestjs\/throttler.*argon2.*drizzle-orm/);
  assert.ok(r.plan.every((s) => !s.done));
  assert.throws(() => createApp(dir, { name: 'tienda', blueprint: 'web-api' }), /vacía/);
  assert.throws(() => createApp(join(tmp(), 'x'), { name: 'Mi App', blueprint: 'web-api' }), /Nombre inválido/);
});

test('escritorio: el proceso principal nace aislado', () => {
  const dir = join(tmp(), 'escritorio');
  createApp(dir, { name: 'notas', blueprint: 'escritorio' });
  const main = readFileSync(join(dir, 'apps/desktop/src/main.ts'), 'utf8');
  assert.match(main, /contextIsolation: true/);
  assert.match(main, /sandbox: true/);
  const st = architectureStatus(dir);
  assert.equal(st.checks.find((c) => c.id === 'desktop:aislamiento')?.status, 'pass');
  assert.equal(st.checks.find((c) => c.id === 'desktop:ipc')?.status, 'pass');
  assert.equal(st.checks.find((c) => c.id === 'web:zoneless')?.status, 'pendiente', 'la web aún no existe hasta ejecutar ng new');
});

test('rechaza propuestas fuera de la arquitectura (nueva)', () => {
  const dir = tmp();
  const cfg = writeArchitecture(dir, { blueprint: 'web-api', mode: 'nueva' });
  const v = checkArchitecture(
    [
      { file: 'apps/web/src/app/ProductCard.ts', action: 'create', content: 'export const x = 1;' },
      { file: 'apps/web/src/app/features/catalogo/pages/lista.ts', action: 'create', content: "@Component({ selector: 'x', changeDetection: ChangeDetectionStrategy.Eager, template: '<p *ngIf=\"a\"></p>' }) export class Lista {}" },
      { file: 'apps/web/src/app/features/catalogo/pages/lista.html', action: 'create', content: '<li *ngFor="let p of items">{{ p }}</li>' },
      { file: 'apps/web/src/app/core/auth.ts', action: 'create', content: 'local' + "Storage.setItem('token', t); const a: any = 1;" },
      { file: 'apps/api/src/users/users.service.ts', action: 'create', content: 'const k = process.env.SECRET;' },
      { file: 'apps/api/src/modules/users/dto/create-user.dto.ts', action: 'create', content: 'export class CreateUserDto { email!: string; }' },
      { file: 'apps/api/src/main.ts', action: 'modify', content: "app.enableCors({ origin: " + "'*' }); console.log('x')" },
      { file: 'apps/api/src/modules/users/users.repo.ts', action: 'create', content: 'db.execute(`SELECT * FROM u WHERE id = $' + '{id}`)' },
      { file: 'libs/contracts/src/user.ts', action: 'create', content: "import { Injectable } from '@nestjs/common';" },
    ],
    cfg,
  );
  const codes = v.map((x) => `${x.code}@${x.file}`);
  for (const expected of [
    'arquitectura:angular:nombre@apps/web/src/app/ProductCard.ts',
    'arquitectura:angular:ubicacion@apps/web/src/app/ProductCard.ts',
    'arquitectura:angular:cd-eager@apps/web/src/app/features/catalogo/pages/lista.ts',
    'arquitectura:angular:control-flow-legado@apps/web/src/app/features/catalogo/pages/lista.ts',
    'arquitectura:angular:control-flow-legado@apps/web/src/app/features/catalogo/pages/lista.html',
    'arquitectura:angular:token-storage@apps/web/src/app/core/auth.ts',
    'arquitectura:angular:any@apps/web/src/app/core/auth.ts',
    'arquitectura:nestjs:ubicacion@apps/api/src/users/users.service.ts',
    'arquitectura:nestjs:env-directo@apps/api/src/users/users.service.ts',
    'arquitectura:nestjs:dto-sin-validacion@apps/api/src/modules/users/dto/create-user.dto.ts',
    'arquitectura:nestjs:cors-abierto@apps/api/src/main.ts',
    'arquitectura:nestjs:console@apps/api/src/main.ts',
    'arquitectura:nestjs:sql-interpolado@apps/api/src/modules/users/users.repo.ts',
    'arquitectura:contracts:framework-en-contratos@libs/contracts/src/user.ts',
  ]) {
    assert.ok(codes.includes(expected), `falta ${expected}\n${codes.join('\n')}`);
  }
  // Lo correcto pasa.
  const ok = checkArchitecture(
    [
      { file: 'apps/web/src/app/features/catalogo/pages/lista.ts', action: 'create', content: "@Component({ selector: 'x', template: '@if (a) { <p></p> }' }) export class Lista {}" },
      { file: 'apps/api/src/modules/users/dto/create-user.dto.ts', action: 'create', content: 'export class CreateUserDto { @IsEmail() email!: string; }' },
      { file: 'apps/api/src/config/env.ts', action: 'create', content: 'export const env = schema.parse(process.env.X);' },
    ],
    cfg,
  );
  assert.deepEqual(ok, []);
});

test('proyecto existente: el código heredado no bloquea, lo nuevo sí sigue la arquitectura', () => {
  const dir = tmp();
  const cfg = writeArchitecture(dir, { blueprint: 'api', mode: 'existente', parts: [{ name: 'api', path: '.', kind: 'nestjs' }] });
  assert.deepEqual(checkArchitecture([{ file: 'src/legacy/old.service.ts', action: 'modify', content: 'const a: any = process.env.X;' }], cfg), []);
  const v = checkArchitecture([{ file: 'src/legacy/new.service.ts', action: 'create', content: 'const a: any = 1;' }], cfg);
  assert.ok(v.some((x) => x.code === 'arquitectura:nestjs:ubicacion'));
  assert.ok(v.some((x) => x.code === 'arquitectura:nestjs:any'));
  assert.match(architecturePromptBlock(cfg), /obligatoria en archivos nuevos/);
});

test('estado base: detecta lo que falta y lo convierte en pasos de endurecimiento', () => {
  const dir = tmp();
  writeArchitecture(dir, { blueprint: 'api', mode: 'nueva', parts: [{ name: 'api', path: 'apps/api', kind: 'nestjs' }] });
  mkdirSync(join(dir, 'apps/api/src/config'), { recursive: true });
  writeFileSync(join(dir, 'apps/api/package.json'), '{"name":"api","dependencies":{"@nestjs/core":"11"}}');
  writeFileSync(join(dir, 'apps/api/src/main.ts'), "app.use(helmet()); app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })); app.enableCors({ origin: cfg.origins, credentials: true });");
  writeFileSync(join(dir, 'apps/api/src/config/env.ts'), 'export const Env = z.object({ PORT: z.coerce.number() });');
  const st = architectureStatus(dir);
  const by = (id: string) => st.checks.find((c) => c.id === `api:${id}`)?.status;
  assert.equal(by('helmet'), 'pass');
  assert.equal(by('validacion'), 'pass');
  assert.equal(by('cors'), 'pass');
  assert.equal(by('config'), 'pass');
  assert.equal(by('throttler'), 'fail');
  assert.equal(by('migraciones'), 'fail');
  assert.ok(st.score > 0 && st.score < 100);
  const steps = hardeningSteps(st);
  assert.ok(steps.some((s) => /Throttler/.test(s.task)));
  assert.ok(steps.every((s) => s.task.startsWith('# Arquitectura')));
});

test('sugerencia para proyectos existentes según su pila', () => {
  const dir = tmp();
  mkdirSync(join(dir, 'frontend'), { recursive: true });
  mkdirSync(join(dir, 'backend'), { recursive: true });
  writeFileSync(join(dir, 'frontend/package.json'), '{"dependencies":{"@angular/core":"20"}}');
  writeFileSync(join(dir, 'backend/package.json'), '{"dependencies":{"@nestjs/core":"11"}}');
  const s = suggestBlueprint(dir);
  assert.equal(s.blueprint, 'web-api');
  assert.deepEqual(s.parts.map((p) => `${p.kind}:${p.path}`), ['angular:frontend', 'nestjs:backend']);
  assert.equal(readArchitecture(dir), undefined);
});

test('diseño de datos: parámetros de negocio, reglas PostgreSQL y fase 1 de diseño', () => {
  const dir = tmp();
  const { config, plan } = createApp(dir, {
    name: 'cobros',
    blueprint: 'web-api',
    database: 'postgres',
    data: { domain: 'Cobro de cuotas de condominio', entities: ['condominios', 'unidades', 'cuotas'], multiTenant: true, money: 'libro', charges: ['recurrentes', 'mora', 'impuestos', 'otro' as never], scale: 'grande', currency: 'usd' },
  });
  assert.equal(config.data?.money, 'libro');
  assert.deepEqual(config.data?.charges, ['recurrentes', 'mora', 'impuestos']);
  assert.equal(config.data?.currency, 'DOP');
  assert.deepEqual(readArchitecture(dir)?.data, config.data);

  const design = plan.find((s) => s.id === 'diseno');
  assert.equal(design?.kind, 'ia');
  assert.match(design!.task!, /erDiagram/);
  assert.match(design!.task!, /particiones/);
  assert.match(design!.task!, /RLS/);
  assert.ok(plan.some((s) => /@nestjs\/schedule/.test(s.command)));

  const prompt = architecturePromptBlock(config);
  assert.match(prompt, /SKIP LOCKED/);
  assert.match(prompt, /Row Level Security/);
  assert.match(prompt, /doble partida/);
  assert.match(prompt, /keyset/);

  const api = config.parts.find((p) => p.kind === 'nestjs')!.path;
  const v = checkArchitecture(
    [
      { file: `${api}/src/database/schema.ts`, action: 'create', content: "export const cuotas = pgTable('cuotas', { id: serial('id'), monto: doublePrecision('monto'), creada: timestamp('creada') });" },
      { file: `${api}/src/modules/cuotas/cuotas.repository.ts`, action: 'create', content: "db.execute(sql`SELECT * FROM cuotas`); q.offset(100); db.execute(sql`UPDATE movimientos SET monto = 0`);" },
    ],
    config,
  );
  const codes = v.map((x) => x.code);
  for (const c of ['serial', 'monto-flotante', 'fecha-sin-zona', 'select-asterisco', 'paginacion-offset', 'libro-inmutable']) assert.ok(codes.includes(`arquitectura:datos:${c}`), c);

  const ok = checkArchitecture(
    [{ file: `${api}/src/database/schema.ts`, action: 'create', content: "export const cuotas = pgTable('cuotas', { id: bigint('id', { mode: 'number' }).generatedAlwaysAsIdentity(), monto: numeric('monto', { precision: 14, scale: 2 }), creada: timestamp('creada', { withTimezone: true }) });" }],
    config,
  );
  assert.deepEqual(ok.filter((x) => x.code.startsWith('arquitectura:datos')), []);

  const st = architectureStatus(dir);
  assert.ok(st.checks.some((c) => c.id.endsWith(':particiones')));
  assert.ok(st.checks.some((c) => c.id.endsWith(':cargos')));
});

test('el catálogo de la UI coincide con las arquitecturas del núcleo', async () => {
  const { BLUEPRINT_CATALOG } = await import('../../contracts/src/index.ts');
  assert.deepEqual(BLUEPRINT_CATALOG.map((b) => [b.id, b.title, b.api]), BLUEPRINTS.map((b) => [b.id, b.title, b.parts.some((p) => p.kind === 'nestjs')]));
});

test('preparar para ejecutar: agrega dev y el proxy sin pisar scripts; detecta dependencias sin instalar', async () => {
  const { ensureRunSetup, missingDependencies, diagnoseRun } = await import('../src/core/index.js');
  const { writeFileSync: w, mkdirSync: md, readFileSync: r, existsSync: ex } = await import('node:fs');
  const dir = tmp();
  // Proyecto como el de servicios-app: arquitectura web-api pero sin scripts para levantarlo.
  w(join(dir, 'package.json'), JSON.stringify({ name: 'x', workspaces: ['apps/web', 'apps/api'], scripts: { build: 'npm run build --workspaces', test: 'echo propio' } }));
  md(join(dir, 'apps/web'), { recursive: true });
  md(join(dir, 'apps/api/src'), { recursive: true });
  w(join(dir, 'apps/web/package.json'), JSON.stringify({ dependencies: { '@angular/core': '22' } }));
  w(join(dir, 'apps/api/package.json'), JSON.stringify({ dependencies: { '@nestjs/core': '12' }, devDependencies: { '@types/node': '22' } }));
  w(join(dir, 'apps/api/src/main.ts'), 'await app.listen(3000);');
  md(join(dir, 'node_modules/@angular/core'), { recursive: true });
  writeArchitecture(dir, { blueprint: 'web-api', mode: 'nueva', parts: [{ name: 'web', path: 'apps/web', kind: 'angular' }, { name: 'api', path: 'apps/api', kind: 'nestjs' }] });

  const res = ensureRunSetup(dir);
  assert.deepEqual(res.added.sort(), ['build:api', 'build:web', 'dev', 'dev:api', 'dev:web']);
  assert.deepEqual(res.files.sort(), ['scripts/dev.mjs', 'scripts/proxy.conf.json']);
  const pkg = JSON.parse(r(join(dir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts['test'], 'echo propio', 'no pisa scripts existentes');
  const proxy = JSON.parse(r(join(dir, 'scripts/proxy.conf.json'), 'utf8')) as Record<string, { pathRewrite?: Record<string, string> }>;
  assert.deepEqual(proxy['/api']!.pathRewrite, { '^/api': '' }, 'la API sin prefijo /api: el proxy lo quita');
  assert.ok(ex(join(dir, 'scripts/dev.mjs')));
  assert.deepEqual(ensureRunSetup(dir).added, [], 'idempotente');

  // NestJS declarado pero sin instalar → Guardian lo dice y ofrece npm install.
  const missing = missingDependencies(dir);
  assert.deepEqual(missing.sort(), ['@nestjs/core', '@types/node']);
  const issues = diagnoseRun({ log: ['npm error command sh -c vitest run'], running: false, exitCode: 1, hasNodeModules: true, missingDeps: missing });
  const deps = issues.find((i) => i.id === 'deps')!;
  assert.match(deps.detail, /@nestjs\/core/);
  assert.equal(deps.fixes[0]!.command, 'npm install');
  // Mensaje de Node ESM: "Cannot find package".
  const pk = diagnoseRun({ log: ["Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@nestjs/testing' imported from /x/app.spec.ts"], running: false, exitCode: 1, hasNodeModules: true });
  assert.ok(pk.some((i) => i.id === 'deps' || i.id === 'missing-package'));
});

test('Angular 22: OnPush por defecto, APIs vigentes y proyectos con versiones anteriores', () => {
  const dir = tmp();
  const cfg = writeArchitecture(dir, { blueprint: 'web-api', mode: 'nueva' });
  const web = cfg.parts.find((p) => p.kind === 'angular')!.path;
  const comp = { file: `${web}/src/app/features/a/pages/a.ts`, action: 'create' as const, content: "@Component({ selector: 'a', template: '' }) export class A {} provideHttpClient(withFetch());" };
  // v22 (o sin instalar): sin OnPush explícito está bien; withFetch() está obsoleto.
  const v22 = checkArchitecture([comp], cfg, { angular: { [web]: 22 } }).map((v) => v.code);
  assert.ok(!v22.includes('arquitectura:angular:onpush'));
  assert.ok(v22.includes('arquitectura:angular:with-fetch'));
  // v20: exige OnPush explícito y no marca withFetch().
  const v20 = checkArchitecture([comp], cfg, { angular: { [web]: 20 } }).map((v) => v.code);
  assert.ok(v20.includes('arquitectura:angular:onpush'));
  assert.ok(!v20.includes('arquitectura:angular:with-fetch'));

  const prompt = architecturePromptBlock(cfg);
  for (const re of [/Angular 22/, /Signal Forms/, /httpResource/, /@Service\(\)/, /@angular\/aria/, /Vitest/]) assert.match(prompt, re);
  assert.match(architecturePromptBlock(cfg, { angular: { [web]: 20 } }), /usa Angular 20[\s\S]*ChangeDetectionStrategy\.OnPush/);

  // Estado: una app recién creada con Angular 22 es zoneless sin provideZonelessChangeDetection().
  mkdirSync(join(dir, web, 'src', 'app'), { recursive: true });
  writeFileSync(join(dir, web, 'package.json'), JSON.stringify({ dependencies: { '@angular/core': '^22.3.0' } }));
  writeFileSync(join(dir, web, 'angular.json'), JSON.stringify({ projects: {} }));
  writeFileSync(join(dir, web, 'src', 'app', 'app.config.ts'), 'export const appConfig = { providers: [provideBrowserGlobalErrorListeners(), provideRouter(routes)] };');
  const st = architectureStatus(dir);
  const name = cfg.parts.find((p) => p.kind === 'angular')!.name;
  assert.equal(st.checks.find((c) => c.id === `${name}:zoneless`)?.status, 'pass');
  assert.equal(st.checks.find((c) => c.id === `${name}:angular-vigente`)?.status, 'pass');
  assert.ok(creationPlan(dir, cfg).some((s) => /--test-runner=vitest/.test(s.command ?? '')));
});

test('código de servidor en la web y archivos fuera de las partes: se rechazan y se dice dónde van', () => {
  const cfg = { version: 1, blueprint: 'custom', mode: 'existente', database: 'postgres', auth: 'jwt-rotativo', parts: [{ name: 'web', path: 'escuela/app', kind: 'angular' }, { name: 'api', path: 'escuela/api', kind: 'nestjs' }] } as unknown as ArchitectureConfig;
  const guard = "import { Injectable } from '@nestjs/common';\nimport { Reflector } from '@nestjs/core';\nexport class AuthGuard {}\n";
  const v = checkArchitecture([{ file: 'escuela/app/src/common/auth.guard.ts', action: 'create', content: guard }], cfg, { missingParts: [] });
  const server = v.find((x) => x.code === 'arquitectura:angular:codigo-de-servidor');
  assert.ok(server, 'NestJS en la web se rechaza');
  assert.match(server!.message, /escuela\/api\//);
  const web = checkArchitecture([{ file: 'escuela/api/src/x.ts', action: 'create', content: "import { signal } from '@angular/core';\n" }], cfg, { missingParts: [] });
  assert.ok(web.some((x) => x.code === 'arquitectura:nestjs:codigo-de-web'));
  // Solo tipos: se permite (import type no llega al bundle).
  const typeOnly = checkArchitecture([{ file: 'escuela/app/src/app/x.ts', action: 'create', content: "import type { Request } from 'express';\n" }], cfg, { missingParts: [] });
  assert.ok(!typeOnly.some((x) => x.code.endsWith('codigo-de-servidor')));
  // Fuera de toda parte (la IA inventó src/ en la raíz).
  const out = checkArchitecture([{ file: 'src/auth/auth.service.ts', action: 'create', content: 'export class AuthService {}\n' }], cfg, { missingParts: [] });
  assert.ok(out.some((x) => x.code === 'arquitectura:fuera-de-partes' && /escuela\/api\//.test(x.message)));
  // Docs y scripts sí pueden ir fuera; y con la arquitectura desactualizada no se bloquea.
  assert.ok(!checkArchitecture([{ file: 'scripts/seed.ts', action: 'create', content: '' }], cfg, { missingParts: [] }).some((x) => x.code === 'arquitectura:fuera-de-partes'));
  assert.ok(!checkArchitecture([{ file: 'src/auth/auth.service.ts', action: 'create', content: '' }], cfg, { missingParts: ['escuela/app'] }).some((x) => x.code === 'arquitectura:fuera-de-partes'));
});

test('sin arquitectura: una API NestJS sola rechaza pantallas de Angular y avisa del proyecto padre', () => {
  const mono = tmp();
  mkdirSync(join(mono, '.guardian'), { recursive: true });
  writeFileSync(join(mono, '.guardian', 'architecture.yaml'), 'blueprint: web-api\nmode: existente\nparts: []\n');
  const api = join(mono, 'module-api');
  mkdirSync(api, { recursive: true });
  writeFileSync(join(api, 'package.json'), JSON.stringify({ dependencies: { '@nestjs/core': '11.0.0' } }));
  const v = checkImplicitArchitecture(api, [
    { file: 'web/src/app/cuenta/eliminar-cuenta.component.ts', action: 'create', content: "import { Component } from '@angular/core';\n" },
    { file: 'src/modules/auth/auth.controller.ts', action: 'modify', content: "import { Controller } from '@nestjs/common';\n" },
  ]);
  assert.equal(v.length, 1);
  assert.equal(v[0]!.code, 'arquitectura:implicita:codigo-de-web');
  assert.match(v[0]!.message, /abre esa carpeta/);
  assert.match(implicitArchitecturePromptBlock(api) ?? '', /SOLO una API NestJS/);

  const web = tmp();
  writeFileSync(join(web, 'package.json'), JSON.stringify({ dependencies: { '@angular/core': '21.0.0' } }));
  const w = checkImplicitArchitecture(web, [{ file: 'src/app/x.ts', action: 'create', content: "import { Injectable } from '@nestjs/common';\n" }]);
  assert.equal(w[0]?.code, 'arquitectura:implicita:codigo-de-servidor');
  assert.deepEqual(checkImplicitArchitecture(tmp(), [{ file: 'a.component.ts', action: 'create', content: '' }]), []);
});
