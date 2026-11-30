import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { SkillDto, SkillEndpointDto, SkillsOverviewDto, SkillStatusDto, SkillStepDto, SkillStepStatusDto } from '@guardian/contracts';
import { readArchitecture, type ArchitectureConfig } from './architecture.js';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import { SKILL_CATALOG } from './skills-catalog.js';
import type { Violation } from './types.js';

/**
 * Skills de desarrollo: Guardian divide cada funcionalidad en pasos pequeños y completos.
 * Para cada paso:
 *   - arma un encargo ACOTADO (solo la especificación del paso y sus archivos), en lugar de
 *     que la IA lea todo el proyecto: menos contexto, respuestas más rápidas y precisas;
 *   - rechaza los cambios fuera de los archivos del paso;
 *   - verifica en el código que existan sus endpoints por facción, pantallas, tablas y pruebas.
 * Los skills se instalan en .guardian/skills/<id>.yaml (van al repositorio y se pueden editar).
 */

export class SkillError extends Error {}

const ID_RE = /^[a-z][a-z0-9-]{1,40}$/;
const MARK_RE = /<!--\s*guardian:skill\s+([a-z0-9-]+)\/([a-z0-9-]+)\s*-->/;

export function skillsDir(root: string): string {
  return join(root, '.guardian', 'skills');
}

function audit(root: string, action: 'project.skill-installed' | 'project.skill-removed', id: string, detail: Record<string, unknown> = {}): void {
  try {
    new AuditLog(auditFile(root)).append(action, id, detail);
  } catch {
    /* sin auditoría todavía */
  }
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const AUTHS = ['publico', 'sesion', 'rol'];

function validEndpoint(e: unknown): e is SkillEndpointDto {
  const x = e as Partial<SkillEndpointDto> | null;
  return !!x && METHODS.includes(String(x.method)) && typeof x.path === 'string' && /^[\w:./{}-]{1,120}$/.test(x.path.replace(/^\//, '')) && AUTHS.includes(String(x.auth));
}

function validScreen(e: unknown): boolean {
  const x = e as { route?: unknown } | null;
  return !!x && typeof x.route === 'string' && /^[\w:./-]{1,120}$/.test(x.route);
}

function validSkill(raw: unknown): SkillDto | undefined {
  const s = raw as Partial<SkillDto> | null;
  if (!s || !ID_RE.test(String(s.id)) || !Array.isArray(s.steps)) return undefined;
  const steps = s.steps.filter((st): st is SkillStepDto => !!st && ID_RE.test(String(st.id)) && typeof st.module === 'string' && /^[a-z][a-z0-9-]{1,40}$/.test(st.module));
  return {
    id: s.id!,
    title: String(s.title ?? s.id),
    summary: String(s.summary ?? ''),
    icon: String(s.icon ?? 'layers'),
    rules: Array.isArray(s.rules) ? s.rules.map(String) : [],
    controls: Array.isArray(s.controls) ? s.controls.map(String) : [],
    steps: steps.map((st) => ({
      ...st,
      facciones: Array.isArray(st.facciones) ? st.facciones.map(String) : ['*'],
      endpoints: Array.isArray(st.endpoints) ? st.endpoints.filter(validEndpoint).map((e) => ({ ...e, facciones: Array.isArray(e.facciones) && e.facciones.length ? e.facciones.map(String) : ['*'], summary: String(e.summary ?? '') })) : [],
      screens: Array.isArray(st.screens) ? st.screens.filter(validScreen).map((x) => ({ ...x, facciones: Array.isArray(x.facciones) && x.facciones.length ? x.facciones.map(String) : ['*'], title: String(x.title ?? x.route), summary: String(x.summary ?? '') })) : [],
      tables: Array.isArray(st.tables) ? st.tables.map(String) : [],
      security: Array.isArray(st.security) ? st.security.map(String) : [],
      tests: Array.isArray(st.tests) ? st.tests.map(String) : [],
      acceptance: Array.isArray(st.acceptance) ? st.acceptance.map(String) : [],
    })),
  };
}

/** Skills instalados en el proyecto. */
export function loadSkills(root: string): SkillDto[] {
  const dir = skillsDir(root);
  if (!existsSync(dir)) return [];
  const out: SkillDto[] = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith('.yaml')) continue;
    try {
      const s = validSkill(parseYaml(readFileSync(join(dir, f), 'utf8')));
      if (s) out.push(s);
    } catch {
      /* skill ilegible: se ignora */
    }
  }
  const order = SKILL_CATALOG.map((s) => s.id);
  return out.sort((a, b) => (order.indexOf(a.id) + 1 || 99) - (order.indexOf(b.id) + 1 || 99));
}

export function installSkill(root: string, id: string): SkillDto {
  const s = SKILL_CATALOG.find((x) => x.id === id) ?? loadGlobalSkills().find((x) => x.id === id);
  if (!s) throw new SkillError('Skill desconocido.');
  const dir = skillsDir(root);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.yaml`);
  if (!existsSync(file)) {
    writeFileSync(file, `# Skill de Guardian: ${s.title}. Puedes editarlo (va al repositorio); Guardian lo usa para guiar y verificar cada paso.\n${stringifyYaml(s, { lineWidth: 0, aliasDuplicateObjects: false })}`);
    audit(root, 'project.skill-installed', id);
  }
  return s;
}

