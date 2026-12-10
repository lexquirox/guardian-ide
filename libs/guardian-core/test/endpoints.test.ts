import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkEndpointTests, detectEndpoints, extractTestCalls, normalizeRoute } from '../src/core/index.js';

const NEST = `
import { Controller, Get, Post, Param, Body, UseGuards } from '@nestjs/common';

@UseGuards(JwtAuthGuard)
@Controller('orders')
export class OrdersController {
  @Get()
  list() { return []; }

  @Get(':id')
  one(@Param('id') id: string) { return id; }

  @Public()
  @Post('webhook')
  hook(@Body() b: unknown) { return b; }
}
`;

const EXPRESS = `
router.get('/health', (req, res) => res.json({ ok: true }));
router.post('/items', requireAuth, async (req, res) => res.status(201).end());
`;

test('normaliza rutas con parámetros e interpolaciones', () => {
  assert.equal(normalizeRoute('/api//orders/${id}?x=1'), '/api/orders/:p');
  assert.equal(normalizeRoute('orders/'), '/orders');
});

test('detecta endpoints NestJS con guards de clase y @Public', () => {
  const eps = detectEndpoints('src/orders/orders.controller.ts', NEST);
  assert.deepEqual(
    eps.map((e) => `${e.method} ${e.path} ${e.protected}`),
    ['GET /orders true', 'GET /orders/:id true', 'POST /orders/webhook false'],
  );
});

test('detecta endpoints Express y su middleware de auth', () => {
  const eps = detectEndpoints('src/routes.ts', EXPRESS);
  assert.deepEqual(eps.map((e) => `${e.method} ${e.path} ${e.protected}`), ['GET /health false', 'POST /items true']);
});

test('no considera endpoints dentro de archivos de prueba', () => {
  assert.equal(detectEndpoints('src/orders.controller.spec.ts', NEST).length, 0);
});

