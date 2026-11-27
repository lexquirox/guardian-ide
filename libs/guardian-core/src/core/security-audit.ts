import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { templatesDir } from './templates-dir.js';

/**
 * Auditoría de seguridad con el skill de Cloudflare (github.com/cloudflare/security-audit-skill, MIT).
 *
 * Claude Code ejecuta el skill en modo de auditoría completa (reconocimiento, búsqueda guiada por
 * cobertura, validación independiente, resultados estructurados, verificación y reporte) con:
 * - lectura SOLO del proyecto, del skill y de la carpeta de resultados;
 * - escritura SOLO en la carpeta de resultados, fuera del proyecto (como pide el skill);
 * - sin ejecutar código del proyecto (Guardian no ofrece el sandbox de SO que el skill exige:
 *   lo que necesite ejecución queda como «por validar»), sin red y sin MCP ni hooks.
 * Guardian lee findings.json / coverage-ledger.json / REPORT.md y guarda un resumen sin detalles
 * de explotación en .guardian/reports/ para el control de Producción.
 */

export type AuditProfile = 'quick' | 'standard' | 'deep';
export type AuditSeverity = 'informational' | 'low' | 'medium' | 'high' | 'critical';

export interface AuditFinding {
  verdict: 'confirmed' | 'needs_validation' | 'rejected';
  fingerprint: string;
  title: string;
  description: string;
  rootCause?: string;
  severity?: AuditSeverity;
  confidence?: string;
  trace: { kind: string; file: string; line: number; description: string }[];
  remediation?: string;
  codeChanges?: { file: string; code: string }[];
  blockers?: string[];
  validationPlan?: string;
  reason?: string;
}

export interface AuditRun {
  id: string;
  dir: string;
  profile?: string;
  status: 'in_progress' | 'complete' | 'incomplete' | 'unknown';
  incompleteReason?: string;
  sourceRef?: string;
  startedAt?: string;
  updatedAt: string;
  phases: { id: string; title: string; done: boolean }[];
  coverage: { total: number; byStatus: Record<string, number> };
  findings: AuditFinding[];
  counts: { confirmed: number; needsValidation: number; rejected: number; bySeverity: Record<AuditSeverity, number> };
  report?: string;
  validators?: { findings?: boolean; ledger?: boolean };
}

/** Resumen sin detalles de explotación: va al repositorio (.guardian/reports/) para Producción. */
export interface AuditSummary {
  runId: string;
  at: string;
  profile?: string;
  status: AuditRun['status'];
  incompleteReason?: string;
  sourceRef?: string;
  counts: AuditRun['counts'];
  coverage: AuditRun['coverage'];
  confirmed: { fingerprint: string; title: string; severity?: AuditSeverity; files: string[] }[];
  needsValidation: { fingerprint: string; title: string }[];
  /** La auditoría cambió archivos del proyecto (no debería): se avisa. */
  targetChanged?: string[];
}

export const AUDIT_SKILL_SOURCE = join(templatesDir(), 'security-audit');
const SEVERITIES: AuditSeverity[] = ['critical', 'high', 'medium', 'low', 'informational'];

export const AUDIT_PHASES = [
  { id: 'reconocimiento', title: 'Reconocimiento', file: 'architecture.md' },
  { id: 'busqueda', title: 'Búsqueda guiada por cobertura', file: 'coverage-ledger.json' },
  { id: 'validacion', title: 'Validación independiente', file: 'agents' },
  { id: 'resultados', title: 'Resultados estructurados', file: 'findings.json' },
  { id: 'verificacion', title: 'Verificación de cada hallazgo', file: 'FINDINGS-DETAIL.md' },
  { id: 'reporte', title: 'Reporte', file: 'REPORT.md' },
] as const;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'proyecto';

/** Carpeta de auditorías del proyecto, fuera del proyecto (datos de la app). */
export function auditBaseDir(dataDir: string, root: string): string {
  return join(dataDir, 'auditorias', `${slug(basename(root))}-${createHash('sha256').update(root).digest('hex').slice(0, 8)}`);
}

