import assert from 'node:assert/strict';
import { cpSync, mkdtempSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { loadProject, type LlmProvider } from '@guardian/core';
import { migrate, openDatabase } from '@guardian/db';
import { createServerApp, type AppConfig } from '../src/app.factory.js';

const TOKEN = 'token-de-prueba-123';
const EDGE = 'secreto-cloudflare-456';
const API = 'api.tudominio.com';
const PWA = 'https://ide.tudominio.com';

const proposal = JSON.stringify({
  plan: 'Crear archivo de reporte de prueba',
  reasoning: 'Prueba del servidor de Guardian',
  businessImpact: 'Ninguno, es una prueba automatizada',
  rulesAffected: [],
  securityRisks: [{ risk: 'ninguno', mitigation: 'no aplica' }],
  changes: [{ file: 'src/reports/r.ts', action: 'create', content: 'export const r = 1;\n', explanation: 'reporte' }],
  tests: [],
  securityChecklist: [
    { control: 'SEC-INPUT', status: 'cumple', evidence: 'sin entradas externas' },
    { control: 'SEC-ERRORS', status: 'cumple', evidence: 'sin manejo de errores' },
    { control: 'SEC-SECRETS', status: 'cumple', evidence: 'sin secretos en el código' },
  ],
  requiresApproval: false,
});

let app: INestApplication;
let port: number;

const config: AppConfig = {
  app: { name: 'test', version: '0.0.1' },
  server: { port: 0, guardianProject: '', bodyLimit: '1mb', trustProxy: 'loopback' },
  database: { mode: 'local' },
  security: {
    allowedOrigins: [PWA],
    appOrigins: ['capacitor://localhost', 'app://guardian'],
    allowedHosts: [API],
    requireEdgeHeader: true,
    rateLimit: { windowSeconds: 60, maxRequests: 1000, sensitiveMaxRequests: 10 },
  },
};

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gsrv-'));
  cpSync(join(import.meta.dirname, '..', '..', '..', '..', 'libs', 'guardian-core', 'example-project'), dir, { recursive: true });
  const project = loadProject(dir);
  const database = await openDatabase({ mode: 'local' });
  await migrate(database);
  const provider: LlmProvider = { complete: async () => proposal };
  app = await createServerApp({ config, deps: { project, provider, database, version: '0.0.1' }, apiToken: TOKEN, edgeSecret: EDGE, logger: false });
  await app.listen(0, '127.0.0.1');
  port = (app.getHttpServer().address() as AddressInfo).port;
});

after(async () => {
  await app.close();
});

