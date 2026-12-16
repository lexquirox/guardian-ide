import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import { BenchmarkError, benchmarkConfigFile, NETWORKS, RATE_LIMIT_TASK, readBenchmarkConfig, type BenchmarkConfig } from './benchmark.js';
import { k6Script } from './k6.js';

/**
 * Administrar el benchmark desde la pantalla: dónde se mide, con qué motor, cuánta carga y qué
 * escenarios, sin editar el yaml a mano. Se escribe con el documento yaml (los comentarios quedan).
 */

export interface BenchmarkSettings {
  url?: string;
  environment?: 'local' | 'staging';
  confirmedStaging?: boolean;
  engine?: 'auto' | 'k6' | 'guardian';
  network?: 'ninguna' | 'wifi' | '4g' | '3g';
  users?: number;
  durationSeconds?: number;
  warmupSeconds?: number;
  runs?: number;
  thresholds?: { p95Ms?: number; p99Ms?: number; maxErrorRate?: number; minRps?: number };
  datasetRecords?: number;
  scenarios?: { name?: string; weight: number; method: string; path: string; body?: unknown }[];
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export function saveBenchmarkSettings(root: string, s: BenchmarkSettings): BenchmarkConfig {
  const file = benchmarkConfigFile(root);
  if (!existsSync(file)) throw new BenchmarkError('El proyecto no tiene .guardian/benchmark.yaml: créalo primero.');
  const doc = parseDocument(readFileSync(file, 'utf8'));
  const int = (v: number | undefined, min: number, max: number, what: string) => {
    if (v === undefined) return undefined;
    if (!Number.isFinite(v) || v < min || v > max) throw new BenchmarkError(`${what}: entre ${min} y ${max}.`);
    return Math.round(v);
  };
  if (s.url !== undefined) {
    const u = s.url.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s]+$/.test(u)) throw new BenchmarkError('La URL debe empezar por http:// o https://.');
    doc.setIn(['target', 'url'], u);
  }
  if (s.environment) doc.setIn(['target', 'environment'], s.environment);
  if (s.confirmedStaging !== undefined) {
    if (s.confirmedStaging) doc.setIn(['target', 'confirmedStaging'], true);
    else doc.deleteIn(['target', 'confirmedStaging']);
  }
  if (s.engine) doc.set('engine', s.engine);
  if (s.network) {
    if (!(s.network in NETWORKS)) throw new BenchmarkError('Red: ninguna, wifi, 4g o 3g.');
    doc.set('network', s.network);
  }
  const set = (k: string, v: number | undefined) => v !== undefined && doc.set(k, v);
  set('users', int(s.users, 1, 500, 'Usuarios'));
  set('durationSeconds', int(s.durationSeconds, 5, 600, 'Duración'));
  set('warmupSeconds', int(s.warmupSeconds, 0, 300, 'Calentamiento'));
  set('runs', int(s.runs, 1, 10, 'Corridas'));
  if (s.thresholds) {
    const t = s.thresholds;
    if (t.p95Ms !== undefined) doc.setIn(['thresholds', 'p95Ms'], int(t.p95Ms, 1, 60_000, 'p95'));
    if (t.p99Ms !== undefined) doc.setIn(['thresholds', 'p99Ms'], int(t.p99Ms, 1, 60_000, 'p99'));
    if (t.minRps !== undefined) doc.setIn(['thresholds', 'minRps'], int(t.minRps, 0, 1e6, 'req/s mínimas'));
    if (t.maxErrorRate !== undefined) {
      if (!(t.maxErrorRate >= 0 && t.maxErrorRate <= 1)) throw new BenchmarkError('Errores máximos: entre 0 y 1 (0.01 = 1 %).');
      doc.setIn(['thresholds', 'maxErrorRate'], t.maxErrorRate);
    }
  }
  if (s.datasetRecords !== undefined) doc.setIn(['dataset', 'records'], int(s.datasetRecords, 0, 1e10, 'Registros'));
  if (s.scenarios) {
    if (!s.scenarios.length) throw new BenchmarkError('Deja al menos un escenario.');
    if (s.scenarios.length > 40) throw new BenchmarkError('Máximo 40 escenarios.');
    const list = s.scenarios.map((x) => {
      const method = String(x.method || 'GET').toUpperCase();
      const path = String(x.path || '').trim();
      if (!METHODS.has(method)) throw new BenchmarkError(`Método no válido: ${method}.`);
      if (!path.startsWith('/') || /\s/.test(path)) throw new BenchmarkError(`Ruta no válida: «${path}» (debe empezar por /).`);
      if (/:\w+/.test(path)) throw new BenchmarkError(`«${path}» tiene parámetros (:id): pon un valor real de staging.`);
      const weight = int(Number(x.weight), 0, 1000, `Peso de ${path}`)!;
      const out: Record<string, unknown> = { name: (x.name || `${method} ${path}`).slice(0, 120), weight, method, path };
      if (x.body !== undefined && method !== 'GET') out.body = x.body;
      return out;
    });
    if (!list.some((x) => (x.weight as number) > 0)) throw new BenchmarkError('Al menos un escenario debe tener peso mayor que 0.');
    const node = doc.createNode(list);
    for (const item of (node as { items: { flow?: boolean }[] }).items) item.flow = true;
    doc.set('scenarios', node);
  }
  const text = doc.toString();
  writeFileSync(file, text);
  let cfg: BenchmarkConfig | undefined;
  try {
    cfg = readBenchmarkConfig(root);
  } catch (e) {
    throw new BenchmarkError(`La configuración quedó inválida: ${(e as Error).message}`);
  }
  new AuditLog(auditFile(root)).append('benchmark.configured', 'benchmark', { changed: Object.keys(s) });
  return cfg!;
}

