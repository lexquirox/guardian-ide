import { basename, extname } from 'node:path';
import { normalizePath } from './paths.js';
import type { GuardianProject } from './types.js';
import { forEachCodeFile, resolveInside } from './workspace.js';

/**
 * «Analizar con Guardian» sobre un fragmento seleccionado en el editor: antes de preguntarle a
 * la IA, Guardian busca en el proyecto (sin IA, determinista) con qué se relaciona ese código:
 * qué declara, dónde se usa, qué usa, quién importa el archivo, qué endpoints define y qué
 * pruebas lo tocan. La IA recibe esos datos reales y no tiene que adivinar el impacto.
 */

export interface SelectionHit {
  path: string;
  line: number;
  text: string;
}

export interface SelectionSymbol {
  name: string;
  kind: 'función' | 'clase' | 'método' | 'constante' | 'tipo' | 'interfaz' | 'enum' | 'variable';
  /** Línea en el archivo. */
  line: number;
}

export interface SelectionRelations {
  file: string;
  startLine: number;
  endLine: number;
  /** Lo que el fragmento declara. */
  declared: SelectionSymbol[];
  /** Dónde se usa cada cosa declarada (fuera del fragmento). */
  usedBy: { name: string; total: number; hits: SelectionHit[] }[];
  /** Funciones o clases del proyecto que el fragmento usa y dónde están definidas. */
  uses: { name: string; definedAt?: SelectionHit }[];
  /** Archivos que importan el archivo del fragmento. */
  importers: SelectionHit[];
  /** Endpoints que el fragmento define (decoradores o rutas). */
  endpoints: string[];
  /** Pruebas que mencionan algo del fragmento. */
  tests: SelectionHit[];
  /** Se recorrió todo el proyecto o se cortó por tamaño. */
  partial: boolean;
}

const KEYWORDS = new Set(
  'if for while switch catch return function class const let var new typeof await async import export from default else case break continue throw try finally this super void delete in of instanceof yield static public private protected readonly constructor get set true false null undefined require console Promise Array Object String Number Boolean Date Math JSON Error Map Set RegExp Symbol parseInt parseFloat setTimeout clearTimeout setInterval clearInterval describe it test expect beforeEach afterEach beforeAll afterAll print len range str int dict list self def elif pass lambda with not and or is None True False'.split(
    ' ',
  ),
);
/** Nombres tan comunes que buscarlos da ruido. */
const NOISY = new Set('get set put post patch delete id data value item items result res req next error err key name type map filter find push length then catch emit init run start stop open close load save update create remove add list index main handle use call apply bind toString log info warn debug'.split(' '));

