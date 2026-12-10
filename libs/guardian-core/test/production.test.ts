import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkProduction, loadProject, writeArchitecture, productionPromptBlock, readProductionPolicy, syncProgress, updateProductionPolicy } from '../src/core/index.js';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-prod-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}
function put(root: string, file: string, content: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
}
const status = (r: ReturnType<typeof checkProduction>, id: string) => r.checks.find((c) => c.id === id)?.status;

const AUTH = `import { Controller, Post, Body } from '@nestjs/common';
@Controller('auth')
export class AuthController {
  @Post('login') login(@Body() b: unknown) { return b; }
  @Post('register') register(@Body() b: unknown) { return b; }
}
`;
const USERS = `import { Controller, Get, Patch, UseGuards } from '@nestjs/common';
@UseGuards(JwtAuthGuard)
@Controller('users')
export class UsersController {
  @Get('me') me() { return {}; }
  @Patch('me') update() { return {}; }
}
`;

test('producción: cuenta, historial y anti-bots fallan hasta que el código los cumple', () => {
  const p = project();
  put(p.root, 'src/auth/auth.controller.ts', AUTH);
  put(p.root, 'src/users/users.controller.ts', USERS);
  let r = checkProduction(p);
  assert.equal(r.ready, false);
  assert.equal(status(r, 'PROD-ACCOUNT-DELETE'), 'fail');
  assert.equal(status(r, 'PROD-AUDIT-HISTORY'), 'fail');
  assert.equal(status(r, 'PROD-BOT-PROTECTION'), 'fail');
  assert.equal(status(r, 'PROD-EDGE'), 'fail');
  assert.match(r.checks.find((c) => c.id === 'PROD-BOT-PROTECTION')!.fix ?? '', /Turnstile/);

  put(p.root, 'src/users/users.controller.ts', USERS.replace("@Patch('me') update() { return {}; }", "@Patch('me') update() { return {}; }\n  @Delete('me') remove() { this.audit.create({ action: 'account.deleted' }); return {}; }"));
  put(p.root, 'src/db/schema.ts', "export const auditLog = pgTable('audit_log', { id: serial('id') });\n");
  put(p.root, 'src/auth/turnstile.ts', "export async function verifyTurnstile(t: string) { return fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: t }); }\n");
  put(p.root, 'src/auth/auth.controller.ts', AUTH.replace('export class', '@UseGuards(TurnstileGuard)\nexport class'));
  put(p.root, 'test/users.e2e-spec.ts', "it('borra', () => request(app).delete('/users/me').expect(401));\nit('ok', () => request(app).delete('/users/me').set('Authorization', t).expect(204));\n");
  put(p.root, 'deploy/docker-compose.yml', 'services:\n  tunnel:\n    image: cloudflare/cloudflared\n');
  r = checkProduction(p);
  assert.equal(status(r, 'PROD-ACCOUNT-DELETE'), 'pass');
  assert.equal(status(r, 'PROD-AUDIT-HISTORY'), 'pass');
  // Otro DELETE bajo /account/ (no es eliminar la cuenta) sin prueba no la vuelve a bloquear.
  put(p.root, 'src/billing/payment-reports.controller.ts', "import { Controller, Delete } from '@nestjs/common';\n@Controller('account/payment-reports')\nexport class PaymentReportsController {\n  @Delete(':id') remove() { return {}; }\n}\n");
  r = checkProduction(p);
  assert.equal(status(r, 'PROD-ACCOUNT-DELETE'), 'pass', JSON.stringify(r.checks.find((c) => c.id === 'PROD-ACCOUNT-DELETE')));
  assert.ok(!r.checks.find((c) => c.id === 'PROD-ACCOUNT-DELETE')!.evidence.some((e) => e.includes('payment-reports')));
  assert.equal(status(r, 'PROD-BOT-PROTECTION'), 'pass', JSON.stringify(r.checks.find((c) => c.id === 'PROD-BOT-PROTECTION')));
  assert.equal(status(r, 'PROD-EDGE'), 'pass');
});