function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: any }>((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      { host: '127.0.0.1', port, method, path, headers: { ...headers, ...(payload ? { 'content-type': 'application/json' } : {}) } },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let parsed: unknown = data;
          try {
            parsed = JSON.parse(data);
          } catch {
            /* texto */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: parsed });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const ok = { host: API, 'x-origin-auth': EDGE, origin: PWA, authorization: `Bearer ${TOKEN}` };

test('health es público pero exige host y header de Cloudflare', async () => {
  assert.equal((await call('GET', '/api/health', { host: API, 'x-origin-auth': EDGE })).status, 200);
  assert.equal((await call('GET', '/api/health', { host: API })).status, 403, 'sin header de borde');
  assert.equal((await call('GET', '/api/health', { host: '203.0.113.10', 'x-origin-auth': EDGE })).status, 403, 'por IP directa');
});

test('solo acepta orígenes de tus dominios', async () => {
  assert.equal((await call('GET', '/api/guardian/pending', ok)).status, 200);
  assert.equal((await call('GET', '/api/guardian/pending', { ...ok, origin: 'https://evil.com' })).status, 403);
  assert.equal((await call('GET', '/api/guardian/pending', { ...ok, origin: 'capacitor://localhost' })).status, 200, 'app móvil');
});

test('POST sin Origin exige Referer de un dominio permitido', async () => {
  const { origin: _o, ...noOrigin } = ok;
  assert.equal((await call('POST', '/api/guardian/tasks', noOrigin, { task: 'hola mundo' })).status, 403);
  const withRef = await call('POST', '/api/guardian/tasks', { ...noOrigin, referer: `${PWA}/tareas` }, { task: 'Crear reporte' });
  assert.equal(withRef.status, 201);
});

test('sin token o con token incorrecto → 401', async () => {
  const { authorization: _a, ...noToken } = ok;
  assert.equal((await call('GET', '/api/guardian/pending', noToken)).status, 401);
  assert.equal((await call('GET', '/api/guardian/pending', { ...ok, authorization: 'Bearer malo' })).status, 401);
});

test('CORS: solo refleja orígenes permitidos', async () => {
  const pre = await call('OPTIONS', '/api/guardian/pending', { host: API, 'x-origin-auth': EDGE, origin: PWA, 'access-control-request-method': 'GET' });
  assert.equal(pre.headers['access-control-allow-origin'], PWA);
  assert.equal(pre.headers['access-control-allow-credentials'], undefined);
});

test('cabeceras de seguridad presentes y sin x-powered-by', async () => {
  const r = await call('GET', '/api/guardian/pending', ok);
  assert.ok(String(r.headers['content-security-policy']).includes("default-src 'none'"));
  assert.ok(r.headers['strict-transport-security']);
  assert.equal(r.headers['x-powered-by'], undefined);
});

test('validación estricta de entrada', async () => {
  assert.equal((await call('POST', '/api/guardian/tasks', ok, { task: 'x' })).status, 400);
  assert.equal((await call('POST', '/api/guardian/tasks', ok, { task: 'tarea válida', extra: 1 })).status, 400, 'campos desconocidos');
  assert.equal((await call('POST', '/api/guardian/proposals/no-uuid/approve', ok, {})).status, 400);
});

test('flujo completo por la API: tarea → aprobar → aplicar → historial', async () => {
  const t = await call('POST', '/api/guardian/tasks', ok, { task: 'Crear reporte' });
  assert.equal(t.status, 201);
  assert.equal(t.body.status, 'pending_approval');
  const id = t.body.taskId as string;
  assert.equal((await call('POST', `/api/guardian/proposals/${id}/apply`, ok, {})).status, 409, 'sin aprobar');
  assert.equal((await call('POST', `/api/guardian/proposals/${id}/approve`, ok, { note: 'ok' })).status, 200);
  const a = await call('POST', `/api/guardian/proposals/${id}/apply`, ok, {});
  assert.equal(a.status, 200);
  assert.deepEqual(a.body.files, ['src/reports/r.ts']);
  const h = await call('GET', '/api/guardian/history.md', ok);
  assert.ok(String(h.body).includes('Historial estratégico'));
  const pl = await call('GET', '/api/guardian/pipeline', ok);
  assert.equal(pl.status, 200);
  assert.ok(Array.isArray(pl.body.queue) && Array.isArray(pl.body.automations) && typeof pl.body.proposals.pending === 'number');
  const tl = await call('GET', '/api/guardian/history/timeline', ok);
  assert.equal(tl.status, 200);
  const task = tl.body.tasks.find((x: { taskId: string }) => x.taskId === id);
  assert.equal(task.outcome, 'applied');
  assert.deepEqual(task.files.map((f: { file: string; applied: boolean }) => [f.file, f.applied]), [['src/reports/r.ts', true]]);
  assert.deepEqual(task.steps.filter((s: { actor: string }) => s.actor === 'tu').map((s: { title: string }) => s.title), ['Pediste la tarea', 'Aprobaste la propuesta', 'Aplicaste los cambios']);
  assert.ok([401, 403].includes((await call('GET', '/api/guardian/history/timeline', {})).status), 'sin credenciales no hay historial');
  assert.equal((await call('GET', '/api/guardian/audit/verify', ok)).body.ok, true);
});

test('seguridad: GET/PUT /guardian/security con token, validación y versión', async () => {
  const { authorization: _a, ...noToken } = ok;
  assert.equal((await call('GET', '/api/guardian/security', noToken)).status, 401);
  assert.equal((await call('PUT', '/api/guardian/security', noToken, { reason: 'motivo suficiente' })).status, 401);

  const g = await call('GET', '/api/guardian/security', ok);
  assert.equal(g.status, 200);
  assert.ok(g.body.controls.some((c: { id: string; locked: boolean }) => c.id === 'SEC-SECRETS' && c.locked));

  assert.equal((await call('PUT', '/api/guardian/security', ok, { reason: 'corto' })).status, 400);
  assert.equal((await call('PUT', '/api/guardian/security', ok, { disabledControls: ['SEC-SECRETS'], reason: 'Intento de apagar secretos' })).status, 400);

  const u = await call('PUT', '/api/guardian/security', ok, { disabledControls: ['SEC-CORS'], endpointTesting: { requireAuthTests: false }, reason: 'Proyecto interno sin navegador' });
  assert.equal(u.status, 200);
  assert.ok(u.body.version);
  assert.equal(u.body.controls.find((c: { id: string }) => c.id === 'SEC-CORS').enabled, false);
  assert.equal(u.body.endpointTesting.requireAuthTests, false);
});

test('cada endpoint protegido rechaza sin token (401)', async () => {
  const { authorization: _a, ...noToken } = ok;
  const id = '00000000-0000-4000-8000-000000000000';
  assert.equal((await call('POST', `/api/guardian/proposals/${id}/reject`, noToken, {})).status, 401);
  assert.equal((await call('POST', `/api/guardian/proposals/${id}/rollback`, noToken, {})).status, 401);
  assert.equal((await call('GET', '/api/guardian/history', noToken)).status, 401);
  assert.equal((await call('GET', '/api/guardian/policy', noToken)).status, 401);
  assert.equal((await call('POST', '/api/guardian/assess', noToken, {})).status, 401);
  assert.equal((await call('GET', '/api/guardian/versions', noToken)).status, 401);
  assert.equal((await call('POST', '/api/guardian/versions', noToken, {})).status, 401);
});

test('rechazo, historial, política, diagnóstico y versiones con token', async () => {
  const t = await call('POST', '/api/guardian/tasks', ok, { task: 'Crear reporte para rechazar' });
  assert.equal(t.status, 201);
  const rej = await call('POST', `/api/guardian/proposals/${t.body.taskId}/reject`, ok, { note: 'No lo necesitamos' });
  assert.equal(rej.status, 200);
  assert.equal(rej.body.status, 'rejected');
  // Rollback de algo que nunca se aplicó: conflicto o error de validación, nunca 5xx.
  const rb = await call('POST', `/api/guardian/proposals/${t.body.taskId}/rollback`, ok, {});
  assert.ok(rb.status >= 400 && rb.status < 500, `rollback → ${rb.status}`);

  const hist = await call('GET', '/api/guardian/history', ok);
  assert.equal(hist.status, 200);
  assert.ok(hist.body.totals.tasks >= 1);

  const pol = await call('GET', '/api/guardian/policy', ok);
  assert.equal(pol.status, 200);
  assert.ok(Array.isArray(pol.body.securityControls));

  const as = await call('POST', '/api/guardian/assess', ok, {});
  assert.equal(as.status, 200);
  assert.equal(typeof as.body.score, 'number');
  assert.ok(as.body.endpoints);

  const sv = await call('POST', '/api/guardian/versions', ok, { note: 'Versión desde la prueba' });
  assert.equal(sv.status, 200);
  const vs = await call('GET', '/api/guardian/versions', ok);
  assert.equal(vs.status, 200);
  assert.ok(vs.body.versions.length >= 1);
});

test('chat y actividad: token, validación y conversación persistente', async () => {
  const { authorization: _a, ...noToken } = ok;
  assert.equal((await call('GET', '/api/guardian/activity', noToken)).status, 401);
  assert.equal((await call('GET', '/api/guardian/chats', noToken)).status, 401);
  assert.equal((await call('POST', '/api/guardian/chat', noToken, { text: 'hola' })).status, 401);
  assert.equal((await call('GET', '/api/guardian/chats/00000000-0000-4000-8000-000000000000', noToken)).status, 401);

  assert.equal((await call('POST', '/api/guardian/chat', ok, { text: 'hola', extra: true })).status, 400);
  assert.equal((await call('POST', '/api/guardian/chat', ok, { text: 'x', images: [{ name: 'a', mediaType: 'image/svg+xml', base64: 'PHN2Zz4=' }] })).status, 400);

  const c = await call('POST', '/api/guardian/chat', ok, { text: '¿Qué reglas aplican?', context: { route: '/inicio' } });
  assert.equal(c.status, 200);
  assert.ok(c.body.session.id);
  assert.equal(c.body.reply.role, 'assistant');

  const list = await call('GET', '/api/guardian/chats', ok);
  assert.equal(list.status, 200);
  assert.ok(list.body.some((x: { id: string }) => x.id === c.body.session.id));
  const one = await call('GET', `/api/guardian/chats/${c.body.session.id}`, ok);
  assert.equal(one.status, 200);
  assert.equal(one.body.messages.length, 2);
  assert.equal((await call('GET', '/api/guardian/chats/00000000-0000-4000-8000-000000000000', ok)).status, 404);

  const act = await call('GET', '/api/guardian/activity', ok);
  assert.equal(act.status, 200);
  assert.ok(act.body.totals.chats >= 1);
  assert.ok(Array.isArray(act.body.perDay));
});

test('progreso: token, validación, pendiente propio y estados', async () => {
  const { authorization: _a, ...noToken } = ok;
  assert.equal((await call('GET', '/api/guardian/progress', noToken)).status, 401);
  assert.equal((await call('POST', '/api/guardian/progress', noToken, { title: 'Integrar pagos' })).status, 401);
  assert.equal((await call('PUT', '/api/guardian/progress/manual:x', noToken, { status: 'done' })).status, 401);

  const r = await call('GET', '/api/guardian/progress', ok);
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.items));
  assert.equal(typeof r.body.summary.percent, 'number');

  assert.equal((await call('POST', '/api/guardian/progress', ok, { title: 'x' })).status, 400);
  assert.equal((await call('POST', '/api/guardian/progress', ok, { title: 'Integrar pagos', extra: 1 })).status, 400);
  const added = await call('POST', '/api/guardian/progress', ok, { title: 'Integrar pagos con Azul', detail: 'Checkout' });
  assert.equal(added.status, 201);
  const item = added.body.items.find((i: { title: string }) => i.title === 'Integrar pagos con Azul');
  assert.equal(item.status, 'pending');

  assert.equal((await call('PUT', `/api/guardian/progress/${encodeURIComponent(item.id)}`, ok, { status: 'blocked' })).status, 400);
  assert.equal((await call('PUT', `/api/guardian/progress/${encodeURIComponent(item.id)}`, ok, { status: 'discarded', note: 'no' })).status, 400);
  const done = await call('PUT', `/api/guardian/progress/${encodeURIComponent(item.id)}`, ok, { status: 'done' });
  assert.equal(done.status, 200);
  assert.equal(done.body.items.find((i: { id: string }) => i.id === item.id).status, 'done');
  assert.equal((await call('PUT', '/api/guardian/progress/manual%3Ano-existe', ok, { status: 'done' })).status, 400);
});

