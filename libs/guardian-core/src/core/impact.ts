import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isThirdPartyFile } from './controls.js';
import { builtinModules } from 'node:module';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { callMatches, detectClientCalls, type ClientCall } from './api-link.js';
import { detectEndpoints, isTestFile, type Endpoint } from './endpoints.js';
import { normalizePath } from './paths.js';
import type { Violation } from './types.js';

/**
 * Impacto real de un cambio en el app (y del estado actual del proyecto).
 *
 * Las verificaciones de seguridad miran cada archivo por separado; este módulo mira cómo
 * están conectados: el app cliente que llama a la API (aunque viva en otra carpeta), las
 * cabeceras que envía, los endpoints que usa, quién puede usar cada endpoint, los tipos
 * compartidos y los paquetes instalados. Nació de cambios que pasaban todas las reglas y
 * aun así tumbaban producción:
 *  - un guard nuevo (anti-bots) que exige un token que el app no envía → nadie inicia sesión;
 *  - CORS sin la cabecera X-School-Id que el app manda en cada petición → la web se cae;
 *  - un segundo módulo con las mismas rutas → la API no arranca (Fastify rechaza duplicados);
 *  - un tipo compartido «reconstruido» sin sus campos reales;
 *  - un controlador reescrito de cero con permisos más estrictos → los docentes pierden acceso;
 *  - un módulo falso que siempre devuelve una lista vacía;
 *  - código de otro framework (Angular dentro de la API) o paquetes no instalados.
 * Todo es determinista (sin IA).
 */

export interface ImpactChange {
  file: string;
  action?: string;
  content?: string;
}

/** Aviso que no bloquea pero exige aprobación reforzada (el cambio es intencional y se ve su efecto). */
export interface ImpactNote {
  code: string;
  message: string;
  file?: string;
  line?: number;
}

export interface ImpactResult {
  violations: Violation[];
  notes: ImpactNote[];
  /** Apps cliente encontradas (rutas relativas a la raíz). */
  clients: string[];
}

const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.guardian', '.angular', '.next', '.nuxt', 'android', 'ios', 'release', 'tmp', '.cache', 'www', '_descartado_guardian']);
const FRONTEND_DEPS = ['@angular/core', 'react', 'vue', 'svelte', 'next', 'nuxt', '@ionic/core', 'react-native', 'expo', 'solid-js', 'preact'];
const MAX_FILES = 4000;
/** Código generado (Prisma, OpenAPI…): no cuenta como duplicado. */
const GENERATED = /(^|\/)(generated|__generated__|gen)\//;

function listCode(dir: string, max = MAX_FILES): { file: string; content: string }[] {
  const out: { file: string; content: string }[] = [];
  const walk = (d: string): void => {
    if (out.length >= max) return;
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      if (out.length >= max) return;
      if (SKIP.has(n) || n.startsWith('.')) continue;
      const full = join(d, n);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full);
      else if (CODE.test(n) && st.size <= 400_000 && !n.endsWith('.d.ts')) {
        try {
          out.push({ file: normalizePath(relative(dir, full)), content: readFileSync(full, 'utf8') });
        } catch {
          /* ilegible */
        }
      }
    }
  };
  walk(dir);
  return out;
}

function readJson(path: string): Record<string, unknown> | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    // tsconfig.json y angular.json suelen traer comentarios y comas finales (JSONC).
    try {
      return JSON.parse(stripJsonComments(text)) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
}

/** Quita comentarios // y /* *\/ y comas finales de un JSONC, respetando el contenido de las cadenas. */
export function stripJsonComments(text: string): string {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inStr) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else out += c;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

function depsOf(pkg: Record<string, unknown> | undefined): string[] {
  if (!pkg) return [];
  return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((k) => Object.keys((pkg[k] as Record<string, string> | undefined) ?? {}));
}

/* ------------------------------------------------------------------ */
/*  Apps cliente (el app que llama a esta API, aunque esté en otra carpeta) */
/* ------------------------------------------------------------------ */

export interface ClientApp {
  /** Carpeta relativa a la raíz del proyecto (p. ej. ../module-school-app). */
  dir: string;
  files: { file: string; content: string }[];
  calls: ClientCall[];
  /** Cabeceras propias que envía (X-School-Id, Authorization…), en minúsculas. */
  headers: Set<string>;
  /** Todo el código junto, en minúsculas (para buscar si envía un campo o token). */
  text: string;
}

const CLIENT_CACHE = new Map<string, { at: number; apps: ClientApp[] }>();

function isFrontend(dir: string): boolean {
  const deps = depsOf(readJson(join(dir, 'package.json')));
  return FRONTEND_DEPS.some((d) => deps.includes(d));
}