test('producción: manifest e íconos de la PWA', () => {
  const p = project();
  put(p.root, 'web/src/index.html', '<html><head><link rel="manifest" href="manifest.webmanifest"></head></html>');
  put(p.root, 'web/public/manifest.webmanifest', JSON.stringify({ name: 'App', short_name: 'App', start_url: '/', display: 'standalone', theme_color: '#000', background_color: '#fff', icons: [{ src: 'icons/192.png', sizes: '192x192' }] }));
  let r = checkProduction(p);
  const m = r.checks.find((c) => c.id === 'PROD-PWA-MANIFEST')!;
  assert.equal(m.status, 'fail');
  assert.ok(m.evidence.some((e) => /512/.test(e)) && m.evidence.some((e) => /maskable/.test(e)) && m.evidence.some((e) => /no existe/.test(e)));
  assert.equal(status(r, 'PROD-APP-ICONS'), 'fail');

  for (const f of ['192.png', '512.png', 'maskable-512.png']) put(p.root, `web/public/icons/${f}`, 'png');
  put(p.root, 'web/public/manifest.webmanifest', JSON.stringify({ name: 'App', short_name: 'App', start_url: '/', display: 'standalone', theme_color: '#000', background_color: '#fff', icons: [{ src: 'icons/192.png', sizes: '192x192' }, { src: 'icons/512.png', sizes: '512x512' }, { src: 'icons/maskable-512.png', sizes: '512x512', purpose: 'maskable' }] }));
  put(p.root, 'web/src/index.html', '<html><head><link rel="manifest" href="manifest.webmanifest"><link rel="icon" href="favicon.ico"><link rel="apple-touch-icon" href="icons/apple-180.png"></head></html>');
  r = checkProduction(p);
  assert.equal(status(r, 'PROD-PWA-MANIFEST'), 'pass');
  assert.equal(status(r, 'PROD-APP-ICONS'), 'pass');
});

test('producción: .env bloquea, entra al progreso y la política pide motivo', () => {
  const p = project();
  put(p.root, '.env', 'API_KEY=x');
  const r = checkProduction(p);
  assert.equal(status(r, 'PROD-SECRETS'), 'fail');
  assert.equal(r.ready, false);
  const prog = syncProgress(p);
  assert.ok(prog.items.some((i) => i.id === 'prod:PROD-SECRETS' && i.status === 'pending'));

  assert.throws(() => updateProductionPolicy(p, { disabledChecks: ['PROD-EDGE'], reason: 'no' }), /motivo/);
  assert.throws(() => updateProductionPolicy(p, { disabledChecks: ['PROD-SECRETS'], reason: 'Lo desactivo para probar' }), /no se puede/);
  const pol = updateProductionPolicy(p, { disabledChecks: ['PROD-EDGE'], reason: 'Se publica en intranet sin borde' });
  assert.deepEqual(readProductionPolicy(p.root).disabledChecks, ['PROD-EDGE']);
  assert.ok(pol.version);
  assert.equal(status(checkProduction(p), 'PROD-EDGE'), 'na');
  assert.doesNotMatch(productionPromptBlock(p.root), /PROD-EDGE/);
  assert.match(productionPromptBlock(p.root), /PROD-BOT-PROTECTION/);
});

test('una app nueva sin construir no puede verse casi lista para producción', () => {
  const p = project();
  writeArchitecture(p.root, { blueprint: 'web-api', mode: 'nueva' });
  // Plantilla de ejemplo de Angular sin reemplazar.
  put(p.root, 'apps/web/package.json', JSON.stringify({ dependencies: { '@angular/core': '^22.3.0' } }));
  put(p.root, 'apps/web/src/app/app.html', '<h1>Hello, {{ title() }}</h1><p>Congratulations! Your app is running.</p>');
  const r = checkProduction(p, { save: false });
  const built = r.checks.find((c) => c.id === 'PROD-APP-BUILT')!;
  assert.equal(built.status, 'fail');
  assert.match(built.evidence.join('\n'), /Construcción al \d+%/);
  assert.ok(!r.ready);
  assert.ok(r.score < 50, `puntaje ${r.score}`);
  assert.throws(() => updateProductionPolicy(p, { disabledChecks: ['PROD-APP-BUILT'], reason: 'Quiero publicarla ya mismo' }), /no se puede/);
});

test('producción: endpoints sin prueba traen una tarea acotada al archivo con más pendientes', () => {
  const p = project();
  put(p.root, 'src/a.controller.ts', "import { Controller, Get } from '@nestjs/common';\n@Controller('a')\nexport class A {\n  @Get('uno') uno() {}\n  @Get('dos') dos() {}\n}\n");
  put(p.root, 'src/b.controller.ts', "import { Controller, Get } from '@nestjs/common';\n@Controller('b')\nexport class B {\n  @Get('x') x() {}\n}\n");
  const c = checkProduction(p).checks.find((x) => x.id === 'PROD-ENDPOINT-TESTS')!;
  assert.equal(c.status, 'fail');
  assert.match(c.fix ?? '', /src\/a\.controller\.ts/);
  assert.match(c.fix ?? '', /GET \/a\/uno/);
  assert.doesNotMatch(c.fix ?? '', /\/b\/x/, 'un archivo por tarea');
});
