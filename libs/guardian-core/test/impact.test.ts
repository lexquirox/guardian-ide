import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { checkAppImpact, findClientApps, projectIntegrity, stubMethods, detectEndpoints } from '../src/core/index.js';

/** Monorepo mínimo como module-school: API NestJS (Fastify) + app Angular hermana. */
function monorepo() {
  const base = mkdtempSync(join(tmpdir(), 'g-impact-'));
  const put = (p: string, c: string) => {
    mkdirSync(dirname(join(base, p)), { recursive: true });
    writeFileSync(join(base, p), c);
  };
  put('api/package.json', JSON.stringify({ dependencies: { '@nestjs/common': '1', '@nestjs/core': '1', '@nestjs/platform-fastify': '1' }, devDependencies: { supertest: '1' } }));
  put('api/tsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: './' } }));
  put(
    'api/src/main.ts',
    `import { NestFactory } from '@nestjs/core';\nasync function boot() {\n  const app = await NestFactory.create(AppModule);\n  app.setGlobalPrefix('api');\n  app.enableCors({ origin: true, credentials: true });\n}\n`,
  );
  put(
    'api/src/auth/auth.controller.ts',
    `import { Body, Controller, Post } from '@nestjs/common';\n\n@Controller('auth')\nexport class AuthController {\n  @Post('login')\n  login(@Body() dto: LoginDto) {\n    return this.auth.login(dto);\n  }\n}\n`,
  );
  put('api/src/security/turnstile.guard.ts', `import { UseGuards, applyDecorators } from '@nestjs/common';\nexport const TURNSTILE_HEADER = 'cf-turnstile-response';\nexport class TurnstileGuard {\n  canActivate(ctx) {\n    const req = ctx.switchToHttp().getRequest();\n    const id = req.headers['x-request-id'];\n    const token = req.headers[TURNSTILE_HEADER];\n    if (!token) {\n      throw new BadRequestException('x');\n    }\n    return this.verify(token, id ?? 'n');\n  }\n}\nexport const Turnstile = (action: string) => applyDecorators(UseGuards(TurnstileGuard));\n`);
  put('api/src/common/school.ts', `export function schoolOf(req) {\n  return req.headers?.['x-school-id'];\n}\n`);
  put(
    'api/src/settings/settings.controller.ts',
    `import { Controller, Get, Patch } from '@nestjs/common';\n\n@Controller('settings')\nexport class SettingsController {\n  @Get()\n  get() {\n    return this.svc.get();\n  }\n\n  @Patch()\n  update() {\n    return this.svc.update();\n  }\n}\n`,
  );
  put('api/src/admin/admin.module.ts', `import { Module } from '@nestjs/common';\n@Module({})\nexport class AdminModule {}\n`);
  put('api/src/auth/auth-user.ts', `export interface AuthUser {\n  id: string;\n  schoolId: string;\n  permissions: string[];\n}\n`);
  put('api/src/students/students.service.ts', `import type { AuthUser } from '../auth/auth-user';\nexport class StudentsService {\n  list(user: AuthUser) {\n    return this.repo.find({ school: user.schoolId });\n  }\n}\n`);
  const academic = [`import { Controller, Get } from '@nestjs/common';`, ``, `@Controller('schools/:schoolId/academic')`, `export class AcademicController {`];
  for (const r of ['grades', 'sections', 'subjects']) academic.push(`  @Get('${r}')`, `  @StaffAllowed()`, `  @RequirePermission(...VIEW)`, `  ${r}() {`, `    return this.svc.${r}();`, `  }`, ``);
  academic.push('}');
  put('api/src/academic/academic.controller.ts', academic.join('\n'));

  put('app/package.json', JSON.stringify({ dependencies: { '@angular/core': '1', rxjs: '1' } }));
  put('app/src/app/core/auth.interceptor.ts', `export const auth = (req, next) => next(req.clone({ setHeaders: { Authorization: 'Bearer x', 'X-School-Id': '1' } }));\n`);
  put(
    'app/src/app/core/api.service.ts',
    `export class Api {\n  base = environment.apiUrl;\n  login(b) { return this.http.post(\`\${this.base}/auth/login\`, b); }\n  settings() { return this.http.get(\`\${this.base}/settings\`); }\n  save(s) { return this.http.patch(\`\${this.base}/settings\`, s); }\n  grades(id) { return this.http.get(\`\${this.base}/schools/\${id}/academic/grades\`); }\n  sections(id) { return this.http.get(\`\${this.base}/schools/\${id}/academic/sections\`); }\n}\n`,
  );
  return { api: join(base, 'api'), base };
}

const codes = (r: { violations: { code: string }[] }) => r.violations.map((v) => v.code).sort();

test('encuentra el app cliente hermano (la que llama a esta API)', () => {
  const { api } = monorepo();
  const eps = ['src/auth/auth.controller.ts', 'src/settings/settings.controller.ts', 'src/academic/academic.controller.ts'].flatMap((f) => detectEndpoints(f, readFileSync(join(api, f), 'utf8')));
  const apps = findClientApps(api, eps, 'api');
  assert.deepEqual(apps.map((a) => a.dir), ['../app']);
  assert.ok(apps[0]!.headers.has('x-school-id'));
});

test('1) guard anti-bots que exige un token que el app no envía → bloquea', () => {
  const { api } = monorepo();
  const ctrl = `import { Body, Controller, Post, UseGuards } from '@nestjs/common';\n\n@Controller('auth')\nexport class AuthController {\n  @Post('login')\n  @Turnstile('login')\n  login(@Body() dto: LoginDto) {\n    return this.auth.login(dto);\n  }\n}\n`;
  const r = checkAppImpact(api, [{ file: 'src/auth/auth.controller.ts', action: 'modify', content: ctrl }], { task: 'Protege el login contra bots' });
  const v = r.violations.find((x) => x.code === 'impacto:cliente-no-envia');
  assert.ok(v, JSON.stringify(r.violations));
  assert.match(v!.message, /cf-turnstile-response/);
  assert.match(v!.message, /POST \/auth\/login/);
  assert.doesNotMatch(v!.message, /x-request-id/, 'lo opcional no cuenta');
  // Con @UseGuards directo también.
  const r2 = checkAppImpact(api, [{ file: 'src/auth/auth.controller.ts', action: 'modify', content: ctrl.replace("@Turnstile('login')", '@UseGuards(TurnstileGuard)') }]);
  assert.ok(r2.violations.some((x) => x.code === 'impacto:cliente-no-envia'));
});

test('2) CORS con allowedHeaders sin X-School-Id → bloquea', () => {
  const { api } = monorepo();
  const main = `import { NestFactory } from '@nestjs/core';\nasync function boot() {\n  const app = await NestFactory.create(AppModule);\n  app.setGlobalPrefix('api');\n  app.enableCors({ origin: ['https://x.do'], allowedHeaders: ['Content-Type', 'Authorization'] });\n}\n`;
  const r = checkAppImpact(api, [{ file: 'src/main.ts', action: 'modify', content: main }], { task: 'Endurece CORS' });
  const v = r.violations.find((x) => x.code === 'impacto:cors');
  assert.ok(v);
  assert.match(v!.message, /x-school-id/);
  assert.doesNotMatch(v!.message, /authorization/);
});

test('3) segundo módulo settings con GET/PATCH repetidos y AdminModule falso → bloquea', () => {
  const { api } = monorepo();
  const dup = `import { Controller, Get, Patch } from '@nestjs/common';\n\n@Controller('settings')\nexport class UserSettingsController {\n  @Get()\n  get() {\n    return this.s.read();\n  }\n  @Patch()\n  patch() {\n    return this.s.write();\n  }\n}\n`;
  const fakeAdmin = `import { Module } from '@nestjs/common';\n@Module({})\nexport class AdminModule {}\n`;
  const fakeSvc = `export class AdminAccountsService {\n  async listAccounts(): Promise<unknown[]> {\n    return [];\n  }\n}\n`;
  const r = checkAppImpact(api, [
    { file: 'src/users/settings/settings.controller.ts', action: 'create', content: dup },
    { file: 'src/admin2/admin.module.ts', action: 'create', content: fakeAdmin },
    { file: 'src/admin2/admin-accounts.service.ts', action: 'create', content: fakeSvc },
  ]);
  const c = codes(r);
  assert.equal(c.filter((x) => x === 'impacto:ruta-duplicada').length, 2, c.join());
  assert.ok(c.includes('impacto:nombre-duplicado'));
  assert.ok(c.includes('impacto:implementacion-vacia'));
});

test('4) AuthUser «reconstruido» sin campos que se usan → bloquea', () => {
  const { api } = monorepo();
  const r = checkAppImpact(api, [{ file: 'src/auth/auth-user.ts', action: 'modify', content: `export interface AuthUser {\n  id: string;\n  roles: string[];\n}\n` }]);
  const v = r.violations.find((x) => x.code === 'impacto:campos-quitados');
  assert.ok(v);
  assert.match(v!.message, /«schoolId»/);
  assert.match(v!.message, /students\.service\.ts/);
});

test('5) controlador reescrito con permisos más estrictos → bloquea; si la tarea pide permisos, queda como aviso', () => {
  const { api } = monorepo();
  const lines = [`import { Controller, Get } from '@nestjs/common';`, ``, `@Controller('schools/:schoolId/academic')`, `@OwnerOnly()`, `export class AcademicController {`];
  for (const r of ['grades', 'sections', 'subjects']) lines.push(`  @Get('${r}')`, `  @RequirePermission('structure.manage')`, `  ${r}() {`, `    return this.svc.${r}();`, `  }`, ``);
  lines.push('}');
  const r = checkAppImpact(api, [{ file: 'src/academic/academic.controller.ts', action: 'modify', content: lines.join('\n') }], { task: 'Agrega pruebas' });
  const access = r.violations.filter((x) => x.code === 'impacto:acceso');
  assert.equal(access.length, 3);
  assert.match(access[0]!.message, /StaffAllowed/);
  assert.match(access[0]!.message, /\.\.\/app\/src\/app\/core\/api\.service\.ts/);
  const r2 = checkAppImpact(api, [{ file: 'src/academic/academic.controller.ts', action: 'modify', content: lines.join('\n') }], { task: 'Autorización por recurso: restringe permisos del módulo académico' });
  assert.equal(r2.violations.filter((x) => x.code === 'impacto:acceso').length, 0);
  assert.equal(r2.notes.filter((x) => x.code === 'impacto:acceso').length, 3);
});

test('6) Angular dentro de la API o pruebas con express sin instalar → bloquea', () => {
  const { api } = monorepo();
  const r = checkAppImpact(api, [
    { file: 'web/src/app/account/delete-account.component.ts', action: 'create', content: `import { Component } from '@angular/core';\n@Component({ selector: 'x' })\nexport class DeleteAccountComponent {}\n` },
    { file: 'test/legacy.e2e-spec.ts', action: 'create', content: `import express from 'express';\nimport request from 'supertest';\nimport { join } from 'node:path';\nimport { x } from 'src/common/school';\n` },
  ]);
  const v = r.violations.filter((x) => x.code === 'impacto:paquete-no-instalado');
  assert.equal(v.length, 2);
  assert.match(v[0]!.message, /otro framework/);
  assert.match(v[1]!.message, /"express"/);
  assert.doesNotMatch(v[1]!.message, /supertest|src/);
});

test('un cambio puntual y correcto no tiene impacto', () => {
  const { api } = monorepo();
  const ctrl = `import { Body, Controller, Post } from '@nestjs/common';\n\n@Controller('auth')\nexport class AuthController {\n  @Post('login')\n  login(@Body() dto: LoginDto) {\n    // Normaliza el correo antes de buscarlo\n    return this.auth.login({ ...dto, email: dto.email.trim() });\n  }\n}\n`;
  const r = checkAppImpact(api, [{ file: 'src/auth/auth.controller.ts', action: 'modify', content: ctrl }]);
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.notes, []);
});