/** Cabeceras que el código cliente pone en sus peticiones. */
export function sentHeaders(content: string): string[] {
  const out = new Set<string>();
  for (const m of content.matchAll(/['"`]((?:x-[\w-]+)|authorization|content-type|accept-language)['"`]\s*:/gi)) out.add(m[1]!.toLowerCase());
  for (const m of content.matchAll(/headers?\s*\.\s*(?:set|append)\s*\(\s*['"`]([\w-]+)['"`]/gi)) out.add(m[1]!.toLowerCase());
  for (const m of content.matchAll(/setHeaders\s*:\s*\{([^}]*)\}/g)) for (const k of m[1]!.matchAll(/['"`]?([A-Za-z][\w-]*)['"`]?\s*:/g)) if (/^(x-|authorization$|content-type$)/i.test(k[1]!)) out.add(k[1]!.toLowerCase());
  return [...out];
}

/**
 * Apps cliente de la API: carpetas hermanas (y de la carpeta padre) con un framework de
 * frontend cuyo código llama a endpoints de esta API.
 */
export function findClientApps(root: string, endpoints: { method: string; path: string }[], globalPrefix?: string): ClientApp[] {
  const key = resolve(root);
  const cached = CLIENT_CACHE.get(key);
  if (cached && Date.now() - cached.at < 60_000) return cached.apps;
  const candidates = new Set<string>();
  const add = (d: string) => {
    try {
      for (const n of readdirSync(d)) {
        const full = join(d, n);
        if (SKIP.has(n) || n.startsWith('.') || resolve(full) === key) continue;
        if (statSync(full).isDirectory() && existsSync(join(full, 'package.json'))) candidates.add(full);
      }
    } catch {
      /* sin acceso */
    }
  };
  add(root);
  for (const sub of ['apps', 'packages', 'frontend', 'web', 'client']) if (existsSync(join(root, sub))) add(join(root, sub));
  add(dirname(key));
  const apps: ClientApp[] = [];
  for (const dir of candidates) {
    if (!isFrontend(dir)) continue;
    const files = listCode(existsSync(join(dir, 'src')) ? join(dir, 'src') : dir, 3000).map((f) => ({ ...f, file: `src/${f.file}` }));
    const calls = detectClientCalls(files);
    const hits = endpoints.length ? calls.filter((c) => endpoints.some((e) => callMatches(c, e, globalPrefix))).length : 0;
    if (hits < 3 && !(endpoints.length < 5 && hits > 0)) continue;
    const headers = new Set(files.flatMap((f) => sentHeaders(f.content)));
    apps.push({ dir: normalizePath(relative(root, dir)), files, calls, headers, text: files.map((f) => f.content).join('\n').toLowerCase() });
  }
  CLIENT_CACHE.set(key, { at: Date.now(), apps });
  return apps;
}

/* ------------------------------------------------------------------ */
/*  Estructura del código de la API                                     */
/* ------------------------------------------------------------------ */

const ACCESS = /^@(\w*(?:Role|Permission|Allowed|Public|Owner|Admin|Staff|Auth|Guard|Scope|Policy|Ability|Can)\w*|UseGuards)\b/;

/** Decoradores de acceso del endpoint (los de la clase + los del método). */
export function accessOf(content: string, ep: Pick<Endpoint, 'line'>): string[] {
  const lines = content.split('\n');
  const deco: string[] = [];
  // Hacia arriba: decoradores del método hasta una línea que no lo sea.
  for (let i = ep.line - 1; i >= 0; i--) {
    const t = lines[i]!.trim();
    if (i < ep.line - 1 && !t.startsWith('@') && !t.startsWith('//') && !t.startsWith('*') && t !== '') break;
    if (t.startsWith('@')) deco.push(t);
    if (i < ep.line - 30) break;
  }
  // Hacia abajo, hasta la firma.
  for (let i = ep.line; i < lines.length && i < ep.line + 15; i++) {
    const t = lines[i]!.trim();
    if (!t.startsWith('@')) break;
    deco.push(t);
  }
  // De la clase.
  const before = lines.slice(0, ep.line - 1).join('\n');
  const cls = before.lastIndexOf('class ');
  if (cls >= 0) {
    const head = before.slice(Math.max(0, cls - 1500), cls);
    const block = head.slice(head.lastIndexOf('}') + 1);
    for (const m of block.matchAll(/^\s*(@\w+(?:\([^)]*\))?)/gm)) deco.push(`clase ${m[1]}`);
  }
  return [...new Set(deco.map((d) => d.replace(/\s+/g, ' ')).filter((d) => ACCESS.test(d.replace(/^clase /, ''))))].sort();
}

/** Campos de un tipo exportado (interface, type objeto o clase). */
export function exportedShapes(content: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const m of content.matchAll(/export\s+(?:declare\s+)?(?:abstract\s+)?(interface|class|type)\s+([A-Z]\w*)[^{=]*(?:=\s*)?\{/g)) {
    let depth = 1;
    let i = (m.index ?? 0) + m[0].length;
    const start = i;
    for (; i < content.length && depth > 0; i++) {
      const ch = content[i];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    const body = content.slice(start, i - 1);
    const fields = new Set<string>();
    let d = 0;
    for (const line of body.split('\n')) {
      if (d === 0) {
        const f = /^\s*(?:(?:public|private|protected|readonly|static|declare)\s+)*([A-Za-z_$][\w$]*)\s*[?!]?\s*:/.exec(line);
        if (f) fields.add(f[1]!);
      }
      for (const ch of line) {
        if (ch === '{') d++;
        else if (ch === '}') d = Math.max(0, d - 1);
      }
    }
    out.set(m[2]!, fields);
  }
  return out;
}

/** Clases, interfaces y tipos exportados con su línea. */
function exportedNames(content: string): { name: string; kind: string; line: number }[] {
  const out: { name: string; kind: string; line: number }[] = [];
  for (const m of content.matchAll(/^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(class|interface|type|enum)\s+([A-Z]\w*)/gm)) {
    out.push({ kind: m[1]!, name: m[2]!, line: content.slice(0, m.index).split('\n').length });
  }
  return out;
}

/** Métodos que no hacen nada real: devuelven siempre vacío o «no implementado». */
export function stubMethods(content: string): { name: string; line: number; returns: string }[] {
  const out: { name: string; line: number; returns: string }[] = [];
  const re = /^\s*(?:(?:public|private|protected|static|async|override)\s+)*([a-zA-Z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{=;]+)?\{\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(return\s+(?:\[\]|\{\}|null|undefined|Promise\.resolve\(\s*(?:\[\]|\{\}|null)?\s*\)|of\(\s*\[\]\s*\))\s*;?|throw\s+new\s+\w*(?:Error|NotImplemented\w*)\(\s*['"`]?(?:not implemented|no implementado|todo|por implementar)[^)]*\)\s*;?)\s*\}/gim;
  for (const m of content.matchAll(re)) {
    if (/^(if|for|while|switch|catch|constructor|ngOnInit|ngOnDestroy|onModuleInit|onModuleDestroy)$/.test(m[1]!)) continue;
    out.push({ name: m[1]!, line: content.slice(0, m.index).split('\n').length, returns: m[2]!.replace(/\s+/g, ' ').replace(/;$/, '') });
  }
  // Proveedores falsos: { provide: X, useValue: { find: async () => ({ rows: [], total: 0 }) } }
  for (const m of content.matchAll(/provide\s*:\s*([\w.$]+)\s*,\s*useValue\s*:\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g)) {
    const fns = [...m[2]!.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?\([^)]*\)\s*=>\s*\(?\s*(\[\]|\{\}|null|undefined|\{\s*\w+\s*:\s*\[\][^}]*\})/g)];
    if (fns.length) out.push({ name: `${m[1]}.${fns[0]![1]}`, line: content.slice(0, m.index).split('\n').length, returns: `${fns[0]![2]!.replace(/\s+/g, ' ')} (proveedor falso)` });
  }
  // Comentarios que lo admiten: «reemplazar por el repositorio real», «placeholder», «stub»…
  const lines = content.split('\n');
  lines.forEach((l, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(l) && /(reemplaza(?:r)? (?:por|con) (?:el|la|un|una)? ?(?:repositorio|implementaci[oó]n|servicio|l[oó]gica) real|replace with (?:the |a )?real|placeholder|\bstub\b|\bfake\b|implementaci[oó]n (?:falsa|temporal|vac[ií]a)|por defecto vac[ií]o|TODO:? ?implement)/i.test(l) && !out.some((o) => Math.abs(o.line - (i + 1)) <= 2)) {
      out.push({ name: `línea ${i + 1}`, line: i + 1, returns: l.trim().replace(/^(\/\/|\*|\/\*)\s*/, '').slice(0, 80) });
    }
  });
  return out;
}

/** Paquetes que importa el archivo (sin rutas relativas ni módulos de Node). */
export function importedPackages(content: string): string[] {
  const out = new Set<string>();
  const re = /(?:^|[\s;])(?:import\s+(?:type\s+)?(?:[\w*{}\s,$]+\s+from\s+)?|export\s+(?:type\s+)?[\w*{}\s,$]+\s+from\s+|require\s*\(\s*|import\s*\(\s*)['"]([^'"]+)['"]/gm;
  for (const m of content.matchAll(re)) {
    const spec = m[1]!;
    if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:') || spec.startsWith('~') || spec.startsWith('#')) continue;
    const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!;
    if (builtinModules.includes(name)) continue;
    out.add(name);
  }
  return [...out];
}

/** Paquetes declarados para un archivo: package.json desde su carpeta hacia arriba (hasta 3 niveles sobre la raíz). */
function declaredFor(root: string, file: string, cache: Map<string, Set<string>>): { deps: Set<string>; aliases: string[] } {
  const base = resolve(root);
  let dir = dirname(resolve(base, file));
  const stop = dirname(dirname(dirname(base)));
  const deps = new Set<string>();
  const aliases: string[] = [];
  while (dir.length >= stop.length) {
    const k = dir;
    let d = cache.get(k);
    if (!d) {
      d = new Set(depsOf(readJson(join(dir, 'package.json'))));
      // Alias de tsconfig (paths) y carpetas de baseUrl: no son paquetes.
      for (const ts of ['tsconfig.json', 'tsconfig.base.json', 'tsconfig.app.json']) {
        const co = (readJson(join(dir, ts))?.['compilerOptions'] ?? {}) as { paths?: Record<string, string[]>; baseUrl?: string };
        for (const p of Object.keys(co.paths ?? {})) d.add(`alias:${p.replace(/\/?\*$/, '')}`);
        if (co.baseUrl) {
          try {
            for (const n of readdirSync(resolve(dir, co.baseUrl))) d.add(`alias:${n.replace(/\.[cm]?[jt]sx?$/, '')}`);
          } catch {
            /* sin baseUrl real */
          }
        }
      }
      cache.set(k, d);
    }
    for (const x of d) (x.startsWith('alias:') ? aliases.push(x.slice(6)) : deps.add(x));
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return { deps, aliases };
}

/** ¿El paquete está instalado en algún node_modules desde la carpeta del archivo hacia arriba? */
const INSTALLED = new Map<string, boolean>();
function installed(root: string, file: string, pkg: string): boolean {
  let dir = dirname(resolve(root, file));
  const stop = dirname(dirname(dirname(resolve(root))));
  while (dir.length >= stop.length) {
    const k = `${dir}\0${pkg}`;
    let hit = INSTALLED.get(k);
    if (hit === undefined) {
      hit = existsSync(join(dir, 'node_modules', pkg, 'package.json')) || existsSync(join(dir, 'node_modules', '@types', pkg.replace(/^@/, '').replace('/', '__')));
      if (INSTALLED.size > 50_000) INSTALLED.clear();
      INSTALLED.set(k, hit);
    }
    if (hit) return true;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return false;
}

/** Paquetes que el archivo importa y no están declarados ni instalados (no compilarían). */
function missingPackages(root: string, file: string, content: string, cache: Map<string, Set<string>>): string[] {
  const { deps, aliases } = declaredFor(root, file, cache);
  return importedPackages(content).filter(
    (p) => !deps.has(p) && !deps.has(`@types/${p.replace(/^@/, '').replace('/', '__')}`) && !aliases.some((a) => a && (p === a || p.startsWith(`${a}/`) || a.startsWith(`${p}/`))) && !installed(root, file, p),
  );
}

/** CORS: lista de cabeceras permitidas si el código la fija (undefined = refleja las del navegador). */
export function corsAllowedHeaders(content: string): { headers: string[]; line: number } | undefined {
  const m = /allowedHeaders\s*:\s*(\[[^\]]*\]|['"`][^'"`]*['"`])/.exec(content);
  if (!m) return undefined;
  const raw = m[1]!;
  const headers = raw.startsWith('[') ? [...raw.matchAll(/['"`]([^'"`]+)['"`]/g)].map((x) => x[1]!.toLowerCase()) : raw.slice(1, -1).split(',').map((h) => h.trim().toLowerCase());
  return { headers: headers.filter(Boolean), line: content.slice(0, m.index).split('\n').length };
}

/** Cabeceras propias que la API lee (@Headers('x-…'), req.headers['x-…']). */
export function readHeaders(content: string): string[] {
  const out = new Set<string>();
  for (const m of content.matchAll(/@Headers\s*\(\s*['"`]([\w-]+)['"`]/g)) out.add(m[1]!.toLowerCase());
  for (const m of content.matchAll(/headers\s*(?:\?\.)?\s*\[\s*['"`]([\w-]+)['"`]\s*\]/g)) out.add(m[1]!.toLowerCase());
  for (const m of content.matchAll(/headers\s*\.\s*get\s*\(\s*['"`]([\w-]+)['"`]/g)) out.add(m[1]!.toLowerCase());
  return [...out].filter((h) => /^x-/.test(h));
}

/** Lo que un guard/middleware exige de la petición: cabeceras y campos del body que lee. */
export function guardRequirements(content: string): { headers: string[]; body: string[] } {
  const headers = new Set<string>();
  const body = new Set<string>();
  // Constantes del archivo: const TURNSTILE_HEADER = 'cf-turnstile-response'
  const consts = new Map([...content.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*(?::\s*\w+\s*)?=\s*['"`]([\w-]+)['"`]/g)].map((m) => [m[1]!, m[2]!]));
  const lines = content.split('\n');
  // Solo cuenta si falta → error: la lectura va seguida (pocas líneas) de un throw/Exception.
  const required = (index: number) => {
    const n = content.slice(0, index).split('\n').length - 1;
    const block = lines.slice(n, n + 7);
    if (!/\bthrow\b|Exception\s*\(|return\s+false\b|status\s*\(\s*4\d\d/.test(block.join('\n'))) return false;
    // const token = req.headers[...] → solo si después se comprueba «token» en un if (si falta, error).
    const v = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*[^;]*$/.exec(lines[n]!.slice(0, lines[n]!.indexOf('headers') >= 0 ? lines[n]!.indexOf('headers') : lines[n]!.indexOf('body')))?.[1];
    if (!v) return /\bif\b|\?\?\s*throw|\|\|\s*throw/.test(lines[n]!);
    return block.slice(1).some((l) => /\bif\b|\bthrow\b/.test(l) && new RegExp(`\\b${v}\\b`).test(l));
  };
  for (const m of content.matchAll(/headers\s*(?:\?\.)?\s*\[\s*(?:['"`]([\w-]+)['"`]|([A-Za-z_$][\w$]*))\s*\]|headers\s*\.\s*get\s*\(\s*(?:['"`]([\w-]+)['"`]|([A-Za-z_$][\w$]*))|@Headers\s*\(\s*['"`]([\w-]+)['"`]/g)) {
    const key = m[1] ?? m[3] ?? m[5] ?? consts.get(m[2] ?? m[4] ?? '');
    if (key && required(m.index ?? 0)) headers.add(key.toLowerCase());
  }
  for (const m of content.matchAll(/body\s*\?\.\s*([A-Za-z_$][\w$-]*)|body\s*\.\s*([A-Za-z_$][\w$]*)|body\s*(?:\?\.)?\s*\[\s*['"`]([\w-]+)['"`]\s*\]/g)) {
    const key = m[1] ?? m[2] ?? m[3];
    if (key && required(m.index ?? 0)) body.add(key);
  }
  headers.delete('authorization');
  return { headers: [...headers], body: [...body] };
}

/**
 * Cabeceras que el navegador enviará y CORS debe permitir: las que manda el app cliente; sin app
 * encontrada, las que la API lee (sin pruebas ni las de servicios externos como webhooks).
 */
function browserHeaders(clients: ClientApp[], code: { file: string; content: string }[]): Set<string> {
  if (clients.length) return new Set(clients.flatMap((c) => [...c.headers]));
  return new Set(
    code
      .filter((f) => !isTestFile(f.file))
      .flatMap((f) => readHeaders(f.content))
      .filter((h) => !/signature|webhook|telegram|hub-|connector|probe|forwarded|real-ip|request-id|frame-options|content-type-options|test/.test(h)),
  );
}

const segsOf = (p: string) => p.split('/').filter(Boolean);

const sameShape = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function keptRatio(before: string, after: string): number {
  const old = before.split('\n').map((l) => l.trim()).filter((l) => l.length > 2);
  if (!old.length) return 1;
  const now = new Set(after.split('\n').map((l) => l.trim()));
  return old.filter((l) => now.has(l)).length / old.length;
}

/* ------------------------------------------------------------------ */
/*  Impacto de una propuesta                                            */
/* ------------------------------------------------------------------ */

export interface ImpactOptions {
  /** Texto de la tarea: si pide cambiar permisos o reescribir, eso pasa a aviso (no bloquea). */
  task?: string;
  /** Apps cliente ya conocidas (pruebas); si no, se buscan junto al proyecto. */
  clients?: ClientApp[];
}

export function checkAppImpact(root: string, changes: ImpactChange[], opts: ImpactOptions = {}): ImpactResult {
  const violations: Violation[] = [];
  const notes: ImpactNote[] = [];
  const task = (opts.task ?? '').toLowerCase();
  const wantsAccess = /permis|acceso|autoriz|rol(es)?\b|role|guard|proteg|restring|owner|dueñ/.test(task);
  const wantsRewrite = /reescrib|rehacer|refactor|rewrite|desde cero|reestructur/.test(task);
  const changed = new Map(changes.map((c) => [normalizePath(c.file), c]));
  const read = (f: string): string | undefined => {
    try {
      return readFileSync(resolve(root, f), 'utf8');
    } catch {
      return undefined;
    }
  };

  // Estado del proyecto con la propuesta aplicada (solo código).
  const disk = listCode(root);
  const after = new Map(disk.map((f) => [f.file, f.content]));
  for (const [f, c] of changed) {
    if (!CODE.test(f)) continue;
    if (c.action === 'delete') after.delete(f);
    else if (c.content !== undefined) after.set(f, c.content);
  }
  const code = [...after].map(([file, content]) => ({ file, content }));
  const endpointsAfter = code.flatMap((f) => detectEndpoints(f.file, f.content));
  const endpointsBefore = disk.flatMap((f) => detectEndpoints(f.file, f.content));
  const mainFile = code.find((f) => /NestFactory\.create/.test(f.content));
  const globalPrefix = mainFile ? /setGlobalPrefix\s*\(\s*['"]([^'"]+)['"]/.exec(mainFile.content)?.[1] : undefined;
  const clients = opts.clients ?? (endpointsBefore.length ? findClientApps(root, endpointsBefore, globalPrefix) : []);
  const callersOf = (ep: Pick<Endpoint, 'method' | 'path'>) => clients.flatMap((c) => c.calls.filter((call) => callMatches(call, ep, globalPrefix)).map((call) => `${c.dir}/${call.file}:${call.line}`));
  const testCallers = (ep: Pick<Endpoint, 'method' | 'path'>) => {
    const pat = ep.path
      .split('/')
      .map((seg) => (seg.startsWith(':') ? '[^/\'"`?]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('/');
    const re = new RegExp(`${pat}(?:['"\`?]|$)`, 'm');
    return code.filter((f) => isTestFile(f.file) && re.test(f.content)).map((f) => f.file);
  };
  const pkgCache = new Map<string, Set<string>>();
  // Nombres exportados de todo el código (una vez): clase/tipo → archivos.
  const exported = new Map<string, { file: string; kind: string }[]>();
  for (const f of code) {
    if (isTestFile(f.file) || changed.has(f.file) || GENERATED.test(f.file)) continue;
    for (const n of exportedNames(f.content)) exported.set(n.name, [...(exported.get(n.name) ?? []), { file: f.file, kind: n.kind }]);
  }

  for (const [file, ch] of changed) {
    if (!CODE.test(file)) continue;
    const before = read(file);
    const now = ch.action === 'delete' ? undefined : ch.content;
    const test = isTestFile(file);

    // 1) Paquetes que no están instalados (Angular dentro de la API, express sin instalar…).
    if (now !== undefined) {
      const missing = missingPackages(root, file, now, pkgCache);
      if (missing.length) {
        violations.push({
          code: 'impacto:paquete-no-instalado',
          file,
          message: `Importa ${missing.map((p) => `"${p}"`).join(', ')}, que no está en el package.json de esta parte del app. ${missing.some((p) => p.startsWith('@angular/') || p === 'react' || p === 'vue') ? 'Es código de otro framework: no va en esta carpeta. ' : ''}No compilaría ni arrancaría: usa lo que ya está instalado o deja el cambio fuera.`,
        });
      }
    }

    // 2) Implementaciones vacías que reemplazan lógica real.
    if (now !== undefined && !test && /\.(controller|service|repository|module|adapter|provider|guard|gateway|resolver)\.[cm]?[jt]s$/.test(file)) {
      const stubs = stubMethods(now).filter((s) => !(before && stubMethods(before).some((b) => b.name === s.name)));
      if (stubs.length) {
        violations.push({
          code: 'impacto:implementacion-vacia',
          file,
          line: stubs[0]!.line,
          message: `${stubs.map((s) => `${s.name}() siempre hace «${s.returns}»`).join('; ')}. Una implementación vacía o falsa rompe en silencio a quien la usa: conecta la lógica real (busca la existente en el proyecto) o no agregues el método.`,
        });
      }
    }

    // 3) Nombres exportados que ya existen en otro archivo (un segundo AdminModule, un AuthUser «nuevo»).
    if (now !== undefined && !test) {
      const mine = exportedNames(now).filter((n) => !(before && exportedNames(before).some((b) => b.name === n.name)));
      for (const n of mine) {
        const other = (exported.get(n.name) ?? []).find((x) => x.file !== file && (x.kind === n.kind || (x.kind !== 'enum' && n.kind !== 'enum')));
        if (other) {
          violations.push({
            code: 'impacto:nombre-duplicado',
            file,
            line: n.line,
            message: `${n.name} ya existe en ${other.file}. Crear otro ${n.kind} con el mismo nombre duplica el módulo o el tipo (y el resto del app sigue usando el original): modifica ${other.file} o impórtalo desde ahí.`,
          });
        }
      }
    }

    if (before === undefined) continue;

    // 4) Campos quitados de un tipo compartido que se siguen usando.
    if (now !== undefined && !test) {
      const old = exportedShapes(before);
      const nw = exportedShapes(now);
      for (const [name, fields] of old) {
        let next = nw.get(name);
        let elsewhere = '';
        if (!next) {
          // «export type { AuthUser } from '../../auth/auth-user'»: el tipo se mudó a otro archivo.
          const re = new RegExp(`export\\s+(?:type\\s+)?\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*['"]([^'"]+)['"]`).exec(now);
          if (!re) continue;
          const target = normalizePath(join(dirname(file), re[1]!.replace(/\.js$/, '')));
          const hit = [`${target}.ts`, `${target}.tsx`, `${target}/index.ts`].find((t) => after.has(t));
          next = hit ? exportedShapes(after.get(hit)!).get(name) : undefined;
          if (!next) continue;
          elsewhere = ` (ahora lo toma de ${hit}, una versión «reconstruida»)`;
        }
        const removed = [...fields].filter((f) => !next.has(f));
        if (!removed.length) continue;
        const users = code.filter((f) => f.file !== file && new RegExp(`\\b${name}\\b`).test(f.content)).filter((f) => removed.some((r) => new RegExp(`\\.\\s*${r}\\b`).test(f.content)));
        if (users.length) {
          violations.push({
            code: 'impacto:campos-quitados',
            file,
            message: `Quitas ${removed.map((r) => `«${r}»`).join(', ')} de ${name}${elsewhere}, y ${users.length} archivo(s) que usan ${name} los leen (${users.slice(0, 5).map((u) => u.file).join(', ')}${users.length > 5 ? '…' : ''}). Mantén los campos reales del tipo; agrega, no reemplaces.`,
          });
        }
      }
    }

    // 5) Reescritura completa de un archivo existente.
    if (now !== undefined && before.split('\n').length >= 80 && keptRatio(before, now) < 0.3) {
      const msg = `Reescribe ${file} casi por completo (conserva menos del 30 % de sus líneas). Un archivo existente se cambia con ediciones puntuales; reescribirlo pierde comportamiento que otras partes del app usan.`;
      if (wantsRewrite) notes.push({ code: 'impacto:reescritura', file, message: msg });
      else violations.push({ code: 'impacto:reescritura', file, message: `${msg} Haz solo los cambios que pide la tarea.` });
    }

    // 6) Endpoints: quitados, o con acceso distinto.
    if (!test) {
      const old = detectEndpoints(file, before);
      const nw = now === undefined ? [] : detectEndpoints(file, now);
      for (const ep of old) {
        const same = nw.find((e) => e.method === ep.method && e.path === ep.path);
        if (!same) {
          const callers = callersOf(ep);
          const tests = testCallers(ep).filter((t) => !changed.has(t));
          if (callers.length || tests.length) {
            violations.push({
              code: 'impacto:endpoint-quitado',
              file,
              line: ep.line,
              message: `Quitas ${ep.method} ${ep.path} y se sigue usando: ${[...callers.slice(0, 4), ...tests.slice(0, 2)].join(', ')}. Ese uso dejaría de funcionar.`,
            });
          }
          continue;
        }
        if (now === undefined) continue;
        const a = accessOf(before, ep);
        const b = accessOf(now, same);
        if (sameShape(a, b)) continue;
        const callers = callersOf(ep);
        const msg = `Cambia quién puede usar ${ep.method} ${ep.path}: antes ${a.join(' ') || 'sin restricción propia'}; ahora ${b.join(' ') || 'sin restricción propia'}.${callers.length ? ` El app lo llama en ${callers.slice(0, 3).join(', ')}: los usuarios que hoy entran (p. ej. docentes) podrían perder el acceso.` : ''}`;
        if (wantsAccess) notes.push({ code: 'impacto:acceso', file, line: same.line, message: msg });
        else violations.push({ code: 'impacto:acceso', file, line: same.line, message: `${msg} La tarea no pide cambiar permisos: déjalos como estaban.` });
      }
    }
  }

  // 7) Rutas repetidas (una segunda definición de GET /settings): Fastify no arranca.
  const byRoute = new Map<string, Endpoint[]>();
  for (const e of endpointsAfter) {
    const k = `${e.method} ${e.path.toLowerCase()}`;
    byRoute.set(k, [...(byRoute.get(k) ?? []), e]);
  }
  for (const [route, eps] of byRoute) {
    const files = [...new Set(eps.map((e) => e.file))];
    if (files.length < 2 || !files.some((f) => changed.has(f))) continue;
    const mine = eps.find((e) => changed.has(e.file))!;
    violations.push({
      code: 'impacto:ruta-duplicada',
      file: mine.file,
      line: mine.line,
      message: `${route.split(' ')[0]} ${eps[0]!.path} quedaría definido en ${files.length} controladores (${files.join(', ')}). La API no arrancaría (Fastify rechaza rutas repetidas) o atendería el equivocado: cambia el que ya existe.`,
    });
  }

  // 8) CORS y cabeceras que el app envía o la API lee.
  for (const [file, ch] of changed) {
    if (ch.content === undefined || ch.action === 'delete') continue;
    const cors = corsAllowedHeaders(ch.content);
    if (!cors) continue;
    const needed = browserHeaders(clients, code);
    const before = read(file);
    for (const h of corsAllowedHeaders(before ?? '')?.headers ?? []) if (clients.some((c) => c.headers.has(h))) needed.add(h);
    const missing = [...needed].filter((h) => !cors.headers.includes(h) && h !== 'accept-language');
    if (missing.length) {
      violations.push({
        code: 'impacto:cors',
        file,
        line: cors.line,
        message: `La lista de cabeceras de CORS no incluye ${missing.map((h) => `«${h}»`).join(', ')}, que ${clients.length ? `el app (${clients.map((c) => c.dir).join(', ')})` : 'el código'} envía o la API lee. El navegador bloquearía esas peticiones y la web dejaría de funcionar: agrégalas o no fijes allowedHeaders.`,
      });
    }
  }

  // 9) Guards nuevos (o decoradores que los aplican, p. ej. @Turnstile('login')) que exigen algo
  //    que el app no envía: un token anti-bots sin el widget → nadie inicia sesión.
  const defOf = (name: string) => code.find((f) => new RegExp(`export\\s+(?:const|function|class|async\\s+function)\\s+${name}\\b`).test(f.content));
  const guardsIn = (text: string) => new Set([...text.matchAll(/@UseGuards\s*\(([^)]*)\)|UseGuards\s*\(([^)]*)\)/g)].flatMap((m) => (m[1] ?? m[2])!.split(',').map((x) => x.trim().replace(/^new\s+/, '').replace(/\(.*$/, '')).filter(Boolean)));
  for (const [file, ch] of changed) {
    if (ch.content === undefined || ch.action === 'delete' || isTestFile(file)) continue;
    const before = read(file);
    if (!before) continue;
    const decoBefore = new Set([...before.matchAll(/@([A-Z]\w*)\s*\(/g)].map((m) => m[1]!));
    const added = new Set([...[...ch.content.matchAll(/@([A-Z]\w*)\s*\(/g)].map((m) => m[1]!).filter((d) => !decoBefore.has(d) && !/^(Get|Post|Put|Patch|Delete|All|Body|Param|Query|Req|Res|Api\w*|HttpCode|Header|Controller|Injectable|Module)$/.test(d)), ...[...guardsIn(ch.content)].filter((g) => !guardsIn(before).has(g))]);
    for (const name of added) {
      const def = defOf(name);
      if (!def) continue;
      // El decorador puede aplicar guards (applyDecorators(UseGuards(X))): se siguen hasta su clase.
      const sources = [def.content, ...[...guardsIn(def.content)].map((g) => defOf(g)?.content ?? '')];
      if (!sources.some((x) => /canActivate|NestMiddleware|preHandler/.test(x))) continue;
      const req = sources.map(guardRequirements).reduce((a, b) => ({ headers: [...a.headers, ...b.headers], body: [...a.body, ...b.body] }), { headers: [] as string[], body: [] as string[] });
      const needs = [...new Set(req.headers)].map((h) => ({ kind: 'la cabecera', key: h })).concat([...new Set(req.body)].map((b) => ({ kind: 'el campo', key: b })));
      if (!needs.length) continue;
      const endpointsHit = (now: string) => detectEndpoints(file, now).filter((e) => accessOf(now, e).some((d) => d.includes(name)) || new RegExp(`@${name}\\b`).test(now.split('\n').slice(Math.max(0, e.line - 6), e.line + 6).join('\n')));
      const hit = endpointsHit(ch.content).map((e) => `${e.method} ${e.path}`);
      if (!clients.length) {
        notes.push({ code: 'impacto:requisito-nuevo', file, message: `${name} exige ${needs.map((n) => `${n.kind} «${n.key}»`).join(', ')}${hit.length ? ` en ${hit.slice(0, 4).join(', ')}` : ''}. No encontré el app cliente para comprobar que lo envía: verifícalo antes de desplegar.` });
        continue;
      }
      const notSent = needs.filter((n) => !clients.some((c) => c.text.includes(n.key.toLowerCase())));
      if (notSent.length) {
        violations.push({
          code: 'impacto:cliente-no-envia',
          file,
          message: `${name} exige ${notSent.map((n) => `${n.kind} «${n.key}»`).join(', ')}${hit.length ? ` en ${hit.slice(0, 5).join(', ')}${hit.length > 5 ? '…' : ''}` : ''}, y el app (${clients.map((c) => c.dir).join(', ')}) no lo envía en ninguna parte. Esas peticiones fallarían para todos (nadie podría iniciar sesión o registrarse): primero agrega el envío en el app; el requisito en la API va después.`,
        });
      }
    }
  }

  // 10) Migraciones y renombres: número ya usado en la carpeta, o un «renombre» que deja la copia.
  violations.push(...checkRenames(root, changes, task));
  // 11) Higiene: código sin conectar, IDs numéricos en una base UUID, migraciones que nadie corre,
  //     instrucciones peligrosas en documentos y pruebas de carga contra producción.
  violations.push(...checkHygiene(root, changes, code));
  violations.push(...checkEffective(root, changes, code, opts.task ?? ''));

  return { violations, notes, clients: clients.map((c) => c.dir) };
}

/** Texto comparable: sin comentarios ni espacios (dos archivos con el mismo cuerpo son copias). */
function bodyOf(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/(--|\/\/|#).*$/, '').trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * Renombrar un archivo es crear el nuevo Y borrar el original en la misma propuesta; en
 * migraciones, además, el número nuevo no puede estar usado en esa carpeta.
 */
export function checkRenames(root: string, changes: ImpactChange[], task = ''): Violation[] {
  const out: Violation[] = [];
  const renaming = /renombr|renumer|rename|mueve|mover|move\b|traslad/i.test(task);
  const deleted = new Set(changes.filter((c) => c.action === 'delete').map((c) => normalizePath(c.file)));
  const created = changes.filter((c) => c.action === 'create' && c.content !== undefined);
  const dirFiles = (dir: string): string[] => {
    try {
      return readdirSync(resolve(root, dir)).map((n) => (dir === '.' ? n : `${dir}/${n}`));
    } catch {
      return [];
    }
  };
  for (const c of created) {
    const file = normalizePath(c.file);
    const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.';
    const base = file.slice(file.lastIndexOf('/') + 1);
    const siblings = dirFiles(dir).filter((f) => f !== file && !deleted.has(f));
    const mig = /^(\d{3,})[_-].*\.sql$/.exec(base);
    if (mig) {
      const clash = [...siblings, ...created.map((x) => normalizePath(x.file)).filter((f) => f !== file && f.startsWith(`${dir}/`))].filter((f) => new RegExp(`^${mig[1]}[_-].*\\.sql$`).test(f.slice(f.lastIndexOf('/') + 1)));
      if (clash.length) {
        out.push({ code: 'impacto:migracion-numero-usado', file, message: `El número ${mig[1]} ya lo usa ${clash.map((f) => f.slice(f.lastIndexOf('/') + 1)).join(', ')} en ${dir}/: tendrías otra vez dos migraciones con el mismo número. Usa un número libre de esa carpeta.` });
      }
    }
    if (!renaming && !mig) continue;
    const body = bodyOf(c.content!);
    if (body.length < 20) continue;
    const twin = siblings.concat(changes.filter((x) => x.action === 'modify').map((x) => normalizePath(x.file))).find((f) => {
      if (deleted.has(f) || f === file) return false;
      try {
        return bodyOf(readFileSync(resolve(root, f), 'utf8')) === body;
      } catch {
        return false;
      }
    });
    if (twin) {
      out.push({ code: 'impacto:copia-sin-borrar', file, message: `${base} es una copia de ${twin} y la propuesta no borra el original. Renombrar es crear el nuevo y borrar el viejo (action "delete") en la misma propuesta; si no, ${mig ? 'la migración se aplicaría dos veces' : 'quedan dos versiones del mismo archivo'}.` });
    }
  }
  return out;
}

/**
 * Que un «hecho» proteja de verdad y no rompa nada. Lecciones de una revisión real de una app Angular:
 * alias de tsconfig reescritos a rutas relativas sin motivo, un nonce de CSP que ningún servidor
 * reemplaza, archivos _headers que el hosting no lee, scripts nuevos que no se cargan, una CSP que
 * bloquea los scripts externos de la app, la migración a medias de una clave de sesión y documentos
 * en lugar del arreglo pedido.
 */
export function checkEffective(root: string, changes: ImpactChange[], code: { file: string; content: string }[], task: string): Violation[] {
  const out: Violation[] = [];
  const read = (f: string) => {
    try {
      return readFileSync(resolve(root, f), 'utf8');
    } catch {
      return undefined;
    }
  };
  const changed = new Set(changes.map((c) => normalizePath(c.file)));
  const live = changes.filter((c) => c.action !== 'delete' && c.content !== undefined).map((c) => ({ file: normalizePath(c.file), content: c.content!, action: c.action }));

  // 1) Documentos en lugar del arreglo: un encargo de corrección que solo añade .md.
  const real = live.filter((c) => !c.file.startsWith('.guardian/'));
  if (/^\W*(adecuaci[oó]n|corrig|corrige|arregl|fix|resuelve)/i.test(task.trim()) && real.length && real.every((c) => /\.(md|txt)$/i.test(c.file))) {
    out.push({ code: 'impacto:solo-documento', file: real[0]!.file, message: 'Se pidió corregir y la propuesta solo agrega documentos. Un documento no arregla el hallazgo: cambia el código, o explica con evidencia por qué ya está resuelto (alreadyDone).' });
  }

  // 2) Alias de tsconfig reescritos a rutas relativas (mismo módulo, otra forma de importarlo).
  const aliasRe = /from\s+['"](@[\w-]+\/[^'"]+)['"]/g;
  for (const c of live) {
    if (c.action === 'create' || !/\.[cm]?tsx?$/.test(c.file)) continue;
    const before = read(c.file);
    if (!before) continue;
    const lost = [...before.matchAll(aliasRe)].map((m) => m[1]!).filter((a) => !c.content.includes(`'${a}'`) && !c.content.includes(`"${a}"`));
    const projectAlias = lost.filter((a) => !existsSync(resolve(root, 'node_modules', a.split('/').slice(0, 2).join('/'))));
    if (projectAlias.length && /from\s+['"]\.\.?\//.test(c.content)) {
      out.push({ code: 'impacto:cambio-de-alias', file: c.file, message: `Cambia imports del alias del proyecto (${projectAlias.slice(0, 2).join(', ')}) por rutas relativas. Los alias de tsconfig funcionan: deja los imports como estaban.` });
    }
  }

  // 3) Nonce de CSP fijo: un marcador que ningún servidor reemplaza no protege (todos ven el mismo valor).
  for (const c of live) {
    if (!/\.html?$/.test(c.file)) continue;
    const m = /nonce-?\s*=?\s*["']?(__[A-Z_]+__|\{\{\s*nonce\s*\}\}|NONCE_PLACEHOLDER)/i.exec(c.content) ?? /'nonce-(__[A-Z_]+__)'/.exec(c.content);
    if (!m) continue;
    const token = m[1]!;
    const replaced = code.some((f) => f.file !== c.file && f.content.includes(token) && /replace|nonce/i.test(f.content) && !/\.html?$/.test(f.file));
    if (!replaced) out.push({ code: 'impacto:csp-sin-servidor', file: c.file, message: `El nonce «${token}» no lo reemplaza ningún servidor: queda fijo y público, así que no protege contra XSS. Usa hashes de los scripts en línea, o genera el nonce en el servidor que entrega el HTML.` });
  }

  // 4) Archivos de configuración que el hosting no lee (_headers / _redirects son de Netlify o Cloudflare Pages).
  for (const c of live) {
    if (!/(^|\/)_(headers|redirects)$/.test(c.file)) continue;
    const pages = existsSync(resolve(root, 'netlify.toml')) || ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc'].some((w) => existsSync(resolve(root, w)) && /pages_build_output_dir/.test(read(w) ?? ''));
    if (!pages) out.push({ code: 'impacto:archivo-sin-efecto', file: c.file, message: `${c.file} solo lo leen Netlify y Cloudflare Pages, y el proyecto no se despliega ahí. No tendría efecto: pon las cabeceras en el servidor real (nginx, Express, el borde).` });
  }

  // 5) Scripts nuevos que no se cargan en ningún lado.
  const index = ['src/index.html', 'index.html', 'public/index.html'].map(read).filter(Boolean).join('\n');
  const angular = read('angular.json') ?? '';
  for (const c of live) {
    if (c.action !== 'create' || !/\.js$/.test(c.file) || !/(^|\/)(assets|public|static)\//.test(c.file) || isThirdPartyFile(c.file)) continue;
    const name = c.file.split('/').pop()!;
    const used = index.includes(name) || angular.includes(name) || code.some((f) => f.file !== c.file && f.content.includes(name)) || live.some((x) => x.file !== c.file && x.content.includes(name));
    if (!used) out.push({ code: 'impacto:sin-conectar', file: c.file, message: `${name} no lo carga ningún archivo (index.html, angular.json ni el código): no protege nada. Cárgalo donde corresponde o no lo crees.` });
  }

  // 6) CSP que bloquea los scripts externos que la app ya usa.
  for (const c of live) {
    if (!/\.html?$|(^|\/)_headers$|nginx|server\.[cm]?[jt]s$/.test(c.file)) continue;
    const csp = /script-src\s+([^;"'`]*(?:'[^']*'[^;"'`]*)*)/i.exec(c.content)?.[1];
    if (!csp) continue;
    const page = /\.html?$/.test(c.file) ? c.content : index;
    const hosts = [...new Set([...page.matchAll(/<script[^>]+src=["']https?:\/\/([^/"']+)/gi)].map((m) => m[1]!.toLowerCase()))];
    const missing = hosts.filter((h) => !csp.toLowerCase().includes(h) && !csp.split(/\s+/).some((t) => t.startsWith('https://*.') && h.endsWith(t.slice(10))) && !/(^|\s)(\*|https:)(\s|$)/.test(csp));
    if (missing.length) out.push({ code: 'impacto:csp-rompe', file: c.file, message: `La CSP (script-src) no permite ${missing.slice(0, 4).join(', ')}, que index.html ya carga: esos scripts dejarían de funcionar. Agrégalos a script-src o no apliques la CSP.` });
  }

  // 8) Sesión, autenticación o arranque de la app sin una prueba que confirme que sigue funcionando.
  const hasTest = live.some((c) => isTestFile(c.file));
  if (!hasTest) {
    for (const c of live) {
      if (!/\.[cm]?[jt]sx?$/.test(c.file) || isTestFile(c.file)) continue;
      const before = read(c.file) ?? '';
      const added = (re: RegExp) => re.test(c.content) && !re.test(before);
      const boot = added(/APP_INITIALIZER|provideAppInitializer|ENVIRONMENT_INITIALIZER/);
      const sessionFile = /(auth|session|token|login|interceptor|guard)/i.test(c.file);
      // Solo si cambian las líneas que guardan o leen la sesión (no cualquier edición de un archivo de auth).
      const bl = new Set(before.split('\n').map((l) => l.trim()));
      const al = new Set(c.content.split('\n').map((l) => l.trim()));
      const diff = [...[...al].filter((l) => !bl.has(l)), ...[...bl].filter((l) => !al.has(l))];
      const sessionTouch = sessionFile && diff.some((l) => /(localStorage|sessionStorage|document\.cookie|withCredentials|refreshToken|\/auth\/refresh)/.test(l));
      if (boot || sessionTouch) {
        out.push({ code: 'impacto:sesion-sin-prueba', file: c.file, message: `${boot ? 'Agrega código que corre al arrancar la app' : 'Cambia la sesión o la autenticación'} sin ninguna prueba en la propuesta. Agrega o actualiza la prueba que confirme que iniciar sesión, recargar y cerrar sesión siguen funcionando.` });
        break;
      }
    }
  }

  // 7) Migración a medias de una clave de sesión: se deja de escribir/se borra, pero otros archivos la siguen leyendo.
  const keyOps = /(localStorage|sessionStorage)\s*\.\s*(setItem|removeItem)\s*\(\s*['"]([\w.-]+)['"]/g;
  for (const c of live) {
    const before = read(c.file) ?? '';
    const removedWrite = [...before.matchAll(keyOps)].filter((m) => m[2] === 'setItem').map((m) => m[3]!).filter((k) => !c.content.includes(`setItem('${k}'`) && !c.content.includes(`setItem("${k}"`));
    const newRemove = [...c.content.matchAll(keyOps)].filter((m) => m[2] === 'removeItem').map((m) => m[3]!).filter((k) => !before.includes(`removeItem('${k}'`) && !before.includes(`removeItem("${k}"`));
    for (const k of new Set([...removedWrite, ...newRemove])) {
      const readers = code.filter((f) => !changed.has(f.file) && new RegExp(`getItem\\(\\s*['"]${k.replace(/[.]/g, '\\.')}['"]`).test(f.content)).map((f) => f.file);
      if (readers.length) out.push({ code: 'impacto:migracion-incompleta', file: c.file, message: `Deja de guardar (o borra) «${k}», pero ${readers.length} archivo(s) lo siguen leyendo (${readers.slice(0, 3).join(', ')}): la sesión se perdería. Migra todos los lectores en la misma propuesta o no cambies la clave.` });
    }
  }
  return out;
}

/** ¿Las claves primarias del proyecto son UUID? (Prisma: @default(uuid()) / @db.Uuid frente a autoincrement()). */
export function idStyle(root: string): 'uuid' | 'numeric' | undefined {
  for (const f of ['prisma/schema.prisma', 'schema.prisma']) {
    try {
      const t = readFileSync(resolve(root, f), 'utf8');
      const uuid = (t.match(/@default\((?:uuid|cuid|dbgenerated\("gen_random_uuid\(\)"\))\(?\)?\)|@db\.Uuid/g) ?? []).length;
      const num = (t.match(/@default\(autoincrement\(\)\)/g) ?? []).length;
      if (uuid || num) return uuid >= num ? 'uuid' : 'numeric';
    } catch {
      /* sin Prisma */
    }
  }
  return undefined;
}

const PROD_HOST_OK = /(^|[.-])(localhost|127\.0\.0\.1|staging|stage|stg|dev|test|qa|preview|sandbox)([.-]|$)/i;

/** Lo que una revisión humana detecta en seguida y las reglas por archivo no. */
export function checkHygiene(root: string, changes: ImpactChange[], code: { file: string; content: string }[] = []): Violation[] {
  const out: Violation[] = [];
  const prisma = existsSync(resolve(root, 'prisma', 'migrations'));
  const ids = idStyle(root);
  const changed = new Set(changes.map((c) => normalizePath(c.file)));
  const others = code.filter((f) => !changed.has(f.file));
  for (const c of changes) {
    if (c.action === 'delete' || c.content === undefined) continue;
    const file = normalizePath(c.file);
    const text = c.content;
    const test = isTestFile(file);
    // Librerías de terceros copiadas: editarlas a mano rompe la librería y se pierde al actualizarla.
    let before: string | undefined;
    try {
      before = readFileSync(resolve(root, file), 'utf8');
    } catch {
      /* archivo nuevo */
    }
    if (before !== undefined && isThirdPartyFile(file, before)) {
      out.push({ code: 'impacto:archivo-de-terceros', file, message: `${file} es una librería de terceros (minificada o empaquetada): no se edita a mano. Si tiene un fallo, actualiza la librería a una versión corregida; si el problema está en cómo la usa tu código, corrígelo en tu archivo.` });
      continue;
    }
    // Migraciones fuera del runner del proyecto.
    if (prisma && /\.sql$/i.test(file) && !/(^|\/)prisma\/migrations\/[^/]+\/migration\.sql$/.test(file) && !/(^|\/)(seeds?|fixtures?|test|tests)\//.test(file)) {
      out.push({ code: 'impacto:migracion-fuera-del-runner', file, message: `El proyecto aplica sus migraciones con Prisma: ${file} no lo ejecuta nadie (el despliegue corre «prisma migrate deploy»). Créala como prisma/migrations/<AAAAMMDDHHMMSS>_<nombre>/migration.sql y refleja el cambio en schema.prisma.` });
    }
    // Instrucciones peligrosas en documentos y scripts.
    if (/\.(md|txt|sh|ya?ml)$/i.test(file) || /runbook|readme/i.test(file)) {
      const bad = [
        [/\brm\s+(-\w+\s+)*[^\n]*\.env\b|borra(r)?\s+(el\s+)?(archivo\s+)?`?\.env|elimina(r)?\s+(el\s+)?`?\.env|delete\s+(the\s+)?\.env/i, 'borrar el .env (la API se queda sin configuración en el servidor)'],
        [/drop\s+database|drop\s+schema\s+public|prisma\s+migrate\s+reset|db\s+push\s+--force-reset|truncate\s+table/i, 'borrar o reiniciar la base de datos'],
        [/rm\s+-rf\s+(\/|~|\$HOME|\*)(\s|$)/i, 'borrar carpetas del sistema'],
        [/chmod\s+(-R\s+)?777/i, 'dar permisos 777'],
      ] as const;
      for (const [re, what] of bad) {
        const m = re.exec(text);
        if (m) out.push({ code: 'impacto:instruccion-peligrosa', file, line: text.slice(0, m.index).split('\n').length, message: `El documento indica ${what} («${m[0].trim().slice(0, 60)}»). Alguien puede seguirlo en el servidor: quítalo o limítalo a desarrollo local con una advertencia explícita.` });
      }
    }
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    // Pruebas de carga que por defecto apuntan a producción.
    if (/from\s+['"]k6(\/|['"])|require\(['"](autocannon|artillery|loadtest)['"]\)|from\s+['"](autocannon|artillery)['"]/.test(text)) {
      const urls = [...text.matchAll(/https?:\/\/([\w.-]+)/g)].map((m) => m[1]!).filter((h) => !PROD_HOST_OK.test(h) && !/example\.(com|org)$/.test(h));
      if (urls.length) out.push({ code: 'impacto:carga-a-produccion', file, message: `La prueba de carga apunta por defecto a ${[...new Set(urls)].join(', ')}, que parece producción. Una corrida por error afecta a usuarios reales: que la URL venga de una variable (sin valor por defecto) o apunte a staging/localhost.` });
    }
    if (test) continue;
    // IDs numéricos en una base con UUID.
    if (ids === 'uuid') {
      const m = /ParseIntPipe|parseInt\(\s*[\w.]*[iI]d\b|Number\(\s*[\w.]*[iI]d\s*\)|@IsInt\(\)\s*\n\s*\w*[iI]d\b|:\s*number\s*;\s*\/\/?\s*id|\b\w*Id\s*:\s*number\b/.exec(text);
      if (m) out.push({ code: 'impacto:id-numerico', file, line: text.slice(0, m.index).split('\n').length, message: `Trata un identificador como número («${m[0].trim().slice(0, 40)}»), pero las claves del proyecto son UUID (schema.prisma). Con IDs reales fallaría o bloquearía todo: usa string y ParseUUIDPipe/IsUUID.` });
    }
    // Código Nest nuevo que nadie conecta (no está en ningún módulo ni se importa).
    const isNew = c.action === 'create' || !existsSync(resolve(root, file));
    if (isNew && /@(Injectable|Controller|Module)\s*\(/.test(text)) {
      for (const m of text.matchAll(/export\s+class\s+([A-Z]\w*)/g)) {
        const name = m[1]!;
        const used = [...others, ...changes.filter((x) => normalizePath(x.file) !== file && x.content).map((x) => ({ file: x.file, content: x.content! }))].some((f) => new RegExp(`\\b${name}\\b`).test(f.content));
        if (!used) out.push({ code: 'impacto:sin-conectar', file, message: `${name} no lo registra ningún módulo ni lo importa otro archivo: sería código muerto (y si alguien lo conecta después, nadie revisó si encaja). Regístralo donde corresponde en esta misma propuesta o no lo crees.` });
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Integridad del proyecto (Adecuación)                                */
/* ------------------------------------------------------------------ */

export interface IntegrityFinding {
  code: string;
  label: string;
  message: string;
  file: string;
  line?: number;
}

/**
 * Lo mismo, sobre el estado actual: rutas repetidas, nombres duplicados, paquetes no
 * instalados, implementaciones vacías, CORS sin las cabeceras que se usan, código de otro
 * framework y llamadas del app a endpoints que no existen.
 */
export function projectIntegrity(root: string, opts: { clients?: ClientApp[] } = {}): { findings: IntegrityFinding[]; clients: string[] } {
  const code = listCode(root);
  const findings: IntegrityFinding[] = [];
  const pkgCache = new Map<string, Set<string>>();
  const eps = code.flatMap((f) => detectEndpoints(f.file, f.content));
  const mainFile = code.find((f) => /NestFactory\.create/.test(f.content));
  const globalPrefix = mainFile ? /setGlobalPrefix\s*\(\s*['"]([^'"]+)['"]/.exec(mainFile.content)?.[1] : undefined;
  const clients = opts.clients ?? (eps.length ? findClientApps(root, eps, globalPrefix) : []);

  const byRoute = new Map<string, Endpoint[]>();
  for (const e of eps) byRoute.set(`${e.method} ${e.path.toLowerCase()}`, [...(byRoute.get(`${e.method} ${e.path.toLowerCase()}`) ?? []), e]);
  for (const list of byRoute.values()) {
    const files = [...new Set(list.map((e) => e.file))];
    if (files.length < 2) continue;
    findings.push({ code: 'integridad:ruta-duplicada', label: 'Rutas definidas en dos controladores', file: list[1]!.file, line: list[1]!.line, message: `${list[0]!.method} ${list[0]!.path} está en ${files.join(' y ')}` });
  }

  const names = new Map<string, { file: string; line: number; kind: string }[]>();
  for (const f of code) {
    if (isTestFile(f.file) || GENERATED.test(f.file)) continue;
    for (const n of exportedNames(f.content)) if (n.kind === 'class' && /(Module|Controller|Service|Guard)$/.test(n.name)) names.set(n.name, [...(names.get(n.name) ?? []), { file: f.file, line: n.line, kind: n.kind }]);
  }
  for (const [name, list] of names) {
    if (list.length < 2) continue;
    findings.push({ code: 'integridad:nombre-duplicado', label: 'Módulos o servicios duplicados', file: list[1]!.file, line: list[1]!.line, message: `${name} existe en ${list.map((l) => l.file).join(' y ')}` });
  }

  for (const f of code) {
    // Librerías y plantillas de terceros copiadas (vendors, temas): sus imports no son del proyecto.
    if (isThirdPartyFile(f.file, f.content) || /(^|\/)(tests?|grunt|gulp)[\w-]*\//i.test(f.file) && /(^|\/)(vendors?|templates?|themes?)\//.test(f.file)) continue;
    const missing = missingPackages(root, f.file, f.content, pkgCache);
    if (missing.length) findings.push({ code: 'integridad:paquete-no-instalado', label: 'Código que importa paquetes no instalados', file: f.file, message: `importa ${missing.join(', ')}` });
    if (!isTestFile(f.file) && /\.(controller|service|repository|adapter|provider|guard)\.[cm]?[jt]s$/.test(f.file)) {
      for (const s of stubMethods(f.content)) findings.push({ code: 'integridad:implementacion-vacia', label: 'Métodos que siempre devuelven vacío', file: f.file, line: s.line, message: `${s.name}() → ${s.returns}` });
    }
    const cors = corsAllowedHeaders(f.content);
    if (cors) {
      const needed = browserHeaders(clients, code);
      const missingH = [...needed].filter((h) => !cors.headers.includes(h) && h !== 'accept-language');
      if (missingH.length) findings.push({ code: 'integridad:cors', label: 'CORS sin cabeceras que el app usa', file: f.file, line: cors.line, message: `faltan ${missingH.join(', ')}` });
    }
  }

  // Carpetas de otros proyectos dentro de este (copias de la API dentro del app, server/, infra/…).
  try {
    const own = basename(resolve(root));
    const siblings = new Set(readdirSync(dirname(resolve(root))).filter((n) => n !== own));
    for (const n of readdirSync(root)) {
      if (SKIP.has(n) || n.startsWith('.')) continue;
      const full = join(root, n);
      if (!statSync(full).isDirectory()) continue;
      if (siblings.has(n) || existsSync(join(full, 'package.json'))) {
        findings.push({ code: 'integridad:carpeta-ajena', label: 'Carpetas de otro proyecto dentro de este', file: n, message: siblings.has(n) ? `«${n}» tiene el nombre de un proyecto vecino: parece una copia que no le pertenece a este` : `«${n}» es otro proyecto (tiene su propio package.json) dentro de este` });
      }
    }
  } catch {
    /* sin acceso a la carpeta padre */
  }

  // Código Nest que nadie conecta (guards, servicios o módulos que ningún archivo usa).
  for (const f of code) {
    if (isTestFile(f.file) || GENERATED.test(f.file) || !/@(Injectable|Module)\s*\(/.test(f.content)) continue;
    for (const m of f.content.matchAll(/export\s+class\s+([A-Z]\w*)/g)) {
      const re = new RegExp(`\\b${m[1]}\\b`);
      if (!code.some((o) => o.file !== f.file && re.test(o.content))) findings.push({ code: 'integridad:sin-conectar', label: 'Código que nadie usa (sin conectar)', file: f.file, message: `${m[1]} no lo usa ningún otro archivo` });
    }
  }

  // Llamadas del app a endpoints que no existen en la API (solo las que usan la misma URL base
  // que las llamadas que sí encuentran su endpoint: otras bases pueden ser otros servicios).
  if (eps.length) {
    for (const c of clients) {
      const bases = new Set(c.calls.filter((call) => eps.some((e) => callMatches(call, e, globalPrefix))).map((call) => call.base ?? ''));
      for (const call of c.calls) {
        if (!bases.has(call.base ?? '') || segsOf(call.path).length < 2) continue;
        if (eps.some((e) => callMatches(call, e, globalPrefix))) continue;
        findings.push({ code: 'integridad:llamada-sin-endpoint', label: 'El app llama a endpoints que la API no tiene', file: `${c.dir}/${call.file}`, line: call.line, message: `${call.method} ${call.path}` });
      }
    }
  }
  return { findings, clients: clients.map((c) => c.dir) };
}

/** Peso en la puntuación: lo que impide arrancar o usar el app pesa más que el resto. */
export const INTEGRITY_BLOCKING = new Set(['integridad:ruta-duplicada', 'integridad:nombre-duplicado', 'integridad:paquete-no-instalado', 'integridad:cors']);

export function clientAppsLabel(dirs: string[]): string {
  return dirs.length ? dirs.map((d) => basename(d) || d).join(', ') : 'ninguno';
}