test('automatización: cadenas con token, validación y acciones', async () => {
  const { authorization: _a, ...noToken } = ok;
  assert.equal((await call('GET', '/api/guardian/automation', noToken)).status, 401);
  assert.equal((await call('POST', '/api/guardian/automation', noToken, { fromProgress: ['manual:x'] })).status, 401);
  assert.equal((await call('PUT', '/api/guardian/automation/00000000-0000-4000-8000-000000000000', noToken, { action: 'pause' })).status, 401);
  assert.equal((await call('GET', '/api/guardian/automation/00000000-0000-4000-8000-000000000000', noToken)).status, 401);

  const list = await call('GET', '/api/guardian/automation', ok);
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body.chains));

  assert.equal((await call('POST', '/api/guardian/automation', ok, {})).status, 400);
  assert.equal((await call('POST', '/api/guardian/automation', ok, { fromTaskId: 'no-es-uuid' })).status, 400);

  const added = await call('POST', '/api/guardian/progress', ok, { title: 'Exportar reportes a CSV', detail: 'Desde el panel' });
  const item = added.body.items.find((i: { title: string }) => i.title === 'Exportar reportes a CSV');
  const created = await call('POST', '/api/guardian/automation', ok, { fromProgress: [item.id], everyMinutes: 10 });
  assert.equal(created.status, 201);
  assert.equal(created.body.steps.length, 1);
  assert.equal(created.body.everyMinutes, 10);

  const id = created.body.id;
  assert.equal((await call('PUT', `/api/guardian/automation/${id}`, ok, { action: 'volar' })).status, 400);
  const paused = await call('PUT', `/api/guardian/automation/${id}`, ok, { action: 'pause' });
  assert.equal(paused.status, 200);
  assert.equal(paused.body.status, 'paused');
  const one = await call('GET', `/api/guardian/automation/${id}`, ok);
  assert.equal(one.status, 200);
  assert.equal((await call('GET', '/api/guardian/automation/no-uuid', ok)).status, 400);
  assert.equal((await call('GET', '/api/guardian/automation/00000000-0000-4000-8000-000000000000', ok)).status, 404);
  const cancelled = await call('PUT', `/api/guardian/automation/${id}`, ok, { action: 'cancel' });
  assert.equal(cancelled.body.status, 'cancelled');
});

