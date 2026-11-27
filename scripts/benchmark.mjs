#!/usr/bin/env node
/**
 * Benchmark confiable de la API de Guardian con el mismo motor que Guardian aplica a tus proyectos
 * (libs/guardian-core/src/core/benchmark.ts): calentamiento, red simulada, 3 corridas, p95/p99,
 * errores, memoria del servidor y comparación con la línea base.
 *
 *   node scripts/benchmark.mjs                 # servidor en memoria (perfil de carga), red 4g
 *   node scripts/benchmark.mjs --red ninguna   # sin red simulada
 *   node scripts/benchmark.mjs --baseline      # si aprueba, la fija como línea base
 *
 * Umbrales: config/performance.yaml (api.thresholds). Resultados: release/perf/benchmarks/.
 */
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const perf = parse(readFileSync(join(root, 'config', 'performance.yaml'), 'utf8')).api;

const { createServerApp } = await import('@guardian/server');
const { loadProject, runBenchmark, setBaseline, DEFAULT_BENCHMARK } = await import('@guardian/core');
const { openDatabase, migrate } = await import('@guardian/db');

// Proyecto de resultados (historial y línea base) separado del de ejemplo.
const results = join(root, 'release', 'perf', 'benchmarks');
const { mkdirSync, existsSync, writeFileSync } = await import('node:fs');
mkdirSync(join(results, '.guardian'), { recursive: true });
if (!existsSync(join(results, '.guardian', 'guardian.config.yaml'))) cpSync(join(root, 'libs', 'guardian-core', 'example-project', '.guardian'), join(results, '.guardian'), { recursive: true });

const dir = mkdtempSync(join(tmpdir(), 'guardian-bench-'));
cpSync(join(root, 'libs', 'guardian-core', 'example-project'), dir, { recursive: true });
const database = await openDatabase({ mode: 'local' });
await migrate(database);
const token = 'token-de-carga';
const app = await createServerApp({
  config: {
    app: { name: 'carga', version: 'carga' },
    server: { port: 0, guardianProject: dir, bodyLimit: '1mb', trustProxy: 'loopback' },
    database: { mode: 'local' },
    security: {
      allowedOrigins: ['https://ide.tudominio.com'],
      appOrigins: [],
      allowedHosts: ['api.tudominio.com'],
      requireEdgeHeader: true,
      rateLimit: { windowSeconds: 60, maxRequests: 10_000_000, sensitiveMaxRequests: 10 },
    },
  },
  deps: { project: loadProject(dir), provider: { complete: async () => 'x' }, database, version: 'carga' },
  apiToken: token,
  edgeSecret: 'edge-de-carga',
  logger: false,
});
await app.listen(0, '127.0.0.1');
const url = `http://127.0.0.1:${app.getHttpServer().address().port}`;

// fetch de Node descarta la cabecera Host; el perfil de carga la exige (allowedHosts). Cliente HTTP mínimo con keep-alive.
const { Agent, request } = await import('node:http');
const agent = new Agent({ keepAlive: true, maxSockets: 1000 });
const httpFetch = (u, init = {}) =>
  new Promise((ok, fail) => {
    const req = request(u, { method: init.method ?? 'GET', headers: init.headers, agent, signal: init.signal }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => ok({ status: res.statusCode, arrayBuffer: async () => Buffer.concat(chunks) }));
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end(init.body);
  });

// El servidor corre en este proceso: su memoria se vigila directamente (fugas).
const sampleServer = () => ({ rssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10 });
const weights = [40, 25, 20, 15];
const config = {
  ...DEFAULT_BENCHMARK,
  target: { url, environment: 'local' },
  network: opt('red', '4g'),
  users: Number(opt('users', perf.users)),
  durationSeconds: Number(opt('duration', perf.durationSeconds)),
  warmupSeconds: Number(opt('warmup', 5)),
  runs: Number(opt('runs', 3)),
  thresholds: perf.thresholds,
  dataset: { records: 0, description: 'Proyecto de ejemplo' },
  scenarios: perf.flow.map((f, i) => ({ name: `${f.method} ${f.path}`, weight: weights[i] ?? 10, method: f.method, path: f.path })),
};

const project = loadProject(results);
try {
  const r = await runBenchmark(
    project,
    {
      sampleServer,
      fetchImpl: httpFetch,
      headers: { host: 'api.tudominio.com', 'x-origin-auth': 'edge-de-carga', origin: 'https://ide.tudominio.com', authorization: `Bearer ${token}` },
      onProgress: (p) => process.stdout.write(`\r  corrida ${p.run}/${p.of} · ${p.phase} · ${p.elapsedS}s     `),
    },
    config,
  );
  process.stdout.write('\n');
  const s = r.summary;
  console.log(`${r.passed ? '✓ APROBADO' : r.valid ? '✗ NO CUMPLE' : '! NO CONFIABLE'} · red ${r.environment.network.name} · p50 ${s.p50Ms} ms · p95 ${s.p95Ms} ms · p99 ${s.p99Ms} ms · ${s.rps} req/s · errores ${(s.errorRate * 100).toFixed(2)} % · variación ${r.variancePct} % · memoria ${r.memoryGrowthPct ?? '—'} %`);
  if (r.baseline) console.log(`  vs línea base: p95 ${r.baseline.deltaP95Pct >= 0 ? '+' : ''}${r.baseline.deltaP95Pct} % · req/s ${r.baseline.deltaRpsPct >= 0 ? '+' : ''}${r.baseline.deltaRpsPct} %`);
  for (const i of r.issues) console.log(`  [${i.level}] ${i.message}`);
  if (args.includes('--baseline') && r.passed) console.log(`  Línea base fijada: ${setBaseline(results, r.id).id}`);
  writeFileSync(join(root, 'release', 'perf', 'benchmark-ultimo.json'), JSON.stringify(r, null, 2));
  process.exitCode = r.passed ? 0 : 1;
} finally {
  agent.destroy();
  await app.close();
  await database.close();
}
