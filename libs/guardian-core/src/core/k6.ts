import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * k6 sin complicaciones: si está instalado, Guardian genera el script desde los escenarios de
 * benchmark.yaml, lo corre las veces configuradas e importa cada resumen. La sesión de prueba
 * viaja por variable de entorno (nunca queda en el script ni en disco).
 */

const EXTRA_PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/snap/bin'];

/** Ruta de k6 si está instalado (la app de escritorio no hereda el PATH de Homebrew). */
export function findK6(): string | undefined {
  for (const bin of ['k6', ...EXTRA_PATH.map((d) => join(d, 'k6'))]) {
    try {
      const r = spawnSync(bin, ['version'], { encoding: 'utf8', timeout: 5000 });
      if (r.status === 0 && /k6/i.test(r.stdout)) return bin;
    } catch {
      /* no está ahí */
    }
  }
  return undefined;
}

export interface K6Scenario {
  name: string;
  weight: number;
  method: string;
  path: string;
  body?: unknown;
  expect?: number[];
}

/** Script de k6 equivalente a la configuración de Guardian (usuarios, calentamiento, escenarios por peso). */
export function k6Script(cfg: { users: number; warmupSeconds: number; durationSeconds: number; scenarios: K6Scenario[] }): string {
  const scenarios = JSON.stringify(cfg.scenarios.map((s) => ({ n: s.name, w: Math.max(1, s.weight), m: s.method.toUpperCase(), p: s.path, b: s.body ?? null, e: s.expect ?? null })));
  return `// Generado por Guardian: no lo edites, se crea en cada corrida.
import http from 'k6/http';
import { sleep } from 'k6';

const BASE = __ENV.GUARDIAN_BASE_URL.replace(/\\/+$/, '');
const HEADERS = JSON.parse(__ENV.GUARDIAN_HEADERS || '{}');
const SCENARIOS = ${scenarios};
const TOTAL = SCENARIOS.reduce((n, s) => n + s.w, 0);

export const options = {
  stages: [
    ${cfg.warmupSeconds ? `{ duration: '${cfg.warmupSeconds}s', target: ${cfg.users} },` : ''}
    { duration: '${cfg.durationSeconds}s', target: ${cfg.users} },
  ],
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
  noConnectionReuse: false,
};

http.setResponseCallback(http.expectedStatuses({ min: 200, max: 399 }));

function pick() {
  let r = Math.random() * TOTAL;
  for (const s of SCENARIOS) {
    r -= s.w;
    if (r <= 0) return s;
  }
  return SCENARIOS[SCENARIOS.length - 1];
}

export default function () {
  const s = pick();
  const params = { headers: Object.assign({ 'user-agent': 'guardian-k6' }, HEADERS, s.b ? { 'content-type': 'application/json' } : {}), tags: { name: s.n } };
  if (s.e) params.responseCallback = http.expectedStatuses(...s.e);
  http.request(s.m, BASE + s.p, s.b ? JSON.stringify(s.b) : null, params);
  sleep(0.2);
}
`;
}

/** Corre k6 una vez y devuelve el resumen (--summary-export) en texto. */
export function runK6Once(bin: string, script: string, env: { baseUrl: string; headers: Record<string, string> }, signal?: AbortSignal): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-k6-'));
  const file = join(dir, 'carga.js');
  const out = join(dir, 'resumen.json');
  writeFileSync(file, script, { mode: 0o600 });
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ['run', '--quiet', '--no-color', '--summary-export', out, file], {
      env: { ...process.env, PATH: [process.env.PATH, ...EXTRA_PATH].filter(Boolean).join(':'), GUARDIAN_BASE_URL: env.baseUrl, GUARDIAN_HEADERS: JSON.stringify(env.headers), K6_NO_USAGE_REPORT: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    p.stderr.on('data', (c: Buffer) => (err = (err + c.toString('utf8')).slice(-4000)));
    const onAbort = () => p.kill('SIGINT');
    signal?.addEventListener('abort', onAbort);
    p.on('error', (e) => {
      rmSync(dir, { recursive: true, force: true });
      reject(e);
    });
    p.on('close', () => {
      signal?.removeEventListener('abort', onAbort);
      try {
        // k6 sale con código 99 si no se cumplen umbrales: el resumen igual vale.
        const json = readFileSync(out, 'utf8');
        resolve(json);
      } catch {
        reject(new Error(`k6 no generó el resumen. ${err.split('\n').filter(Boolean).slice(-3).join(' ')}`.trim()));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
}