test('pase a producción: token, informe y política con motivo', async () => {
  const { authorization: _a, ...noToken } = ok;
  assert.equal((await call('GET', '/api/guardian/production', noToken)).status, 401);
  assert.equal((await call('GET', '/api/guardian/production/policy', noToken)).status, 401);
  assert.equal((await call('PUT', '/api/guardian/production/policy', noToken, { reason: 'Motivo suficientemente largo' })).status, 401);

  const r = await call('GET', '/api/guardian/production', ok);
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.ready, 'boolean');
  assert.ok(r.body.checks.some((c: { id: string }) => c.id === 'PROD-BOT-PROTECTION'));

  const pol = await call('GET', '/api/guardian/production/policy', ok);
  assert.equal(pol.status, 200);
  assert.ok(pol.body.catalog.length >= 8);

  assert.equal((await call('PUT', '/api/guardian/production/policy', ok, { reason: 'corto' })).status, 400);
  assert.equal((await call('PUT', '/api/guardian/production/policy', ok, { disabledChecks: ['PROD-SECRETS'], reason: 'Quiero desactivarlo ahora' })).status, 400);
  const upd = await call('PUT', '/api/guardian/production/policy', ok, { disabledChecks: ['PROD-EDGE'], reason: 'Intranet sin borde por ahora' });
  assert.equal(upd.status, 200);
  assert.deepEqual(upd.body.disabledChecks, ['PROD-EDGE']);
  assert.ok(upd.body.version);
});

