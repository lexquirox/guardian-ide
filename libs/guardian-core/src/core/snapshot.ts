import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { isCodeFile } from './controls.js';
import { DEFAULT_ENDPOINT_TESTING, isTestFile, projectEndpointCoverage } from './endpoints.js';
import { detectStack } from './init.js';
import { matchesAny, normalizePath } from './paths.js';
import { listPending } from './pipeline.js';
import { memoByStamp, sourceStamp } from './tree-cache.js';
import type { GuardianProject } from './types.js';

/**
 * Radiografía del proyecto abierto, calculada por Guardian (no por la IA):
 * stack, paquetes y scripts, estructura, endpoints con su cobertura de pruebas,
 * archivos de prueba, último diagnóstico y propuestas pendientes.
 * El chat la recibe siempre, para responder con datos reales del proyecto.
 */
export interface ProjectSnapshot {
  name: string;
  stack: string[];
  packages: { dir: string; name?: string; scripts: string[]; deps: string[] }[];
  folders: { folder: string; files: number }[];
  endpoints: { method: string; path: string; file: string; line: number; protected: boolean; tested: boolean; authTested: boolean }[];
  tests: string[];
  codeFiles: number;
  lastAssessment?: { score: number; findings: number; createdAt: string };
  pending: string[];
}

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.angular', '.next', '.nuxt', '.guardian', 'vendor', 'android', 'ios', 'release', 'tmp', '.cache']);

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export function projectSnapshot(project: GuardianProject, maxFiles = 4000): ProjectSnapshot {
  // La parte pesada (leer el código y cruzar endpoints con pruebas) solo se repite si el código cambió.
  const key = `${sourceStamp(project.root)}|${maxFiles}|${JSON.stringify(project.policy.forbiddenPaths)}|${JSON.stringify(project.policy.endpointTesting ?? null)}`;
  const base = memoByStamp(`snapshot:${project.root}`, key, () => scanSnapshot(project, maxFiles));
  return { ...base, ...snapshotGuardianState(project.root) };
}

function snapshotGuardianState(root: string): Pick<ProjectSnapshot, 'lastAssessment' | 'pending'> {
  let lastAssessment: ProjectSnapshot['lastAssessment'];
  const reports = join(root, '.guardian', 'reports');
  if (existsSync(reports)) {
    const last = readdirSync(reports).filter((f) => f.startsWith('adecuacion-')).sort().at(-1);
    const r = last ? readJson(join(reports, last)) : undefined;
    if (r) lastAssessment = { score: Number(r['score']), findings: Number(r['findings']), createdAt: String(r['createdAt']) };
  }
  return { lastAssessment, pending: pendingTitles(root) };
}