test('integridad del proyecto: detecta lo que dejó la IA en el estado actual', () => {
  const { api } = monorepo();
  const put = (p: string, c: string) => {
    mkdirSync(dirname(join(api, p)), { recursive: true });
    writeFileSync(join(api, p), c);
  };
  put('src/users/settings/settings.controller.ts', `@Controller('settings')\nexport class UserSettingsController {\n  @Get()\n  get() {\n    return 1;\n  }\n}\n`);
  put('src/admin2/admin.module.ts', `export class AdminModule {}\n`);
  put('web/src/x.component.ts', `import { Component } from '@angular/core';\n`);
  const r = projectIntegrity(api);
  const c = [...new Set(r.findings.map((f) => f.code))].sort();
  assert.deepEqual(c, ['integridad:nombre-duplicado', 'integridad:paquete-no-instalado', 'integridad:ruta-duplicada']);
  assert.deepEqual(r.clients, ['../app']);
  assert.deepEqual(stubMethods('class A {\n  async list(): Promise<X[]> {\n    return [];\n  }\n  ok() {\n    return this.x;\n  }\n}').map((s) => s.name), ['list']);
});

test('el tipo «reconstruido» en otro archivo y reexportado también cuenta; proveedores falsos y comentarios de relleno', () => {
  const { api } = monorepo();
  const r = checkAppImpact(api, [
    { file: 'src/auth/auth-user.ts', action: 'modify', content: `export type { AuthUser } from '../security/user.js';\n` },
    { file: 'src/security/user.ts', action: 'create', content: `export interface AuthUser {\n  id: string;\n}\n` },
  ]);
  const v = r.violations.find((x) => x.code === 'impacto:campos-quitados');
  assert.ok(v, JSON.stringify(r.violations));
  assert.match(v!.message, /reconstruida/);
  const mod = `@Module({\n  providers: [\n    // Lector por defecto vacío; reemplazar por el repositorio real de cuentas.\n    { provide: ACCOUNTS_READER, useValue: { find: async () => ({ rows: [], total: 0 }) } },\n  ],\n})\nexport class AccountsAdminModule {}\n`;
  const s = stubMethods(mod);
  assert.equal(s.length, 1, JSON.stringify(s));
  assert.match(s[0]!.returns, /proveedor falso/);
});

