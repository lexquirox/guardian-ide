import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { ArchitecturePart } from './architecture.js';
import { readArchitecture } from './architecture.js';

/**
 * Verificación REAL del código: Guardian compila (sin generar archivos) cada parte del proyecto
 * con el compilador del propio proyecto:
 *   - Angular:  ngc -p tsconfig.app.json --noEmit  (TypeScript + plantillas con strictTemplates)
 *   - NestJS / librerías:  tsc -p tsconfig.build.json --noEmit
 * Sin esto, el avance se medía buscando texto en los archivos y contaba código que no compila.
 *
 * Se usan solo binarios locales de node_modules (nunca npx ni descargas) y sin shell.
 */

export interface CompileDiagnostic {
  file: string;
  line: number;
  col: number;
  code: string;
  message: string;
}

export interface PartCompileResult {
  part: string;
  path: string;
  kind: string;
  /** ok: 0 errores · error: no compila · skipped: no se pudo verificar (falta tsconfig o dependencias). */
  status: 'ok' | 'error' | 'skipped';
  errors: CompileDiagnostic[];
  /** Total real (la lista se recorta). */
  errorCount: number;
  reason?: string;
  tool?: string;
  ms: number;
  fingerprint: string;
}

export interface CompileReport {
  at: string;
  parts: PartCompileResult[];
}

const MAX_KEEP = 200;
const TIMEOUT_MS = 180_000;
const CODE_FILE = /\.(m|c)?tsx?$|\.html$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.angular', 'coverage', '.git', 'android', 'ios', 'release', 'out']);

export function compileReportFile(root: string): string {
  return join(root, '.guardian', 'reports', 'compilacion.json');
}

function cacheDir(root: string): string {
  return join(root, '.guardian', 'cache');
}

export function readCompileReport(root: string): CompileReport | undefined {
  try {
    return JSON.parse(readFileSync(compileReportFile(root), 'utf8')) as CompileReport;
  } catch {
    return undefined;
  }
}

function saveCompileReport(root: string, parts: PartCompileResult[]): CompileReport {
  const prev = readCompileReport(root);
  const merged = new Map((prev?.parts ?? []).map((p) => [p.path, p]));
  for (const p of parts) merged.set(p.path, p);
  const cfg = readArchitecture(root);
  const known = new Set((cfg?.parts ?? []).map((p) => p.path));
  const report: CompileReport = { at: new Date().toISOString(), parts: [...merged.values()].filter((p) => !known.size || known.has(p.path)) };
  mkdirSync(dirname(compileReportFile(root)), { recursive: true });
  writeFileSync(compileReportFile(root), JSON.stringify(report, null, 2));
  return report;
}

/** Huella de los archivos de código de una parte (rutas, tamaños y fechas): cambia si cambia el código. */
export function partFingerprint(root: string, partPath: string): string {
  const h = createHash('sha256');
  const base = join(root, partPath);
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 12 || files.length > 6000) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const n of names) {
      if (SKIP_DIRS.has(n) || n.startsWith('.')) continue;
      const full = join(dir, n);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full, depth + 1);
      else if (CODE_FILE.test(n) || /^tsconfig.*\.json$|^package\.json$/.test(n)) files.push(`${relative(base, full)}:${st.size}:${Math.trunc(st.mtimeMs)}`);
    }
  };
  walk(base, 0);
  h.update(files.join('\n'));
  return h.digest('hex').slice(0, 16);
}

/** Las partes que se compilan: webs Angular, APIs NestJS y librerías TypeScript. */
export function compilableParts(root: string): ArchitecturePart[] {
  const cfg = readArchitecture(root);
  const seen = new Set<string>();
  return (cfg?.parts ?? []).filter((p) => (p.kind === 'angular' || p.kind === 'nestjs' || p.kind === 'contracts') && !seen.has(p.path) && !!seen.add(p.path));
}

/** Busca un archivo de node_modules subiendo desde la parte hasta la raíz del proyecto. */
function findModuleFile(root: string, from: string, rel: string): string | undefined {
  let dir = resolve(from);
  const top = resolve(root);
  for (;;) {
    const f = join(dir, 'node_modules', rel);
    if (existsSync(f)) return f;
    if (dir === top || dirname(dir) === dir) return undefined;
    dir = dirname(dir);
  }
}