/** Copia el skill (una vez por versión) fuera del proyecto. */
export function installAuditSkill(dataDir: string): string {
  const ref = existsSync(join(AUDIT_SKILL_SOURCE, 'ORIGEN.md')) ? createHash('sha256').update(readFileSync(join(AUDIT_SKILL_SOURCE, 'SKILL.md'))).digest('hex').slice(0, 10) : 'local';
  const dir = join(dataDir, 'security-audit-skill', ref);
  if (!existsSync(join(dir, 'SKILL.md'))) {
    mkdirSync(dir, { recursive: true });
    cpSync(AUDIT_SKILL_SOURCE, dir, { recursive: true });
  }
  return dir;
}

export function nextRunDir(base: string): { id: string; dir: string } {
  mkdirSync(base, { recursive: true });
  const used = readdirSync(base).map((n) => /^run-(\d+)$/.exec(n)?.[1]).filter(Boolean).map(Number);
  const n = (used.length ? Math.max(...used) : 0) + 1;
  const dir = join(base, `run-${n}`);
  mkdirSync(dir, { recursive: true });
  return { id: `run-${n}`, dir };
}

const PROFILE_LABEL: Record<AuditProfile, string> = { quick: 'quick', standard: 'standard', deep: 'deep' };

/** Encargo para Claude Code: auditoría completa con el skill, dentro de los límites de Guardian. */
export function auditPrompt(o: { target: string; outputDir: string; skillDir: string; profile: AuditProfile; priorRuns: string[] }): string {
  return [
    `Haz una auditoría de seguridad COMPLETA (full audit mode) de este código siguiendo el skill de Cloudflare que está en ${o.skillDir}/SKILL.md. Lee primero ese SKILL.md y después los archivos que indica.`,
    '',
    'Valores ya resueltos para la auditoría completa:',
    `- Skill directory: ${o.skillDir}`,
    `- Target (raíz del repositorio, SOLO LECTURA): ${o.target}`,
    `- Output directory (ya creado, fuera del target, aquí escribes todo): ${o.outputDir}`,
    `- Repo name: ${basename(o.target)}`,
    `- Profile: ${PROFILE_LABEL[o.profile]}`,
    `- Prior runs: ${o.priorRuns.length ? o.priorRuns.join(', ') : 'ninguna'}`,
    '',
    'Condiciones de este entorno (Guardian):',
    '- No hay un sandbox de sistema operativo con todos los controles que exige el skill. Por tanto NO ejecutes código del proyecto (builds, tests, servidores, scripts). Todo lo que requiera ejecución queda como needs_validation con el bloqueo exacto, tal como indica el skill.',
    '- No modifiques ningún archivo del target. No uses red ni servicios externos.',
    `- Ejecuta los validadores con: node ${o.skillDir}/validate-coverage-ledger.cjs <ruta> y node ${o.skillDir}/validate-findings.cjs <ruta>.`,
    '- Para source ref usa git rev-parse HEAD y git status --porcelain en el target (solo lectura).',
    '- Usa la herramienta de agentes (Task) para los agentes aislados del skill; cada uno escribe solo en su carpeta agents/<id>/scratch/ dentro del output directory.',
    '- Termina en uno de los dos estados finales del skill: artefactos de la fase 6 escritos y ambos validadores en verde, o run_status "incomplete" con su motivo.',
    '- Redacta REPORT.md, FINDINGS-DETAIL.md y NEEDS-VALIDATION.md en español.',
    '',
    'Al final responde con una sola línea: AUDITORIA_TERMINADA <run_status>.',
  ].join('\n');
}

/** Argumentos de Claude Code: solo lo necesario, sin preguntar (lo demás se niega). */
export function auditClaudeArgs(o: { target: string; outputDir: string; skillDir: string; model?: string }): string[] {
  const abs = (p: string) => `/${p.startsWith('/') ? p : `/${p}`}`; // «//ruta/absoluta» en las reglas
  const allowed = [
    `Read(${abs(o.target)}/**)`,
    `Read(${abs(o.skillDir)}/**)`,
    `Read(${abs(o.outputDir)}/**)`,
    'Grep',
    'Glob',
    'Task',
    'Agent',
    'TodoWrite',
    `Write(${abs(o.outputDir)}/**)`,
    `Edit(${abs(o.outputDir)}/**)`,
    `Bash(node ${o.skillDir}/validate-findings.cjs *)`,
    `Bash(node ${o.skillDir}/validate-coverage-ledger.cjs *)`,
    'Bash(git rev-parse *)',
    'Bash(git status *)',
    'Bash(git log *)',
    'Bash(git remote *)',
    'Bash(git diff *)',
    'Bash(ls *)',
    'Bash(wc *)',
  ];
  const denied = ['WebFetch', 'WebSearch', `Write(${abs(o.target)}/**)`, `Edit(${abs(o.target)}/**)`, 'NotebookEdit'];
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--permission-mode', 'dontAsk',
    '--add-dir', o.target, o.skillDir,
    '--allowedTools', ...allowed,
    '--disallowedTools', ...denied,
    '--settings', JSON.stringify({ disableAllHooks: true }),
    '--strict-mcp-config',
  ];
  if (o.model) args.push('--model', o.model);
  return args;
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

