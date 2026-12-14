import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import {
  authHeaders,
  benchmarkGate,
  lastProbe,
  benchmarkOverview,
  benchmarkTemplate,
  checkProduction,
  DEFAULT_BENCHMARK,
  importK6Summary,
  initBenchmark,
  judgeBenchmark,
  listBenchmarks,
  loadProject,
  memoryGrowth,
  readBenchmarkConfig,
  runBenchmark,
  setBaseline,
  type BenchmarkConfig,
  type BenchmarkResult,
  type RunMetrics,
} from '../src/core/index.js';

/**
 * Benchmark confiable: Guardian mide, decide si la medición vale (máquina libre, calentamiento,
 * repeticiones sin ruido) y si cumple (p95/p99, errores, req/s, fugas, línea base).
 */

let server: Server;
let base = '';
let failRate = 0;
before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/lento') return void setTimeout(() => res.end('ok'), 40);
    if (Math.random() < failRate) {
      res.statusCode = 500;
      return void res.end('mal');
    }
    res.setHeader('content-type', 'application/json');
    res.end('{"ok":true}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-bench-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

const cfg = (over: Partial<BenchmarkConfig> = {}): BenchmarkConfig => ({
  ...DEFAULT_BENCHMARK,
  target: { url: base, environment: 'local' },
  network: 'ninguna',
  users: 4,
  durationSeconds: 0.6,
  warmupSeconds: 0.2,
  runs: 3,
  // El contenedor de pruebas puede estar ocupado: no se evalúa aquí la carga de la máquina.
  maxIdleLoad: 100,
  // Con todos los archivos de prueba corriendo a la vez (macOS), el p95 de 0,6 s varía mucho
  // entre corridas: aquí no se juzga el ruido (eso lo prueba «juicio: ruido…» con su propio límite).
  maxVariancePct: 10_000,
  // Umbrales holgados: estas pruebas validan el motor, no la velocidad de la máquina (en macOS
  // «npm test» corre todos los archivos de prueba a la vez y los tiempos se disparan).
  thresholds: { p95Ms: 10_000, p99Ms: 20_000, maxErrorRate: 0.01, minRps: 1 },
  dataset: { records: 50_000, minRecords: 10_000 },
  scenarios: [
    { name: 'lectura', weight: 70, method: 'GET', path: '/a' },
    { name: 'búsqueda', weight: 30, method: 'GET', path: '/b?q=x' },
  ],
  ...over,
});

test('benchmark: 3 corridas con calentamiento, válido y aprobado; queda en el historial y la auditoría', async () => {
  failRate = 0;
  const p = project();
  const phases = new Set<string>();
  const r = await runBenchmark(p, { onProgress: (x) => phases.add(x.phase) }, cfg());
  assert.equal(r.runs.length, 3);
  assert.ok(r.summary.requests > 0);
  assert.ok(r.summary.p95Ms >= r.summary.p50Ms);
  assert.equal(r.valid, true, JSON.stringify(r.issues));
  assert.equal(r.passed, true, JSON.stringify(r.issues));
  assert.ok(phases.has('midiendo'));
  assert.ok(r.issues.some((i) => i.code === 'red-local'), 'avisa que localhost sin red es optimista');
  assert.deepEqual(r.summary.byScenario.map((s) => s.name).sort(), ['búsqueda', 'lectura'], 'tráfico mixto por escenario');
  assert.equal(listBenchmarks(p.root).length, 1);
  assert.ok(r.resources.length > 0, 'muestra la CPU del generador');
});

test('benchmark: una respuesta rápida con errores 500 no aprueba', async () => {
  failRate = 0.5;
  const p = project();
  const r = await runBenchmark(p, {}, cfg({ runs: 3 }));
  failRate = 0;
  assert.equal(r.passed, false);
  assert.ok(r.issues.some((i) => i.code === 'errores'));
  assert.ok(r.summary.byStatus['500']! > 0);
});

test('benchmark: la red simulada suma latencia', async () => {
  const p = project();
  const r = await runBenchmark(p, {}, cfg({ network: { latencyMs: 50, jitterMs: 0, lossPct: 0 }, runs: 3 }));
  assert.ok(r.summary.p50Ms >= 50, `p50 ${r.summary.p50Ms}`);
  assert.equal(r.environment.network.latencyMs, 50);
});

test('benchmark: nunca contra producción; la clave sale del vault (variable), no del YAML', async () => {
  const p = project();
  await assert.rejects(runBenchmark(p, {}, cfg({ target: { url: base, environment: 'produccion' } })), /producción/);
  await assert.rejects(runBenchmark(p, { env: {} }, cfg({ target: { url: base, environment: 'local', authEnv: 'GUARDIAN_SECRET_BENCH' } })), /GUARDIAN_SECRET_BENCH/);
  let auth = '';
  const r = await runBenchmark(p, { env: { GUARDIAN_SECRET_BENCH: 'abc' }, fetchImpl: (async (u: string, init: RequestInit) => { auth = (init.headers as Record<string, string>).authorization; return fetch(u, init); }) as typeof fetch }, cfg({ runs: 1, target: { url: base, environment: 'local', authEnv: 'GUARDIAN_SECRET_BENCH' } }));
  assert.equal(auth, 'Bearer abc');
  assert.ok(r.issues.some((i) => i.code === 'pocas-corridas' && i.level === 'invalida'), 'una sola corrida no basta');
});

const metrics = (p95: number, rps = 100): RunMetrics => ({ requests: 1000, rps, p50Ms: p95 / 2, p95Ms: p95, p99Ms: p95 * 1.5, maxMs: p95 * 2, errors: 0, errorRate: 0, byStatus: {}, byScenario: [] });
const raw = (p95s: number[], extra: Partial<BenchmarkResult> = {}) => {
  const mean = p95s.reduce((a, b) => a + b, 0) / p95s.length;
  const sd = Math.sqrt(p95s.reduce((n, x) => n + (x - mean) ** 2, 0) / p95s.length);
  return {
    id: 'x' + Math.random(),
    at: new Date().toISOString(),
    source: 'guardian' as const,
    target: { url: 'https://staging.ejemplo.com', environment: 'staging' },
    environment: { platform: 'linux', cpus: 4, cpuModel: 'x', memGb: 8, node: 'v22', loadBefore: 0.1, network: { latencyMs: 60, jitterMs: 20, lossPct: 0.5, name: '4g' } },
    config: { users: 10, durationSeconds: 30, warmupSeconds: 10, runs: 3, thresholds: cfg().thresholds, regressionPct: 15, maxVariancePct: 10 },
    runs: p95s.map((p) => metrics(p)),
    summary: metrics(p95s[1]!),
    variancePct: Math.round((sd / mean) * 1000) / 10,
    resources: [],
    ...extra,
  };
};
const judgeCfg = { ...cfg(), thresholds: { p95Ms: 500, p99Ms: 1000, maxErrorRate: 0.01, minRps: 1 }, maxVariancePct: 10, maxIdleLoad: 0.75 };

test('juicio: ruido entre corridas o máquina ocupada invalidan la medición', () => {
  assert.equal(judgeBenchmark(raw([100, 101, 99]), judgeCfg).valid, true);
  const noisy = judgeBenchmark(raw([60, 100, 160]), judgeCfg);
  assert.equal(noisy.valid, false);
  assert.ok(noisy.issues.some((i) => i.code === 'ruido'));
  const busy = judgeBenchmark(raw([100, 100, 100], { environment: { ...raw([1]).environment, loadBefore: 2 } }), judgeCfg);
  assert.ok(busy.issues.some((i) => i.code === 'maquina-ocupada'));
  const empty = judgeBenchmark(raw([100, 100, 100]), { ...judgeCfg, dataset: undefined });
  assert.ok(empty.issues.some((i) => i.code === 'sin-datos' && i.level === 'aviso'));
});

test('juicio: retroceso frente a la línea base y fuga de memoria', () => {
  const baseline = judgeBenchmark(raw([100, 100, 100]), judgeCfg);
  const worse = judgeBenchmark(raw([130, 130, 130]), judgeCfg, baseline);
  assert.equal(worse.passed, false);
  assert.equal(worse.baseline!.deltaP95Pct, 30);
  assert.ok(worse.issues.some((i) => i.code === 'retroceso'));
  const leak = Array.from({ length: 12 }, (_, i) => ({ t: i, rssMb: 100 + i * 8, runnerCpuPct: 10 }));
  assert.ok(memoryGrowth(leak)! > 20);
  const leaky = judgeBenchmark(raw([100, 100, 100], { resources: leak, memoryGrowthPct: memoryGrowth(leak) }), judgeCfg);
  assert.ok(leaky.issues.some((i) => i.code === 'fuga-memoria'));
  const flat = Array.from({ length: 12 }, (_, i) => ({ t: i, rssMb: 100 + (i % 2) * 3, runnerCpuPct: 10 }));
  assert.ok(!judgeBenchmark(raw([100, 100, 100], { resources: flat, memoryGrowthPct: memoryGrowth(flat) }), judgeCfg).issues.some((i) => i.code === 'fuga-memoria'));
});

test('línea base: solo una corrida válida y aprobada; el pase a producción la usa', async () => {
  failRate = 0;
  const p = project();
  assert.equal(benchmarkGate(p.root).status, 'na', 'sin benchmark no bloquea');
  initBenchmark(p.root, [{ method: 'GET', path: '/a' }, { method: 'GET', path: '/b' }, { method: 'POST', path: '/c' }], base);
  assert.equal(benchmarkGate(p.root).status, 'warn', 'configurado pero sin correr');
  const yaml = readBenchmarkConfig(p.root)!;
  assert.equal(yaml.scenarios.length, 2, 'solo lecturas activas; las escrituras quedan comentadas');
  const ok = await runBenchmark(p, {}, cfg());
  assert.equal(setBaseline(p.root, ok.id).id, ok.id);
  const bad = await runBenchmark(p, {}, cfg({ runs: 1 }));
  assert.throws(() => setBaseline(p.root, bad.id), /no es válida/);
  const prod = checkProduction(p, { save: false }).checks.find((c) => c.id === 'PROD-BENCHMARK')!;
  assert.equal(prod.status, 'warn', 'la última medición no es confiable');
  const ov = benchmarkOverview(p.root);
  assert.equal(ov.baseline?.id, ok.id);
  assert.equal(ov.history.length, 2);
});

test('k6: importa el resumen (--summary-export) y lo juzga igual', () => {
  const p = project();
  writeFileSync(join(p.root, '.guardian/benchmark.yaml'), benchmarkTemplate([{ method: 'GET', path: '/x' }], 'https://staging.ejemplo.com'));
  const r = importK6Summary(p, JSON.stringify({ metrics: { http_req_duration: { med: 40, 'p(95)': 900, 'p(99)': 1500, max: 2000 }, http_reqs: { count: 5000, rate: 80 }, http_req_failed: { value: 0.002 } } }));
  assert.equal(r.source, 'k6');
  assert.equal(r.summary.p95Ms, 900);
  assert.ok(r.issues.some((i) => i.code === 'p95' && i.level === 'falla'));
  assert.ok(r.issues.some((i) => i.code === 'pocas-corridas' && i.level === 'aviso'), 'en k6 es aviso, no invalida');
  assert.equal(benchmarkGate(p.root).status, 'fail');
  assert.throws(() => importK6Summary(p, '{"metrics":{}}'), /k6/);
});

test('benchmark: prueba previa; si todo responde 401 no mide (no son tiempos reales) y dice qué hacer', async () => {
  const p = project();
  const fake = (async (u: string) => new Response('no', { status: new URL(u).pathname === '/a' ? 401 : 401 })) as typeof fetch;
  await assert.rejects(runBenchmark(p, { fetchImpl: fake }, cfg()), /No se midió.*401.*sesión/s);
  const probe = lastProbe(p.root)!;
  assert.equal(probe.results.length, 2);
  assert.ok(probe.results.every((x) => !x.ok && x.status === 401 && /sesión de prueba/.test(x.note ?? '')));
});

test('benchmark: un escenario que falla en la prueba previa no se carga y queda avisado', async () => {
  failRate = 0;
  const p = project();
  const r = await runBenchmark(p, {}, cfg({ runs: 1, scenarios: [{ name: 'ok', weight: 1, method: 'GET', path: '/a' }, { name: 'roto', weight: 1, method: 'GET', path: '/b', expect: [201] }] }));
  assert.deepEqual(r.summary.byScenario.map((s) => s.name), ['ok']);
  assert.ok(r.issues.some((i) => i.code === 'escenarios-fallidos' && i.message.includes('roto')));
  assert.equal(r.preflight?.find((x) => x.name === 'roto')?.ok, false);
  assert.ok(r.summary.byScenario[0]!.byStatus?.['200']);
});

test('juicio: con la mayoría de respuestas en error la medición no vale (aunque sea rápida)', () => {
  const run: RunMetrics = { requests: 100, rps: 500, p50Ms: 5, p95Ms: 8, p99Ms: 9, maxMs: 10, errors: 100, errorRate: 1, byStatus: { '401': 100 }, byScenario: [] };
  const r = judgeBenchmark(
    { id: 'x', at: new Date().toISOString(), source: 'guardian', target: { url: 'https://api.x.com', environment: 'staging' }, environment: { platform: 'darwin', cpus: 8, cpuModel: 'm', memGb: 16, node: 'v22', loadBefore: 0.1, network: { name: 'real', latencyMs: 0, jitterMs: 0, lossPct: 0 } }, config: { users: 1, durationSeconds: 1, warmupSeconds: 1, runs: 3, thresholds: DEFAULT_BENCHMARK.thresholds, regressionPct: 15, maxVariancePct: 10 }, runs: [run, run, run], summary: run, variancePct: 0, resources: [] },
    { ...DEFAULT_BENCHMARK, scenarios: [{ name: 'a', weight: 1, method: 'GET', path: '/a' }, { name: 'b', weight: 1, method: 'GET', path: '/b' }], dataset: { records: 1e5 } },
  );
  assert.equal(r.valid, false);
  assert.ok(r.issues.some((i) => i.code === 'respuestas-error' && /401 ×100/.test(i.message)));
});

test('sesión de prueba: token, cookie o cualquier cabecera', () => {
  assert.deepEqual(authHeaders('abc'), { authorization: 'Bearer abc' });
  assert.deepEqual(authHeaders('Basic dXM='), { authorization: 'Basic dXM=' });
  assert.deepEqual(authHeaders('Cookie: sid=1; x=2'), { cookie: 'sid=1; x=2' });
  assert.deepEqual(authHeaders('X-Api-Key: k'), { 'x-api-key': 'k' });
});

test('puerta: una corrida vieja «válida» con casi todo en error sigue bloqueando y explica qué hacer', async () => {
  const { mkdirSync } = await import('node:fs');
  const p = project();
  writeFileSync(join(p.root, '.guardian/benchmark.yaml'), benchmarkTemplate([{ method: 'GET', path: '/x' }], 'https://staging.ejemplo.com'));
  const run: RunMetrics = { requests: 100, rps: 500, p50Ms: 5, p95Ms: 8, p99Ms: 9, maxMs: 10, errors: 100, errorRate: 1, byStatus: { '401': 100 }, byScenario: [] };
  const runs = join(p.root, '.guardian/benchmarks/runs');
  mkdirSync(runs, { recursive: true });
  writeFileSync(join(runs, '2026-12-08-x.json'), JSON.stringify({ id: 'x', at: new Date().toISOString(), source: 'guardian', target: { url: 'https://staging.ejemplo.com', environment: 'staging' }, summary: run, variancePct: 7, valid: true, passed: false, issues: [] }));
  const g = benchmarkGate(p.root);
  assert.equal(g.status, 'fail');
  assert.match(g.evidence[0]!, /no mide tu API.*100 %.*Rendimiento/);
});

test('k6: si está instalado, «Correr benchmark» genera el script, lo corre las veces configuradas e importa cada resumen', async () => {
  const { chmodSync, mkdtempSync: mk, writeFileSync: wf } = await import('node:fs');
  const { join: j } = await import('node:path');
  const { tmpdir: t } = await import('node:os');
  const { k6Script } = await import('../src/core/index.js');
  // k6 falso: escribe un resumen como el real en la ruta de --summary-export.
  const d = mk(j(t(), 'fake-k6-'));
  const bin = j(d, 'k6');
  wf(bin, `#!/bin/sh\nwhile [ "$1" != "--summary-export" ]; do shift; done\nprintf '%s' '{"metrics":{"http_req_duration":{"med":20,"p(95)":40,"p(99)":60,"max":90,"min":5},"http_reqs":{"count":1000,"rate":120},"http_req_failed":{"value":0}}}' > "$2"\n`);
  chmodSync(bin, 0o755);
  const p = project();
  const r = await runBenchmark(p, { findK6: () => bin }, cfg({ runs: 3 }));
  assert.equal(r.engine, 'k6');
  assert.equal(r.runs.length, 3);
  assert.equal(r.summary.p95Ms, 40);
  assert.equal(r.summary.rps, 120);
  const s = k6Script({ users: 50, warmupSeconds: 10, durationSeconds: 30, scenarios: [{ name: 'x', weight: 1, method: 'GET', path: '/a' }] });
  assert.match(s, /target: 50/);
  assert.match(s, /p\(99\)/);
  assert.doesNotMatch(s, /Bearer|authorization/i, 'la sesión va por entorno, no en el script');
});