interface Plan {
  tool: string;
  args: string[];
  cwd: string;
}

function planFor(root: string, part: ArchitecturePart): Plan | { skip: string } {
  const dir = join(root, part.path);
  if (!existsSync(dir)) return { skip: `No existe la carpeta ${part.path}.` };
  const tsconfig = part.kind === 'angular' ? ['tsconfig.app.json', 'tsconfig.json'] : ['tsconfig.build.json', 'tsconfig.lib.json', 'tsconfig.json'];
  const cfgFile = tsconfig.find((f) => existsSync(join(dir, f)));
  if (!cfgFile) return { skip: `${part.path} no tiene tsconfig.` };
  if (part.kind === 'angular') {
    const ngc = findModuleFile(root, dir, '@angular/compiler-cli/bundles/src/bin/ngc.js');
    if (!ngc) return { skip: 'Faltan las dependencias de Angular (ejecuta npm install).' };
    return { tool: 'ngc', args: [ngc, '-p', cfgFile, '--noEmit'], cwd: dir };
  }
  const tsc = findModuleFile(root, dir, 'typescript/bin/tsc');
  if (!tsc) return { skip: 'Falta TypeScript en node_modules (ejecuta npm install).' };
  const info = join(cacheDir(root), `${part.path.replace(/[\\/]/g, '_')}.tsbuildinfo`);
  return { tool: 'tsc', args: [tsc, '--noEmit', '-p', cfgFile, '--pretty', 'false', '--incremental', '--tsBuildInfoFile', info], cwd: dir };
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

/** Errores de tsc/ngc en ambos formatos: `f(l,c): error TS…: m` y `f:l:c - error TS…: m`. */
export function parseDiagnostics(output: string, partPath: string): CompileDiagnostic[] {
  const out: CompileDiagnostic[] = [];
  const lines = output.replace(ANSI, '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const m = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+|NG\d+):\s*(.*)$/.exec(l) ?? /^(.+?):(\d+):(\d+)\s+-\s+error\s+(TS\d+|NG\d+):\s*(.*)$/.exec(l);
    if (m) {
      let message = m[5]!;
      // Continuación (líneas indentadas que siguen al error en formato compacto).
      while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]!) && !/^\s*\d+\s/.test(lines[i + 1]!) && out.length < MAX_KEEP) {
        if (message.length < 400) message += ` ${lines[i + 1]!.trim()}`;
        i++;
      }
      const file = m[1]!.trim().replace(/\\/g, '/').replace(/^\.\//, '');
      out.push({ file: file.startsWith('/') ? file : `${partPath}/${file}`.replace(/\/\.\//g, '/'), line: Number(m[2]), col: Number(m[3]), code: m[4]!, message: message.slice(0, 500) });
      continue;
    }
    const g = /^\s*error\s+(TS\d+|NG\d+):\s*(.*)$/.exec(l);
    if (g) out.push({ file: partPath, line: 0, col: 0, code: g[1]!, message: g[2]!.slice(0, 500) });
  }
  return out;
}

function finish(root: string, part: ArchitecturePart, plan: Plan, code: number | null, output: string, ms: number, fp: string, timedOut: boolean): PartCompileResult {
  const errors = parseDiagnostics(output, part.path).map((e) => ({ ...e, file: normalizeAbs(root, e.file) }));
  const base = { part: part.name, path: part.path, kind: part.kind, tool: plan.tool, ms, fingerprint: fp };
  if (timedOut) return { ...base, status: 'skipped', errors: [], errorCount: 0, reason: 'La compilación tardó demasiado (más de 3 minutos).' };
  if (code === 0 && !errors.length) return { ...base, status: 'ok', errors: [], errorCount: 0 };
  if (!errors.length) return { ...base, status: 'error', errors: [{ file: part.path, line: 0, col: 0, code: 'COMPILE', message: output.replace(ANSI, '').trim().split('\n').slice(-6).join(' ').slice(0, 500) || `El compilador terminó con código ${code}.` }], errorCount: 1 };
  return { ...base, status: 'error', errors: errors.slice(0, MAX_KEEP), errorCount: errors.length };
}

function normalizeAbs(root: string, file: string): string {
  if (!file.startsWith('/') && !/^[A-Za-z]:/.test(file)) return file;
  const rel = relative(resolve(root), file);
  return rel.startsWith('..') ? file : rel.split(sep).join('/');
}

/** Electron también ejecuta scripts de Node con ELECTRON_RUN_AS_NODE. */
const nodeEnv = () => ({ ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '', FORCE_COLOR: '0', NG_CLI_ANALYTICS: 'false' });

/** Compila (sin emitir) las partes indicadas, de forma síncrona (para el control al aplicar). */
export function typecheckPartsSync(root: string, parts: ArchitecturePart[]): PartCompileResult[] {
  mkdirSync(cacheDir(root), { recursive: true });
  return parts.map((part) => {
    const fp = partFingerprint(root, part.path);
    const plan = planFor(root, part);
    if ('skip' in plan) return { part: part.name, path: part.path, kind: part.kind, status: 'skipped', errors: [], errorCount: 0, reason: plan.skip, ms: 0, fingerprint: fp };
    const t0 = Date.now();
    const r = spawnSync(process.execPath, plan.args, { cwd: plan.cwd, env: nodeEnv(), encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
    return finish(root, part, plan, r.status, `${r.stdout ?? ''}\n${r.stderr ?? ''}`, Date.now() - t0, fp, !!r.error && /ETIMEDOUT/.test(String(r.error)));
  });
}

/** Igual, pero sin bloquear (para la verificación de fondo y «Verificar ahora»). */
export async function typecheckParts(root: string, parts: ArchitecturePart[]): Promise<PartCompileResult[]> {
  mkdirSync(cacheDir(root), { recursive: true });
  const out: PartCompileResult[] = [];
  for (const part of parts) {
    const fp = partFingerprint(root, part.path);
    const plan = planFor(root, part);
    if ('skip' in plan) {
      out.push({ part: part.name, path: part.path, kind: part.kind, status: 'skipped', errors: [], errorCount: 0, reason: plan.skip, ms: 0, fingerprint: fp });
      continue;
    }
    const t0 = Date.now();
    const res = await new Promise<{ code: number | null; output: string; timedOut: boolean }>((done) => {
      const child = spawn(process.execPath, plan.args, { cwd: plan.cwd, env: nodeEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, TIMEOUT_MS);
      child.stdout.on('data', (d: Buffer) => (output.length < 8_000_000 ? (output += d.toString()) : undefined));
      child.stderr.on('data', (d: Buffer) => (output.length < 8_000_000 ? (output += d.toString()) : undefined));
      child.on('error', (e) => {
        clearTimeout(timer);
        done({ code: 1, output: `No se pudo ejecutar el compilador: ${e.message}`, timedOut: false });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        done({ code, output, timedOut });
      });
    });
    out.push(finish(root, part, plan, res.code, res.output, Date.now() - t0, fp, res.timedOut));
  }
  return out;
}

const verifying = new Map<string, Promise<CompileReport>>();

/** Verifica todo el proyecto y guarda el informe. Una sola verificación a la vez por proyecto. */
export function verifyProject(root: string, opts: { onlyStale?: boolean } = {}): Promise<CompileReport> {
  const running = verifying.get(root);
  if (running) return running;
  const p = (async () => {
    const prev = readCompileReport(root);
    const parts = compilableParts(root).filter((part) => {
      if (!opts.onlyStale) return true;
      const old = prev?.parts.find((x) => x.path === part.path);
      return !old || old.fingerprint !== partFingerprint(root, part.path);
    });
    if (!parts.length && prev) return prev;
    return saveCompileReport(root, await typecheckParts(root, parts));
  })().finally(() => verifying.delete(root));
  verifying.set(root, p);
  return p;
}

export function isVerifying(root: string): boolean {
  return verifying.has(root);
}

/** Estado de compilación de cada parte según el último informe (y si quedó viejo). */
export function compileStatus(root: string): { path: string; name: string; kind: string; status: 'ok' | 'error' | 'skipped' | 'sin-verificar'; stale: boolean; result?: PartCompileResult }[] {
  const rep = readCompileReport(root);
  return compilableParts(root).map((p) => {
    const r = rep?.parts.find((x) => x.path === p.path);
    if (!r) return { path: p.path, name: p.name, kind: p.kind, status: 'sin-verificar', stale: true };
    return { path: p.path, name: p.name, kind: p.kind, status: r.status, stale: r.fingerprint !== partFingerprint(root, p.path), result: r };
  });
}

/** Guarda resultados parciales (p. ej. los del control al aplicar). */
export function recordCompileResults(root: string, results: PartCompileResult[]): void {
  if (results.length) saveCompileReport(root, results);
}

/** Clave estable de un error (sin línea/columna: los números se mueven al editar). */
export function diagnosticKey(d: CompileDiagnostic): string {
  return `${d.file}|${d.code}|${d.message.replace(/\d+/g, '#')}`;
}

/** Texto para la IA: errores agrupados por archivo, con pistas para los más comunes. */
export function compileErrorsTask(results: PartCompileResult[], limit = 60): string {
  const failing = results.filter((r) => r.status === 'error');
  if (!failing.length) return '';
  const lines: string[] = [];
  let n = 0;
  for (const r of failing) {
    lines.push(`## ${r.path} (${r.tool ?? 'tsc'}): ${r.errorCount} error(es)`);
    const byFile = new Map<string, CompileDiagnostic[]>();
    for (const e of r.errors) byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);
    for (const [file, errs] of byFile) {
      if (n >= limit) break;
      lines.push(`- \`${file}\``);
      for (const e of errs) {
        if (n++ >= limit) break;
        lines.push(`  - L${e.line}: ${e.code} ${e.message}`);
      }
    }
  }
  const all = failing.flatMap((r) => r.errors);
  const hints: string[] = [];
  if (all.some((e) => e.code === 'TS2835' || (e.code === 'TS2307' && /\.\//.test(e.message)))) hints.push('Con `moduleResolution: nodenext` los imports relativos llevan extensión `.js` (`./auth.service.js`). Si el import apunta a un archivo que no existe, créalo o corrige la ruta.');
  if (all.some((e) => e.code === 'TS2305' || e.code === 'TS2724')) hints.push('Un import pide algo que el paquete o archivo no exporta: usa lo que exporta la versión instalada (revisa node_modules) o define el tipo localmente.');
  if (all.some((e) => /jest/i.test(e.message))) hints.push('Las pruebas usan Vitest: `vi` en lugar de `jest`.');
  return [
    lines.join('\n'),
    failing.reduce((s, r) => s + r.errorCount, 0) > n ? `\n(Se muestran ${n}; corrige estos y Guardian volverá a compilar.)` : '',
    hints.length ? `\nPistas:\n${hints.map((h) => `- ${h}`).join('\n')}` : '',
  ].join('\n');
}

/** Para la IA: el estado REAL de compilación y la regla de Guardian. */
export function compilePromptBlock(root: string): string {
  const st = compileStatus(root).filter((c) => c.result);
  if (!st.length) return '';
  const bad = st.filter((c) => c.status === 'error');
  const lines = [
    '## Compilación (verificada por Guardian con el compilador del proyecto)',
    ...st.map((c) => `- ${c.path}: ${c.status === 'ok' ? 'compila' : c.status === 'error' ? `${c.result!.errorCount} error(es)` : 'sin verificar'}`),
    'Regla: al aplicar, Guardian compila las partes que tocas; si tu cambio agrega errores, se deshace. Revisa cada import (que exista, y con extensión .js si el proyecto usa nodenext), cada símbolo importado y los tipos.',
  ];
  if (bad.length) lines.push('Errores actuales (corrígelos si tu cambio toca esos archivos):', compileErrorsTask(bad.map((c) => c.result!), 25));
  return lines.join('\n');
}