type RawFinding = Record<string, unknown> & { verdict?: string; fingerprint?: string; title?: string; description?: string };

function toFinding(r: RawFinding): AuditFinding | undefined {
  if (!r || (r.verdict !== 'confirmed' && r.verdict !== 'needs_validation' && r.verdict !== 'rejected')) return undefined;
  const trace = Array.isArray(r.trace) ? (r.trace as { kind?: string; file?: string; line?: number; description?: string }[]) : [];
  const sev = (r.severity as { overall_severity?: string } | undefined)?.overall_severity;
  const rem = r.remediation as { strategy?: string; code_changes?: { file_name?: string; fixed_code?: string }[] } | undefined;
  const blockers = Array.isArray(r.blockers) ? (r.blockers as unknown[]).map((b) => (typeof b === 'string' ? b : String((b as { description?: string }).description ?? JSON.stringify(b)))) : undefined;
  const plan = r.validation_plan;
  return {
    verdict: r.verdict,
    fingerprint: String(r.fingerprint ?? ''),
    title: String(r.title ?? ''),
    description: String(r.description ?? ''),
    rootCause: String(r.root_cause ?? r.claimed_root_cause ?? '') || undefined,
    severity: SEVERITIES.includes(sev as AuditSeverity) ? (sev as AuditSeverity) : undefined,
    confidence: typeof r.confidence === 'string' ? r.confidence : (r.confidence as { level?: string } | undefined)?.level,
    trace: trace.map((t) => ({ kind: String(t.kind ?? ''), file: String(t.file ?? ''), line: Number(t.line ?? 0), description: String(t.description ?? '') })),
    remediation: rem?.strategy,
    codeChanges: rem?.code_changes?.map((c) => ({ file: String(c.file_name ?? ''), code: String(c.fixed_code ?? '') })),
    blockers,
    validationPlan: plan === undefined ? undefined : typeof plan === 'string' ? plan : JSON.stringify(plan, null, 2),
    reason: typeof r.reason === 'string' ? r.reason : undefined,
  };
}

/** Lee una ejecución de la carpeta de resultados. */
export function readAuditRun(dir: string): AuditRun {
  const meta = readJson<{ run_status?: string; incomplete_reason?: string; profile?: string; source_ref?: unknown; started_at?: string }>(join(dir, 'run-metadata.json')) ?? {};
  const raw = readJson<RawFinding[]>(join(dir, 'findings.json'));
  const findings = (Array.isArray(raw) ? raw : []).map(toFinding).filter((f): f is AuditFinding => !!f);
  const ledger = readJson<{ status?: string }[]>(join(dir, 'coverage-ledger.json'));
  const byStatus: Record<string, number> = {};
  for (const u of Array.isArray(ledger) ? ledger : []) byStatus[u.status ?? 'desconocido'] = (byStatus[u.status ?? 'desconocido'] ?? 0) + 1;
  const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0])) as Record<AuditSeverity, number>;
  for (const f of findings) if (f.verdict === 'confirmed' && f.severity) bySeverity[f.severity]++;
  const report = existsSync(join(dir, 'REPORT.md')) ? readFileSync(join(dir, 'REPORT.md'), 'utf8').slice(0, 200_000) : undefined;
  const st = meta.run_status === 'complete' || meta.run_status === 'incomplete' || meta.run_status === 'in_progress' ? meta.run_status : 'unknown';
  let updatedAt = new Date(0).toISOString();
  try {
    updatedAt = statSync(dir).mtime.toISOString();
    for (const f of ['findings.json', 'REPORT.md', 'coverage-ledger.json', 'run-metadata.json']) if (existsSync(join(dir, f))) updatedAt = [updatedAt, statSync(join(dir, f)).mtime.toISOString()].sort().pop()!;
  } catch {
    /* sin fechas */
  }
  const ref = meta.source_ref;
  return {
    id: basename(dir),
    dir,
    profile: meta.profile,
    status: st,
    incompleteReason: meta.incomplete_reason,
    sourceRef: typeof ref === 'string' ? ref : ref ? JSON.stringify(ref) : undefined,
    startedAt: meta.started_at,
    updatedAt,
    phases: AUDIT_PHASES.map((p) => ({ id: p.id, title: p.title, done: existsSync(join(dir, p.file)) })),
    coverage: { total: Array.isArray(ledger) ? ledger.length : 0, byStatus },
    findings,
    counts: {
      confirmed: findings.filter((f) => f.verdict === 'confirmed').length,
      needsValidation: findings.filter((f) => f.verdict === 'needs_validation').length,
      rejected: findings.filter((f) => f.verdict === 'rejected').length,
      bySeverity,
    },
    report,
  };
}