// ── k6: exportar el script que usa Guardian e importar uno propio ──

const BENCH_DIR = '.guardian/benchmarks';
export const K6_EXPORT = `${BENCH_DIR}/k6-guardian.js`;
export const K6_CUSTOM = `${BENCH_DIR}/k6-propio.js`;

/** Escribe en el proyecto el script que Guardian generaría ahora, para verlo, correrlo a mano o editarlo. */
export function exportK6Script(root: string): { path: string; command: string } {
  const cfg = readBenchmarkConfig(root);
  if (!cfg) throw new BenchmarkError('El proyecto no tiene .guardian/benchmark.yaml.');
  mkdirSync(join(root, BENCH_DIR), { recursive: true });
  const body = k6Script(cfg).replace('// Generado por Guardian: no lo edites, se crea en cada corrida.', '// Exportado por Guardian desde .guardian/benchmark.yaml. Puedes editarlo e importarlo de nuevo («Importar script k6»).\n// La sesión de prueba no está aquí: viaja en la variable GUARDIAN_HEADERS (JSON).');
  writeFileSync(join(root, K6_EXPORT), body);
  return { path: K6_EXPORT, command: `GUARDIAN_BASE_URL=${cfg.target.url} k6 run ${K6_EXPORT}` };
}

const SAFE_HOST = /(^|[.-])(localhost|127\.0\.0\.1|staging|stage|stg|dev|test|qa|preview|sandbox)([.-]|$)/i;

