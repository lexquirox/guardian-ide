import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { Violation } from './types.js';

/**
 * Imports rotos entre archivos: si una propuesta quita (o borra) algo que OTRO archivo del
 * proyecto importa, el proyecto deja de compilar aunque cada archivo por sí solo esté bien.
 * Ejemplo real: app.module.ts deja de exportar ObserveInstrument y main.ts lo sigue importando.
 * Guardian lo detecta antes de aprobar y pide a la IA corregir también a quien lo importa.
 */

interface Change {
  file: string;
  action?: string;
  content?: string;
}

const CODE = /\.(m|c)?tsx?$/;
const SKIP = new Set(['node_modules', 'dist', 'build', '.git', '.guardian', '.angular', 'coverage', 'out', '.next', 'android', 'ios', 'release']);
const MAX_FILES = 4000;

/** Nombres que exporta un archivo TS (sin resolver `export *`). */
export function exportedNames(src: string): { names: Set<string>; star: boolean } {
  const names = new Set<string>();
  const text = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const m of text.matchAll(/\bexport\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:const|let|var|function\*?|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]!);
  for (const m of text.matchAll(/\bexport\s+(?:type\s+)?\{([^}]*)\}(?!\s*from)/g)) {
    for (const part of m[1]!.split(',')) {
      const n = part.trim().split(/\s+as\s+/).pop()?.replace(/^type\s+/, '').trim();
      if (n) names.add(n);
    }
  }
  for (const m of text.matchAll(/\bexport\s+(?:type\s+)?\{([^}]*)\}\s*from/g)) {
    for (const part of m[1]!.split(',')) {
      const n = part.trim().split(/\s+as\s+/).pop()?.replace(/^type\s+/, '').trim();
      if (n) names.add(n);
    }
  }
  if (/\bexport\s+default\b/.test(text)) names.add('default');
  return { names, star: /\bexport\s+\*\s+from/.test(text) };
}

/** Imports con nombre de un archivo: { from, names }. */
function namedImports(src: string): { spec: string; names: string[] }[] {
  const out: { spec: string; names: string[] }[] = [];
  for (const m of src.matchAll(/\bimport\s+(?:type\s+)?(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const names = m[1]!
      .split(',')
      .map((p) => p.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!.trim())
      .filter(Boolean);
    out.push({ spec: m[2]!, names });
  }
  return out;
}

/** Ruta real (relativa al proyecto) a la que apunta un import relativo. */
function resolveSpec(root: string, fromFile: string, spec: string, exists: (rel: string) => boolean): string | undefined {
  const base = join(dirname(fromFile), spec).split(sep).join('/');
  const noJs = base.replace(/\.(m|c)?js$/, '');
  const candidates = [base, `${noJs}.ts`, `${noJs}.tsx`, `${noJs}.mts`, `${noJs}.cts`, `${noJs}/index.ts`, `${noJs}/index.tsx`];
  return candidates.find((c) => CODE.test(c) && exists(c));
}

function walk(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string) => {
    if (out.length >= MAX_FILES) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP.has(e)) continue;
      const abs = join(dir, e);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) visit(abs);
      else if (CODE.test(e) && !e.endsWith('.d.ts')) out.push(relative(root, abs).split(sep).join('/'));
      if (out.length >= MAX_FILES) return;
    }
  };
  visit(root);
  return out;
}

