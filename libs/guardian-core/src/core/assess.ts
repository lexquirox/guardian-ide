import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import { isCodeFile, isThirdPartyFile } from './controls.js';
import { DEFAULT_ENDPOINT_TESTING, projectEndpointCoverage } from './endpoints.js';
import { scanFile } from './file-scan.js';
import { INTEGRITY_BLOCKING, projectIntegrity, type IntegrityFinding } from './impact.js';
import { normalizePath } from './paths.js';
import { rulesForPaths } from './rules.js';
import type { GuardianProject, Violation } from './types.js';
import { readVersions } from './versions.js';

/**
 * Diagnóstico de adecuación: pasa TODO el código existente por las mismas
 * verificaciones que usa Guardian con la IA (secretos, controles de seguridad,
 * patrones bloqueados y diseño) y propone tareas de mejora. No modifica nada.
 */

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.angular', '.next', '.nuxt', '.guardian', 'vendor', 'android', 'ios', 'release', 'tmp', '.cache']);
const STYLE_FILE = /\.(s?css|sass|less)$/i;
const MAX_FILE_BYTES = 300_000;

export interface AssessmentGroup {
  code: string;
  label: string;
  count: number;
  files: string[];
  /** Encargo listo para la pantalla Nueva tarea. */
  task: string;
}

export interface Assessment {
  createdAt: string;
  guardianVersion?: string;
  filesScanned: number;
  filesWithIssues: number;
  findings: number;
  /** 0–100: proporción de archivos limpios, penalizando hallazgos graves. */
  score: number;
  groups: AssessmentGroup[];
  topFiles: { file: string; count: number }[];
  /** Archivos de código que ninguna regla de negocio cubre (agrupados por carpeta). */
  uncoveredFolders: { folder: string; files: number }[];
  /** Endpoints detectados y cuáles no tienen prueba que los llame. */
  endpoints: {
    total: number;
    tested: number;
    untested: { endpoint: string; file: string; line: number; protected: boolean }[];
    missingAuthTests: { endpoint: string; file: string; line: number }[];
  };
  /** Cómo está conectado el app: lo que impide arrancarlo o usarlo aunque cada archivo pase las reglas. */
  integrity: {
    /** Apps cliente encontradas que llaman a esta API (carpetas relativas). */
    clients: string[];
    findings: IntegrityFinding[];
    /** Hay hallazgos que impiden arrancar o usar el app: la puntuación queda limitada. */
    blocking: number;
  };
  truncated: boolean;
  reportPath: string;
}

function walk(dir: string, root: string, out: string[], max: number): boolean {
  for (const name of readdirSync(dir)) {
    if (out.length >= max) return true;
    if (SKIP_DIRS.has(name) || (name.startsWith('.') && name !== '.github')) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (walk(full, root, out, max)) return true;
    } else if ((isCodeFile(name) || STYLE_FILE.test(name)) && st.size <= MAX_FILE_BYTES) {
      out.push(normalizePath(relative(root, full)));
    }
  }
  return false;
}

function groupKey(v: Violation): string {
  if (v.code.startsWith('control:') || v.code.startsWith('patron-bloqueado:')) return v.code;
  if (v.code.startsWith('design:')) return v.code;
  return v.code;
}

function labelFor(code: string, project: GuardianProject): string {
  if (code.startsWith('control:')) {
    const id = code.slice('control:'.length);
    return project.policy.securityControls.find((c) => c.id === id)?.title ?? id;
  }
  if (code.startsWith('patron-bloqueado:')) return `Patrón inseguro: ${code.slice('patron-bloqueado:'.length)}`;
  const map: Record<string, string> = {
    'secreto-detectado': 'Secretos en el código',
    'ruta-prohibida': 'Archivos que no deberían existir en el repositorio',
    'design:color': 'Colores fuera de la paleta',
    'design:font-size': 'Tamaños de fuente fuera de los tokens',
    'design:duration': 'Duraciones de animación fuera de los tokens',
    'design:easing': 'Curvas de animación fuera de los tokens',
    'endpoint-sin-prueba': 'Endpoints sin pruebas que los llamen',
    'endpoint-sin-prueba-auth': 'Endpoints protegidos sin prueba 401/403',
    'integridad:ruta-duplicada': 'Rutas definidas en dos controladores (la API no arranca)',
    'integridad:nombre-duplicado': 'Módulos o servicios duplicados',
    'integridad:paquete-no-instalado': 'Código que importa paquetes no instalados u otro framework',
    'integridad:implementacion-vacia': 'Métodos que siempre devuelven vacío',
    'integridad:cors': 'CORS sin cabeceras que el app usa',
    'integridad:llamada-sin-endpoint': 'El app llama a endpoints que la API no tiene',
    'integridad:carpeta-ajena': 'Carpetas de otro proyecto dentro de este',
    'integridad:sin-conectar': 'Código que nadie usa (sin conectar)',
  };
  return map[code] ?? code;
}