const DECLS: Array<[RegExp, SelectionSymbol['kind']]> = [
  [/\b(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g, 'función'],
  [/\b(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g, 'clase'],
  [/\b(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/g, 'interfaz'],
  [/\b(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^=]*>)?\s*=/g, 'tipo'],
  [/\b(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/g, 'enum'],
  [/\b(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g, 'función'],
  [/\b(?:export\s+)?const\s+([A-Z][A-Z0-9_]{2,})\s*(?::[^=]+)?=/g, 'constante'],
  [/\b(?:export\s+)(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g, 'variable'],
  // Métodos de clase: «async nombre(…) {», «private nombre(…): T {»
  [/^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|private|protected|static|readonly|async|override)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::\s*[^{=;]+)?\{/gm, 'método'],
  // Python / PHP
  [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/gm, 'función'],
  [/\bpublic\s+function\s+([A-Za-z_]\w*)|\bfunction\s+([A-Za-z_]\w*)\s*\(/g, 'función'],
];

const ROUTE_DECORATOR = /@(Get|Post|Put|Patch|Delete|All|Options|Head)\s*\(\s*(?:['"`]([^'"`]*)['"`])?/g;
const CONTROLLER = /@Controller\s*\(\s*(?:['"`]([^'"`]*)['"`]|\{[^}]*path\s*:\s*['"`]([^'"`]*)['"`])?/;
const EXPRESS_ROUTE = /\b(?:app|router|server|fastify|api)\s*\.\s*(get|post|put|patch|delete|all)\s*\(\s*['"`]([^'"`]+)['"`]/gi;
const CALL = /(?<![\w$.])(?:new\s+)?([A-Za-z_$][\w$]*)\s*(?:<[^>()]*>)?\s*\(|\.\s*([A-Za-z_$][\w$]*)\s*\(/g;
const TEST_FILE = /(?:^|\/)(?:test|tests|__tests__|e2e|spec)\/|\.(?:spec|test|e2e-spec|e2e)\.[cm]?[jt]sx?$|(?:^|\/)test_[\w-]+\.py$/i;

function lineOf(text: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Lo que declara el fragmento (nombres únicos, en orden). */
export function declaredIn(text: string, startLine = 1): SelectionSymbol[] {
  const out = new Map<string, SelectionSymbol>();
  for (const [re, kind] of DECLS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const name = m[1] ?? m[2];
      if (!name || KEYWORDS.has(name) || out.has(name)) continue;
      out.set(name, { name, kind, line: startLine + lineOf(text, (m.index ?? 0) + m[0].lastIndexOf(name)) - 1 });
    }
  }
  return [...out.values()].sort((a, b) => a.line - b.line);
}

/** Endpoints que define el fragmento (con el prefijo del controlador si está en el archivo). */
export function endpointsIn(text: string, fileContent = ''): string[] {
  const ctrl = CONTROLLER.exec(fileContent);
  const prefix = (ctrl?.[1] ?? ctrl?.[2] ?? '').replace(/^\/+|\/+$/g, '');
  const out = new Set<string>();
  for (const m of text.matchAll(ROUTE_DECORATOR)) {
    const path = [prefix, (m[2] ?? '').replace(/^\/+|\/+$/g, '')].filter(Boolean).join('/');
    out.add(`${m[1]!.toUpperCase()} /${path}`);
  }
  for (const m of text.matchAll(EXPRESS_ROUTE)) out.add(`${m[1]!.toUpperCase()} ${m[2]}`);
  return [...out];
}

/** Funciones o clases que el fragmento llama (sin las que él mismo declara). */
export function callsIn(text: string, declared: Set<string>): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(CALL)) {
    const name = m[1] ?? m[2];
    if (!name || name.length < 3 || KEYWORDS.has(name) || NOISY.has(name) || declared.has(name)) continue;
    out.add(name);
  }
  return [...out].slice(0, 20);
}

/**
 * Busca en el proyecto las relaciones del fragmento. `fileContent` es el archivo completo (para
 * el prefijo del controlador); `startLine` es la primera línea del fragmento en el archivo.
 */
export function selectionRelations(project: GuardianProject, file: string, text: string, startLine: number, fileContent = ''): SelectionRelations {
  const { rel } = resolveInside(project.root, file);
  const endLine = startLine + text.split('\n').length - 1;
  const declared = declaredIn(text, startLine);
  const declaredNames = declared.map((d) => d.name).filter((n) => n.length >= 3 && !NOISY.has(n));
  const calls = callsIn(text, new Set(declared.map((d) => d.name)));
  const names = [...new Set([...declaredNames, ...calls])].slice(0, 30);

  const usedBy = new Map<string, { name: string; total: number; hits: SelectionHit[] }>(declaredNames.map((n) => [n, { name: n, total: 0, hits: [] }]));
  const definedAt = new Map<string, SelectionHit>();
  const importers: SelectionHit[] = [];
  const tests: SelectionHit[] = [];
  const testSeen = new Set<string>();

  // Cómo se importa el archivo: «from './x/nombre'», «require('../nombre')», «import x.nombre».
  const stem = basename(rel, extname(rel));
  const importRe = stem && stem !== 'index' ? new RegExp(`(?:from\\s+|require\\(\\s*|import\\(\\s*|import\\s+)['"\`][^'"\`]*\\b${escape(stem)}(?:\\.[cm]?[jt]sx?)?['"\`]`) : undefined;
  const nameRe = names.length ? new RegExp(`(?<![\\w$])(${names.map(escape).join('|')})(?![\\w$])`, 'g') : undefined;
  const defRe = (n: string) => new RegExp(`(?:function\\s*\\*?\\s*${escape(n)}\\b|class\\s+${escape(n)}\\b|(?:const|let|var)\\s+${escape(n)}\\s*[:=]|^\\s*(?:(?:public|private|protected|static|async|override)\\s+)*${escape(n)}\\s*(?:<[^>]*>)?\\s*\\([^)]*\\)\\s*(?::[^{=;]+)?\\{|def\\s+${escape(n)}\\b)`);
  const callSet = new Set(calls);
  let files = 0;

  forEachCodeFile(project, (path, content) => {
    files++;
    const isSelf = normalizePath(path) === normalizePath(rel);
    const isTest = TEST_FILE.test(path);
    const lines = content.split('\n');
    if (importRe && !isSelf && importRe.test(content)) {
      const i = lines.findIndex((l) => importRe.test(l));
      if (i >= 0 && importers.length < 30) importers.push({ path, line: i + 1, text: lines[i]!.trim().slice(0, 200) });
      if (isTest && !testSeen.has(path) && tests.length < 20) {
        testSeen.add(path);
        tests.push({ path, line: i + 1, text: lines[i]!.trim().slice(0, 200) });
      }
    }
    if (!nameRe || !nameRe.test(content)) return;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      nameRe.lastIndex = 0;
      const found = new Set<string>();
      for (const m of line.matchAll(nameRe)) found.add(m[1]!);
      if (!found.size) continue;
      const n = i + 1;
      const inSelection = isSelf && n >= startLine && n <= endLine;
      for (const name of found) {
        const hit = { path, line: n, text: line.trim().slice(0, 200) };
        if (callSet.has(name) && !definedAt.has(name) && !inSelection && defRe(name).test(line)) definedAt.set(name, hit);
        const u = usedBy.get(name);
        if (u && !inSelection && !defRe(name).test(line)) {
          u.total++;
          if (u.hits.length < 12) u.hits.push(hit);
          if (isTest && !testSeen.has(path) && tests.length < 20) {
            testSeen.add(path);
            tests.push(hit);
          }
        }
      }
    }
  });

  return {
    file: rel,
    startLine,
    endLine,
    declared,
    usedBy: [...usedBy.values()],
    uses: calls.map((name) => ({ name, definedAt: definedAt.get(name) })).filter((u) => u.definedAt),
    importers,
    endpoints: endpointsIn(text, fileContent),
    tests,
    partial: files >= 6000,
  };
}

/** Texto para el chat: el pedido y lo que Guardian encontró (con rutas, para que se adjunten). */
export function selectionPrompt(r: SelectionRelations): string {
  const where = `${r.file} (líneas ${r.startLine}–${r.endLine})`;
  const out: string[] = [
    `Analiza el fragmento seleccionado de ${where}:`,
    '1. Qué hace y cuál es su función dentro de la app.',
    '2. Con qué se relaciona en el proyecto (quién lo usa, qué usa, datos y endpoints).',
    '3. Qué impacta si lo cambio o lo borro, y los riesgos (seguridad, datos, contratos de la API).',
    '4. Qué probar después de tocarlo. No cambies archivos.',
    '',
    'Esto encontró Guardian en el proyecto (búsqueda real, sin IA):',
  ];
  const fmt = (h: SelectionHit) => `${h.path}:${h.line}`;
  if (r.declared.length) out.push(`- Declara: ${r.declared.map((d) => `${d.name} (${d.kind}, l. ${d.line})`).join(', ')}`);
  for (const u of r.usedBy) {
    if (!u.total) out.push(`- ${u.name}: no se usa en otro lugar del proyecto.`);
    else out.push(`- ${u.name} se usa en ${u.total} lugar(es): ${u.hits.slice(0, 8).map(fmt).join(', ')}${u.total > 8 ? '…' : ''}`);
  }
  if (r.uses.length) out.push(`- Usa: ${r.uses.slice(0, 10).map((u) => `${u.name} (${fmt(u.definedAt!)})`).join(', ')}`);
  if (r.endpoints.length) out.push(`- Endpoints: ${r.endpoints.join(', ')}`);
  if (r.importers.length) out.push(`- Importan ${r.file}: ${r.importers.slice(0, 10).map(fmt).join(', ')}${r.importers.length > 10 ? '…' : ''}`);
  out.push(r.tests.length ? `- Pruebas relacionadas: ${r.tests.slice(0, 8).map(fmt).join(', ')}` : '- Pruebas relacionadas: ninguna encontrada.');
  if (r.partial) out.push('- (El proyecto es grande: la búsqueda se cortó; puede haber más usos.)');
  return out.join('\n');
}
