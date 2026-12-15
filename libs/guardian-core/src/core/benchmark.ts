import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, freemem, loadavg, platform, totalmem } from 'node:os';
import { basename, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseVaultRef, readKeychainSecret, writeKeychainSecret } from '../adapters/keychain.js';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import type { GuardianProject } from './types.js';
import { findK6, k6Script, runK6Once } from './k6.js';

/**
 * Benchmark confiable: Guardian no solo mide, también decide si la medición vale.
 *
 * Una corrida es VÁLIDA solo si la máquina estaba libre, hubo calentamiento, se repitió
 * (mínimo 3 veces) sin variar más de lo permitido y apuntó al entorno declarado. Una corrida
 * válida PASA si cumple p95/p99, tasa de errores y req/s, no hay posible fuga de memoria y no
 * empeora frente a la línea base. Determinista y sin IA.
 *
 * Configuración: .guardian/benchmark.yaml · resultados: .guardian/benchmarks/
 */

export type NetworkName = 'ninguna' | 'wifi' | '4g' | '3g';
export interface NetworkProfile {
  latencyMs: number;
  jitterMs: number;
  lossPct: number;
}
export const NETWORKS: Record<NetworkName, NetworkProfile> = {
  ninguna: { latencyMs: 0, jitterMs: 0, lossPct: 0 },
  wifi: { latencyMs: 20, jitterMs: 5, lossPct: 0 },
  '4g': { latencyMs: 60, jitterMs: 20, lossPct: 0.5 },
  '3g': { latencyMs: 150, jitterMs: 50, lossPct: 1 },
};

export interface BenchmarkScenario {
  name: string;
  /** Peso relativo en el tráfico (p. ej. 70 lecturas, 20 escrituras, 10 búsquedas). */
  weight: number;
  method: string;
  path: string;
  body?: unknown;
  /** Códigos que cuentan como éxito (por defecto 2xx y 3xx). */
  expect?: number[];
}

export interface BenchmarkConfig {
  target: {
    url: string;
    /** local · staging · produccion. En producción el rate-limit falsea el resultado: Guardian lo rechaza. */
    environment: 'local' | 'staging' | 'produccion';
    /** Variable de entorno con la cabecera Authorization (la inyecta «guardian run» desde el vault). Nunca el valor aquí. */
    authEnv?: string;
    /** La URL es staging aunque su nombre no lo diga (p. ej. un dominio propio): lo confirma la persona. */
    confirmedStaging?: boolean;
  };
  network: NetworkName | NetworkProfile;
  users: number;
  durationSeconds: number;
  warmupSeconds: number;
  runs: number;
  /** Variación máxima del p95 entre corridas (%). Más que esto = ruido: la medición no vale. */
  maxVariancePct: number;
  thresholds: { p95Ms: number; p99Ms: number; maxErrorRate: number; minRps: number };
  /** Retroceso máximo frente a la línea base (%), en p95 y en req/s. */
  regressionPct: number;
  /** Carga de la máquina permitida al empezar (carga 1 min / núcleos). */
  maxIdleLoad: number;
  scenarios: BenchmarkScenario[];
  /** Volumen de datos con el que se mide (registros en la base de staging). */
  dataset?: { records?: number; minRecords?: number; description?: string };
  /** Hardware: el de staging debe parecerse al de producción. */
  environmentProfile?: { staging?: { cpus?: number; memGb?: number }; production?: { cpus?: number; memGb?: number } };
  /** Proceso del servidor a vigilar (CPU y memoria) cuando corre en esta máquina. */
  resources?: { pid?: number };
  /** Días que un resultado sigue vigente para el pase a producción. */
  maxAgeDays: number;
  /** Quién genera la carga: auto (k6 si está instalado y no hay red simulada), k6 o guardian. */
  engine?: 'auto' | 'k6' | 'guardian';
  /** Script de k6 propio (importado), relativo al proyecto. Sin él, Guardian lo genera desde los escenarios. */
  k6Script?: string;
  /** Valores de staging para las rutas con parámetros (schoolId: 123…), para revisar toda la API. */
  params?: Record<string, string>;
}

export const DEFAULT_BENCHMARK: Omit<BenchmarkConfig, 'target' | 'scenarios'> = {
  network: '4g',
  users: 50,
  durationSeconds: 30,
  warmupSeconds: 10,
  runs: 3,
  maxVariancePct: 10,
  thresholds: { p95Ms: 300, p99Ms: 800, maxErrorRate: 0.01, minRps: 50 },
  regressionPct: 15,
  maxIdleLoad: 0.75,
  maxAgeDays: 14,
};

export interface BenchmarkIssue {
  code:
    | 'maquina-ocupada'
    | 'ruido'
    | 'pocas-corridas'
    | 'sin-calentamiento'
    | 'red-local'
    | 'entorno-distinto'
    | 'sin-datos'
    | 'generador-saturado'
    | 'produccion'
    | 'p95'
    | 'p99'
    | 'errores'
    | 'rps'
    | 'fuga-memoria'
    | 'retroceso'
    | 'trafico-unico'
    | 'respuestas-error'
    | 'escenarios-fallidos'
    | 'red-real'
    | 'rate-limit'
    | 'red-no-simulada';
  /** invalida: la medición no sirve · falla: midió bien y no cumple · aviso: tenlo en cuenta. */
  level: 'invalida' | 'falla' | 'aviso';
  message: string;
  /** Tarea para Guardian cuando el arreglo está en la app (no en la medición). */
  task?: string;
}

export interface RunMetrics {
  requests: number;
  rps: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  errors: number;
  errorRate: number;
  byStatus: Record<string, number>;
  byScenario: { name: string; requests: number; p95Ms: number; errors: number; byStatus?: Record<string, number> }[];
  /** Petición más rápida: piso de red + servidor (con un servidor remoto, casi todo es tu conexión). */
  minMs?: number;
}

/** Prueba previa: una petición por escenario antes de cargar (¿responde lo esperado?). */
export interface ProbeResult {
  name: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  ok: boolean;
  /** Qué significa ese código y qué hacer. */
  note?: string;
}

export interface ResourceSample {
  /** Segundos desde el inicio de la corrida. */
  t: number;
  rssMb?: number;
  cpuPct?: number;
  /** CPU del generador de carga (si se satura, mide al generador y no al servidor). */
  runnerCpuPct: number;
}

export interface BenchmarkResult {
  id: string;
  at: string;
  source: 'guardian' | 'k6';
  /** Generador de carga usado en una corrida de Guardian: el propio o k6 (si está instalado). */
  engine?: 'guardian' | 'k6';
  target: { url: string; environment: string };
  environment: { platform: string; cpus: number; cpuModel: string; memGb: number; node: string; loadBefore: number; network: NetworkProfile & { name: string } };
  config: Pick<BenchmarkConfig, 'users' | 'durationSeconds' | 'warmupSeconds' | 'runs' | 'thresholds' | 'regressionPct' | 'maxVariancePct'>;
  runs: RunMetrics[];
  /** Mediana de las corridas (lo que se compara). */
  summary: RunMetrics;
  variancePct: number;
  resources: ResourceSample[];
  memoryGrowthPct?: number;
  baseline?: { id: string; at: string; p95Ms: number; p99Ms: number; rps: number; deltaP95Pct: number; deltaRpsPct: number };
  issues: BenchmarkIssue[];
  valid: boolean;
  passed: boolean;
  /** Prueba previa de cada escenario. */
  preflight?: ProbeResult[];
  /** real: servidor remoto (tu conexión es la red) · simulada: local con latencia simulada. */
  networkMode?: 'real' | 'simulada' | 'ninguna';
}

export class BenchmarkError extends Error {}

const dir = (root: string) => join(root, '.guardian', 'benchmarks');
const runsDir = (root: string) => join(dir(root), 'runs');
export const benchmarkConfigFile = (root: string) => join(root, '.guardian', 'benchmark.yaml');

