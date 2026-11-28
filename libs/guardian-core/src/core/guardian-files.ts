import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, parseDocument, YAMLSeq } from 'yaml';
import { loadProject } from './config.js';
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

export interface NewSecurityControl {
  title: string;
  /** SEC-ALGO; si falta, se genera desde el título. */
  id?: string;
  /** Aplica a todo archivo de código. */
  always?: boolean;
  /** Globs de archivos a los que aplica. */
  appliesToPaths?: string[];
  /** Regex: si el contenido coincide, el control aplica a ese archivo. */
  triggers?: string[];
  /** Lo que el código debe cumplir (se inyecta en cada tarea). Al menos uno. */
  requirements: string[];
  /** Patrones prohibidos: bloquean la propuesta con su mensaje. */
  forbid?: { pattern: string; message: string }[];
  /** Patrones obligatorios cuando el control aplica. */
  requireWhenTriggered?: { pattern: string; message: string }[];
}

const POLICY_FILE = '.guardian/policies/security.yaml';

/**
 * Agrega un control de seguridad propio a la política, con el MISMO formato que los del
 * catálogo (SEC-XSS, SEC-INPUT…): id, título, cuándo aplica, requisitos y patrones. Se
 * escribe al final de «securityControls» conservando los comentarios del archivo, se
 * valida cargando el proyecto (si quedara inválido, no se guarda) y queda en la auditoría.
 */
export function createSecurityControl(project: GuardianProject, input: NewSecurityControl): { path: string; id: string; line?: number } {
  const title = input.title?.trim();
  if (!title || title.length < 3 || title.length > 120) throw new GuardianFileError('Escribe un título de 3 a 120 caracteres.');
  const clean = (xs: string[] | undefined, max = 20) => (xs ?? []).map((x) => x.trim()).filter(Boolean).slice(0, max);
  const requirements = clean(input.requirements);
  if (!requirements.length) throw new GuardianFileError('Escribe al menos un requisito: qué debe cumplir el código.');
  if (requirements.some((r) => r.length > 400)) throw new GuardianFileError('Cada requisito debe tener 400 caracteres o menos.');
  const slug = (input.id?.trim() || title)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/^SEC-?/, '')
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 30)
    .replace(/-$/, '');
  if (!slug) throw new GuardianFileError('El id debe tener letras o números (p. ej. SEC-PAGOS).');
  const id = `SEC-${slug}`;
  const existing = new Set((project.policy.catalog ?? project.policy.securityControls).map((c) => c.id));
  if (existing.has(id)) throw new GuardianFileError(`Ya existe el control ${id}.`);
  const regexOk = (pattern: string, what: string) => {
    if (pattern.length > 500) throw new GuardianFileError(`${what}: el patrón es demasiado largo.`);
    try {
      new RegExp(pattern);
    } catch (e) {
      throw new GuardianFileError(`${what}: la expresión «${pattern}» no es válida (${(e as Error).message}).`);
    }
  };
  const triggers = clean(input.triggers, 10);
  triggers.forEach((t) => regexOk(t, 'Cuándo aplica'));
  const rules = (xs: { pattern: string; message: string }[] | undefined, what: string) =>
    (xs ?? [])
      .map((r) => ({ pattern: r.pattern?.trim() ?? '', message: r.message?.trim() ?? '' }))
      .filter((r) => r.pattern)
      .slice(0, 20)
      .map((r) => {
        regexOk(r.pattern, what);
        if (!r.message) throw new GuardianFileError(`${what}: cada patrón necesita un mensaje que explique el problema.`);
        return r;
      });
  const forbid = rules(input.forbid, 'Prohibido');
  const requireWhenTriggered = rules(input.requireWhenTriggered, 'Obligatorio');
  const paths = clean(input.appliesToPaths, 20);
  if (!input.always && !paths.length && !triggers.length) {
    throw new GuardianFileError('Indica cuándo aplica: a todo el código, a ciertas rutas o cuando aparezca un patrón.');
  }
  if (requireWhenTriggered.length && !triggers.length && !paths.length && !input.always) {
    throw new GuardianFileError('Los patrones obligatorios necesitan saber cuándo aplica el control.');
  }

  const abs = join(project.root, POLICY_FILE);
  if (!existsSync(abs)) throw new GuardianFileError(`Falta ${POLICY_FILE}.`);
  const before = readFileSync(abs, 'utf8');
  const doc = parseDocument(before);
  const control: Record<string, unknown> = { id, title };
  if (input.always) control['always'] = true;
  if (paths.length) control['appliesToPaths'] = paths;
  if (triggers.length) control['triggers'] = triggers;
  control['requirements'] = requirements;
  if (forbid.length) control['forbid'] = forbid;
  if (requireWhenTriggered.length) control['requireWhenTriggered'] = requireWhenTriggered;
  let seq = doc.get('securityControls');
  if (!(seq instanceof YAMLSeq)) {
    doc.set('securityControls', doc.createNode([]));
    seq = doc.get('securityControls');
  }
  const node = doc.createNode(control);
  node.commentBefore = ` Control propio (creado desde Guardian el ${new Date().toISOString().slice(0, 10)}).`;
  (seq as YAMLSeq).add(node);
  const after = doc.toString({ lineWidth: 0 });
  writeFileSync(abs, after);
  try {
    loadProject(project.root);
  } catch (e) {
    writeFileSync(abs, before);
    throw new GuardianFileError(`El control no se guardó porque la política quedaría inválida: ${(e as Error).message}`);
  }
  new AuditLog(auditFile(project.root)).append('policy.updated', POLICY_FILE, { source: 'editor', control: id, created: true });
  const line = after.split('\n').findIndex((l) => l.includes(`id: ${id}`));
  return { path: POLICY_FILE, id, line: line >= 0 ? line + 1 : undefined };
}

/** Línea (1-based) de una clave YAML con puntos, p. ej. «resources.pid» o «usage.dailyBudgetUsd». Busca también en comentarios. */
export function yamlKeyLine(content: string, key: string): number | undefined {
  // Un control o una regla por su id (SEC-XSS, BR-001…): la línea «id: SEC-XSS».
  if (/^(SEC|BR)-[A-Z0-9-]+$/.test(key)) {
    const i = content.split('\n').findIndex((l) => new RegExp(`^\\s*-?\\s*id:\\s*['"]?${key}['"]?\\s*$`).test(l));
    if (i >= 0) return i + 1;
  }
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