function weight(code: string): number {
  if (INTEGRITY_BLOCKING.has(code)) return 8;
  if (code.startsWith('integridad:')) return 4;
  if (code === 'secreto-detectado' || code === 'ruta-prohibida') return 5;
  if (code.startsWith('control:') || code.startsWith('patron-bloqueado:') || code === 'endpoint-sin-prueba') return 3;
  if (code === 'endpoint-sin-prueba-auth') return 2;
  return 1;
}

const SCAN_CACHE = new Map<string, { rules: string; vs: Violation[] }>();

export function assessProject(project: GuardianProject, opts: { maxFiles?: number } = {}): Assessment {
  const files: string[] = [];
  const truncated = walk(project.root, project.root, files, opts.maxFiles ?? 5000);

  const byGroup = new Map<string, { count: number; files: Set<string> }>();
  const byFile = new Map<string, number>();
  let weighted = 0;

  const sources: { file: string; content: string }[] = [];
  const rulesKey = JSON.stringify([project.policy, project.design ?? null]);
  for (const f of files) {
    const full = join(project.root, f);
    const content = readFileSync(full, 'utf8');
    // Librerías de terceros copiadas (jquery.min.js, bootstrap.bundle.min.js…): no son tu código.
    if (isThirdPartyFile(f, content)) continue;
    if (/\.[cm]?[jt]sx?$/.test(f)) sources.push({ file: f, content });
    // Archivos prohibidos (p. ej. .env) se detectan por ruta; el resto por contenido.
    // Un archivo sin cambios (mismo tamaño y fecha) no se vuelve a escanear.
    let key = '';
    try {
      const st = statSync(full);
      key = `${full}\0${st.size}\0${st.mtimeMs}`;
    } catch {
      /* sin fecha: se escanea */
    }
    const hit = key ? SCAN_CACHE.get(key) : undefined;
    const vs = hit && hit.rules === rulesKey ? hit.vs : scanFile(f, content, project.policy, project.design);
    if (key && hit?.vs !== vs) {
      if (SCAN_CACHE.size > 20_000) SCAN_CACHE.clear();
      SCAN_CACHE.set(key, { rules: rulesKey, vs });
    }
    if (!vs.length) continue;
    byFile.set(f, vs.length);
    for (const v of vs) {
      const k = groupKey(v);
      const g = byGroup.get(k) ?? { count: 0, files: new Set<string>() };
      g.count++;
      g.files.add(f);
      byGroup.set(k, g);
      weighted += weight(k);
    }
  }

  // Endpoints sin prueba: mismas reglas que se exigen a la IA.
  const epPolicy = project.policy.endpointTesting ?? DEFAULT_ENDPOINT_TESTING;
  const cov = epPolicy.enabled ? projectEndpointCoverage(sources, epPolicy) : [];
  const untested = cov.filter((c) => !c.tested);
  const missingAuth = cov.filter((c) => c.tested && c.endpoint.protected && epPolicy.requireAuthTests && !c.authTested);
  for (const c of untested) {
    const g = byGroup.get('endpoint-sin-prueba') ?? { count: 0, files: new Set<string>() };
    g.count++;
    g.files.add(c.endpoint.file);
    byGroup.set('endpoint-sin-prueba', g);
    byFile.set(c.endpoint.file, (byFile.get(c.endpoint.file) ?? 0) + 1);
    weighted += 3;
  }
  for (const c of missingAuth) {
    const g = byGroup.get('endpoint-sin-prueba-auth') ?? { count: 0, files: new Set<string>() };
    g.count++;
    g.files.add(c.endpoint.file);
    byGroup.set('endpoint-sin-prueba-auth', g);
    byFile.set(c.endpoint.file, (byFile.get(c.endpoint.file) ?? 0) + 1);
    weighted += 2;
  }
  // Integridad: cómo está conectado el app (cliente ↔ API, rutas, módulos, paquetes, CORS).
  let integrity: Assessment['integrity'] = { clients: [], findings: [], blocking: 0 };
  try {
    const r = projectIntegrity(project.root);
    integrity = { clients: r.clients, findings: r.findings, blocking: r.findings.filter((f) => INTEGRITY_BLOCKING.has(f.code)).length };
    for (const f of r.findings) {
      const g = byGroup.get(f.code) ?? { count: 0, files: new Set<string>() };
      g.count++;
      g.files.add(f.file);
      byGroup.set(f.code, g);
      if (!f.file.startsWith('../')) byFile.set(f.file, (byFile.get(f.file) ?? 0) + 1);
      weighted += weight(f.code);
    }
  } catch {
    /* sin acceso a alguna carpeta: el resto del diagnóstico sigue */
  }
  const epList = (list: typeof cov) => list.map((c) => `- ${c.endpoint.method} ${c.endpoint.path} (${c.endpoint.file}:${c.endpoint.line})`);

  const groups: AssessmentGroup[] = [...byGroup.entries()]
    .map(([code, g]) => {
      const list = [...g.files].sort();
      const label = labelFor(code, project);
      const control = code.startsWith('control:') ? project.policy.securityControls.find((c) => `control:${c.id}` === code) : undefined;
      const task = [
        `# Adecuación: ${label}`,
        '',
        `Guardian encontró ${g.count} caso(s) de "${label}" en ${list.length} archivo(s). Corrígelos sin cambiar el comportamiento del negocio.`,
        '',
        '## Archivos',
        ...list.slice(0, 15).map((x) => `- ${x}`),
        ...(list.length > 15 ? [`- … y ${list.length - 15} más (hazlo por partes)`] : []),
        ...(control ? ['', '## Requisitos del control', ...control.requirements.map((r) => `- ${r}`)] : []),
        ...(code === 'endpoint-sin-prueba'
          ? ['', '## Endpoints sin prueba', ...epList(untested).slice(0, 25), '', 'Cada prueba debe hacer la petición real (supertest/inject) y verificar la respuesta; los protegidos, también el 401/403.']
          : []),
        ...(code.startsWith('integridad:')
          ? [
              '',
              '## Casos',
              ...integrity.findings.filter((f) => f.code === code).slice(0, 25).map((f) => `- ${f.file}${f.line ? `:${f.line}` : ''}: ${f.message}`),
              '',
              'Corrige el original en vez de crear otra versión: si algo está duplicado o es de otro framework, deja uno solo (el que usa el resto del app) y aparta el otro. Antes de cambiar, revisa quién lo usa (Archivos → Analizar con Guardian).',
            ]
          : []),
        ...(code === 'endpoint-sin-prueba-auth'
          ? ['', '## Endpoints protegidos sin prueba de acceso denegado', ...epList(missingAuth).slice(0, 25)]
          : []),
        '',
        '## Criterios de aceptación',
        '- Los archivos corregidos pasan todas las verificaciones de Guardian.',
        '- No cambia la funcionalidad existente; incluye pruebas si tocas reglas de negocio.',
      ].join('\n');
      return { code, label, count: g.count, files: list, task };
    })
    .sort((a, b) => weight(b.code) * b.count - weight(a.code) * a.count);

  const topFiles = [...byFile.entries()]
    .map(([file, count]) => ({ file, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const folders = new Map<string, number>();
  for (const f of files) {
    if (!isCodeFile(f) || rulesForPaths(project.rules, [f]).length) continue;
    const parts = f.split('/');
    const folder = parts.length > 2 ? parts.slice(0, 2).join('/') : parts.length === 2 ? parts[0]! : '.';
    folders.set(folder, (folders.get(folder) ?? 0) + 1);
  }
  const uncoveredFolders = [...folders.entries()].map(([folder, n]) => ({ folder, files: n })).sort((a, b) => b.files - a.files).slice(0, 12);

  const clean = files.length ? (files.length - byFile.size) / files.length : 1;
  const penalty = Math.min(40, Math.round(weighted / Math.max(1, files.length) * 10));
  // Lo que impide arrancar o usar el app no se compensa con archivos limpios.
  const raw = Math.max(0, Math.min(100, Math.round(clean * 100) - penalty));
  const score = integrity.blocking ? Math.min(raw, 59) : raw;

  const createdAt = new Date().toISOString();
  const stamp = createdAt.replace(/[:.]/g, '-');
  const reportDir = join(project.root, '.guardian', 'reports');
  mkdirSync(reportDir, { recursive: true });
  const reportPath = normalizePath(relative(project.root, join(reportDir, `adecuacion-${stamp}.json`)));

  const result: Assessment = {
    createdAt,
    guardianVersion: readVersions(project.root).current,
    filesScanned: files.length,
    filesWithIssues: byFile.size,
    findings: [...byGroup.values()].reduce((n, g) => n + g.count, 0),
    score,
    groups,
    topFiles,
    uncoveredFolders,
    integrity,
    endpoints: {
      total: cov.length,
      tested: cov.filter((c) => c.tested).length,
      untested: untested.map((c) => ({ endpoint: `${c.endpoint.method} ${c.endpoint.path}`, file: c.endpoint.file, line: c.endpoint.line, protected: c.endpoint.protected })),
      missingAuthTests: missingAuth.map((c) => ({ endpoint: `${c.endpoint.method} ${c.endpoint.path}`, file: c.endpoint.file, line: c.endpoint.line })),
    },
    truncated,
    reportPath,
  };
  writeFileSync(join(project.root, reportPath), JSON.stringify(result, null, 2));
  new AuditLog(auditFile(project.root)).append('project.assessed', 'assessment', {
    score,
    filesScanned: result.filesScanned,
    filesWithIssues: result.filesWithIssues,
    findings: result.findings,
    guardianVersion: result.guardianVersion,
    report: reportPath,
  });
  return result;
}
