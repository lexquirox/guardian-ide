import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import { matchesAny } from './paths.js';
import type { GuardianProject } from './types.js';

/**
 * Archivos de configuración de Guardian que TÚ puedes editar desde el editor: reglas de negocio,
 * política de seguridad, configuración, benchmark, despliegue, arquitectura, diseño y skills.
 *
 * La IA sigue sin poder tocarlos (la política los prohíbe en las propuestas). El editor es la
 * persona: puede abrirlos y guardarlos, cada guardado se valida (si el YAML deja el proyecto
 * inválido, no se guarda) y queda en la auditoría. Nunca editables desde aquí: la auditoría,
 * las propuestas pendientes, los respaldos, la papelera, el mapa de secretos y los resultados.
 */
export const GUARDIAN_EDITABLE = [
  '.guardian/rules/*.yaml',
  '.guardian/rules/*.yml',
  '.guardian/policies/*.yaml',
  '.guardian/*.yaml',
  '.guardian/*.md',
  '.guardian/skills/**',
  '.guardian/design/**',
  '.guardian/templates/**',
];
const NEVER = ['.guardian/secrets.map', '.guardian/audit/**', '.guardian/pending/**', '.guardian/backups/**', '.guardian/papelera/**', '.guardian/benchmarks/**', '**/*.jsonl'];

export function isGuardianEditable(rel: string): boolean {
  return rel.startsWith('.guardian/') && !matchesAny(rel, NEVER) && matchesAny(rel, GUARDIAN_EDITABLE);
}

export interface GuardianFileEntry {
  path: string;
  label: string;
  /** Para reglas y skills: su id. */
  id?: string;
  hint?: string;
}

export interface GuardianFileGroup {
  id: 'reglas' | 'politicas' | 'configuracion' | 'skills';
  label: string;
  files: GuardianFileEntry[];
}

const CONFIG_FILES: { file: string; label: string; hint: string }[] = [
  { file: 'guardian.config.yaml', label: 'Configuración', hint: 'Proveedor de IA, reintentos, estrategia de costo y topes' },
  { file: 'benchmark.yaml', label: 'Benchmark', hint: 'Rendimiento: destino, red, umbrales y resources.pid' },
  { file: 'deploy.config.yaml', label: 'Despliegue', hint: 'Servidores y pasos de despliegue' },
  { file: 'architecture.yaml', label: 'Arquitectura', hint: 'Capas y dependencias permitidas' },
  { file: 'design/design.yaml', label: 'Diseño', hint: 'Tokens y reglas de diseño' },
];

const POLICY_LABEL: Record<string, string> = { 'security.yaml': 'Seguridad', 'production.yaml': 'Pase a producción' };

function yamlId(abs: string): { id?: string; title?: string } {
  try {
    const d = parse(readFileSync(abs, 'utf8')) as { id?: unknown; title?: unknown; name?: unknown } | null;
    return { id: typeof d?.id === 'string' ? d.id : undefined, title: typeof d?.title === 'string' ? d.title : typeof d?.name === 'string' ? d.name : undefined };
  } catch {
    return {};
  }
}

const yamlIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => /\.ya?ml$/.test(f) && statSync(join(dir, f)).isFile()).sort() : []);

/** Lo que el explorador muestra en la sección «Guardian». */
export function guardianConfigFiles(root: string): GuardianFileGroup[] {
  const g = join(root, '.guardian');
  const rules = yamlIn(join(g, 'rules')).map((f) => {
    const meta = yamlId(join(g, 'rules', f));
    return { path: `.guardian/rules/${f}`, label: meta.title ?? f, id: meta.id ?? f.replace(/\.ya?ml$/, '') };
  });
  const policies = yamlIn(join(g, 'policies')).map((f) => ({ path: `.guardian/policies/${f}`, label: POLICY_LABEL[f] ?? f, hint: f }));
  const config = CONFIG_FILES.filter((c) => existsSync(join(g, c.file))).map((c) => ({ path: `.guardian/${c.file}`, label: c.label, hint: c.hint }));
  const skills = yamlIn(join(g, 'skills')).map((f) => {
    const meta = yamlId(join(g, 'skills', f));
    return { path: `.guardian/skills/${f}`, label: meta.title ?? f, id: meta.id ?? f.replace(/\.ya?ml$/, '') };
  });
  return [
    { id: 'reglas', label: 'Reglas de negocio', files: rules },
    { id: 'politicas', label: 'Políticas', files: policies },
    { id: 'configuracion', label: 'Configuración', files: config },
    { id: 'skills', label: 'Skills', files: skills },
  ];
}