test('auditoría: estado y reparación con token', async () => {
  const { authorization: _a, ...noToken } = ok;
  assert.equal((await call('GET', '/api/guardian/audit', noToken)).status, 401);
  assert.equal((await call('POST', '/api/guardian/audit/repair', noToken, {})).status, 401);
  const st = await call('GET', '/api/guardian/audit', ok);
  assert.equal(st.status, 200);
  assert.equal(st.body.ok, true);
  const r = await call('POST', '/api/guardian/audit/repair', ok, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.repaired, false);
});

test('tareas en segundo plano: token, validación, inicio y consulta', async () => {
  const { authorization: _a, ...noToken } = ok;
  assert.equal((await call('POST', '/api/guardian/tasks/jobs', noToken, { task: 'Validar límites' })).status, 401);
  assert.equal((await call('GET', '/api/guardian/tasks/jobs', noToken)).status, 401);
  assert.equal((await call('GET', '/api/guardian/tasks/jobs/00000000-0000-4000-8000-000000000000', noToken)).status, 401);
  assert.equal((await call('POST', '/api/guardian/tasks/jobs', ok, { task: 'x', extra: 1 })).status, 400);
  const started = await call('POST', '/api/guardian/tasks/jobs', ok, { task: 'Agregar validación del límite diario en pagos' });
  assert.equal(started.status, 202);
  assert.ok(['running', 'done'].includes(started.body.status));
  let job = started.body;
  for (let i = 0; i < 100 && job.status === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 30));
    job = (await call('GET', `/api/guardian/tasks/jobs/${started.body.id}`, ok)).body;
  }
  assert.notEqual(job.status, 'running');
  assert.ok(job.events.some((e: { stage: string }) => e.stage === 'context'));
  const list = await call('GET', '/api/guardian/tasks/jobs', ok);
  assert.ok(list.body.some((j: { id: string }) => j.id === started.body.id));
  assert.equal((await call('GET', '/api/guardian/tasks/jobs/00000000-0000-4000-8000-000000000000', ok)).status, 404);
});

