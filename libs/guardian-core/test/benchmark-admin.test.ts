import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { benchmarkTemplate, readBenchmarkConfig, nextEngine } from '../src/core/benchmark.js';
import { saveBenchmarkSettings, importK6Script, exportK6Script, clearK6Script, benchmarkReadiness, findRateLimit } from '../src/core/benchmark-admin.js';

function proj() {
  const r = mkdtempSync(join(tmpdir(), 'bad-'));
  mkdirSync(join(r, '.guardian'), { recursive: true });
  writeFileSync(join(r, '.guardian/benchmark.yaml'), benchmarkTemplate([{ method: 'GET', path: '/a' }], 'http://localhost:3000/api'));
  mkdirSync(join(r, 'src'));
  writeFileSync(join(r, 'src/app.module.ts'), "ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),\n");
  return r;
}

test('guardar ajustes conserva comentarios y cambia escenarios, motor y carga', () => {
  const r = proj();
  const c = saveBenchmarkSettings(r, { users: 10, engine: 'k6', network: 'ninguna', datasetRecords: 20000, scenarios: [{ weight: 60, method: 'get', path: '/x' }, { weight: 40, method: 'POST', path: '/y', body: { a: 1 } }] });
  assert.equal(c.users, 10);
  assert.equal(c.engine, 'k6');
  assert.equal(c.scenarios.length, 2);
  assert.deepEqual(c.scenarios[1]!.body, { a: 1 });
  assert.match(readFileSync(join(r, '.guardian/benchmark.yaml'), 'utf8'), /# Red simulada/);
  assert.throws(() => saveBenchmarkSettings(r, { scenarios: [{ weight: 1, method: 'GET', path: '/u/:id' }] }), /parámetros/);
});

test('k6: exportar, importar con validación y quitar', () => {
  const r = proj();
  assert.match(exportK6Script(r).command, /k6 run \.guardian\/benchmarks\/k6-guardian\.js/);
  assert.throws(() => importK6Script(r, "import http from 'k6/http';\nexport default function () { http.get('https://api.module.school/x'); }"), /producción/);
  assert.throws(() => importK6Script(r, 'console.log(1)'), /k6\/http/);
  const ok = importK6Script(r, "import http from 'k6/http';\nexport default function () { http.get(__ENV.GUARDIAN_BASE_URL + '/x', { headers: JSON.parse(__ENV.GUARDIAN_HEADERS) }); }");
  assert.deepEqual(ok.warnings, []);
  const c = readBenchmarkConfig(r)!;
  assert.equal(c.k6Script, '.guardian/benchmarks/k6-propio.js');
  assert.equal(nextEngine(c, true).use, 'k6');
  clearK6Script(r);
  assert.equal(readBenchmarkConfig(r)!.k6Script, undefined);
});

test('preparación: detecta el rate-limit que cortaría la prueba y propone tarea', () => {
  const r = proj();
  assert.equal(findRateLimit(r)?.limit, 300);
  const items = benchmarkReadiness(r, readBenchmarkConfig(r), { probe: { results: [{ ok: true, status: 200 }] } });
  const rl = items.find((i) => i.id === 'rate-limit')!;
  assert.equal(rl.ok, false);
  assert.match(rl.task!, /BENCHMARK_MODE/);
  assert.equal(nextEngine(readBenchmarkConfig(r)!, true).use, 'guardian');
});

test('revisar toda la API: mide cada GET, salta escrituras y parámetros sin valor, y crea tareas por endpoint lento', async () => {
  const { sweepApi, sweepParams, saveBenchmarkParams } = await import('../src/core/benchmark-admin.js');
  const r = proj();
  writeFileSync(join(r, 'src/app.module.ts'), '');
  const eps = [{ method: 'GET', path: '/rapido' }, { method: 'GET', path: '/lento' }, { method: 'GET', path: '/roto' }, { method: 'GET', path: '/escuelas/:schoolId/notas' }, { method: 'POST', path: '/notas' }];
  assert.deepEqual(sweepParams(eps), ['schoolId']);
  const fake = (async (url: string) => {
    if (url.endsWith('/lento')) await new Promise((x) => setTimeout(x, 400));
    return new Response('{}', { status: url.endsWith('/roto') ? 500 : 200 });
  }) as unknown as typeof fetch;
  saveBenchmarkSettings(r, { thresholds: { p95Ms: 200 } });
  let res = await sweepApi(r, eps, {}, { fetchImpl: fake, samples: 2 });
  assert.equal(res.rows.length, 3);
  assert.equal(res.rows[0]!.verdict, 'error');
  assert.equal(res.rows[1]!.path, '/lento');
  assert.equal(res.rows[1]!.verdict, 'lento');
  assert.equal(res.skipped.length, 2);
  assert.ok(res.tasks.some((t) => t.id === 'lento:GET /lento'));
  saveBenchmarkParams(r, { schoolId: '42' });
  res = await sweepApi(r, eps, {}, { fetchImpl: fake, samples: 2 });
  assert.equal(res.rows.length, 4);
});