function scanSnapshot(project: GuardianProject, maxFiles: number): ProjectSnapshot {
  const root = project.root;
  const files: string[] = [];
  const packages: ProjectSnapshot['packages'] = [];
  const walk = (dir: string, depth: number): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (files.length >= maxFiles) return;
      if (SKIP.has(n) || (n.startsWith('.') && n !== '.github')) continue;
      const full = join(dir, n);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const rel = normalizePath(relative(root, full));
      if (st.isDirectory()) walk(full, depth + 1);
      else if (n === 'package.json' && depth <= 2) {
        const pkg = readJson(full);
        if (pkg) {
          packages.push({
            dir: normalizePath(relative(root, dir)) || '.',
            name: typeof pkg['name'] === 'string' ? pkg['name'] : undefined,
            scripts: Object.keys((pkg['scripts'] as Record<string, string>) ?? {}).slice(0, 20),
            deps: Object.keys({ ...((pkg['dependencies'] as object) ?? {}) }).slice(0, 40),
          });
        }
      } else if (st.isFile() && isCodeFile(n) && st.size < 300_000 && !matchesAny(rel, project.policy.forbiddenPaths)) {
        files.push(rel);
      }
    }
  };
  walk(root, 0);

  const policy = project.policy.endpointTesting ?? DEFAULT_ENDPOINT_TESTING;
  const sources = files
    .filter((f) => /\.[cm]?[jt]sx?$/.test(f))
    .map((f) => {
      try {
        return { file: f, content: readFileSync(join(root, f), 'utf8') };
      } catch {
        return { file: f, content: '' };
      }
    })
    .filter((s) => isTestFile(s.file, policy) || /@Controller|\.(get|post|put|patch|delete|route)\s*\(/.test(s.content));
  const cov = projectEndpointCoverage(sources, policy);

  const folders = new Map<string, number>();
  for (const f of files) {
    const parts = f.split('/');
    const folder = parts.length > 2 ? parts.slice(0, 2).join('/') : parts.length === 2 ? parts[0]! : '.';
    folders.set(folder, (folders.get(folder) ?? 0) + 1);
  }

  return {
    name: basename(root),
    stack: detectStack(root),
    packages,
    folders: [...folders.entries()].map(([folder, n]) => ({ folder, files: n })).sort((a, b) => b.files - a.files).slice(0, 25),
    endpoints: cov.map((c) => ({ method: c.endpoint.method, path: c.endpoint.path, file: c.endpoint.file, line: c.endpoint.line, protected: c.endpoint.protected, tested: c.tested, authTested: c.authTested })),
    tests: files.filter((f) => isTestFile(f, policy)),
    codeFiles: files.length,
    pending: [],
  };
}

function pendingTitles(root: string): string[] {
  return listPending(root).map((p) => String(p.proposal.plan).slice(0, 120));
}

/** Bloque de texto para la IA (acotado para no llenar el contexto). */
export function snapshotBlock(s: ProjectSnapshot, maxEndpoints = 200): string {
  const untested = s.endpoints.filter((e) => !e.tested).length;
  const noAuth = s.endpoints.filter((e) => e.tested && e.protected && !e.authTested).length;
  const lines = [
    `Proyecto: ${s.name} · ${s.codeFiles} archivos de código · stack: ${s.stack.join(', ') || 'no detectado'}`,
    ...s.packages.map((p) => `Paquete ${p.dir}${p.name ? ` (${p.name})` : ''} · scripts: ${p.scripts.join(', ') || '—'} · dependencias: ${p.deps.join(', ') || '—'}`),
    `Estructura (carpeta: archivos): ${s.folders.map((f) => `${f.folder}: ${f.files}`).join(' · ')}`,
    '',
    `Endpoints detectados por Guardian: ${s.endpoints.length} · sin prueba: ${untested} · protegidos sin prueba 401/403: ${noAuth}`,
    'MÉTODO RUTA | archivo:línea | protegido | prueba que lo llama | 401/403',
    ...s.endpoints.slice(0, maxEndpoints).map((e) => `${e.method} ${e.path} | ${e.file}:${e.line} | ${e.protected ? 'sí' : 'no'} | ${e.tested ? 'sí' : 'NO'} | ${e.protected ? (e.authTested ? 'sí' : 'NO') : '—'}`),
    ...(s.endpoints.length > maxEndpoints ? [`… y ${s.endpoints.length - maxEndpoints} endpoints más`] : []),
    '',
    `Archivos de prueba (${s.tests.length}): ${s.tests.slice(0, 60).join(', ') || 'ninguno'}${s.tests.length > 60 ? ' …' : ''}`,
    s.lastAssessment ? `Último diagnóstico de adecuación: ${s.lastAssessment.score}/100, ${s.lastAssessment.findings} hallazgo(s) (${s.lastAssessment.createdAt.slice(0, 10)})` : 'Sin diagnóstico de adecuación todavía.',
    `Propuestas pendientes (${s.pending.length}): ${s.pending.slice(0, 10).join(' | ') || 'ninguna'}`,
  ];
  return lines.join('\n');
}

export function snapshotHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}