test('arquitectura: consultar, adoptar con validación y crear la cadena de pasos', async () => {
  const { authorization: _a, ...noToken } = ok;
  assert.equal((await call('GET', '/api/guardian/architecture', noToken)).status, 401);
  const s0 = await call('GET', '/api/guardian/architecture', ok);
  assert.equal(s0.status, 200);
  assert.ok(s0.body.blueprints.some((b: { id: string }) => b.id === 'web-api'));
  assert.equal((await call('PUT', '/api/guardian/architecture', ok, { blueprint: 'api', mode: 'nueva', parts: [{ name: 'api', path: '../fuera', kind: 'nestjs' }] })).status, 400, 'ruta fuera del proyecto');
  assert.equal((await call('PUT', '/api/guardian/architecture', ok, { blueprint: 'api', mode: 'nueva', data: { money: 'float' } })).status, 400, 'parámetro de datos inválido');
  const s1 = await call('PUT', '/api/guardian/architecture', ok, { blueprint: 'api', mode: 'existente', parts: [{ name: 'api', path: '.', kind: 'nestjs' }], data: { money: 'libro', charges: ['mora'], scale: 'grande' } });
  assert.equal(s1.status, 200);
  assert.equal(s1.body.config.data.money, 'libro');
});

test('diseño: definir marca y pantallas, agregar notas y validar entradas', async () => {
  assert.equal((await call('PUT', '/api/guardian/design', ok, { primary: 'rojo' })).status, 400);
  assert.equal((await call('PUT', '/api/guardian/design', ok, { primary: '#0F766E', extra: 1 })).status, 400);
  const r = await call('PUT', '/api/guardian/design', ok, { primary: '#0F766E', themes: 'ambos', shape: 'suave', screens: [{ id: 'login', notes: 'Con logo arriba.' }] });
  assert.equal(r.status, 200);
  assert.equal(r.body.colors.primary, '#0F766E');
  assert.equal(r.body.screens[0].id, 'login');
  const note = await call('POST', '/api/guardian/design/references', ok, { folder: 'pantalla-login', name: 'Errores', text: 'Mensajes bajo cada campo.' });
  assert.equal(note.status, 200);
  assert.equal((await call('POST', '/api/guardian/design/references', ok, { folder: '../x', name: 'a', text: 'b' })).status, 400);
  const setup = await call('GET', '/api/guardian/design/setup', ok);
  assert.equal(setup.body.primary, '#0F766E');
});
