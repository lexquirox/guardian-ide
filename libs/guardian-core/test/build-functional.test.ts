import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { functionalPhases, plannedModules, readArchitecture, writeArchitecture } from '../src/core/index.js';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-func-'));
  const put = (f: string, text: string) => {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  };
  writeArchitecture(dir, { blueprint: 'web-api', mode: 'nueva' });
  put('apps/web/src/app/app.html', '<!-- is only a placeholder --> Hello, web');
  put('apps/api/src/app.controller.ts', "@Controller()\nexport class AppController { @Get() hi() { return 'hi'; } }");
  return { dir, put, cfg: readArchitecture(dir)! };
}

test('app vacía (solo el andamiaje): nada funcional cuenta como hecho', () => {
  const { dir, cfg } = project();
  const ph = functionalPhases(dir, cfg);
  assert.deepEqual(ph.map((p) => p.id), ['conexion', 'autenticacion', 'modulos', 'app-web']);
  assert.ok(ph.every((p) => p.done === 0), 'ni base, ni login, ni módulos, ni web real');
  assert.match(ph[0]!.next!.task!, /nunca en archivos \.env/i);
  assert.match(ph[1]!.next!.task!, /Argon2id/);
  assert.match(ph[2]!.items[0]!.title, /## Módulos/);
});

test('módulos del documento de arquitectura y verificación en el código', () => {
  const { dir, put, cfg } = project();
  put('docs/arquitectura.md', '# Arquitectura\n\n## Módulos\n\n- `solicitudes`: el cliente publica su necesidad\n- **propuestas**: ofertas de los proveedores\n- `auth`: aparte\n\n## Datos\n- `no-es-modulo`: x\n');
  assert.deepEqual(plannedModules(dir), ['solicitudes', 'propuestas']);

  put('apps/api/package.json', JSON.stringify({ dependencies: { 'drizzle-orm': '1', pg: '8', argon2: '0.4' } }));
  put('apps/api/src/database/db.ts', "import { drizzle } from 'drizzle-orm/node-postgres';\nimport { Pool } from 'pg';\nexport const db = drizzle(new Pool());");
  put('apps/api/src/database/schema.ts', "export const usuarios = pgTable('usuarios', {});\nexport const sesiones = pgTable('sesiones', {});");
  put('apps/api/drizzle/0001_base.sql', 'create table usuarios();');
  put('apps/api/src/health/health.controller.ts', "await db.execute(sql`select 1`);");
  put('apps/api/src/modules/solicitudes/solicitudes.controller.ts', "@Controller('solicitudes')\nexport class C { @Get() list() { return this.repo.select(); } }");
  put('apps/web/src/app/features/solicitudes/lista.ts', '@Component({})\nexport class Lista {}');
  put('apps/web/src/app/x.ts', '@Component({})\nexport class X {}');
  put('apps/web/src/app/app.routes.ts', "export const routes = [{ path: 'login', loadComponent: () => import('./x') }, { path: 'solicitudes', loadComponent: () => import('./features/solicitudes/lista') }, { path: 'x', canActivate: [authGuard] }];");

  put('apps/api/src/modules/auth/auth.controller.ts', "@Controller('auth')\nexport class AuthController {\n@Post('login') a(){}\n@Post('logout') b(){}\n@Get('me') c(){}\n}");
  // Aún sin módulos registrados en AppModule: los controladores no exponen nada y no cuentan.
  const sinCablear = Object.fromEntries(functionalPhases(dir, cfg).map((p) => [p.id, p]));
  assert.equal(sinCablear['autenticacion']!.items[0]!.done, false);
  assert.equal(sinCablear['modulos']!.items[0]!.done, false);

  put('apps/api/src/main.ts', "const app = await NestFactory.create(AppModule);");
  put('apps/api/src/app.module.ts', "@Module({ imports: [AuthModule, SolicitudesModule] })\nexport class AppModule {}");
  put('apps/api/src/modules/auth/auth.module.ts', "@Module({ controllers: [AuthController] })\nexport class AuthModule {}");
  put('apps/api/src/modules/solicitudes/solicitudes.module.ts', "@Module({ controllers: [C] })\nexport class SolicitudesModule {}");
  put('apps/api/src/modules/auth/auth.controller.ts', "@Controller('auth')\nexport class AuthController {\n@Post('login') a(){}\n@Post('logout') b(){}\n@Get('me') c(){}\n}");
  put('apps/web/src/app/app.html', '<app-shell><router-outlet /></app-shell>');
  put('apps/web/src/app/layout/shell.ts', '@Component({})\nexport class Shell {}');

  const ph = Object.fromEntries(functionalPhases(dir, cfg).map((p) => [p.id, p]));
  assert.equal(ph['conexion']!.status, 'hecho');
  assert.equal(ph['autenticacion']!.status, 'hecho');
  assert.deepEqual(ph['modulos']!.items.map((i) => [i.title, i.done]), [['solicitudes: API + web', true], ['propuestas: API + web', false]]);
  assert.match(ph['modulos']!.next!.task!, /Módulo `propuestas`/);
  assert.equal(ph['app-web']!.status, 'en-curso');
  assert.deepEqual(ph['app-web']!.items.find((i) => /Esqueletos/.test(i.title))?.done, false);

  // Con el componente de esqueleto y una vista con datos que lo usa, la fase queda hecha.
  put('apps/web/src/app/shared/skeleton/skeleton.ts', "@Component({ selector: 'app-skeleton', template: '' })\nexport class Skeleton {}");
  put('apps/web/src/app/features/solicitudes/lista.ts', "@Component({ templateUrl: './lista.html' })\nexport class Lista { items = httpResource(() => '/api/solicitudes'); }");
  put('apps/web/src/app/features/solicitudes/lista.html', '@if (items.isLoading()) { <app-skeleton variant="fila" /> }');
  const ph2 = Object.fromEntries(functionalPhases(dir, cfg).map((p) => [p.id, p]));
  assert.equal(ph2['app-web']!.status, 'hecho');
});
