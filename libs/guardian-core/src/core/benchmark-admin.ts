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