export class GuardianFileError extends Error {}

/** Ruta de una regla por su id (BR-014 o BR-014-LIMITES…). */
export function findRuleFile(root: string, id: string): string | undefined {
  const want = id.trim().toUpperCase();
  const hit = guardianConfigFiles(root)[0]!.files.find((r) => r.id?.toUpperCase() === want || r.id?.toUpperCase().startsWith(`${want}-`));
  return hit?.path;
}

/**
 * Crea una regla de negocio nueva a partir de una plantilla comentada. El id se normaliza a
 * BR-<número>-<NOMBRE>; si no das número, se usa el siguiente libre.
 */
export function createRule(project: GuardianProject, input: { title: string; id?: string; criticality?: 'low' | 'medium' | 'high' | 'critical'; paths?: string[] }): { path: string; id: string } {
  const title = input.title?.trim();
  if (!title || title.length < 3 || title.length > 120) throw new GuardianFileError('Escribe un título de 3 a 120 caracteres.');
  const slug = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
    .replace(/-$/, '');
  const used = new Set(project.rules.map((r) => r.id.match(/^BR-(\d+)/)?.[1]).filter(Boolean).map(Number));
  let num: string;
  const own = input.id?.trim().toUpperCase().replace(/^BR-?/, '');
  if (own) {
    if (!/^\d{1,4}$/.test(own)) throw new GuardianFileError('El id debe ser un número (p. ej. 15 → BR-015).');
    num = own.padStart(3, '0');
    if (used.has(Number(own))) throw new GuardianFileError(`Ya existe una regla BR-${num}.`);
  } else {
    let n = 1;
    while (used.has(n)) n++;
    num = String(n).padStart(3, '0');
  }
  const id = `BR-${num}-${slug || 'REGLA'}`;
  const rel = `.guardian/rules/${id}.yaml`;
  const abs = join(project.root, rel);
  if (existsSync(abs)) throw new GuardianFileError(`${rel} ya existe.`);
  const crit = input.criticality ?? 'medium';
  const paths = input.paths?.length ? input.paths : ['src/**'];
  const q = (s: string) => JSON.stringify(s);
  writeFileSync(
    abs,
    [
      `# Regla de negocio. Guardian la inyecta en cada tarea que toque los archivos de «paths»`,
      `# y exige que la propuesta diga cómo la cumple. Criticidad: low | medium | high | critical.`,
      `id: ${id}`,
      `title: ${q(title)}`,
      `description: >`,
      `  Describe la regla como la entendería el negocio: qué debe pasar, qué no puede pasar y por qué.`,
      `criticality: ${crit}`,
      `# Archivos que implementan la regla (globs).`,
      `paths:`,
      ...paths.map((p) => `  - ${q(p)}`),
      `# Lo que el código debe cumplir (verificable).`,
      `requirements:`,
      `  - "Escribe aquí el primer requisito verificable."`,
      '',
    ].join('\n'),
    { flag: 'wx' },
  );
  new AuditLog(auditFile(project.root)).append('file.saved', rel, { saved: true, created: true, source: 'editor', rule: id });
  return { path: rel, id };
}

/** Línea (1-based) de una clave YAML con puntos, p. ej. «resources.pid» o «usage.dailyBudgetUsd». Busca también en comentarios. */
export function yamlKeyLine(content: string, key: string): number | undefined {
  const parts = key.split('.').filter(Boolean);
  if (!parts.length) return undefined;
  const lines = content.split('\n');
  let from = 0;
  let found: number | undefined;
  for (const part of parts) {
    const re = new RegExp(`^\\s*#?\\s*(-\\s*)?${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:|[{,]\\s*${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`);
    let hit = -1;
    for (let i = from; i < lines.length; i++) {
      if (re.test(lines[i]!)) {
        hit = i;
        break;
      }
    }
    if (hit === -1) return found;
    found = hit + 1;
    // Las claves siguientes pueden estar en la misma línea ({ pid: 123 }) o en las de abajo.
    from = hit;
  }
  return found;
}