test('migraciones: renombre sin borrar el original y número ya usado en la carpeta → bloquea', async () => {
  const { checkRenames } = await import('../src/core/index.js');
  const { api } = monorepo();
  mkdirSync(join(api, 'db/migrations'), { recursive: true });
  writeFileSync(join(api, 'db/migrations/0101_fk_indexes_reports.sql'), '-- 0101\nCREATE INDEX a ON reports (school_id);\n');
  writeFileSync(join(api, 'db/migrations/0103_user_settings.sql'), 'ALTER TABLE users ADD COLUMN x int;\n');
  const copy = { file: 'db/migrations/0103_fk_indexes_reports.sql', action: 'create', content: '-- 0103 (antes 0101)\nCREATE INDEX a ON reports (school_id);\n' };
  const v = checkRenames(api, [copy], 'Renumera las migraciones 0101_fk_indexes_reports.sql');
  assert.deepEqual(v.map((x) => x.code).sort(), ['impacto:copia-sin-borrar', 'impacto:migracion-numero-usado']);
  // Bien hecho: número libre + borra el original.
  const ok = checkRenames(api, [{ ...copy, file: 'db/migrations/0104_fk_indexes_reports.sql' }, { file: 'db/migrations/0101_fk_indexes_reports.sql', action: 'delete' }], 'Renumera');
  assert.deepEqual(ok, []);
});