export function listAuditRuns(base: string): AuditRun[] {
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .filter((n) => /^run-\d+$/.test(n))
    .map((n) => readAuditRun(join(base, n)))
    .sort((a, b) => Number(b.id.slice(4)) - Number(a.id.slice(4)));
}

export function auditSummary(run: AuditRun, targetChanged?: string[]): AuditSummary {
  return {
    runId: run.id,
    at: run.updatedAt,
    profile: run.profile,
    status: run.status,
    incompleteReason: run.incompleteReason,
    sourceRef: run.sourceRef,
    counts: run.counts,
    coverage: run.coverage,
    confirmed: run.findings.filter((f) => f.verdict === 'confirmed').map((f) => ({ fingerprint: f.fingerprint, title: f.title, severity: f.severity, files: [...new Set(f.trace.map((t) => t.file))].slice(0, 6) })),
    needsValidation: run.findings.filter((f) => f.verdict === 'needs_validation').map((f) => ({ fingerprint: f.fingerprint, title: f.title })),
    targetChanged: targetChanged?.length ? targetChanged.slice(0, 50) : undefined,
  };
}

const SUMMARY_PREFIX = 'auditoria-seguridad-';

/** Guarda el resumen en el proyecto (.guardian/reports/) para Producción y el historial del equipo. */
export function saveAuditSummary(root: string, summary: AuditSummary): string {
  const dir = join(root, '.guardian', 'reports');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${SUMMARY_PREFIX}${summary.at.replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
  return file;
}

export function latestAuditSummary(root: string): AuditSummary | undefined {
  const dir = join(root, '.guardian', 'reports');
  if (!existsSync(dir)) return undefined;
  const last = readdirSync(dir).filter((f) => f.startsWith(SUMMARY_PREFIX) && f.endsWith('.json')).sort().pop();
  return last ? readJson<AuditSummary>(join(dir, last)) : undefined;
}

/** Encargo para Guardian que corrige un hallazgo confirmado (pasa por propuesta, controles y aprobación). */
export function auditFixTask(f: AuditFinding): string {
  return [
    `# Seguridad: ${f.title}`,
    '',
    `Hallazgo confirmado por la auditoría de seguridad (skill de Cloudflare)${f.severity ? `, severidad ${f.severity}` : ''}. Huella: ${f.fingerprint}.`,
    '',
    f.description,
    f.rootCause ? `\nCausa raíz: ${f.rootCause}` : '',
    '',
    '## Recorrido en el código',
    ...f.trace.map((t) => `- ${t.kind}: ${t.file}:${t.line} — ${t.description}`),
    '',
    '## Corrección recomendada',
    f.remediation ?? 'Aplica el cambio mínimo que haga cumplir el invariante en el último punto de decisión confiable.',
    ...(f.codeChanges?.length ? ['', 'Cambios sugeridos por la auditoría (revísalos, no los copies a ciegas):', ...f.codeChanges.map((c) => `- ${c.file}`)] : []),
    '',
    '## Criterios de aceptación',
    '- Corrige la causa raíz en el último punto de decisión confiable (no solo el síntoma).',
    '- Incluye una prueba de regresión que falle sin la corrección y pase con ella.',
    '- No desactives validaciones ni controles para hacerla pasar.',
  ]
    .filter((l) => l !== undefined)
    .join('\n');
}
