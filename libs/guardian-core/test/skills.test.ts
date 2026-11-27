import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  buildProgress,
  checkArchitecture,
  checkSkillProposal,
  installSkill,
  loadSkills,
  readArchitecture,
  removeSkill,
  runFiles,
  runScripts,
  skillsOverview,
  SKILL_CATALOG,
  writeArchitecture,
} from '../src/core/index.js';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-skills-'));
  const put = (f: string, text: string) => {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  };
  writeArchitecture(dir, { blueprint: 'facciones', mode: 'nueva' });
  return { dir, put, cfg: readArchitecture(dir)! };
}

test('facciones: tres webs y una API dividida; no se mezclan entre sí', () => {
  const { cfg } = project();
  assert.deepEqual(cfg.facciones!.map((f) => [f.id, f.web]), [['cliente', 'apps/web-cliente'], ['negocio', 'apps/web-negocio'], ['admin', 'apps/web-admin']]);

  const cross = checkArchitecture(
    [
      { file: 'apps/web-cliente/src/app/features/perfil/perfil.ts', action: 'create', content: "import { X } from '../../../../../web-negocio/src/app/core/x';\n" },
      { file: 'apps/api/src/facciones/cliente/cuenta/cuenta.controller.ts', action: 'create', content: "import { Y } from '../../negocio/cuenta/negocio.service';\n" },
      { file: 'apps/api/src/facciones/cliente/cuenta/ok.controller.ts', action: 'create', content: "import { CuentaService } from '../../../modules/cuenta/cuenta.service';\n" },
    ],
    cfg,
  ).filter((v) => v.code === 'arquitectura:facciones:mezcla');
  assert.equal(cross.length, 2, 'web→web y facción→facción se rechazan; facción→dominio está permitido');

  const scripts = runScripts(cfg.parts);
  assert.equal(scripts['dev'], 'node scripts/dev.mjs');
  assert.match(scripts['dev:web-cliente']!, /--port 4200/);
  assert.match(scripts['dev:web-admin']!, /--port 4202/);
  const dev = runFiles([{ path: 'apps/web-cliente', port: 4200, tag: 'web-cliente' }, { path: 'apps/web-negocio', port: 4201, tag: 'web-negocio' }], 'apps/api', true)['scripts/dev.mjs']!;
  assert.match(dev, /web-negocio: http:\/\/localhost:4201/);
});

test('skills: catálogo instalable, paso acotado por facción con código de 6 dígitos', () => {
  const { dir } = project();
  assert.deepEqual(SKILL_CATALOG.map((s) => s.id), ['cuenta-acceso', 'pagos-cobros', 'comunicacion', 'operacion-negocio', 'api-integraciones', 'asistente-ia']);
  installSkill(dir, 'cuenta-acceso');
  assert.equal(loadSkills(dir).length, 1);

  const ov = skillsOverview(dir);
  const cuenta = ov.skills.find((s) => s.id === 'cuenta-acceso')!;
  assert.equal(cuenta.installed, true);
  assert.equal(ov.skills.find((s) => s.id === 'pagos-cobros')!.installed, false);
  const login = cuenta.steps.find((s) => s.id === 'login')!;
  assert.equal(login.status, 'pendiente');
  assert.deepEqual(login.facciones.map((f) => f.id), ['cliente', 'negocio', 'admin']);
  assert.match(login.task, /<!-- guardian:skill cuenta-acceso\/login -->/);
  assert.match(login.task, /POST \/api\/cliente\/cuenta\/login/);
  assert.match(login.task, /POST \/api\/admin\/cuenta\/login\/codigo/);
  assert.doesNotMatch(login.task, /\/api\/cliente\/cuenta\/login\/codigo/, 'el segundo factor es solo de administración');
  assert.ok(login.scope.includes('apps/api/src/facciones/negocio/cuenta/**'));
  assert.ok(login.scope.includes('apps/web-admin/src/app/core/**'), 'el login toca core/ (guard e interceptor)');
  const verif = cuenta.steps.find((s) => s.id === 'verificacion-email')!;
  assert.match(verif.task, /6 dígitos/);
  assert.match(verif.task, /5 intentos/);
  assert.deepEqual(verif.facciones.map((f) => f.id), ['cliente', 'negocio'], 'administración no se registra sola');
});