/** Lee y valida .guardian/benchmark.yaml (undefined si el proyecto no tiene benchmark). */
export function readBenchmarkConfig(root: string): BenchmarkConfig | undefined {
  const file = benchmarkConfigFile(root);
  if (!existsSync(file)) return undefined;
  const raw = (parseYaml(readFileSync(file, 'utf8')) ?? {}) as Partial<BenchmarkConfig>;
  const url = raw.target?.url;
  if (!url || !/^https?:\/\//.test(url)) throw new BenchmarkError('benchmark.yaml: target.url debe empezar por http:// o https://.');
  const env = raw.target?.environment ?? (isLocal(url) ? 'local' : 'staging');
  const scenarios = (raw.scenarios ?? []).filter((s) => s && typeof s.path === 'string' && s.path.startsWith('/'));
  if (!scenarios.length) throw new BenchmarkError('benchmark.yaml: agrega al menos un escenario (method, path, weight).');
  const num = (v: unknown, d: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
  const d = DEFAULT_BENCHMARK;
  const t = raw.thresholds ?? ({} as Partial<BenchmarkConfig['thresholds']>);
  return {
    target: { url: url.replace(/\/+$/, ''), environment: env, authEnv: raw.target?.authEnv, confirmedStaging: raw.target?.confirmedStaging === true },
    network: typeof raw.network === 'string' ? (raw.network in NETWORKS ? raw.network : d.network) : raw.network && typeof raw.network === 'object' ? { latencyMs: num(raw.network.latencyMs, 0, 0, 5000), jitterMs: num(raw.network.jitterMs, 0, 0, 5000), lossPct: num(raw.network.lossPct, 0, 0, 50) } : d.network,
    users: num(raw.users, d.users, 1, 500),
    durationSeconds: num(raw.durationSeconds, d.durationSeconds, 1, 600),
    warmupSeconds: num(raw.warmupSeconds, d.warmupSeconds, 0, 300),
    runs: num(raw.runs, d.runs, 1, 10),
    maxVariancePct: num(raw.maxVariancePct, d.maxVariancePct, 1, 100),
    thresholds: { p95Ms: num(t.p95Ms, d.thresholds.p95Ms, 1, 60_000), p99Ms: num(t.p99Ms, d.thresholds.p99Ms, 1, 60_000), maxErrorRate: num(t.maxErrorRate, d.thresholds.maxErrorRate, 0, 1), minRps: num(t.minRps, d.thresholds.minRps, 0, 1e6) },
    regressionPct: num(raw.regressionPct, d.regressionPct, 1, 100),
    maxIdleLoad: num(raw.maxIdleLoad, d.maxIdleLoad, 0.05, 10),
    scenarios: scenarios.map((s) => ({ name: s.name || `${s.method ?? 'GET'} ${s.path}`, weight: num(s.weight, 1, 0, 1000), method: (s.method ?? 'GET').toUpperCase(), path: s.path, body: s.body, expect: s.expect })),
    dataset: raw.dataset,
    environmentProfile: raw.environmentProfile,
    resources: raw.resources,
    maxAgeDays: num(raw.maxAgeDays, d.maxAgeDays, 1, 365),
    params: raw.params && typeof raw.params === 'object' ? Object.fromEntries(Object.entries(raw.params).filter(([k, v]) => /^\w+$/.test(k) && (typeof v === 'string' || typeof v === 'number')).map(([k, v]) => [k, String(v)])) : undefined,
    engine: raw.engine === 'k6' || raw.engine === 'guardian' ? raw.engine : 'auto',
    k6Script: typeof raw.k6Script === 'string' && /^\.guardian\/benchmarks\/[\w.-]+\.js$/.test(raw.k6Script) ? raw.k6Script : undefined,
  };
}

function isLocal(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h === '::1' || h === '[::1]' || h.startsWith('127.') || h.endsWith('.localhost');
  } catch {
    return false;
  }
}

/** Plantilla de benchmark.yaml a partir de los endpoints que Guardian detectó (solo lecturas activas). */
export function benchmarkTemplate(endpoints: { method: string; path: string; protected?: boolean }[], url = 'http://localhost:3000'): string {
  // Primero las lecturas públicas: las protegidas necesitan una sesión de prueba (target.authEnv).
  const reads = endpoints
    .filter((e) => e.method === 'GET' && !e.path.includes(':'))
    .sort((a, b) => Number(!!a.protected) - Number(!!b.protected))
    .slice(0, 6);
  const writes = endpoints.filter((e) => ['POST', 'PUT', 'PATCH'].includes(e.method)).slice(0, 3);
  const lines = [
    '# Benchmark del proyecto: Guardian lo corre, valida que la medición sea confiable y lo usa en el pase a producción.',
    '# Mide contra staging (no producción: el rate-limit responde 429 a propósito).',
    'target:',
    `  url: ${url}`,
    `  environment: ${isLocal(url) ? 'local' : 'staging'}`,
    `  # authEnv: ${BENCH_AUTH_ENV}   # sesión de prueba: guárdala en Rendimiento → Sesión de prueba (va al llavero, nunca aquí)`,
    '# Red simulada: ninguna | wifi | 4g | 3g  (o { latencyMs, jitterMs, lossPct })',
    'network: 4g',
    'users: 50',
    'durationSeconds: 30',
    '# Se descarta: caché, pools y JIT se estabilizan antes de medir',
    'warmupSeconds: 10',
    '# Mínimo 3: si el p95 varía más de maxVariancePct entre corridas, la medición no vale',
    'runs: 3',
    'maxVariancePct: 10',
    'thresholds:',
    '  p95Ms: 300',
    '  p99Ms: 800',
    '  maxErrorRate: 0.01',
    '  minRps: 50',
    '# Retroceso máximo frente a la línea base (p95 y req/s)',
    'regressionPct: 15',
    '# Volumen con el que se mide: una base vacía siempre responde rápido',
    'dataset:',
    '  records: 0',
    '  minRecords: 10000',
    '  description: Base de staging con datos de prueba',
    '# Hardware de staging y de producción (para saber si el resultado es comparable)',
    '# environmentProfile:',
    '#   staging: { cpus: 2, memGb: 4 }',
    '#   production: { cpus: 2, memGb: 4 }',
    '# Proceso del servidor en esta máquina, para vigilar CPU y memoria (fugas)',
    '# resources: { pid: 12345 }',
    'maxAgeDays: 14',
    '# Tráfico mixto en las proporciones reales (lecturas, escrituras, búsquedas, login)',
    'scenarios:',
    ...(reads.length ? reads : [{ method: 'GET', path: '/api/health' }]).map((e, i) => `  - { name: "${e.method} ${e.path}", weight: ${i === 0 ? 40 : 10}, method: ${e.method}, path: "${e.path}" }`),
    ...writes.map((e) => `  # - { name: "${e.method} ${e.path}", weight: 10, method: ${e.method}, path: "${e.path}", body: {} }   # completa el body con datos de prueba`),
  ];
  return lines.join('\n') + '\n';
}

// ── Medición ──

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, i)]! * 10) / 10;
}

function pickScenario(list: BenchmarkScenario[], total: number): BenchmarkScenario {
  let r = Math.random() * total;
  for (const s of list) {
    r -= s.weight;
    if (r <= 0) return s;
  }
  return list[list.length - 1]!;
}

/** Retardo de red simulado en el cliente: latencia ± variación y, si se «pierde» un paquete, la retransmisión. */
function netDelay(n: NetworkProfile): number {
  if (!n.latencyMs && !n.jitterMs && !n.lossPct) return 0;
  let ms = n.latencyMs + (Math.random() * 2 - 1) * n.jitterMs;
  if (n.lossPct && Math.random() * 100 < n.lossPct) ms += Math.max(200, n.latencyMs * 3);
  return Math.max(0, ms);
}

export interface BenchmarkHooks {
  /** Avance: corrida actual y fase. */
  onProgress?: (p: { run: number; of: number; phase: 'calentamiento' | 'midiendo' | 'pausa'; elapsedS: number }) => void;
  /** Muestra de recursos del servidor (si corre en este proceso, p. ej. el propio Guardian). */
  sampleServer?: () => { rssMb: number; cpuPct?: number };
  /** Cancela entre peticiones. */
  signal?: AbortSignal;
  /** Para pruebas: valores de entorno inyectados. */
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  /** Cabeceras extra (p. ej. las del perfil de carga del propio Guardian). */
  headers?: Record<string, string>;
  /** Generador: «guardian» fuerza el propio; por defecto k6 si está instalado. */
  engine?: 'guardian' | 'k6';
  /** Para pruebas: dónde está k6 (o undefined = no instalado). */
  findK6?: () => string | undefined;
}