export function checkBrokenImports(root: string, changes: Change[]): Violation[] {
  const base = resolve(root);
  const norm = (f: string) => f.replace(/\\/g, '/').replace(/^\.\//, '');
  const changed = new Map(changes.map((c) => [norm(c.file), c]));
  const disk = (rel: string): string | undefined => {
    try {
      return readFileSync(join(base, rel), 'utf8');
    } catch {
      return undefined;
    }
  };
  const after = (rel: string): string | undefined => {
    const c = changed.get(rel);
    if (c) return c.action === 'delete' ? undefined : (c.content ?? '');
    return disk(rel);
  };

  // Qué deja de exportar cada archivo cambiado.
  const removed = new Map<string, Set<string>>();
  for (const [rel, c] of changed) {
    if (!CODE.test(rel)) continue;
    const before = disk(rel);
    if (before === undefined) continue; // archivo nuevo: no rompe a nadie
    const prev = exportedNames(before);
    const next = c.action === 'delete' ? { names: new Set<string>(), star: false } : exportedNames(c.content ?? '');
    if (next.star) continue; // re-exporta otro módulo: no se puede saber sin resolverlo
    const gone = new Set([...prev.names].filter((n) => !next.names.has(n)));
    if (gone.size || c.action === 'delete') removed.set(rel, gone);
  }
  if (!removed.size) return [];

  const exists = (rel: string) => (changed.has(rel) ? changed.get(rel)!.action !== 'delete' : existsSync(join(base, rel)));
  const files = new Set([...walk(base), ...[...changed.keys()].filter((f) => CODE.test(f))]);
  const violations: Violation[] = [];
  for (const importer of files) {
    if (removed.has(importer) && changed.get(importer)?.action === 'delete') continue;
    const src = after(importer);
    if (!src) continue;
    for (const imp of namedImports(src)) {
      const raw = join(dirname(importer), imp.spec).split(sep).join('/').replace(/\.(m|c)?js$/, '');
      const target = [...removed.keys()].find((r) => r.replace(/\.(m|c)?tsx?$/, '') === raw || r.replace(/\/index\.(m|c)?tsx?$/, '') === raw);
      if (!target) continue;
      const deleted = changed.get(target)?.action === 'delete';
      if (deleted && !resolveSpec(base, importer, imp.spec, exists)) {
        violations.push({ code: 'import-roto', file: importer, message: `${importer} importa ${imp.spec}, que esta propuesta borra. Actualiza ese import (o no borres el archivo).` });
        continue;
      }
      const missing = imp.names.filter((n) => removed.get(target)!.has(n));
      if (missing.length) {
        violations.push({
          code: 'import-roto',
          file: importer,
          message: `${importer} importa ${missing.join(', ')} de ${target}, pero la propuesta deja de exportarlo. Corrige también ${importer} en esta misma propuesta (o conserva el export).`,
        });
      }
    }
  }
  return violations;
}

// ── Imports a archivos que no existen y extensiones obligatorias ─────────────

/** Imports relativos (con o sin nombre, `export … from` y `import()` dinámicos). */
function relativeSpecs(src: string): { spec: string; index: number }[] {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length)).replace(/(^|[^:'"`])\/\/.*$/gm, (m, p: string) => p + ' '.repeat(m.length - p.length));
  const out: { spec: string; index: number }[] = [];
  for (const m of text.matchAll(/\b(?:import|export)\s+(?:type\s+)?(?:[\w$*{}\s,]+?\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/g)) out.push({ spec: m[1]!, index: m.index ?? 0 });
  for (const m of text.matchAll(/\bimport\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) out.push({ spec: m[1]!, index: m.index ?? 0 });
  return out;
}

/** tsconfig más cercano al archivo (con `extends` relativo resuelto) → module/moduleResolution. */
function resolutionOf(root: string, file: string, cache: Map<string, string | undefined>): string | undefined {
  let dir = dirname(join(root, file));
  const top = resolve(root);
  while (dir.startsWith(top)) {
    if (cache.has(dir)) return cache.get(dir);
    for (const name of ['tsconfig.app.json', 'tsconfig.build.json', 'tsconfig.json']) {
      const f = join(dir, name);
      if (existsSync(f)) {
        const r = readResolution(f, 0);
        cache.set(dir, r);
        return r;
      }
    }
    if (dir === top) break;
    dir = dirname(dir);
  }
  return undefined;
}

function readResolution(file: string, depth: number): string | undefined {
  try {
    const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"])\/\/.*$/gm, '$1');
    const mr = /"moduleResolution"\s*:\s*"([^"]+)"/i.exec(text)?.[1] ?? /"module"\s*:\s*"(node16|nodenext)"/i.exec(text)?.[1];
    if (mr) return mr.toLowerCase();
    const ext = /"extends"\s*:\s*"(\.{1,2}\/[^"]+)"/.exec(text)?.[1];
    if (ext && depth < 5) return readResolution(resolve(dirname(file), ext.endsWith('.json') ? ext : `${ext}.json`), depth + 1);
  } catch {
    /* sin tsconfig legible */
  }
  return undefined;
}

/**
 * Antes de aprobar: cada import relativo de los archivos nuevos o cambiados debe apuntar a algo
 * que exista (en disco o en la misma propuesta), y con `moduleResolution: node16/nodenext`
 * debe llevar extensión (.js). Así no entra código que ni siquiera compila.
 */
export function checkImportTargets(root: string, changes: Change[]): Violation[] {
  const base = resolve(root);
  const norm = (f: string) => f.replace(/\\/g, '/').replace(/^\.\//, '');
  const changed = new Map(changes.map((c) => [norm(c.file), c]));
  const exists = (rel: string) => (changed.has(rel) ? changed.get(rel)!.action !== 'delete' : existsSync(join(base, rel)));
  const cache = new Map<string, string | undefined>();
  const v: Violation[] = [];
  for (const [file, c] of changed) {
    if (c.action === 'delete' || !/\.(m|c)?tsx?$/.test(file) || file.endsWith('.d.ts') || c.content === undefined) continue;
    const res = resolutionOf(base, file, cache);
    const strict = res === 'node16' || res === 'nodenext';
    const missing: string[] = [];
    const noExt: { spec: string; fix: string }[] = [];
    for (const { spec } of relativeSpecs(c.content)) {
      if (/\.(json|css|scss|html|svg|png|webp)$/.test(spec)) continue;
      const target = resolveSpec(base, file, spec, exists);
      if (!target) missing.push(spec);
      else if (strict && !/\.(m|c)?js$/.test(spec)) noExt.push({ spec, fix: /\/index\.(m|c)?tsx?$/.test(target) && !/\/index$/.test(spec) ? `${spec}/index.js` : `${spec}.js` });
    }
    if (missing.length) {
      v.push({
        code: 'import-inexistente',
        file,
        message: `${file} importa ${[...new Set(missing)].slice(0, 5).join(', ')}, que no existe${missing.length > 1 ? 'n' : ''} ni en el proyecto ni en la propuesta. Crea ese archivo en esta misma propuesta o corrige la ruta.`,
      });
    }
    if (noExt.length) {
      v.push({
        code: 'import-sin-extension',
        file,
        message: `${file}: con moduleResolution «${res}» los imports relativos llevan extensión: ${noExt.slice(0, 4).map((x) => `'${x.spec}' → '${x.fix}'`).join(', ')}${noExt.length > 4 ? ` (y ${noExt.length - 4} más)` : ''}.`,
      });
    }
  }
  return v;
}