/** Valida y guarda un script de k6 propio; desde ahí «Correr benchmark» lo usa (motor k6). */
export function importK6Script(root: string, text: string): { path: string; warnings: string[] } {
  if (!readBenchmarkConfig(root)) throw new BenchmarkError('Crea primero la configuración del benchmark.');
  if (text.length > 500_000) throw new BenchmarkError('El script es demasiado grande (máximo 500 KB).');
  if (!/from\s+['"]k6(\/http)?['"]/.test(text)) throw new BenchmarkError('No parece un script de k6: debe importar «k6/http».');
  if (!/export\s+default\s+(async\s+)?function/.test(text)) throw new BenchmarkError('Al script le falta «export default function () { … }» (lo que hace cada usuario).');
  const hosts = [...text.matchAll(/https?:\/\/([\w.-]+)/g)].map((m) => m[1]!).filter((h) => !SAFE_HOST.test(h) && !/example\.(com|org)$/.test(h) && h !== 'k6.io');
  if (hosts.length) throw new BenchmarkError(`El script apunta a ${[...new Set(hosts)].join(', ')}, que parece producción. Usa __ENV.GUARDIAN_BASE_URL (Guardian la llena con la URL de staging) o una URL de staging.`);
  if (/(authorization|bearer|cookie|x-api-key)\s*['"]?\s*[:=]\s*['"`][^'"`$]{12,}/i.test(text)) throw new BenchmarkError('El script trae una sesión o token escrito: quítalo y usa la sesión de prueba (Guardian la pasa en __ENV.GUARDIAN_HEADERS).');
  const warnings: string[] = [];
  if (!/GUARDIAN_BASE_URL/.test(text)) warnings.push('No usa __ENV.GUARDIAN_BASE_URL: la URL de la configuración no le llega.');
  if (!/GUARDIAN_HEADERS/.test(text)) warnings.push('No usa __ENV.GUARDIAN_HEADERS: las rutas protegidas responderán 401.');
  mkdirSync(join(root, BENCH_DIR), { recursive: true });
  writeFileSync(join(root, K6_CUSTOM), text);
  const file = benchmarkConfigFile(root);
  const doc = parseDocument(readFileSync(file, 'utf8'));
  doc.set('k6Script', K6_CUSTOM);
  doc.set('engine', 'k6');
  writeFileSync(file, doc.toString());
  new AuditLog(auditFile(root)).append('benchmark.configured', 'benchmark', { k6Script: K6_CUSTOM });
  return { path: K6_CUSTOM, warnings };
}

export function clearK6Script(root: string): void {
  const file = benchmarkConfigFile(root);
  if (!existsSync(file)) return;
  const doc = parseDocument(readFileSync(file, 'utf8'));
  doc.delete('k6Script');
  if (doc.get('engine') === 'k6') doc.set('engine', 'auto');
  writeFileSync(file, doc.toString());
  rmSync(join(root, K6_CUSTOM), { force: true });
}

// ── Antes de medir: lista de comprobación en orden ──

export interface BenchReadinessItem {
  id: 'configuracion' | 'sesion' | 'escenarios' | 'rate-limit' | 'datos' | 'motor';
  ok: boolean | 'aviso';
  title: string;
  detail: string;
  /** Tarea para Guardian cuando el arreglo está en el código de la app. */
  task?: string;
}

/** Límite global de peticiones de la API (NestJS Throttler, express-rate-limit), si se encuentra. */
export function findRateLimit(root: string): { file: string; limit: number; perSeconds: number; skippable: boolean } | undefined {
  const files: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 6 || files.length > 4000) return;
    let names: string[] = [];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      if (n === 'node_modules' || n.startsWith('.') || n === 'dist' || n === 'coverage') continue;
      const f = join(d, n);
      try {
        if (statSync(f).isDirectory()) walk(f, depth + 1);
        else if (/\.[cm]?[jt]s$/.test(n) && !/\.(spec|test|e2e-spec)\./.test(n)) files.push(f);
      } catch {
        /* sin acceso */
      }
    }
  };
  walk(join(root, 'src'), 0);
  for (const f of files) {
    const t = readFileSync(f, 'utf8');
    const nest = /ThrottlerModule\.forRoot(?:Async)?\(([\s\S]{0,600}?)\)\s*[,\]]/.exec(t);
    if (nest) {
      const ttl = /ttl\s*:\s*([\d_]+)/.exec(nest[1]!);
      const lim = /limit\s*:\s*([\d_]+)/.exec(nest[1]!);
      if (ttl && lim) {
        const ttlN = Number(ttl[1]!.replace(/_/g, ''));
        return { file: f.slice(root.length + 1), limit: Number(lim[1]!.replace(/_/g, '')), perSeconds: ttlN >= 1000 ? ttlN / 1000 : ttlN, skippable: /skipIf|BENCHMARK_MODE/.test(t) };
      }
    }
    const ex = /rateLimit\(\s*\{([\s\S]{0,400}?)\}\s*\)/.exec(t);
    if (ex) {
      const w = /windowMs\s*:\s*([\d_*\s]+)/.exec(ex[1]!);
      const m = /(?:max|limit)\s*:\s*([\d_]+)/.exec(ex[1]!);
      if (w && m) {
        // eslint-disable-next-line no-new-func
        const ms = Number(w[1]!.replace(/_/g, '').split('*').reduce((a, b) => a * Number(b.trim() || 1), 1));
        return { file: f.slice(root.length + 1), limit: Number(m[1]!.replace(/_/g, '')), perSeconds: ms / 1000, skippable: /skip\s*:|BENCHMARK_MODE/.test(t) };
      }
    }
  }
  return undefined;
}

export function benchmarkReadiness(
  root: string,
  cfg: BenchmarkConfig | undefined,
  ctx: { authReady?: boolean; probe?: { results: { ok: boolean; status: number }[] }; engine?: { use: string; reason: string } },
): BenchReadinessItem[] {
  if (!cfg) return [{ id: 'configuracion', ok: false, title: '1. Configuración', detail: 'Aún no hay configuración: créala con la URL de tu API en staging o local.' }];
  const items: BenchReadinessItem[] = [];
  items.push({ id: 'configuracion', ok: true, title: '1. Dónde se mide', detail: `${cfg.target.url} (${cfg.target.environment}) · ${cfg.users} usuarios · ${cfg.durationSeconds} s · ${cfg.runs} corridas · ${cfg.scenarios.length} escenario(s).` });
  const statuses = ctx.probe?.results ?? [];
  const needsAuth = statuses.some((r) => r.status === 401 || r.status === 403);
  items.push(
    !cfg.target.authEnv
      ? { id: 'sesion', ok: needsAuth ? false : 'aviso', title: '2. Sesión de prueba', detail: needsAuth ? 'Algunos escenarios piden sesión (401/403) y no hay ninguna guardada.' : 'Sin sesión: solo se miden rutas públicas.' }
      : { id: 'sesion', ok: ctx.authReady ? (needsAuth ? false : true) : false, title: '2. Sesión de prueba', detail: ctx.authReady ? (needsAuth ? 'Hay una sesión guardada pero la API la rechaza (401/403): probablemente venció. Pega una nueva.' : 'Guardada en el llavero; se envía en cada petición.') : 'Falta pegar la sesión (token o cookie de un usuario de prueba).' },
  );
  const bad = statuses.filter((r) => !r.ok).length;
  items.push(
    !statuses.length
      ? { id: 'escenarios', ok: 'aviso', title: '3. Cada escenario responde', detail: 'Sin probar: pulsa «Probar escenarios» (una petición por escenario, unos segundos).' }
      : { id: 'escenarios', ok: bad ? (bad === statuses.length ? false : 'aviso') : true, title: '3. Cada escenario responde', detail: bad ? `${bad} de ${statuses.length} fallan: no se medirán.` : `Los ${statuses.length} responden bien.` },
  );
  const rl = findRateLimit(root);
  if (rl) {
    const perMin = (rl.limit / rl.perSeconds) * 60;
    // Cada usuario virtual hace ~4 peticiones/s (pausa de 0,2 s + respuesta).
    const expected = cfg.users * 4 * 60;
    const blocks = !rl.skippable && expected > perMin;
    items.push({
      id: 'rate-limit',
      ok: blocks ? false : true,
      title: '4. Rate-limit de la API',
      detail: blocks
        ? `${rl.file} permite ${Math.round(perMin)} peticiones/min por cliente y la prueba hará unas ${expected.toLocaleString('es')} /min: casi todo responderá 429. Que Guardian agregue un modo benchmark solo para staging (botón), o baja los usuarios.`
        : rl.skippable
          ? `${rl.file} tiene excepción para benchmark: arranca la API con BENCHMARK_MODE=1 en staging/local.`
          : `${rl.file}: ${Math.round(perMin)} peticiones/min; alcanza para esta carga.`,
      task: blocks ? RATE_LIMIT_TASK : undefined,
    });
  }
  const recs = cfg.dataset?.records ?? 0;
  items.push({ id: 'datos', ok: recs && (!cfg.dataset?.minRecords || recs >= cfg.dataset.minRecords) ? true : 'aviso', title: `${rl ? 5 : 4}. Volumen de datos`, detail: recs ? `${recs.toLocaleString('es')} registros declarados.` : 'No declaraste cuántos registros tiene la base: con la base vacía todo sale rápido. Pon el número aproximado en Configuración.' });
  if (ctx.engine) items.push({ id: 'motor', ok: true, title: `${rl ? 6 : 5}. Motor`, detail: ctx.engine.reason });
  return items;
}

// ── Revisar toda la API: cada endpoint, uno por uno, para saber cuál necesita atención ──

export interface SweepRow {
  method: string;
  path: string;
  file?: string;
  status: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  samples: number;
  verdict: 'ok' | 'lento' | 'error' | 'sesion' | 'no-existe' | 'rechazado';
  /** Motivo cuando no hubo respuesta (conexión rechazada, tiempo agotado…). */
  error?: string;
}
export interface SweepResult {
  at: string;
  url: string;
  auth: boolean;
  total: number;
  rows: SweepRow[];
  skipped: { method: string; path: string; reason: string }[];
  /** Tareas para Guardian (endpoints lentos, con error). */
  tasks: { id: string; title: string; task: string }[];
  paceMs: number;
  /** Ids que Guardian encontró solo (de qué endpoint salió cada uno) y los que no pudo encontrar. */
  params?: { found: { name: string; value: string; from: string }[]; missing: string[] };
  /** La API no respondió: se detuvo la revisión en lugar de marcar todo como error. */
  unreachable?: string;
}

const SWEEP_FILE = '.guardian/benchmarks/sweep.json';

export function lastSweep(root: string): SweepResult | undefined {
  try {
    return JSON.parse(readFileSync(join(root, SWEEP_FILE), 'utf8')) as SweepResult;
  } catch {
    return undefined;
  }
}

/** Nombres de parámetros (:schoolId, {id}) que usan los endpoints GET. */
export function sweepParams(endpoints: { method: string; path: string }[]): string[] {
  const names = new Set<string>();
  for (const e of endpoints) if (e.method === 'GET') for (const m of e.path.matchAll(/[:{](\w+)\}?/g)) names.add(m[1]!);
  return [...names].sort();
}

export function saveBenchmarkParams(root: string, params: Record<string, string>): void {
  const file = benchmarkConfigFile(root);
  if (!existsSync(file)) throw new BenchmarkError('Crea primero la configuración del benchmark.');
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    if (!/^\w+$/.test(k)) continue;
    const s = String(v ?? '').trim();
    if (!s) continue;
    if (s.length > 200 || /[\s/?#]/.test(s)) throw new BenchmarkError(`Valor no válido para ${k}: sin espacios ni «/».`);
    clean[k] = s;
  }
  const doc = parseDocument(readFileSync(file, 'utf8'));
  if (Object.keys(clean).length) doc.set('params', clean);
  else doc.delete('params');
  writeFileSync(file, doc.toString());
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! * 10) / 10 : 0;
};

/**
 * Pide cada endpoint GET de la API unas pocas veces (sin carga) y ordena del peor al mejor.
 * Respeta el rate-limit del proyecto (espacia las peticiones) para que la revisión no lo dispare.
 * Las escrituras no se tocan: podrían cambiar datos de staging.
 */
export async function sweepApi(
  root: string,
  endpoints: { method: string; path: string; file?: string }[],
  headers: Record<string, string>,
  opts: { samples?: number; fetchImpl?: typeof fetch; signal?: AbortSignal; onProgress?: (done: number, total: number) => void; paceMs?: number } = {},
): Promise<SweepResult> {
  const cfg = readBenchmarkConfig(root);
  if (!cfg) throw new BenchmarkError('Crea primero la configuración del benchmark.');
  const f = opts.fetchImpl ?? fetch;
  const samples = Math.max(2, Math.min(20, opts.samples ?? 5));
  const f0 = opts.fetchImpl ?? fetch;
  const base = cfg.target.url;
  const get = async (path: string): Promise<{ status: number; body?: unknown; error?: string }> => {
    try {
      const r = await f0(base + path, { headers: { 'user-agent': 'guardian-sweep', ...headers }, signal: AbortSignal.timeout(15_000) });
      const text = await r.text().catch(() => '');
      let body: unknown;
      if (text.length < 500_000) {
        try {
          body = JSON.parse(text);
        } catch {
          /* no es JSON */
        }
      }
      return { status: r.status, body };
    } catch (e) {
      const c = (e as { cause?: { code?: string } }).cause?.code;
      return { status: 0, error: c === 'ECONNREFUSED' ? 'conexión rechazada' : (e as Error).name === 'TimeoutError' ? 'tiempo agotado (15 s)' : c ?? (e as Error).message };
    }
  };

  // ¿La API responde? Si no, se avisa una vez en lugar de marcar cada endpoint como error.
  const first = endpoints.find((e) => e.method === 'GET' && !/[:{]/.test(e.path));
  if (first) {
    let r = await get(first.path);
    for (let i = 0; i < 2 && r.status === 0; i++) r = await get(first.path);
    if (r.status === 0) {
      const result: SweepResult = { at: new Date().toISOString(), url: base, auth: Object.keys(headers).length > 1, total: endpoints.length, rows: [], skipped: [], tasks: [], paceMs: 0, unreachable: `${base} no responde (${r.error}). Enciende la API${findRateLimit(root)?.skippable ? ' con BENCHMARK_MODE=1' : ''} o corrige la URL en «Prueba de carga» y vuelve a revisar.` };
      mkdirSync(join(root, BENCH_DIR), { recursive: true });
      writeFileSync(join(root, SWEEP_FILE), JSON.stringify(result, null, 2));
      return result;
    }
  }

  // Ids de las rutas con parámetros: Guardian los busca solo en las respuestas de la propia API.
  const params: Record<string, string> = { ...(cfg.params ?? {}) };
  const found: { name: string; value: string; from: string }[] = [];
  const wanted = sweepParams(endpoints).filter((n) => !params[n]);
  if (wanted.length) {
    const gets = endpoints.filter((e) => e.method === 'GET');
    const hasParam = (p: string) => /[:{]\w+\}?/.test(p);
    const pick = (body: unknown, name: string, listOnly: boolean): string | undefined => {
      const asId = (v: unknown) => (typeof v === 'string' && v.length <= 120 && !/\s/.test(v)) || typeof v === 'number' ? String(v) : undefined;
      const arr = Array.isArray(body) ? body : body && typeof body === 'object' ? Object.values(body as object).find(Array.isArray) : undefined;
      if (Array.isArray(arr) && arr[0] && typeof arr[0] === 'object') {
        const it = arr[0] as Record<string, unknown>;
        return asId(it[name]) ?? asId(it.id) ?? asId(it.uuid) ?? (name === 'slug' ? asId(it.slug) : undefined) ?? (name === 'code' ? asId(it.code) : undefined);
      }
      if (listOnly) return undefined;
      // Un objeto (p. ej. la cuenta actual) que trae el id con el mismo nombre, hasta 3 niveles.
      const walk = (o: unknown, d: number): string | undefined => {
        if (!o || typeof o !== 'object' || d > 3) return undefined;
        if (Array.isArray(o)) return o.length ? walk(o[0], d + 1) : undefined;
        const rec = o as Record<string, unknown>;
        if (asId(rec[name])) return asId(rec[name]);
        for (const v of Object.values(rec)) {
          const x = walk(v, d + 1);
          if (x) return x;
        }
        return undefined;
      };
      return walk(body, 0);
    };
    const cache = new Map<string, unknown>();
    const fetchBody = async (path: string) => {
      if (!cache.has(path)) {
        const r = await get(path);
        cache.set(path, r.status >= 200 && r.status < 300 ? r.body : undefined);
      }
      return cache.get(path);
    };
    // 1) La lista «padre»: /schools para /schools/:schoolId/…; se repite para ids anidados.
    for (let pass = 0; pass < 4; pass++) {
      for (const e of gets) {
        const segs = e.path.split('/');
        for (let k = 0; k < segs.length; k++) {
          const m = /^[:{](\w+)\}?$/.exec(segs[k]!);
          if (!m || params[m[1]!]) continue;
          const name = m[1]!;
          const parentTpl = segs.slice(0, k).join('/');
          if (!parentTpl || !gets.some((g) => g.path === parentTpl)) continue;
          const parent = parentTpl.replace(/[:{](\w+)\}?/g, (_, n: string) => (params[n] ? encodeURIComponent(params[n]!) : `:${n}`));
          if (hasParam(parent)) continue;
          const v = pick(await fetchBody(parent), name, true);
          if (v) {
            params[name] = v;
            found.push({ name, value: v, from: `GET ${parent}` });
          }
        }
      }
    }
    // 2) Un endpoint sin parámetros que trae el id por su nombre (p. ej. schoolId en /accounts/current).
    for (const name of wanted.filter((n) => !params[n] && n !== 'id')) {
      for (const e of gets.filter((g) => !hasParam(g.path)).slice(0, 40)) {
        const v = pick(await fetchBody(e.path), name, false);
        if (v) {
          params[name] = v;
          found.push({ name, value: v, from: `GET ${e.path}` });
          break;
        }
      }
    }
  }
  const missing = sweepParams(endpoints).filter((n) => !params[n]);
  const skipped: SweepResult['skipped'] = [];
  const todo: { method: string; path: string; url: string; file?: string }[] = [];
  const seen = new Set<string>();
  for (const e of endpoints) {
    const key = `${e.method} ${e.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (e.method !== 'GET') {
      skipped.push({ method: e.method, path: e.path, reason: 'Escritura: no se prueba sola (cambiaría datos). Agrégala como escenario con un body de prueba.' });
      continue;
    }
    const missing = [...e.path.matchAll(/[:{](\w+)\}?/g)].map((m) => m[1]!).filter((n) => !params[n]);
    if (missing.length) {
      skipped.push({ method: e.method, path: e.path, reason: `Guardian no encontró un ${missing.map((m) => ':' + m).join(', ')} en las respuestas de la API (no hay una lista que lo devuelva). Puedes ponerlo a mano.` });
      continue;
    }
    const path = e.path.replace(/[:{](\w+)\}?/g, (_, n: string) => encodeURIComponent(params[n]!));
    todo.push({ method: 'GET', path: e.path, url: cfg.target.url + (path.startsWith('/') ? path : '/' + path), file: e.file });
  }
  // Ritmo: por debajo del 80 % del rate-limit si no tiene excepción para benchmark.
  const rl = findRateLimit(root);
  const paceMs = opts.paceMs ?? (rl && !rl.skippable ? Math.ceil((rl.perSeconds * 1000) / (rl.limit * 0.8)) : 0);
  const rows: SweepRow[] = [];
  const total = todo.length;
  for (let i = 0; i < todo.length; i++) {
    if (opts.signal?.aborted) break;
    const t = todo[i]!;
    const times: number[] = [];
    let status = 0;
    let error: string | undefined;
    for (let k = 0; k <= samples; k++) {
      if (opts.signal?.aborted) break;
      const t0 = performance.now();
      try {
        const r = await f(t.url, { headers: { 'user-agent': 'guardian-sweep', ...headers }, signal: AbortSignal.timeout(15_000) });
        await r.arrayBuffer().catch(() => undefined);
        status = r.status;
        error = undefined;
      } catch (e) {
        status = 0;
        const c = (e as { cause?: { code?: string } }).cause?.code;
        error = c === 'ECONNREFUSED' ? 'conexión rechazada' : (e as Error).name === 'TimeoutError' ? 'tiempo agotado (15 s)' : c ?? (e as Error).message;
      }
      const ms = performance.now() - t0;
      if (k > 0) times.push(ms); // la primera calienta
      if (status === 0 || status === 404 || status === 401 || status === 403 || status === 429) break;
      if (paceMs) await new Promise((r) => setTimeout(r, paceMs));
    }
    const p95 = pct(times, 95);
    const verdict: SweepRow['verdict'] = status === 401 || status === 403 ? 'sesion' : status === 404 ? 'no-existe' : status === 0 || status >= 500 ? 'error' : status >= 400 ? 'rechazado' : p95 > cfg.thresholds.p95Ms ? 'lento' : 'ok';
    rows.push({ method: t.method, path: t.path, file: t.file, status, p50Ms: pct(times, 50), p95Ms: p95, maxMs: times.length ? Math.round(Math.max(...times) * 10) / 10 : 0, samples: times.length, verdict, ...(error ? { error } : {}) });
    opts.onProgress?.(i + 1, total);
  }
  const order: Record<SweepRow['verdict'], number> = { error: 0, lento: 1, rechazado: 2, sesion: 3, 'no-existe': 4, ok: 5 };
  rows.sort((a, b) => order[a.verdict] - order[b.verdict] || b.p95Ms - a.p95Ms);
  const tasks: SweepResult['tasks'] = [];
  const where = (r: SweepRow) => `${r.method} ${r.path}${r.file ? ` (${r.file})` : ''}`;
  const slow = rows.filter((r) => r.verdict === 'lento');
  // Una tarea por endpoint lento (los 10 peores): así cada arreglo se aprueba y se mide por separado.
  for (const r of slow.slice(0, 10))
    tasks.push({ id: `lento:${r.method} ${r.path}`, title: `Acelerar ${r.method} ${r.path} (p95 ${r.p95Ms} ms)`, task: `Mejora el tiempo de respuesta de ${where(r)}: p95 ${r.p95Ms} ms en la revisión de rendimiento (máximo ${cfg.thresholds.p95Ms} ms). Busca consultas N+1, índices que falten (con migración), columnas que no se usan, paginación y lo que pueda cachearse. No cambies la respuesta. [rendimiento:endpoint:${r.method} ${r.path}]` });
  const errs = rows.filter((r) => r.verdict === 'error' && r.status >= 500);
  if (errs.length) tasks.push({ id: 'error-5xx', title: `Corregir ${errs.length} endpoint(s) que responden 5xx`, task: `Estos endpoints responden error ${[...new Set(errs.map((e) => e.status))].join('/')} con una petición normal: ${errs.map(where).join('; ')}. Encuentra la causa (revisa excepciones no controladas y datos nulos), corrígela y agrega una prueba por endpoint.` });
  const result: SweepResult = { at: new Date().toISOString(), url: cfg.target.url, auth: Object.keys(headers).some((h) => /authorization|cookie|api-key/i.test(h)), total: endpoints.length, rows, skipped, tasks, paceMs, params: { found, missing } };
  mkdirSync(join(root, BENCH_DIR), { recursive: true });
  writeFileSync(join(root, SWEEP_FILE), JSON.stringify(result, null, 2));
  new AuditLog(auditFile(root)).append('benchmark.sweep', 'benchmark', { measured: rows.length, skipped: skipped.length, slow: slow.length });
  return result;
}