export function removeSkill(root: string, id: string): void {
  if (!ID_RE.test(id)) throw new SkillError('Skill inválido.');
  const file = join(skillsDir(root), `${id}.yaml`);
  if (!existsSync(file)) return;
  // Se conserva lo editado: se renombra a .yaml.quitado (loadSkills solo lee .yaml).
  renameSync(file, `${file}.quitado`);
  audit(root, 'project.skill-removed', id);
}

// ── Facciones y alcance ───────────────────────────────────────────────

interface Layout {
  api?: string;
  contracts?: string;
  /** Web por facción ('app' cuando el proyecto no tiene facciones). */
  webs: Map<string, string>;
  facciones: string[];
  hasFacciones: boolean;
}

function layout(cfg: ArchitectureConfig): Layout {
  const api = cfg.parts.find((p) => p.kind === 'nestjs')?.path;
  const contracts = cfg.parts.find((p) => p.kind === 'contracts')?.path;
  const webs = new Map<string, string>();
  if (cfg.facciones?.length) {
    for (const f of cfg.facciones) if (f.web) webs.set(f.id, f.web);
    return { api, contracts, webs, facciones: cfg.facciones.map((f) => f.id), hasFacciones: true };
  }
  const web = cfg.parts.find((p) => p.kind === 'angular')?.path;
  if (web) webs.set('app', web);
  return { api, contracts, webs, facciones: ['app'], hasFacciones: false };
}

/** Facciones reales de un paso en este proyecto ('_' = API común). */
function stepFacciones(step: SkillStepDto, lay: Layout): string[] {
  if (!lay.hasFacciones) return step.facciones.includes('_') ? ['_'] : ['app'];
  const list = step.facciones.includes('*') ? lay.facciones : step.facciones.filter((f) => f === '_' || lay.facciones.includes(f));
  return [...new Set(list)];
}

function endpointFacciones(e: SkillEndpointDto, lay: Layout): string[] {
  if (!lay.hasFacciones) return e.facciones.includes('_') ? ['_'] : ['app'];
  return e.facciones.includes('*') ? lay.facciones : e.facciones.filter((f) => f === '_' || lay.facciones.includes(f));
}

function apiDirFor(lay: Layout, faccion: string, module: string): string {
  if (!lay.api) return '';
  if (faccion === '_' || !lay.hasFacciones) return `${lay.api}/src/modules/${module}`;
  return `${lay.api}/src/facciones/${faccion}/${module}`;
}

/** Archivos (globs) que la IA puede tocar en el paso. */
export function stepScope(cfg: ArchitectureConfig, step: SkillStepDto): string[] {
  const lay = layout(cfg);
  const out: string[] = [];
  const facs = stepFacciones(step, lay);
  if (lay.api) {
    out.push(`${lay.api}/src/modules/${step.module}/**`);
    for (const f of facs) if (f !== '_' && lay.hasFacciones) out.push(`${lay.api}/src/facciones/${f}/${step.module}/**`, `${lay.api}/src/facciones/${f}/${f}.module.ts`);
    out.push(`${lay.api}/src/database/**`, `${lay.api}/drizzle/**`, `${lay.api}/test/**`, `${lay.api}/src/app.module.ts`);
    if (step.shared) out.push(`${lay.api}/src/common/**`, `${lay.api}/src/config/**`);
  }
  for (const f of facs) {
    const web = lay.webs.get(f);
    if (!web || !step.screens.length && !step.shared) continue;
    out.push(`${web}/src/app/features/${step.module}/**`, `${web}/src/app/app.routes.ts`);
    if (step.shared) out.push(`${web}/src/app/core/**`, `${web}/src/app/layout/**`);
    if (step.module === 'archivos') out.push(`${web}/src/app/shared/**`);
  }
  if (lay.contracts) out.push(`${lay.contracts}/src/${step.module}/**`, `${lay.contracts}/src/index.ts`);
  return [...new Set(out)];
}

