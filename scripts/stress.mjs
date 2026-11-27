#!/usr/bin/env node
/**
 * Pruebas de carga y estrés multiusuario contra la API de Guardian.
 *
 *   node scripts/stress.mjs --local                 # levanta el servidor en memoria (perfil de carga) y lo mide
 *   node scripts/stress.mjs --url https://api.tudominio.com   # contra staging (token: GUARDIAN_SECRET_API_TOKEN)
 *   node scripts/stress.mjs --local --stress        # sube la carga por escalones hasta romper los umbrales
 *
 * Umbrales en config/performance.yaml. Sale con código 1 si no se cumplen.
 * Ojo: en producción el rate-limit responde 429 a propósito; las pruebas de capacidad
 * se hacen en local o en staging con el perfil de carga.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import autocannon from 'autocannon';
import { parse } from 'yaml';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const perf = parse(readFileSync(join(root, 'config', 'performance.yaml'), 'utf8'));
const api = perf.api;
const users = Number(opt('users') ?? api.users);
const duration = Number(opt('duration') ?? api.durationSeconds);

async function startLocal() {
  const { createServerApp } = await import('@guardian/server');
  const { loadProject } = await import('@guardian/core');
  const { openDatabase, migrate } = await import('@guardian/db');
  const dir = mkdtempSync(join(tmpdir(), 'guardian-carga-'));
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
        // Perfil de carga: límites altos para medir capacidad, no el rate-limit.
        rateLimit: { windowSeconds: 60, maxRequests: 10_000_000, sensitiveMaxRequests: 10 },
      },
    },
    deps: { project: loadProject(dir), provider: { complete: async () => 'x' }, database, version: 'carga' },
    apiToken: token,
    edgeSecret: 'edge-de-carga',
    logger: false,
  });
  await app.listen(0, '127.0.0.1');
  const port = app.getHttpServer().address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    headers: { host: 'api.tudominio.com', 'x-origin-auth': 'edge-de-carga', origin: 'https://ide.tudominio.com', authorization: `Bearer ${token}` },
    close: async () => {
      await app.close();
      await database.close();
    },
  };
}

function run(url, headers, connections, seconds) {
  return new Promise((res, rej) => {
    const inst = autocannon(
      {
        url,
        connections,
        duration: seconds,
        headers,
        requests: api.flow.map((s) => ({ method: s.method, path: s.path })),
      },
      (err, result) => (err ? rej(err) : res(result)),
    );
    process.once('SIGINT', () => inst.stop());
  });
}

function summarize(r, connections) {
  const total = r.requests.total || 1;
  const errors = r.errors + r.timeouts + r.non2xx;
  const s = {
    usuarios: connections,
    rps: Math.round(r.requests.average),
    p50Ms: r.latency.p50,
    p95Ms: r.latency.p97_5 ?? r.latency.p95,
    p99Ms: r.latency.p99,
    maxMs: r.latency.max,
    total: r.requests.total,
    errores: errors,
    tasaError: Number((errors / total).toFixed(4)),
    respuestas429: r.statusCodeStats?.['429']?.count ?? 0,
  };
  const t = api.thresholds;
  s.cumple = s.p95Ms <= t.p95Ms && s.p99Ms <= t.p99Ms && s.tasaError <= t.maxErrorRate && s.rps >= t.minRps;
  return s;
}

const target = flag('local') ? await startLocal() : undefined;
const url = target?.url ?? opt('url');
if (!url) {
  console.error('Indica --local o --url https://api.tudominio.com');
  process.exit(2);
}
const headers = target?.headers ?? {
  host: new URL(url).host,
  origin: opt('origin') ?? 'https://ide.tudominio.com',
  authorization: `Bearer ${process.env.GUARDIAN_SECRET_API_TOKEN ?? ''}`,
};

const results = [];
try {
  const steps = flag('stress') ? perf.stress.steps : [users];
  const secs = flag('stress') ? perf.stress.durationSeconds : duration;
  for (const n of steps) {
    process.stdout.write(`→ ${n} usuarios durante ${secs}s… `);
    const s = summarize(await run(url, headers, n, secs), n);
    results.push(s);
    console.log(`${s.rps} req/s · p95 ${s.p95Ms} ms · p99 ${s.p99Ms} ms · errores ${(s.tasaError * 100).toFixed(2)} % ${s.cumple ? '✓' : '✗'}`);
    if (flag('stress') && !s.cumple) {
      console.log(`  Límite alcanzado: la API deja de cumplir los umbrales con ${n} usuarios simultáneos.`);
      break;
    }
  }
} finally {
  await target?.close();
}

const out = join(root, 'release', 'perf');
mkdirSync(out, { recursive: true });
const file = join(out, `carga-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify({ url: target ? 'local' : url, umbrales: api.thresholds, resultados: results }, null, 2));
console.log(`\nReporte: ${file}`);
const ok = flag('stress') ? results.some((r) => r.cumple) : results.every((r) => r.cumple);
process.exit(ok ? 0 : 1);