function pidSampler(pid: number): () => { rssMb: number; cpuPct?: number } | undefined {
  return () => {
    try {
      const out = execFileSync('ps', ['-o', 'rss=,pcpu=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 }).trim();
      const [rss, cpu] = out.split(/\s+/).map(Number);
      return Number.isFinite(rss) ? { rssMb: Math.round((rss! / 1024) * 10) / 10, cpuPct: cpu } : undefined;
    } catch {
      return undefined;
    }
  };
}

async function oneRun(cfg: BenchmarkConfig, net: NetworkProfile, headers: Record<string, string>, runIndex: number, hooks: BenchmarkHooks, samples: ResourceSample[], t0Global: number): Promise<RunMetrics> {
  const doFetch = hooks.fetchImpl ?? fetch;
  const total = cfg.scenarios.reduce((n, s) => n + s.weight, 0) || 1;
  const start = Date.now();
  const measureFrom = start + cfg.warmupSeconds * 1000;
  const end = measureFrom + cfg.durationSeconds * 1000;
  const lat: number[] = [];
  const perScenario = new Map<string, { lat: number[]; errors: number; byStatus: Record<string, number> }>();
  const byStatus: Record<string, number> = {};
  let errors = 0;

  const worker = async () => {
    while (Date.now() < end && !hooks.signal?.aborted) {
      const s = pickScenario(cfg.scenarios, total);
      const t = performance.now();
      const delay = netDelay(net);
      if (delay) await sleep(delay);
      let status = 0;
      try {
        const res = await doFetch(cfg.target.url + s.path, {
          method: s.method,
          headers: s.body !== undefined ? { ...headers, 'content-type': 'application/json' } : headers,
          body: s.body !== undefined ? JSON.stringify(s.body) : undefined,
          signal: AbortSignal.timeout(15_000),
        });
        await res.arrayBuffer();
        status = res.status;
      } catch {
        status = 0;
      }
      const ms = performance.now() - t;
      if (Date.now() < measureFrom) continue;
      const ok = s.expect?.length ? s.expect.includes(status) : status >= 200 && status < 400;
      lat.push(ms);
      byStatus[status ? String(status) : 'sin-respuesta'] = (byStatus[status ? String(status) : 'sin-respuesta'] ?? 0) + 1;
      const g = perScenario.get(s.name) ?? { lat: [], errors: 0, byStatus: {} };
      g.lat.push(ms);
      const code = status ? String(status) : 'sin-respuesta';
      g.byStatus[code] = (g.byStatus[code] ?? 0) + 1;
      if (!ok) {
        errors++;
        g.errors++;
      }
      perScenario.set(s.name, g);
    }
  };

  // Muestras de recursos cada segundo (servidor y generador de carga).
  const server = hooks.sampleServer ?? (cfg.resources?.pid ? pidSampler(cfg.resources.pid) : undefined);
  let lastCpu = process.cpuUsage();
  let lastAt = Date.now();
  const sample = (final = false) => {
    const now = Date.now();
    const c = process.cpuUsage(lastCpu);
    const runnerCpuPct = Math.round(((c.user + c.system) / 1000 / Math.max(1, now - lastAt)) * 1000) / 10;
    lastCpu = process.cpuUsage();
    lastAt = now;
    const s = server?.();
    samples.push({ t: Math.round((now - t0Global) / 100) / 10, runnerCpuPct, ...(s ? { rssMb: s.rssMb, cpuPct: s.cpuPct } : {}) });
    if (!final) hooks.onProgress?.({ run: runIndex + 1, of: cfg.runs, phase: now < measureFrom ? 'calentamiento' : 'midiendo', elapsedS: Math.round((now - start) / 1000) });
  };
  const timer = setInterval(sample, 1000);
  hooks.onProgress?.({ run: runIndex + 1, of: cfg.runs, phase: cfg.warmupSeconds ? 'calentamiento' : 'midiendo', elapsedS: 0 });
  const measuring = setTimeout(() => hooks.onProgress?.({ run: runIndex + 1, of: cfg.runs, phase: 'midiendo', elapsedS: cfg.warmupSeconds }), cfg.warmupSeconds * 1000);
  try {
    await Promise.all(Array.from({ length: cfg.users }, worker));
  } finally {
    clearInterval(timer);
    clearTimeout(measuring);
    sample(true);
  }
  const sorted = lat.slice().sort((a, b) => a - b);
  const seconds = Math.max(0.001, (Math.min(Date.now(), end) - measureFrom) / 1000);
  return {
    requests: lat.length,
    rps: Math.round((lat.length / seconds) * 10) / 10,
    p50Ms: pct(sorted, 50),
    p95Ms: pct(sorted, 95),
    p99Ms: pct(sorted, 99),
    maxMs: Math.round((sorted.at(-1) ?? 0) * 10) / 10,
    errors,
    errorRate: lat.length ? Math.round((errors / lat.length) * 10000) / 10000 : 1,
    byStatus,
    byScenario: [...perScenario.entries()].map(([name, g]) => ({ name, requests: g.lat.length, p95Ms: pct(g.lat.sort((a, b) => a - b), 95), errors: g.errors, byStatus: g.byStatus })),
    minMs: sorted.length ? Math.round(sorted[0]! * 10) / 10 : undefined,
  };
}

const median = (xs: number[]) => {
  const s = xs.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Crecimiento de memoria del servidor tras el calentamiento: tercio final contra tercio inicial (%). */
export function memoryGrowth(samples: { rssMb?: number }[]): number | undefined {
  const rss = samples.map((s) => s.rssMb).filter((x): x is number => typeof x === 'number');
  if (rss.length < 6) return undefined;
  const third = Math.floor(rss.length / 3);
  const avg = (xs: number[]) => xs.reduce((n, x) => n + x, 0) / xs.length;
  const first = avg(rss.slice(0, third));
  const last = avg(rss.slice(-third));
  return first > 0 ? Math.round(((last - first) / first) * 1000) / 10 : undefined;
}

/** ¿La memoria sube sin bajar? (crece y casi todas las muestras son iguales o mayores que la anterior). */
function looksLikeLeak(samples: { rssMb?: number }[], growthPct?: number): boolean {
  const rss = samples.map((s) => s.rssMb).filter((x): x is number => typeof x === 'number');
  if (growthPct === undefined || growthPct < 20 || rss.length < 6) return false;
  let up = 0;
  for (let i = 1; i < rss.length; i++) if (rss[i]! >= rss[i - 1]!) up++;
  return up / (rss.length - 1) >= 0.8;
}

/** Decide si la medición vale y si cumple. Puro: se usa también al importar resultados de k6. */
export function judgeBenchmark(r: Omit<BenchmarkResult, 'issues' | 'valid' | 'passed'>, cfg: Pick<BenchmarkConfig, 'thresholds' | 'regressionPct' | 'maxVariancePct' | 'maxIdleLoad' | 'runs' | 'warmupSeconds' | 'dataset' | 'environmentProfile' | 'scenarios'>, baseline?: BenchmarkResult): BenchmarkResult {
  const issues: BenchmarkIssue[] = [];
  const s = r.summary;
  const t = cfg.thresholds;
  // Validez de la medición
  if (r.target.environment === 'produccion') issues.push({ code: 'produccion', level: 'invalida', message: 'Apunta a producción: el rate-limit (429) y los usuarios reales falsean el resultado. Mide contra staging.' });
  if (r.environment.loadBefore > cfg.maxIdleLoad) issues.push({ code: 'maquina-ocupada', level: 'invalida', message: `La máquina estaba ocupada al empezar (carga ${r.environment.loadBefore.toFixed(2)} por núcleo; máximo ${cfg.maxIdleLoad}). Cierra respaldos, builds u otras apps y repite.` });
  if (r.runs.length >= 2 && r.variancePct > cfg.maxVariancePct) issues.push({ code: 'ruido', level: 'invalida', message: `El p95 varió ${r.variancePct} % entre corridas (máximo ${cfg.maxVariancePct} %): hay ruido externo; la medición no es confiable.` });
  if (r.runs.length < 3) issues.push({ code: 'pocas-corridas', level: r.source === 'k6' ? 'aviso' : 'invalida', message: `Solo ${r.runs.length} corrida(s): hacen falta al menos 3 para saber si el resultado se repite.` });
  if (!cfg.warmupSeconds && r.source === 'guardian') issues.push({ code: 'sin-calentamiento', level: 'aviso', message: 'Sin calentamiento: la caché, los pools de conexiones y el JIT todavía no estaban estables.' });
  const busyRunner = r.resources.filter((x) => x.runnerCpuPct >= 90).length;
  if (r.resources.length && busyRunner / r.resources.length > 0.5) issues.push({ code: 'generador-saturado', level: 'aviso', message: 'El generador de carga estuvo al límite de CPU: puede que estés midiendo al generador y no al servidor. Baja usuarios o usa k6 desde otra máquina.' });
  if (/^https?:\/\/(localhost|127\.|\[::1\])/.test(r.target.url) && r.environment.network.name === 'ninguna') issues.push({ code: 'red-local', level: 'aviso', message: 'Mide en localhost sin red simulada: el resultado es optimista. Usa network: 4g o wifi, o mide desde otra máquina.' });
  const ds = cfg.dataset;
  if (!ds?.records || (ds.minRecords && ds.records < ds.minRecords)) issues.push({ code: 'sin-datos', level: 'aviso', message: ds?.records ? `Se midió con ${ds.records} registros (mínimo ${ds.minRecords}): una base casi vacía siempre responde rápido.` : 'No se declaró el volumen de datos (dataset.records): una base vacía siempre responde rápido.' });
  const ep = cfg.environmentProfile;
  if (ep?.staging && ep?.production && ((ep.staging.cpus && ep.production.cpus && ep.staging.cpus !== ep.production.cpus) || (ep.staging.memGb && ep.production.memGb && ep.staging.memGb !== ep.production.memGb))) {
    issues.push({ code: 'entorno-distinto', level: 'aviso', message: `Staging (${ep.staging.cpus ?? '?'} CPU, ${ep.staging.memGb ?? '?'} GB) no es igual a producción (${ep.production.cpus ?? '?'} CPU, ${ep.production.memGb ?? '?'} GB): escala los resultados en proporción.` });
  }
  if (r.source === 'guardian' && cfg.scenarios.length < 2) issues.push({ code: 'trafico-unico', level: 'aviso', message: 'Un solo escenario: combina lecturas, escrituras, búsquedas y login en las proporciones reales.' });
  // Con la mayoría de respuestas en error se midió lo rápido que el servidor dice «no»: no vale.
  if (s.requests && s.errorRate >= 0.5) {
    const codes = Object.entries(s.byStatus)
      .filter(([c]) => c === 'sin-respuesta' || Number(c) >= 400)
      .sort((a, b) => b[1] - a[1])
      .map(([c, n]) => `${c === 'sin-respuesta' ? 'sin respuesta' : c} ×${n}`)
      .join(', ');
    const top = Object.entries(s.byStatus).sort((a, b) => b[1] - a[1])[0]?.[0];
    const note = top ? statusNote(top === 'sin-respuesta' ? 0 : Number(top), r.target.url) : undefined;
    if (top === '429') issues.push({ code: 'rate-limit', level: 'invalida', message: `El rate-limit de tu API cortó la prueba: ${(s.errorRate * 100).toFixed(0)} % de las respuestas fueron 429 (${codes}). La prueba previa salió bien porque eran pocas peticiones; con ${r.config.users} usuarios el límite se agota en segundos. Así no se mide tu app, se mide el «demasiadas peticiones».`, task: RATE_LIMIT_TASK });
    else issues.push({ code: 'respuestas-error', level: 'invalida', message: `${(s.errorRate * 100).toFixed(0)} % de las respuestas fueron errores (${codes || 'sin detalle'}): se midió lo rápido que el servidor responde «no», no tu app.${note ? ` ${note}` : ''}`, task: top && Number(top) >= 500 ? `Corrige los errores ${top} que da la API bajo carga en: ${slowest(s, 3, (x) => (x.byStatus?.[top] ?? 0) > 0)}. Revisa conexiones a la base (pool), timeouts y excepciones no controladas; agrega una prueba que reproduzca el error.` : undefined });
  }
  // Cumplimiento
  const speedTask = `Mejora el tiempo de respuesta de los endpoints más lentos del benchmark: ${slowest(s, 3)}. Busca consultas N+1, índices que falten (con migración), selects de columnas innecesarias y trabajo que pueda cachearse o paginarse. No cambies lo que devuelven.`;
  if (s.p95Ms > t.p95Ms) issues.push({ code: 'p95', level: 'falla', message: `p95 ${s.p95Ms} ms (máximo ${t.p95Ms} ms). Los más lentos: ${slowest(s, 3)}.`, task: speedTask });
  if (s.p99Ms > t.p99Ms) issues.push({ code: 'p99', level: 'falla', message: `p99 ${s.p99Ms} ms (máximo ${t.p99Ms} ms).`, task: s.p95Ms > t.p95Ms ? undefined : speedTask });
  if (s.errorRate > t.maxErrorRate) issues.push({ code: 'errores', level: 'falla', message: `Errores ${(s.errorRate * 100).toFixed(2)} % (máximo ${(t.maxErrorRate * 100).toFixed(2)} %): una respuesta rápida con errores no sirve.` });
  if (s.rps < t.minRps) issues.push({ code: 'rps', level: 'falla', message: `${s.rps} req/s (mínimo ${t.minRps}).` });
  if (looksLikeLeak(r.resources, r.memoryGrowthPct)) issues.push({ code: 'fuga-memoria', level: 'falla', message: `La memoria del servidor subió ${r.memoryGrowthPct} % sin liberarse: posible fuga.`, task: 'Busca la fuga de memoria de la API: cachés en memoria sin límite, listeners o intervalos que no se liberan, arrays globales que crecen por petición. Corrígela sin cambiar el comportamiento.' });
  let base: BenchmarkResult['baseline'];
  if (baseline && baseline.id !== r.id) {
    const dp95 = baseline.summary.p95Ms ? Math.round(((s.p95Ms - baseline.summary.p95Ms) / baseline.summary.p95Ms) * 1000) / 10 : 0;
    const drps = baseline.summary.rps ? Math.round(((s.rps - baseline.summary.rps) / baseline.summary.rps) * 1000) / 10 : 0;
    base = { id: baseline.id, at: baseline.at, p95Ms: baseline.summary.p95Ms, p99Ms: baseline.summary.p99Ms, rps: baseline.summary.rps, deltaP95Pct: dp95, deltaRpsPct: drps };
    if (dp95 > cfg.regressionPct) issues.push({ code: 'retroceso', level: 'falla', message: `El p95 empeoró ${dp95} % frente a la línea base (máximo ${cfg.regressionPct} %).` });
    else if (-drps > cfg.regressionPct) issues.push({ code: 'retroceso', level: 'falla', message: `Las req/s bajaron ${-drps} % frente a la línea base (máximo ${cfg.regressionPct} %).` });
  }
  const valid = !issues.some((i) => i.level === 'invalida');
  return { ...r, baseline: base, issues, valid, passed: valid && !issues.some((i) => i.level === 'falla') };
}

function environmentInfo(net: NetworkProfile & { name: string }) {
  const c = cpus();
  return {
    platform: platform(),
    cpus: c.length,
    cpuModel: c[0]?.model?.trim() ?? '?',
    memGb: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
    node: process.version,
    // En Windows loadavg es 0: se usa memoria libre como señal débil.
    loadBefore: platform() === 'win32' ? Math.round((1 - freemem() / totalmem()) * 100) / 100 : Math.round((loadavg()[0]! / Math.max(1, c.length)) * 100) / 100,
    network: net,
  };
}

// ── Autenticación del benchmark (desde el entorno o el llavero; nunca en archivos) ──

/** Variable por defecto con la que Guardian guarda la sesión de prueba. */
export const BENCH_AUTH_ENV = 'GUARDIAN_BENCH_AUTH';
const secretsMapFile = (root: string) => join(root, '.guardian', 'secrets.map');

/** «Bearer x», «Basic x», un token suelto (→ Bearer) o «Cabecera: valor» (Cookie, X-Api-Key…). */
export function authHeaders(value: string): Record<string, string> {
  const v = value.trim();
  const m = /^([A-Za-z][A-Za-z0-9-]*):\s*(.+)$/s.exec(v);
  if (m && !/^(Bearer|Basic)$/i.test(m[1]!)) return { [m[1]!.toLowerCase()]: m[2]!.trim() };
  return { authorization: /^(Bearer|Basic) /i.test(v) ? v : `Bearer ${v}` };
}

/** Valor de la sesión: del entorno (guardian run) o de .guardian/secrets.map → llavero. */
export async function resolveBenchAuth(project: GuardianProject, name: string, env: Record<string, string | undefined> = process.env): Promise<{ value?: string; source?: 'entorno' | 'llavero'; error?: string }> {
  if (env[name]) return { value: env[name], source: 'entorno' };
  const map = secretsMapFile(project.root);
  const ref = existsSync(map) ? new RegExp(`^\\s*${name.replace(/[^A-Za-z0-9_]/g, '')}\\s*=\\s*(\\S+)`, 'm').exec(readFileSync(map, 'utf8'))?.[1] : undefined;
  if (!ref) return { error: `No hay sesión de prueba (${name}). Guárdala en Rendimiento → Sesión de prueba.` };
  try {
    return { value: await readKeychainSecret(project.config.provider.keychainService, parseVaultRef(ref)), source: 'llavero' };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/**
 * Guarda la sesión de prueba (token, cookie o cabecera) en el llavero, la referencia en
 * .guardian/secrets.map y activa target.authEnv en benchmark.yaml. El valor nunca va a archivos.
 */
export async function setBenchAuth(project: GuardianProject, value: string): Promise<void> {
  const v = value.trim();
  if (!v || v.length > 8000 || /[\r\n]/.test(v)) throw new BenchmarkError('La sesión de prueba debe ser una sola línea (token, «Cookie: …» o «Cabecera: valor»).');
  const root = project.root;
  const slug = basename(root).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'proyecto';
  const account = `${slug}/benchmark/auth`;
  await writeKeychainSecret(project.config.provider.keychainService, account, v);
  const map = secretsMapFile(root);
  const cur = existsSync(map) ? readFileSync(map, 'utf8') : '';
  const line = `${BENCH_AUTH_ENV}=vault://${account}`;
  const next = new RegExp(`^\\s*${BENCH_AUTH_ENV}\\s*=.*$`, 'm').test(cur) ? cur.replace(new RegExp(`^\\s*${BENCH_AUTH_ENV}\\s*=.*$`, 'm'), line) : `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${line}\n`;
  writeFileSync(map, next, { mode: 0o600 });
  const file = benchmarkConfigFile(root);
  if (existsSync(file)) {
    const y = readFileSync(file, 'utf8');
    let out: string;
    if (/^\s*#?\s*authEnv:.*$/m.test(y)) out = y.replace(/^(\s*)#?\s*authEnv:.*$/m, `$1authEnv: ${BENCH_AUTH_ENV}`);
    else out = y.replace(/^target:\s*\n/m, `target:\n  authEnv: ${BENCH_AUTH_ENV}\n`);
    writeFileSync(file, out);
  }
  new AuditLog(auditFile(root)).append('benchmark.auth', 'benchmark', { secret: `vault://${account}` });
}

export const RATE_LIMIT_TASK = 'Permite medir el rendimiento en staging sin que el rate-limit corte la prueba: en la configuración del rate-limit (p. ej. ThrottlerModule en app.module.ts) agrega una excepción que solo se active cuando BENCHMARK_MODE=1 y NODE_ENV no sea production (en producción el límite sigue igual). Documenta BENCHMARK_MODE en .env.example con un comentario. No quites el rate-limit ni cambies sus límites.';

/** Los escenarios más lentos (por p95), para mensajes y tareas. */
function slowest(s: RunMetrics, n: number, keep: (x: RunMetrics['byScenario'][number]) => boolean = () => true): string {
  const list = [...(s.byScenario ?? [])].filter(keep).sort((a, b) => b.p95Ms - a.p95Ms).slice(0, n);
  return list.length ? list.map((x) => `${x.name} (p95 ${x.p95Ms} ms)`).join(', ') : 'los escenarios medidos';
}

/** Qué significa un código de respuesta en un benchmark y qué hacer. */
export function statusNote(status: number, url: string): string | undefined {
  if (status === 0) return `No responde ${url}: revisa la URL, el DNS y que el servidor esté encendido.`;
  if (status === 401 || status === 403) return 'Pide sesión: guarda una sesión de prueba (token o cookie de un usuario de staging) o mide rutas públicas.';
  if (status === 404) return 'No existe en esa URL: revisa la URL base (¿le falta /api?) y la ruta.';
  if (status === 405) return 'El método no está permitido en esa ruta.';
  if (status === 429) return 'El servidor limita las peticiones (rate-limit): en staging súbelo o desactívalo para medir.';
  if (status >= 500) return 'Error del servidor: revisa sus registros; con errores la medición no sirve.';
  if (status >= 400) return 'Petición rechazada: revisa el body y los parámetros del escenario.';
  return undefined;
}

/** Una petición por escenario, sin carga: confirma que cada uno responde lo esperado. */
export async function probeScenarios(cfg: BenchmarkConfig, headers: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<ProbeResult[]> {
  const out: ProbeResult[] = [];
  for (const s of cfg.scenarios) {
    let t = 0;
    let status = 0;
    // Un error 5xx o un corte puede ser pasajero: hasta 3 intentos antes de darlo por malo.
    for (let attempt = 0; attempt < 3; attempt++) {
      t = performance.now();
      try {
        const res = await fetchImpl(cfg.target.url + s.path, {
          method: s.method,
          headers: s.body !== undefined ? { ...headers, 'content-type': 'application/json' } : headers,
          body: s.body !== undefined ? JSON.stringify(s.body) : undefined,
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        });
        await res.arrayBuffer();
        status = res.status;
      } catch {
        status = 0;
      }
      if (status && status < 500) break;
    }
    const ok = s.expect?.length ? s.expect.includes(status) : status >= 200 && status < 400;
    out.push({ name: s.name, method: s.method, path: s.path, status, ms: Math.round((performance.now() - t) * 10) / 10, ok, ...(ok ? {} : { note: statusNote(status, cfg.target.url) }) });
  }
  // Pista: todo 404 y existe bajo /api → la URL base está mal.
  if (out.length && out.every((p) => p.status === 404) && !/\/api\/?$/.test(cfg.target.url)) {
    const s = cfg.scenarios[0]!;
    try {
      const r = await fetchImpl(`${cfg.target.url}/api${s.path}`, { method: s.method, headers, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      await r.arrayBuffer();
      if (r.status !== 404) for (const p of out) p.note = `Tus rutas viven bajo /api (${cfg.target.url}/api${s.path} → ${r.status}): cambia target.url a ${cfg.target.url}/api.`;
    } catch {
      /* solo era una pista */
    }
  }
  return out;
}

/** Cabeceras del benchmark (con la sesión de prueba si está configurada). */
export async function benchHeaders(project: GuardianProject, cfg: BenchmarkConfig, hooks: BenchmarkHooks): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'user-agent': 'guardian-benchmark', ...(hooks.headers ?? {}) };
  if (cfg.target.authEnv) {
    const a = await resolveBenchAuth(project, cfg.target.authEnv, hooks.env ?? process.env);
    if (!a.value) throw new BenchmarkError(a.error ?? `Falta ${cfg.target.authEnv}.`);
    Object.assign(headers, authHeaders(a.value));
  }
  return headers;
}

/** Prueba rápida de los escenarios (sin carga), para comprobar antes de medir. */
export async function probeBenchmark(project: GuardianProject, hooks: BenchmarkHooks = {}): Promise<{ at: string; url: string; auth: boolean; results: ProbeResult[] }> {
  const cfg = readBenchmarkConfig(project.root);
  if (!cfg) throw new BenchmarkError('El proyecto no tiene .guardian/benchmark.yaml. Créalo desde Rendimiento.');
  const headers = await benchHeaders(project, cfg, hooks);
  const results = await probeScenarios(cfg, headers, hooks.fetchImpl);
  const probe = { at: new Date().toISOString(), url: cfg.target.url, auth: !!cfg.target.authEnv, results };
  mkdirSync(dir(project.root), { recursive: true });
  writeFileSync(join(dir(project.root), 'probe.json'), JSON.stringify(probe, null, 2));
  return probe;
}

export function lastProbe(root: string): { at: string; url: string; auth: boolean; results: ProbeResult[] } | undefined {
  try {
    return JSON.parse(readFileSync(join(dir(root), 'probe.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

/** Corre el benchmark según .guardian/benchmark.yaml (o la config dada), lo juzga y lo guarda. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export async function runBenchmark(project: GuardianProject, hooks: BenchmarkHooks = {}, override?: BenchmarkConfig): Promise<BenchmarkResult> {
  let cfg = override ?? readBenchmarkConfig(project.root);
  if (!cfg) throw new BenchmarkError('El proyecto no tiene .guardian/benchmark.yaml. Créalo desde Rendimiento.');
  if (cfg.target.environment === 'produccion') throw new BenchmarkError('No se corre carga contra producción: el rate-limit y los usuarios reales falsean el resultado (y los afectas). Usa staging.');
  // «staging» declarado, pero la URL parece la de producción (sin staging/dev/test en el nombre).
  if (cfg.target.environment === 'staging' && !cfg.target.confirmedStaging && !isLocal(cfg.target.url) && !/(^|[.-])(staging|stage|stg|dev|test|qa|preview|sandbox)([.-]|$)/i.test(hostOf(cfg.target.url))) {
    throw new BenchmarkError(`${hostOf(cfg.target.url)} parece producción (no dice staging, dev ni test). La carga afectaría a usuarios reales. Usa la URL de staging, o si de verdad es staging agrega «confirmedStaging: true» en target de .guardian/benchmark.yaml.`);
  }
  // Con un servidor remoto la red es la real (tu conexión): simular otra encima la contaría dos veces.
  const remote = !isLocal(cfg.target.url);
  const simulated = typeof cfg.network === 'string' ? { ...NETWORKS[cfg.network], name: cfg.network } : { ...cfg.network, name: 'propia' };
  const net = remote ? { ...NETWORKS.ninguna, name: 'real' } : simulated;
  const networkMode: BenchmarkResult['networkMode'] = remote ? 'real' : net.latencyMs || net.jitterMs || net.lossPct ? 'simulada' : 'ninguna';
  const headers = await benchHeaders(project, cfg, hooks);
  // Prueba previa: si ningún escenario responde bien, medir no sirve (serían errores rápidos).
  const preflight = await probeScenarios(cfg, headers, hooks.fetchImpl);
  mkdirSync(dir(project.root), { recursive: true });
  writeFileSync(join(dir(project.root), 'probe.json'), JSON.stringify({ at: new Date().toISOString(), url: cfg.target.url, auth: !!cfg.target.authEnv, results: preflight }, null, 2));
  let working = cfg.scenarios.filter((s) => preflight.find((p) => p.name === s.name)?.ok);
  // Rutas bajo /api (setGlobalPrefix): si con /api responden, se corrige la URL sola y se sigue.
  if (!working.length && !/\/api\/?$/.test(cfg.target.url) && preflight.every((p) => p.status === 404)) {
    const withApi = { ...cfg, target: { ...cfg.target, url: `${cfg.target.url.replace(/\/+$/, '')}/api` } };
    const again = await probeScenarios(withApi, headers, hooks.fetchImpl);
    const ok = withApi.scenarios.filter((s) => again.find((p) => p.name === s.name)?.ok);
    if (ok.length) {
      setBenchmarkUrl(project.root, withApi.target.url);
      cfg = withApi;
      preflight.splice(0, preflight.length, ...again);
      working = ok;
      writeFileSync(join(dir(project.root), 'probe.json'), JSON.stringify({ at: new Date().toISOString(), url: cfg.target.url, auth: !!cfg.target.authEnv, results: preflight }, null, 2));
    }
  }
  if (!working.length) {
    const codes = [...new Set(preflight.map((p) => (p.status ? String(p.status) : 'sin respuesta')))].join(', ');
    throw new BenchmarkError(`No se midió: ningún escenario respondió bien en la prueba previa (${codes}). ${preflight.find((p) => p.note)?.note ?? ''} Mira «Prueba de escenarios».`.trim());
  }
  const failing = cfg.scenarios.filter((s) => !working.includes(s));
  const loadCfg: BenchmarkConfig = failing.length ? { ...cfg, scenarios: working } : cfg;
  const environment = environmentInfo(net);
  const t0 = Date.now();
  const samples: ResourceSample[] = [];
  const runs: RunMetrics[] = [];
  // Con k6 instalado (y sin red simulada, que solo hace el generador propio) la carga la genera k6:
  // más usuarios sin saturar esta máquina. Sin k6, el generador de Guardian.
  const wanted = hooks.engine ?? (process.env.GUARDIAN_BENCH_ENGINE === 'guardian' ? 'guardian' : cfg.engine ?? 'auto');
  let k6: string | undefined;
  if (wanted === 'k6') {
    k6 = (hooks.findK6 ?? findK6)();
    if (!k6) throw new BenchmarkError('Elegiste k6 como motor pero no está instalado. Instálalo (brew install k6) o elige «Guardian» en Configuración.');
  } else if (wanted === 'auto' && networkMode !== 'simulada') k6 = (hooks.findK6 ?? findK6)();
  if (!k6 && cfg.k6Script && wanted !== 'guardian') throw new BenchmarkError('Hay un script de k6 importado pero k6 no está instalado: instálalo (brew install k6) o quita el script.');
  let script = '';
  if (k6) {
    if (cfg.k6Script) {
      try {
        script = readFileSync(join(project.root, cfg.k6Script), 'utf8');
      } catch {
        throw new BenchmarkError(`No se encontró el script de k6 ${cfg.k6Script}: impórtalo de nuevo o quítalo.`);
      }
    } else script = k6Script(loadCfg);
  }
  for (let i = 0; i < cfg.runs; i++) {
    if (hooks.signal?.aborted) break;
    if (i > 0) {
      hooks.onProgress?.({ run: i + 1, of: cfg.runs, phase: 'pausa', elapsedS: 0 });
      await sleep(2000);
    }
    if (k6) {
      hooks.onProgress?.({ run: i + 1, of: cfg.runs, phase: cfg.warmupSeconds ? 'calentamiento' : 'midiendo', elapsedS: 0 });
      const switchPhase = setTimeout(() => hooks.onProgress?.({ run: i + 1, of: cfg!.runs, phase: 'midiendo', elapsedS: cfg!.warmupSeconds }), cfg.warmupSeconds * 1000);
      try {
        runs.push(k6RunMetrics(await runK6Once(k6, script, { baseUrl: cfg.target.url, headers }, hooks.signal)));
      } finally {
        clearTimeout(switchPhase);
      }
    } else runs.push(await oneRun(loadCfg, net, headers, i, hooks, samples, t0));
    // Si el rate-limit cortó la corrida, repetirla no aporta: se informa ya.
    const last = runs[runs.length - 1]!;
    if (last.requests && (last.byStatus['429'] ?? 0) / last.requests > 0.5) break;
  }
  if (!runs.length) throw new BenchmarkError('Benchmark cancelado.');
  const p95s = runs.map((r) => r.p95Ms);
  const mean = p95s.reduce((n, x) => n + x, 0) / p95s.length;
  const sd = Math.sqrt(p95s.reduce((n, x) => n + (x - mean) ** 2, 0) / p95s.length);
  // Corrida representativa: la del p95 mediano.
  const mid = median(p95s);
  const rep = runs.find((r) => r.p95Ms === mid) ?? runs[0]!;
  const summary: RunMetrics = { ...rep, minMs: Math.min(...runs.map((r) => r.minMs ?? Infinity)) === Infinity ? undefined : Math.min(...runs.map((r) => r.minMs ?? Infinity)), rps: median(runs.map((r) => r.rps)), p99Ms: median(runs.map((r) => r.p99Ms)), p50Ms: median(runs.map((r) => r.p50Ms)), p95Ms: Math.round(mid * 10) / 10 };
  // Memoria: solo las muestras de la fase medida de cada corrida (sin calentamiento) — aproximación: tras el primer calentamiento.
  const measured = samples.filter((x) => x.t >= cfg.warmupSeconds);
  const memoryGrowthPct = memoryGrowth(measured);
  const result = judgeBenchmark(
    {
      id: randomUUID(),
      at: new Date().toISOString(),
      source: 'guardian',
      engine: k6 ? 'k6' : 'guardian',
      target: { url: cfg.target.url, environment: cfg.target.environment },
      environment,
      config: { users: cfg.users, durationSeconds: cfg.durationSeconds, warmupSeconds: cfg.warmupSeconds, runs: cfg.runs, thresholds: cfg.thresholds, regressionPct: cfg.regressionPct, maxVariancePct: cfg.maxVariancePct },
      runs,
      summary,
      variancePct: mean ? Math.round((sd / mean) * 1000) / 10 : 0,
      resources: samples,
      memoryGrowthPct,
      preflight,
      networkMode,
    },
    loadCfg,
    readBaseline(project.root),
  );
  if (failing.length)
    result.issues.unshift({
      code: 'escenarios-fallidos',
      level: 'aviso',
      message: `No se midieron ${failing.length} escenario(s) que fallaron en la prueba previa: ${failing.map((s) => `${s.name} (${preflight.find((p) => p.name === s.name)?.status || 'sin respuesta'})`).join(', ')}. El tráfico medido no es la mezcla completa.`,
    });
  if (k6 && networkMode === 'simulada') result.issues.push({ code: 'red-no-simulada', level: 'aviso', message: `k6 no simula la red «${typeof cfg.network === 'string' ? cfg.network : 'propia'}»: se midió en red local, así que el resultado es optimista. Para simular red usa el motor de Guardian.` });
  if (cfg.k6Script && k6) result.issues.push({ code: 'red-no-simulada', level: 'aviso', message: `Se usó tu script de k6 (${cfg.k6Script}): sus escenarios y etapas mandan sobre los de la configuración.` });
  if (remote && typeof cfg.network === 'string' && cfg.network !== 'ninguna')
    result.issues.push({ code: 'red-real', level: 'aviso', message: `El servidor es remoto: se midió con tu conexión real (la red «${cfg.network}» solo se simula contra localhost). La petición más rápida tardó ${summary.minMs ?? '?'} ms: ese piso es tu red, no el servidor.` });
  saveResult(project.root, result);
  return result;
}

/** Métricas de un resumen de k6 (--summary-export o handleSummary). */
export function k6RunMetrics(json: string): RunMetrics {
  let data: { metrics?: Record<string, Record<string, number> & { values?: Record<string, number> }> };
  try {
    data = JSON.parse(json);
  } catch {
    throw new BenchmarkError('El archivo no es JSON. Elige el resumen que genera k6 con --summary-export (no el script .js).');
  }
  const m = data.metrics ?? {};
  const v = (k: string) => (m[k]?.values ?? m[k] ?? {}) as Record<string, number>;
  const dur = v('http_req_duration');
  const reqs = v('http_reqs');
  const failed = v('http_req_failed');
  if (dur['p(95)'] === undefined) throw new BenchmarkError('El archivo no parece un resumen de k6 (falta http_req_duration con p(95)). Usa --summary-export.');
  const count = reqs.count ?? 0;
  const rate = failed.rate ?? failed.value ?? 0;
  return {
    requests: count,
    rps: Math.round((reqs.rate ?? 0) * 10) / 10,
    p50Ms: Math.round((dur.med ?? dur['p(50)'] ?? 0) * 10) / 10,
    p95Ms: Math.round(dur['p(95)'] * 10) / 10,
    p99Ms: Math.round((dur['p(99)'] ?? dur.max ?? 0) * 10) / 10,
    maxMs: Math.round((dur.max ?? 0) * 10) / 10,
    minMs: dur.min !== undefined ? Math.round(dur.min * 10) / 10 : undefined,
    errors: Math.round(count * rate),
    errorRate: Math.round(rate * 10000) / 10000,
    byStatus: {},
    byScenario: [],
  };
}

/** Importa el resumen de k6 (`k6 run --summary-export resumen.json`) como una corrida. */
export function importK6Summary(project: GuardianProject, json: string, meta: { url?: string; environment?: 'local' | 'staging' } = {}): BenchmarkResult {
  const cfg = readBenchmarkConfig(project.root);
  const run = k6RunMetrics(json);
  const d = cfg ?? { ...DEFAULT_BENCHMARK, scenarios: [{ name: 'k6', weight: 1, method: 'GET', path: '/' }], target: { url: meta.url ?? '', environment: meta.environment ?? 'staging' } };
  const net = typeof d.network === 'string' ? { ...NETWORKS[d.network], name: d.network } : { ...d.network, name: 'propia' };
  const result = judgeBenchmark(
    {
      id: randomUUID(),
      at: new Date().toISOString(),
      source: 'k6',
      target: { url: meta.url ?? d.target.url, environment: meta.environment ?? d.target.environment },
      environment: { ...environmentInfo(net), loadBefore: 0 },
      config: { users: d.users, durationSeconds: d.durationSeconds, warmupSeconds: d.warmupSeconds, runs: 1, thresholds: d.thresholds, regressionPct: d.regressionPct, maxVariancePct: d.maxVariancePct },
      runs: [run],
      summary: run,
      variancePct: 0,
      resources: [],
    },
    // k6 trae su propio calentamiento (stages) y escenarios: no se le exige lo que no informa.
    d,
    readBaseline(project.root),
  );
  saveResult(project.root, result);
  return result;
}

// ── Historial y línea base ──

function saveResult(root: string, r: BenchmarkResult): void {
  mkdirSync(runsDir(root), { recursive: true });
  writeFileSync(join(runsDir(root), `${r.at.replace(/[:.]/g, '-')}_${r.id}.json`), JSON.stringify(r, null, 2));
  // Solo las últimas 50 corridas.
  const files = readdirSync(runsDir(root)).filter((f) => f.endsWith('.json')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - 50))) rmSync(join(runsDir(root), f), { force: true });
  new AuditLog(auditFile(root)).append('benchmark.run', r.id, {
    source: r.source,
    target: r.target,
    valid: r.valid,
    passed: r.passed,
    p95Ms: r.summary.p95Ms,
    p99Ms: r.summary.p99Ms,
    rps: r.summary.rps,
    errorRate: r.summary.errorRate,
    variancePct: r.variancePct,
    issues: r.issues.map((i) => i.code),
  });
}

export function listBenchmarks(root: string): BenchmarkResult[] {
  if (!existsSync(runsDir(root))) return [];
  return readdirSync(runsDir(root))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse()
    .flatMap((f) => {
      try {
        return [JSON.parse(readFileSync(join(runsDir(root), f), 'utf8')) as BenchmarkResult];
      } catch {
        return [];
      }
    });
}

export function readBaseline(root: string): BenchmarkResult | undefined {
  const f = join(dir(root), 'baseline.json');
  if (!existsSync(f)) return undefined;
  try {
    return JSON.parse(readFileSync(f, 'utf8')) as BenchmarkResult;
  } catch {
    return undefined;
  }
}

/** Fija una corrida válida y aprobada como línea base (la versión estable de referencia). */
export function setBaseline(root: string, id: string): BenchmarkResult {
  const r = listBenchmarks(root).find((x) => x.id === id);
  if (!r) throw new BenchmarkError('No encuentro esa corrida.');
  if (!r.valid) throw new BenchmarkError('Esa corrida no es válida (ruido, máquina ocupada o pocas corridas): no sirve como referencia.');
  if (!r.passed) throw new BenchmarkError('Esa corrida no cumple los umbrales: no sirve como versión estable de referencia.');
  mkdirSync(dir(root), { recursive: true });
  writeFileSync(join(dir(root), 'baseline.json'), JSON.stringify(r, null, 2));
  new AuditLog(auditFile(root)).append('benchmark.baseline', r.id, { at: r.at, p95Ms: r.summary.p95Ms, p99Ms: r.summary.p99Ms, rps: r.summary.rps });
  return r;
}

export interface BenchmarkOverview {
  configured: boolean;
  configError?: string;
  config?: BenchmarkConfig;
  latest?: BenchmarkResult;
  baseline?: BenchmarkResult;
  history: Pick<BenchmarkResult, 'id' | 'at' | 'source' | 'valid' | 'passed' | 'summary' | 'variancePct'>[];
  /** k6 instalado: «Correr benchmark» lo usa solo (no hace falta importar nada). */
  k6?: boolean;
  /** Motor que usará la próxima corrida y por qué. */
  engine?: { use: 'k6' | 'guardian'; reason: string };
}

export function benchmarkOverview(root: string): BenchmarkOverview {
  let config: BenchmarkConfig | undefined;
  let configError: string | undefined;
  try {
    config = readBenchmarkConfig(root);
  } catch (e) {
    configError = (e as Error).message;
  }
  const all = listBenchmarks(root);
  const hasK6 = !!findK6();
  return {
    configured: !!config || !!configError,
    configError,
    config,
    latest: all[0],
    baseline: readBaseline(root),
    k6: hasK6,
    engine: config ? nextEngine(config, hasK6) : undefined,
    history: all.slice(0, 20).map((r) => ({ id: r.id, at: r.at, source: r.source, valid: r.valid, passed: r.passed, summary: { ...r.summary, byScenario: [], byStatus: {} }, variancePct: r.variancePct })),
  };
}

/** Qué motor usará «Correr benchmark», con la razón en palabras. */
export function nextEngine(cfg: BenchmarkConfig, hasK6: boolean): { use: 'k6' | 'guardian'; reason: string } {
  const simulated = isLocal(cfg.target.url) && cfg.network !== 'ninguna';
  if (cfg.engine === 'guardian') return { use: 'guardian', reason: 'Elegiste el motor de Guardian (simula la red; hasta unos cientos de usuarios).' };
  if (cfg.engine === 'k6') return hasK6 ? { use: 'k6', reason: cfg.k6Script ? `Elegiste k6 con tu script (${cfg.k6Script}).` : 'Elegiste k6: Guardian genera el script desde tus escenarios en cada corrida.' } : { use: 'guardian', reason: 'Elegiste k6 pero no está instalado (brew install k6): la corrida fallará hasta instalarlo.' };
  if (!hasK6) return { use: 'guardian', reason: 'k6 no está instalado: usa el motor de Guardian. Instala k6 para más usuarios.' };
  if (simulated) return { use: 'guardian', reason: `Automático: con red «${typeof cfg.network === 'string' ? cfg.network : 'propia'}» simulada usa Guardian (k6 no simula red). Pon la red en «ninguna» o elige k6 para usar k6.` };
  return { use: 'k6', reason: cfg.k6Script ? `Automático: k6 con tu script (${cfg.k6Script}).` : 'Automático: k6 instalado; Guardian genera el script desde tus escenarios.' };
}

/** Crea .guardian/benchmark.yaml con escenarios sugeridos (no sobrescribe). */
export function initBenchmark(root: string, endpoints: { method: string; path: string; protected?: boolean }[], url?: string): BenchmarkConfig {
  const file = benchmarkConfigFile(root);
  if (existsSync(file)) throw new BenchmarkError('Ya existe .guardian/benchmark.yaml: edítalo en Archivos.');
  if (url !== undefined && !/^https?:\/\/[^\s]+$/.test(url)) throw new BenchmarkError('La URL debe empezar por http:// o https://.');
  writeFileSync(file, benchmarkTemplate(endpoints, url || undefined));
  new AuditLog(auditFile(root)).append('benchmark.configured', 'benchmark', { file: '.guardian/benchmark.yaml' });
  return readBenchmarkConfig(root)!;
}

/** Cambia la URL del benchmark (p. ej. añadir /api) sin tocar el resto del archivo. */
export function setBenchmarkUrl(root: string, url: string): void {
  const u = url.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s]+$/.test(u)) throw new BenchmarkError('La URL debe empezar por http:// o https://.');
  const file = benchmarkConfigFile(root);
  if (!existsSync(file)) throw new BenchmarkError('El proyecto no tiene .guardian/benchmark.yaml.');
  const y = readFileSync(file, 'utf8');
  if (!/^\s+url:.*$/m.test(y)) throw new BenchmarkError('benchmark.yaml no tiene target.url.');
  writeFileSync(file, y.replace(/^(\s+)url:.*$/m, `$1url: ${u}`));
  new AuditLog(auditFile(root)).append('benchmark.configured', 'benchmark', { url: u });
}

/** Para el pase a producción: estado del último resultado. */
export function benchmarkGate(root: string): { status: 'pass' | 'fail' | 'warn' | 'na'; evidence: string[] } {
  let cfg: BenchmarkConfig | undefined;
  try {
    cfg = readBenchmarkConfig(root);
  } catch (e) {
    return { status: 'fail', evidence: [(e as Error).message] };
  }
  if (!cfg) return { status: 'na', evidence: ['Sin .guardian/benchmark.yaml: créalo en Rendimiento para medir antes de publicar.'] };
  const latest = listBenchmarks(root)[0];
  if (!latest) return { status: 'warn', evidence: ['Hay benchmark configurado pero todavía no se ha corrido.'] };
  const days = (Date.now() - Date.parse(latest.at)) / 86_400_000;
  const s = latest.summary;
  const evidence = [
    `Corrida del ${latest.at.slice(0, 10)} (${latest.source}) contra ${latest.target.environment}: p95 ${s.p95Ms} ms · p99 ${s.p99Ms} ms · ${s.rps} req/s · errores ${(s.errorRate * 100).toFixed(2)} % · variación ${latest.variancePct} %.`,
    ...(latest.baseline ? [`Línea base: p95 ${latest.baseline.p95Ms} ms (${latest.baseline.deltaP95Pct >= 0 ? '+' : ''}${latest.baseline.deltaP95Pct} %).`] : ['Sin línea base: fija una corrida estable como referencia.']),
    ...latest.issues.filter((i) => i.level !== 'aviso').map((i) => i.message),
  ];
  if (!latest.valid) return { status: 'warn', evidence: ['La última medición no es confiable; repítela:', ...evidence] };
  // Corridas de versiones anteriores podían quedar «válidas» con casi todo en error (p. ej. 401 sin
  // sesión): eso mide lo rápido que la API dice «no», no tu app. Sigue bloqueando (no hay rendimiento
  // medido), pero dice por qué y qué hacer, en vez de solo «errores 100 %».
  if (s.errorRate >= 0.5) {
    return {
      status: 'fail',
      evidence: [
        `La última medición no mide tu API: ${(s.errorRate * 100).toFixed(0)} % de las respuestas fueron error (p. ej. 401 sin sesión). Repítela en Rendimiento: ahora Guardian prueba cada escenario antes de medir y te dice cuál falla.`,
        ...evidence,
      ],
    };
  }
  if (!latest.passed) return { status: 'fail', evidence };
  if (days > cfg.maxAgeDays) return { status: 'warn', evidence: [...evidence, `Tiene ${Math.floor(days)} días (máximo ${cfg.maxAgeDays}): vuelve a medir.`] };
  return { status: 'pass', evidence };
}