function globRe(glob: string): RegExp {
  const re = glob
    .split('**')
    .map((part) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'))
    .join('.*');
  return new RegExp(`^${re}$`);
}

export function inScope(file: string, scope: string[]): boolean {
  const f = file.replace(/\\/g, '/').replace(/^\.\//, '');
  return scope.some((g) => globRe(g).test(f));
}

// ── Lectura del código ────────────────────────────────────────────────

interface Src {
  path: string;
  text: string;
}

function read(root: string, dir: string, max = 1500): Src[] {
  const out: Src[] = [];
  const walk = (rel: string, depth: number) => {
    if (depth > 10 || out.length >= max) return;
    const abs = join(root, rel);
    let names: string[];
    try {
      names = readdirSync(abs);
    } catch {
      return;
    }
    for (const n of names) {
      if (n === 'node_modules' || n === 'dist' || n.startsWith('.')) continue;
      const r = `${rel}/${n}`;
      let st;
      try {
        st = statSync(join(root, r));
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(r, depth + 1);
      else if (/\.(ts|sql)$/.test(n) && !n.endsWith('.d.ts') && st.size < 400_000) out.push({ path: r, text: readFileSync(join(root, r), 'utf8') });
    }
  };
  walk(dir, 0);
  return out;
}

const normRoute = (p: string) =>
  p
    .replace(/^\/+|\/+$/g, '')
    .replace(/:[A-Za-z_]\w*/g, ':p')
    .replace(/\/+/g, '/')
    .toLowerCase();

/** Endpoints declarados (método y ruta relativa a la facción) en un conjunto de archivos. */
export function declaredEndpoints(files: Src[]): { method: string; path: string; file: string }[] {
  const out: { method: string; path: string; file: string }[] = [];
  for (const f of files) {
    if (!/@Controller\s*\(/.test(f.text) || /\.spec\.ts$/.test(f.path)) continue;
    const base = /@Controller\s*\(\s*(?:['"`]([^'"`]*)['"`]|\{[^}]*path\s*:\s*['"`]([^'"`]*)['"`])?/.exec(f.text);
    const prefix = base?.[1] ?? base?.[2] ?? '';
    for (const m of f.text.matchAll(/@(Get|Post|Put|Patch|Delete)\s*\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/g)) {
      out.push({ method: m[1]!.toUpperCase(), path: normRoute(`${prefix}/${m[2] ?? ''}`), file: f.path });
    }
  }
  return out;
}

/** Estado de un paso en el código, por facción. */
function stepStatus(root: string, cfg: ArchitectureConfig, skill: SkillDto, step: SkillStepDto, cache: Map<string, Src[]>): SkillStepStatusDto {
  const lay = layout(cfg);
  const get = (dir: string) => {
    if (!cache.has(dir)) cache.set(dir, read(root, dir));
    return cache.get(dir)!;
  };
  const apiAll = lay.api ? [...get(`${lay.api}/src`), ...get(`${lay.api}/test`), ...get(`${lay.api}/drizzle`)] : [];
  const specs = apiAll.filter((s) => /\.(spec|e2e-spec)\.ts$/.test(s.path));
  const tables = new Set(apiAll.flatMap((s) => [...s.text.matchAll(/pgTable\s*\(\s*['"](\w+)['"]/g)].map((m) => m[1]!)));
  const missingTables = step.tables.filter((t) => !tables.has(t));

  const facs = stepFacciones(step, lay);
  const facStatus = facs.map((f) => {
    const missing: string[] = [];
    let reqs = 0;
    let gaps = 0; // requisitos sin cumplir (un endpoint que no existe cuenta también su prueba)
    const scopeFiles = f === '_' || !lay.hasFacciones ? apiAll.filter((s) => !/\/src\/facciones\//.test(s.path)) : apiAll.filter((s) => s.path.startsWith(`${lay.api}/src/facciones/${f}/`));
    const declared = declaredEndpoints(scopeFiles);
    for (const e of step.endpoints.filter((x) => endpointFacciones(x, lay).includes(f))) {
      reqs += 2;
      const want = normRoute(e.path);
      if (!declared.some((d) => d.method === e.method && d.path === want)) {
        missing.push(`${e.method} /${e.path}`);
        gaps += 2;
      } else if (!specs.some((s) => s.text.includes(e.path.replace(/:[A-Za-z_]\w*/g, '').replace(/\/+$/, '').split('/').filter(Boolean).slice(0, 2).join('/')))) {
        missing.push(`prueba de ${e.method} /${e.path}`);
        gaps++;
      }
    }
    const web = lay.webs.get(f);
    if (web) {
      const webSrc = get(`${web}/src`);
      for (const s of step.screens.filter((x) => x.facciones.includes('*') || x.facciones.includes(f) || !lay.hasFacciones)) {
        const route = s.route.replace(/:[A-Za-z_]\w*/g, ':[\\w]+');
        const last = s.route.split('/').pop()!.replace(/:[A-Za-z_]\w*/g, ':[\\w]+');
        reqs++;
        const re = new RegExp(`path\\s*:\\s*['"](${route}|${last})['"]`);
        if (!webSrc.some((x) => re.test(x.text))) {
          missing.push(`pantalla ${s.route}`);
          gaps++;
        }
      }
    }
    if (f === facs[0]) {
      reqs += step.tables.length + (step.files?.length ?? 0);
      for (const t of missingTables) missing.push(`tabla ${t}`);
      for (const p of step.files ?? []) if (lay.api && !existsSync(join(root, lay.api, p))) missing.push(`${lay.api}/${p}`);
      gaps += missingTables.length + (step.files ?? []).filter((p) => lay.api && !existsSync(join(root, lay.api, p))).length;
    }
    return { id: f, done: missing.length === 0, missing, reqs, gaps };
  });
  const doneCount = facStatus.filter((x) => x.done).length;
  const started = facStatus.some((x) => x.gaps < x.reqs);
  return {
    id: step.id,
    title: step.title,
    summary: step.summary,
    module: step.module,
    status: doneCount === facStatus.length ? 'hecho' : started ? 'en-curso' : 'pendiente',
    facciones: facStatus.map(({ id, done, missing }) => ({ id, done, missing })),
    task: stepTask(root, cfg, skill, step, facStatus),
    scope: stepScope(cfg, step),
  };
}

// ── Encargo acotado ───────────────────────────────────────────────────

/** Archivos existentes dentro del alcance del paso (los que la IA recibe adjuntos). */
function existingInScope(root: string, scope: string[], cache: Map<string, Src[]>, max = 8): string[] {
  const roots = [...new Set(scope.map((g) => g.split('/**')[0]!.replace(/\/[^/]*\*[^/]*$/, '')).filter((d) => d && existsSync(join(root, d)) && statSync(join(root, d)).isDirectory()))];
  const files: string[] = [];
  for (const d of roots) {
    if (!cache.has(d)) cache.set(d, read(root, d, 200));
    // Las pruebas existentes y la carpeta test/ no se adjuntan: la IA escribe las del paso.
    for (const s of cache.get(d)!) if (inScope(s.path, scope) && !/[.-]spec\.ts$/.test(s.path) && !/\/test\//.test(s.path) && !files.includes(s.path)) files.push(s.path);
  }
  // Primero lo del propio módulo, luego esquema y rutas.
  return files.sort((a, b) => Number(/schema|routes|module\.ts$/.test(a)) - Number(/schema|routes|module\.ts$/.test(b))).slice(0, max);
}

export function stepTask(root: string, cfg: ArchitectureConfig, skill: SkillDto, step: SkillStepDto, status?: { id: string; done: boolean; missing: string[] }[]): string {
  const lay = layout(cfg);
  const facs = stepFacciones(step, lay);
  const scope = stepScope(cfg, step);
  const pending = status?.filter((s) => !s.done) ?? [];
  const label = (f: string) => (f === '_' ? 'API común' : f === 'app' ? 'la app' : (cfg.facciones?.find((x) => x.id === f)?.title ?? f));
  const lines = [
    `<!-- guardian:skill ${skill.id}/${step.id} -->`,
    `# ${skill.title} · ${step.title}`,
    '',
    step.summary,
    '',
    `Trabaja SOLO este paso. Guardian rechaza cambios fuera de estos archivos:`,
    ...scope.map((g) => `- \`${g}\``),
  ];
  const existing = existingInScope(root, scope, new Map());
  if (existing.length) lines.push('', 'Archivos actuales del paso (van adjuntos):', ...existing.map((f) => `- ${f}`));
  lines.push('', '## API');
  for (const f of facs) {
    const eps = step.endpoints.filter((e) => endpointFacciones(e, lay).includes(f));
    if (!eps.length) continue;
    const where = lay.api ? apiDirFor(lay, f, step.module) : '';
    const prefix = lay.hasFacciones && f !== '_' ? `/api/${f}` : '/api';
    lines.push(`### ${label(f)}${where ? ` · \`${where}/\`` : ''}`);
    for (const e of eps) lines.push(`- \`${e.method} ${prefix}/${e.path}\` (${e.auth === 'publico' ? 'público' : e.auth === 'sesion' ? 'con sesión' : 'con permiso'}): ${e.summary}`);
  }
  if (lay.api && lay.hasFacciones) lines.push(`Lógica y acceso a datos una sola vez en \`${lay.api}/src/modules/${step.module}/\`; los controladores de cada facción solo validan, autorizan y llaman al dominio.`);
  if (step.screens.length) {
    lines.push('', '## Pantallas');
    for (const s of step.screens) {
      const ws = (s.facciones.includes('*') ? facs : s.facciones.filter((x) => facs.includes(x))).map((f) => lay.webs.get(f) ?? lay.webs.get('app')).filter(Boolean);
      for (const w of [...new Set(ws)]) lines.push(`- \`${w}\` ruta \`/${s.route}\` — ${s.title}: ${s.summary}`);
    }
    lines.push('Siguen .guardian/design/ (tokens, patrones de componentes y referencias); responsive, accesibles y con estados de carga, vacío y error.');
  }
  if (step.tables.length) lines.push('', `## Datos\nTablas: ${step.tables.map((t) => `\`${t}\``).join(', ')} en el esquema Drizzle + su migración SQL.`);
  lines.push('', '## Seguridad (obligatorio)', ...[...step.security, ...skill.rules].map((r) => `- ${r}`));
  if (step.tests.length) lines.push('', '## Pruebas', ...step.tests.map((t) => `- ${t}`), '- Cada endpoint con su prueba, incluidas 401/403 en los protegidos.');
  if (step.acceptance.length) lines.push('', '## Criterios de aceptación', ...step.acceptance.map((a) => `- ${a}`));
  if (pending.length) lines.push('', '## Lo que Guardian aún no encuentra en el código', ...pending.map((p) => `- ${label(p.id)}: ${p.missing.join(', ')}`));
  lines.push('', 'Si no cabe en una entrega, prioriza la API y sus pruebas, y deja las pantallas en followUps de este mismo paso.');
  return lines.join('\n');
}

// ── Visión general ───────────────────────────────────────────────────

export function skillsOverview(root: string): SkillsOverviewDto {
  const cfg = readArchitecture(root);
  const installed = loadSkills(root);
  const cache = new Map<string, Src[]>();
  const skills: SkillStatusDto[] = [];
  const globals = loadGlobalSkills();
  const available = [...SKILL_CATALOG, ...globals.filter((g) => !SKILL_CATALOG.some((c) => c.id === g.id))];
  for (const base of [...installed, ...available.filter((c) => !installed.some((i) => i.id === c.id))]) {
    const isInstalled = installed.some((i) => i.id === base.id);
    const catalog = SKILL_CATALOG.find((c) => c.id === base.id);
    const origin: SkillStatusDto['origin'] = catalog ? 'guardian' : globals.some((g) => g.id === base.id) ? 'global' : 'proyecto';
    const steps = cfg && isInstalled ? base.steps.map((st) => stepStatus(root, cfg, base, st, cache)) : base.steps.map((st) => ({ id: st.id, title: st.title, summary: st.summary, module: st.module, status: 'pendiente' as const, facciones: [], task: '', scope: [] }));
    skills.push({
      id: base.id,
      title: base.title,
      summary: base.summary,
      icon: base.icon,
      installed: isInstalled,
      origin,
      global: globals.some((g) => g.id === base.id),
      custom: isInstalled && !!catalog && JSON.stringify(validSkill(JSON.parse(JSON.stringify(catalog)))) !== JSON.stringify(base),
      done: steps.filter((s) => s.status === 'hecho').length,
      total: steps.length,
      steps,
    });
  }
  return { facciones: cfg?.facciones ?? [], skills };
}

/** Estado de los skills instalados (para el avance de la construcción). */
export function installedSkillStatus(root: string, cfg: ArchitectureConfig): SkillStatusDto[] {
  const cache = new Map<string, Src[]>();
  return loadSkills(root).map((s) => {
    const steps = s.steps.map((st) => stepStatus(root, cfg, s, st, cache));
    return { id: s.id, title: s.title, summary: s.summary, icon: s.icon, installed: true, done: steps.filter((x) => x.status === 'hecho').length, total: steps.length, steps };
  });
}

export function skillStepDone(root: string, skillId: string, stepId: string): { ok: boolean; missing: string[] } {
  const cfg = readArchitecture(root);
  const skill = loadSkills(root).find((s) => s.id === skillId);
  const step = skill?.steps.find((s) => s.id === stepId);
  if (!cfg || !skill || !step) return { ok: false, missing: [`skill ${skillId}/${stepId} no instalado`] };
  const st = stepStatus(root, cfg, skill, step, new Map());
  return { ok: st.status === 'hecho', missing: st.facciones.flatMap((f) => f.missing.map((m) => `${f.id}: ${m}`)) };
}

// ── Integración con las tareas ─────────────────────────────────────────

export function parseSkillMarker(task: string): { skill: string; step: string } | undefined {
  const m = MARK_RE.exec(task);
  return m ? { skill: m[1]!, step: m[2]! } : undefined;
}

export function resolveSkillStep(root: string, task: string): { cfg: ArchitectureConfig; skill: SkillDto; step: SkillStepDto } | undefined {
  const mark = parseSkillMarker(task);
  if (!mark) return undefined;
  const cfg = readArchitecture(root);
  const skill = loadSkills(root).find((s) => s.id === mark.skill);
  const step = skill?.steps.find((s) => s.id === mark.step);
  return cfg && skill && step ? { cfg, skill, step } : undefined;
}

/** Bloque que recibe la IA cuando la tarea es un paso de un skill. */
export function skillPromptBlock(skill: SkillDto, step: SkillStepDto, scope: string[]): string {
  return [
    `## Skill de Guardian: ${skill.title} · paso «${step.title}»`,
    'Esta tarea es UN paso de un skill. Implementa exactamente lo especificado (endpoints, pantallas, datos, seguridad y pruebas), nada más.',
    `Solo puedes crear o modificar archivos que coincidan con: ${scope.join(', ')}. Cualquier otro archivo hace que Guardian rechace la propuesta.`,
    skill.controls.length ? `Controles que siempre aplican: ${skill.controls.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Validación de la propuesta de un paso: alcance y endpoints prometidos. */
export function checkSkillProposal(root: string, task: string, changes: { file: string; action?: string; content?: string }[]): Violation[] {
  const ctx = resolveSkillStep(root, task);
  if (!ctx) return [];
  const { cfg, step } = ctx;
  const scope = stepScope(cfg, step);
  const out: Violation[] = [];
  for (const c of changes) {
    if (!inScope(c.file, scope)) {
      out.push({ code: 'skill:fuera-de-alcance', file: c.file, message: `${c.file} está fuera del paso «${step.title}». Archivos permitidos: ${scope.join(', ')}. Si hace falta, déjalo en followUps.` });
    }
  }
  // Endpoints: los que la propuesta declara deben ser del paso (no inventar rutas de otros pasos).
  const lay = layout(cfg);
  const allowed = new Set(step.endpoints.map((e) => `${e.method} ${normRoute(e.path)}`));
  const declared = declaredEndpoints(changes.filter((c) => c.action !== 'delete' && c.content).map((c) => ({ path: c.file, text: c.content! })));
  const onDisk = (file: string) => {
    try {
      return new Set(declaredEndpoints([{ path: file, text: readFileSync(join(root, file), 'utf8') }]).map((d) => `${d.method} ${d.path}`));
    } catch {
      return new Set<string>();
    }
  };
  const cacheDisk = new Map<string, Set<string>>();
  for (const d of declared) {
    if (/\/(health|common)\//.test(d.file) || !lay.api || !d.file.startsWith(lay.api)) continue;
    if (!cacheDisk.has(d.file)) cacheDisk.set(d.file, onDisk(d.file));
    // Lo que ya existía en ese archivo (de pasos anteriores) no cuenta como inventado.
    if (!allowed.has(`${d.method} ${d.path}`) && !cacheDisk.get(d.file)!.has(`${d.method} ${d.path}`)) {
      out.push({ code: 'skill:endpoint-fuera', file: d.file, message: `${d.method} /${d.path} no pertenece al paso «${step.title}» (endpoints del paso: ${[...allowed].join(', ') || 'ninguno'}).` });
    }
  }
  return out;
}

// ── Skills propios: crear, editar pasos, globales, importar/exportar e IA ──

/** Skills tuyos para todos tus proyectos (fuera de los repositorios). */
export function globalSkillsDir(): string {
  return process.env.GUARDIAN_SKILLS_DIR || join(homedir(), '.guardian', 'skills');
}

export function loadGlobalSkills(): SkillDto[] {
  const dir = globalSkillsDir();
  if (!existsSync(dir)) return [];
  const out: SkillDto[] = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith('.yaml')) continue;
    try {
      const s = validSkill(parseYaml(readFileSync(join(dir, f), 'utf8')));
      if (s) out.push(s);
    } catch {
      /* ilegible: se ignora */
    }
  }
  return out;
}

/** Id legible a partir de un título («Reservas y citas» → reservas-y-citas). */
export function skillSlug(text: string): string {
  const s = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return /^[a-z]/.test(s) && s.length >= 2 ? s : `skill-${s || 'nuevo'}`.slice(0, 40);
}

const lines = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : []).map((x) => String(x).trim()).filter(Boolean);

/**
 * Normaliza y valida un skill escrito por la persona (o propuesto por la IA). Completa ids y
 * módulos que falten; falla con un mensaje claro si algo no se puede usar.
 */
export function normalizeSkillInput(raw: unknown): SkillDto {
  const r = (raw ?? {}) as Partial<SkillDto> & { steps?: Partial<SkillStepDto>[] };
  const title = String(r.title ?? '').trim().slice(0, 80);
  if (title.length < 3) throw new SkillError('El skill necesita un título (mínimo 3 letras).');
  const id = r.id && ID_RE.test(String(r.id)) ? String(r.id) : skillSlug(title);
  if (!Array.isArray(r.steps) || !r.steps.length) throw new SkillError('El skill necesita al menos un paso.');
  if (r.steps.length > 30) throw new SkillError('Máximo 30 pasos por skill.');
  const seen = new Set<string>();
  const steps = r.steps.map((st, i) => {
    const stTitle = String(st?.title ?? '').trim().slice(0, 100);
    if (stTitle.length < 3) throw new SkillError(`El paso ${i + 1} necesita un título.`);
    let sid = st?.id && ID_RE.test(String(st.id)) ? String(st.id) : skillSlug(stTitle);
    while (seen.has(sid)) sid = `${sid.slice(0, 37)}-${i + 1}`;
    seen.add(sid);
    const module = st?.module && ID_RE.test(String(st.module)) ? String(st.module) : id.slice(0, 40);
    return { ...st, id: sid, title: stTitle, summary: String(st?.summary ?? '').trim(), module, security: lines(st?.security), tests: lines(st?.tests), acceptance: lines(st?.acceptance), tables: lines(st?.tables), files: lines(st?.files).length ? lines(st?.files) : undefined };
  });
  const s = validSkill({ ...r, id, title, summary: String(r.summary ?? '').trim(), icon: r.icon || 'layers', rules: lines(r.rules), controls: lines(r.controls), steps });
  if (!s || s.steps.length !== steps.length) throw new SkillError('Algún paso tiene un módulo inválido (usa minúsculas y guiones).');
  return s;
}

function writeSkillFile(dir: string, s: SkillDto, note: string): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${s.id}.yaml`);
  if (existsSync(file)) {
    try {
      renameSync(file, `${file}.antes`);
    } catch {
      /* sin copia previa */
    }
  }
  writeFileSync(file, `# ${note}\n${stringifyYaml(s, { lineWidth: 0, aliasDuplicateObjects: false })}`);
}

/** Un skill completo (instalado, global o del catálogo) para editarlo o exportarlo. */
export function getSkill(root: string, id: string): SkillDto {
  if (!ID_RE.test(id)) throw new SkillError('Skill inválido.');
  const s = loadSkills(root).find((x) => x.id === id) ?? loadGlobalSkills().find((x) => x.id === id) ?? SKILL_CATALOG.find((x) => x.id === id);
  if (!s) throw new SkillError('No encuentro ese skill.');
  return JSON.parse(JSON.stringify(s)) as SkillDto;
}

/**
 * Crea o reemplaza un skill del proyecto (y, si pides `global`, también en tus skills para
 * todos los proyectos). `previousId` permite renombrar: el anterior se conserva como .quitado.
 */
export function saveSkill(root: string, raw: unknown, opts: { global?: boolean; previousId?: string; isNew?: boolean } = {}): SkillDto {
  const s = normalizeSkillInput(raw);
  const exists = loadSkills(root).some((x) => x.id === s.id);
  if (opts.isNew && (exists || SKILL_CATALOG.some((c) => c.id === s.id))) throw new SkillError(`Ya existe un skill «${s.id}». Cambia el título o edita el existente.`);
  writeSkillFile(skillsDir(root), s, `Skill de Guardian: ${s.title}. Va al repositorio; Guardian lo usa para guiar y verificar cada paso.`);
  if (opts.previousId && opts.previousId !== s.id && ID_RE.test(opts.previousId)) removeSkill(root, opts.previousId);
  if (opts.global) writeSkillFile(globalSkillsDir(), s, `Skill global de Guardian: ${s.title}. Disponible para todos tus proyectos.`);
  audit(root, 'project.skill-installed', s.id, { origen: opts.isNew ? 'nuevo' : 'editado', global: !!opts.global, pasos: s.steps.length });
  return s;
}

/** Guarda un skill del proyecto en tus skills globales (para usarlo en otros proyectos). */
export function shareSkillGlobally(root: string, id: string): SkillDto {
  const s = getSkill(root, id);
  writeSkillFile(globalSkillsDir(), s, `Skill global de Guardian: ${s.title}. Disponible para todos tus proyectos.`);
  return s;
}

/** Quita un skill de tus skills globales (los proyectos que ya lo tienen lo conservan). */
export function removeGlobalSkill(id: string): void {
  if (!ID_RE.test(id)) throw new SkillError('Skill inválido.');
  const file = join(globalSkillsDir(), `${id}.yaml`);
  if (existsSync(file)) renameSync(file, `${file}.quitado`);
}

/** Agrega o reemplaza un paso dentro de un skill (si es del catálogo, lo instala primero). */
export function saveSkillStep(root: string, skillId: string, rawStep: unknown, opts: { previousId?: string; index?: number } = {}): SkillDto {
  if (!loadSkills(root).some((x) => x.id === skillId)) installSkill(root, skillId);
  const s = getSkill(root, skillId);
  const step = rawStep as Partial<SkillStepDto>;
  const at = s.steps.findIndex((x) => x.id === (opts.previousId ?? step.id));
  const steps = [...s.steps];
  if (at >= 0) steps[at] = { ...steps[at]!, ...step } as SkillStepDto;
  else steps.splice(opts.index ?? steps.length, 0, { ...step, id: step.id && ID_RE.test(step.id) && !steps.some((x) => x.id === step.id) ? step.id : undefined } as SkillStepDto);
  return saveSkill(root, { ...s, steps });
}

export function removeSkillStep(root: string, skillId: string, stepId: string): SkillDto {
  const s = getSkill(root, skillId);
  if (!loadSkills(root).some((x) => x.id === skillId)) throw new SkillError('Ese skill no está en el proyecto.');
  const steps = s.steps.filter((x) => x.id !== stepId);
  if (steps.length === s.steps.length) throw new SkillError('No encuentro ese paso.');
  if (!steps.length) throw new SkillError('Es el único paso: quita el skill completo en su lugar.');
  return saveSkill(root, { ...s, steps: steps.map((x) => ({ ...x, dependsOn: x.dependsOn?.filter((d) => d !== stepId) })) });
}

/** Mueve un paso arriba o abajo. */
export function moveSkillStep(root: string, skillId: string, stepId: string, delta: -1 | 1): SkillDto {
  const s = getSkill(root, skillId);
  const i = s.steps.findIndex((x) => x.id === stepId);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= s.steps.length) return s;
  const steps = [...s.steps];
  [steps[i], steps[j]] = [steps[j]!, steps[i]!];
  return saveSkill(root, { ...s, steps });
}

/** YAML de un skill para compartirlo o llevarlo a otro proyecto. */
export function exportSkill(root: string, id: string): { file: string; yaml: string } {
  const s = getSkill(root, id);
  return { file: `${s.id}.yaml`, yaml: `# Skill de Guardian: ${s.title}\n${stringifyYaml(s, { lineWidth: 0, aliasDuplicateObjects: false })}` };
}

/** Importa un skill (YAML o JSON). Si ya hay uno con el mismo id, se reemplaza y el anterior queda como .antes. */
export function importSkill(root: string, text: string, opts: { global?: boolean } = {}): SkillDto {
  if (typeof text !== 'string' || !text.trim()) throw new SkillError('El archivo está vacío.');
  if (text.length > 400_000) throw new SkillError('El archivo es demasiado grande para un skill.');
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    throw new SkillError(`No es un YAML válido: ${(e as Error).message}`);
  }
  return saveSkill(root, raw, { global: opts.global });
}

/** Encargo para que la IA proponga un skill a partir de una descripción (no se guarda solo). */
export function skillDraftPrompt(description: string, cfg?: ArchitectureConfig): { system: string; user: string } {
  const facs = cfg?.facciones?.length ? cfg.facciones.map((f) => f.id).join(', ') : 'ninguna (una sola web y API)';
  const example = SKILL_CATALOG[0]!;
  const sample = { ...example, steps: example.steps.slice(0, 1) };
  return {
    system: [
      'Eres el diseñador de skills de Guardian IDE (Angular + NestJS + PostgreSQL).',
      'Un skill es una funcionalidad completa dividida en pasos pequeños; cada paso es una entrega que se puede construir y verificar sola: endpoints de la API, pantallas, tablas, seguridad, pruebas y criterios de aceptación.',
      'Responde SOLO con un objeto JSON (sin texto antes ni después, sin ```), con la misma forma que este ejemplo:',
      JSON.stringify(sample),
      'Reglas: ids y module en minúsculas con guiones; method GET|POST|PUT|PATCH|DELETE; auth publico|sesion|rol; path sin /api ni facción (p. ej. reservas/:id); entre 3 y 8 pasos; facciones "*" para todas o "_" para API común.',
      `Facciones del proyecto: ${facs}.`,
      'Escribe en español claro. No inventes servicios externos que la persona no mencionó.',
    ].join('\n'),
    user: `Funcionalidad que quiero: ${description.trim().slice(0, 4000)}`,
  };
}

/** Lee la respuesta de la IA y la convierte en un skill válido (sin guardarlo). */
export function parseSkillDraft(text: string): SkillDto {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new SkillError('La IA no devolvió un skill legible. Intenta describirlo con más detalle.');
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    try {
      raw = parseYaml(text.slice(start, end + 1));
    } catch {
      throw new SkillError('La IA no devolvió un skill legible. Intenta de nuevo.');
    }
  }
  return normalizeSkillInput(raw);
}