test('extrae llamadas de supertest e inject por caso', () => {
  const calls = extractTestCalls(
    'test/orders.e2e-spec.ts',
    `it('lista', async () => { await request(app.getHttpServer()).get('/api/orders').set(auth).expect(200); });
     it('sin token', async () => { await request(app.getHttpServer()).get(\`/api/orders/\${id}\`).expect(401); });
     test('inject', async () => { const r = await app.inject({ method: 'POST', url: '/orders/webhook' }); expect(r.statusCode).toBe(201); });`,
  );
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path} ${c.checksAuth}`),
    ['GET /api/orders false', 'GET /api/orders/:p true', 'POST /orders/webhook false'],
  );
});

test('la IA no puede omitir pruebas de endpoints', () => {
  const r = checkEndpointTests({
    changes: [{ file: 'src/orders/orders.controller.ts', action: 'create', content: NEST }],
    declaredTests: [{ file: 'test/orders.e2e-spec.ts', covers: ['GET /orders'] }],
  });
  const codes = r.violations.map((v) => v.code);
  assert.ok(codes.includes('endpoint-sin-prueba'));
  assert.ok(codes.includes('prueba-inexistente'));
});

test('prueba declarada que no llama al endpoint es rechazada', () => {
  const r = checkEndpointTests({
    changes: [
      { file: 'src/routes.ts', action: 'create', content: `router.get('/health', (req, res) => res.json({}));` },
      { file: 'test/health.test.ts', action: 'create', content: `it('ok', () => { expect(1).toBe(1); });` },
    ],
    declaredTests: [{ file: 'test/health.test.ts', covers: ['GET /health'] }],
  });
  const codes = r.violations.map((v) => v.code);
  assert.ok(codes.includes('endpoint-sin-prueba'));
  assert.ok(codes.includes('prueba-no-llama-endpoint'));
});

test('endpoint protegido exige caso 401/403; con él pasa', () => {
  const ctrl = `@UseGuards(AuthGuard)\n@Controller('items')\nexport class C {\n  @Post()\n  create() { return 1; }\n}`;
  const withoutAuth = checkEndpointTests({
    changes: [
      { file: 'src/items.controller.ts', action: 'create', content: ctrl },
      { file: 'test/items.e2e-spec.ts', action: 'create', content: `it('crea', () => request(app).post('/items').set(t).expect(201));` },
    ],
    declaredTests: [{ file: 'test/items.e2e-spec.ts', covers: ['POST /items'] }],
  });
  assert.deepEqual(withoutAuth.violations.map((v) => v.code), ['endpoint-sin-prueba-auth']);

  const ok = checkEndpointTests({
    changes: [
      { file: 'src/items.controller.ts', action: 'create', content: ctrl },
      {
        file: 'test/items.e2e-spec.ts',
        action: 'create',
        content: `it('crea', () => request(app).post('/items').set(t).expect(201));\nit('rechaza', () => request(app).post('/items').expect(401));`,
      },
    ],
    declaredTests: [{ file: 'test/items.e2e-spec.ts', covers: ['POST /items'] }],
  });
  assert.deepEqual(ok.violations, []);
});

test('usa pruebas existentes del proyecto y respeta la política desactivada', () => {
  const r = checkEndpointTests({
    changes: [{ file: 'src/routes.ts', action: 'modify', content: `app.get('/health', (q, s) => s.send('ok'));` }],
    declaredTests: [],
    existingTests: [{ file: 'test/health.test.ts', content: `it('ok', async () => { expect((await fetch(base + '/health')).status).toBe(200); });` }],
  });
  // fetch con concatenación no es literal: no cuenta. Con literal sí.
  assert.equal(r.violations[0]?.code, 'endpoint-sin-prueba');
  const r2 = checkEndpointTests({
    changes: [{ file: 'src/routes.ts', action: 'modify', content: `app.get('/health', (q, s) => s.send('ok'));` }],
    declaredTests: [],
    existingTests: [{ file: 'test/health.test.ts', content: `it('ok', async () => { expect((await fetch('/health')).status).toBe(200); });` }],
  });
  assert.deepEqual(r2.violations, []);
  const off = checkEndpointTests({
    changes: [{ file: 'src/routes.ts', action: 'modify', content: `app.get('/x', h);` }],
    declaredTests: [],
    policy: { enabled: false, requireAuthTests: true, testFiles: [], publicMarkers: [] },
  });
  assert.deepEqual(off.violations, []);
});

test('reconoce ayudantes propios call(MÉTODO, ruta)', () => {
  const calls = extractTestCalls('test/server.test.ts', "test('x', async () => { assert.equal((await call('PUT', '/api/guardian/security', ok, {})).status, 401); });");
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path} ${c.checksAuth}`), ['PUT /api/guardian/security true']);
});

test('pruebas: un ayudante que comprueba 401 cuenta para los casos que lo llaman', () => {
  const spec = `
describe('sync', () => {
  async function check(method, url, fn, status = 200) {
    const res = await app.inject({ method, url, headers: AUTH });
    expect(res.statusCode).toBe(status);
    const denied = await app.inject({ method, url });
    expect(denied.statusCode).toBe(401);
  }
  it('GET /sync/device', () => check('GET', '/sync/device', 'license'));
  it('POST /sync/push', () => check('POST', '/sync/push', 'push', 201));
});`;
  const calls = extractTestCalls('test/offline-sync.e2e-spec.ts', spec);
  const device = calls.filter((c) => c.path === '/sync/device');
  assert.ok(device.length > 0, 'encuentra la llamada');
  assert.ok(device.every((c) => c.checksAuth), 'el 401 del ayudante cuenta');
  // Un ayudante que no comprueba 401 no lo inventa.
  const plain = extractTestCalls('t.spec.ts', "async function get(url) { return app.inject({ method: 'GET', url }); }\nit('x', () => call('GET', '/a'));");
  assert.ok(plain.every((c) => !c.checksAuth));
});