test('skills: Guardian verifica el paso en el código y valida la propuesta', () => {
  const { dir, put, cfg } = project();
  installSkill(dir, 'cuenta-acceso');
  for (const f of ['cliente', 'negocio', 'admin']) {
    put(`apps/api/src/facciones/${f}/cuenta/cuenta.controller.ts`, `@Controller('cuenta')\nexport class C {\n  @Post('login') a() {}\n${f === 'admin' ? "  @Post('login/codigo') b() {}\n" : ''}}\n`);
    put(`apps/web-${f}/src/app/app.routes.ts`, "export const routes = [{ path: 'login', loadComponent: () => import('./features/cuenta/login') }];\n");
  }
  put('apps/api/src/database/schema.ts', "export const sesiones = pgTable('sesiones', {});\nexport const intentos = pgTable('intentos_acceso', {});\n");
  put('apps/api/test/cuenta.e2e-spec.ts', "it('POST /api/cliente/cuenta/login', () => request.post('/api/x/cuenta/login'));\n");

  const login = skillsOverview(dir).skills[0]!.steps.find((s) => s.id === 'login')!;
  assert.equal(login.status, 'hecho', JSON.stringify(login.facciones));
  const b = buildProgress(dir);
  const phase = b.phases.find((p) => p.id === 'skill:cuenta-acceso')!;
  assert.ok(phase, 'el skill es una fase de la construcción');
  assert.equal(phase.items.find((i) => i.title.startsWith('Inicio de sesión'))!.done, true);
  assert.ok(!b.phases.some((p) => p.id === 'autenticacion'), 'reemplaza la fase genérica de login');

  const task = login.task;
  const v = checkSkillProposal(dir, task, [
    { file: 'apps/api/src/facciones/cliente/cuenta/cuenta.controller.ts', action: 'modify', content: "@Controller('cuenta')\nclass C { @Post('login') a() {} @Get('pagos') x() {} }" },
    { file: 'apps/api/src/modules/pagos/pagos.service.ts', action: 'create', content: 'export class P {}' },
    { file: 'apps/api/src/modules/cuenta/cuenta.service.ts', action: 'create', content: 'export class S {}' },
  ]);
  assert.deepEqual(v.map((x) => x.code).sort(), ['skill:endpoint-fuera', 'skill:fuera-de-alcance']);
  assert.ok(cfg.facciones);

  removeSkill(dir, 'cuenta-acceso');
  assert.equal(loadSkills(dir).length, 0);
  assert.ok(existsSync(join(dir, '.guardian/skills/cuenta-acceso.yaml.quitado')), 'lo editado se conserva');
});

test('skill asistente con IA: configuración solo superadmin, chat por facción y concierge con confirmación', () => {
  const { dir } = project();
  installSkill(dir, 'asistente-ia');
  const sk = skillsOverview(dir).skills.find((s) => s.id === 'asistente-ia')!;
  assert.equal(sk.installed, true);
  assert.deepEqual(sk.steps.map((s) => s.id), ['configuracion-ia', 'conocimiento', 'chat', 'concierge', 'soporte-humano', 'metricas']);
  const conf = sk.steps.find((s) => s.id === 'configuracion-ia')!;
  assert.deepEqual(conf.facciones.map((f) => f.id), ['admin']);
  assert.match(conf.task, /PUT \/api\/admin\/asistente\/configuracion\/llave/);
  assert.match(conf.task, /nunca llega al navegador/);
  const chat = sk.steps.find((s) => s.id === 'chat')!;
  assert.deepEqual(chat.facciones.map((f) => f.id), ['cliente', 'negocio']);
  assert.match(chat.task, /POST \/api\/cliente\/asistente\/conversaciones\/:id\/mensajes/);
  assert.match(chat.task, /inyección/);
  const concierge = sk.steps.find((s) => s.id === 'concierge')!;
  assert.match(concierge.task, /confirmación explícita/);
});
