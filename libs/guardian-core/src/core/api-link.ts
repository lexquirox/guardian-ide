import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { readArchitecture, type ArchitectureConfig } from './architecture.js';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import { backendOverview, listSources } from './data-model.js';
import { isTestFile, normalizeRoute } from './endpoints.js';
import { normalizePath } from './paths.js';
import { defaultRunApp, findRunApps } from './run-apps.js';

/**
 * API conectada al app.
 *
 * Muchas apps que Guardian revisa NO traen su propia API: llaman a un backend que vive
 * en otra carpeta (otro repositorio) o en un servidor. Este módulo:
 *  1. Detecta a dónde llama el app: URLs base (environment, .env, proxy) y cada llamada
 *     HttpClient / fetch / axios con su método y ruta.
 *  2. Guarda las fuentes de la API en `.guardian/api.yaml` (una carpeta local o una URL;
 *     nunca credenciales: las URLs con usuario:clave se rechazan).
 *  3. Lee los endpoints de cada fuente (código NestJS/Express de la carpeta, o el
 *     documento OpenAPI de la URL) y cruza cada llamada del app con su endpoint.
 * La carpeta vinculada se ejecuta como un proceso propio junto al app (desktop/main.ts).
 */

export type ApiLinkKind = 'folder' | 'url';

export interface ApiLink {
  id: string;
  kind: ApiLinkKind;
  name: string;
  /** Carpeta: relativa a la raíz del proyecto cuando se puede (p. ej. ../mi-api), o absoluta. */
  path?: string;
  /** URL base del servidor (sin credenciales). */
  url?: string;
  /** Script con el que se levanta la API vinculada (start:dev, dev…). */
  script?: string;
  addedAt: string;
}

export interface ApiBase {
  /** Nombre de la variable o del contexto del proxy (apiUrl, API_URL, /api). */
  key: string;
  value: string;
  kind: 'environment' | 'env' | 'proxy' | 'config';
  file: string;
  line: number;
  /** Puerto local al que apunta (localhost:3000 → 3000). */
  port?: number;
}

export interface ClientCall {
  method: string;
  /** Ruta normalizada (los ${…} intermedios quedan como :p). */
  path: string;
  /** Expresión de la URL base usada (environment.apiUrl, this.baseUrl…). */
  base?: string;
  file: string;
  line: number;
}

export interface ApiSourceEndpoint {
  method: string;
  path: string;
  protected: boolean;
  file?: string;
  line?: number;
}

export interface ApiSource {
  /** 'propia' = la API está dentro del proyecto. */
  id: string;
  kind: 'propia' | ApiLinkKind;
  name: string;
  /** Carpeta (como se guardó) o URL. */
  location: string;
  /** Ruta absoluta de la carpeta (solo carpetas). */
  dir?: string;
  globalPrefix?: string;
  port?: number;
  scripts?: string[];
  script?: string;
  hasNodeModules?: boolean;
  docsUrl?: string;
  endpoints: ApiSourceEndpoint[];
  error?: string;
}

export type CallStatus = 'ok' | 'falta' | 'sin-api';

export interface ApiCallMatch extends ClientCall {
  status: CallStatus;
  source?: string;
  endpoint?: ApiSourceEndpoint;
}

export interface ApiSuggestion {
  /** Ruta tal como se guardaría (relativa a la raíz si es posible). */
  path: string;
  name: string;
  reason: string;
  port?: number;
  /** Está dentro del proyecto abierto. */
  inside: boolean;
}

export interface ApiLinksOverview {
  /** App cuyas llamadas se analizaron (ruta relativa). */
  app: string;
  ownApi: boolean;
  bases: ApiBase[];
  links: ApiLink[];
  sources: ApiSource[];
  calls: ApiCallMatch[];
  unused: (ApiSourceEndpoint & { source: string })[];
  suggestions: ApiSuggestion[];
  totals: { calls: number; ok: number; missing: number; unused: number };
}

export class ApiLinkError extends Error {}

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
const RECEIVER = /(?:http|httpclient|api|axios|client|request|ky|fetcher|instance|service|\$http|backend|rest)$/i;
const API_DEPS = ['@nestjs/core', 'express', 'fastify', 'koa', 'hono', '@hapi/hapi', 'restify', 'h3'];

/* ------------------------------------------------------------------ */
/*  Configuración (.guardian/api.yaml)                                  */
/* ------------------------------------------------------------------ */

export function apiLinksFile(root: string): string {
  return join(root, '.guardian', 'api.yaml');
}

export function readApiLinks(root: string): ApiLink[] {
  const file = apiLinksFile(root);
  if (!existsSync(file)) return [];
  try {
    const doc = parseYaml(readFileSync(file, 'utf8')) as { links?: Partial<ApiLink>[] } | null;
    return (doc?.links ?? [])
      .filter((l): l is ApiLink => !!l && typeof l.id === 'string' && (l.kind === 'folder' ? typeof l.path === 'string' : l.kind === 'url' && typeof l.url === 'string'))
      .map((l) => ({ id: l.id, kind: l.kind, name: String(l.name ?? l.id), path: l.path, url: l.url, script: typeof l.script === 'string' ? l.script : undefined, addedAt: String(l.addedAt ?? '') }));
  } catch {
    return [];
  }
}

function writeLinks(root: string, links: ApiLink[]): void {
  const file = apiLinksFile(root);
  mkdirSync(dirname(file), { recursive: true });
  const clean = links.map((l) => Object.fromEntries(Object.entries(l).filter(([, v]) => v !== undefined && v !== '')));
  writeFileSync(file, `# API que usa el app (carpetas locales o URLs). Sin credenciales: van al Llavero.\n${stringifyYaml({ version: 1, links: clean })}`);
}

function slug(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'api';
}

/** URL base segura: http(s), sin usuario:clave, sin query ni fragmento. */
export function cleanApiUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new ApiLinkError('La URL no es válida (ejemplo: http://localhost:3000/api).');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ApiLinkError('Solo se admiten URLs http o https.');
  if (u.username || u.password) throw new ApiLinkError('La URL no puede llevar usuario ni contraseña. Las credenciales van al Llavero, nunca en la configuración.');
  if (u.search || u.hash) throw new ApiLinkError('Quita los parámetros (?…) de la URL: pueden llevar llaves o tokens.');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

/** Resuelve la carpeta de un vínculo (relativa a la raíz o absoluta). */
export function apiLinkDir(root: string, link: Pick<ApiLink, 'path'>): string {
  const p = link.path ?? '';
  return isAbsolute(p) ? resolve(p) : resolve(root, p);
}

function storedPath(root: string, abs: string): string {
  const rel = relative(resolve(root), abs).split(sep).join('/');
  // Dentro del proyecto o hermana (../mi-api): relativa y portable. Más lejos: absoluta.
  return !rel ? '.' : rel.split('/').filter((s) => s === '..').length <= 2 ? rel : abs;
}

export interface NewApiLink {
  kind: ApiLinkKind;
  /** Carpeta (absoluta o relativa a la raíz). */
  path?: string;
  url?: string;
  name?: string;
  script?: string;
}

export function addApiLink(root: string, input: NewApiLink): ApiLink {
  const links = readApiLinks(root);
  let link: ApiLink;
  if (input.kind === 'folder') {
    if (!input.path) throw new ApiLinkError('Elige la carpeta de la API.');
    const abs = isAbsolute(input.path) ? resolve(input.path) : resolve(root, input.path);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new ApiLinkError('Esa carpeta no existe.');
    if (!existsSync(join(abs, 'package.json'))) throw new ApiLinkError('La carpeta no tiene package.json: elige la carpeta raíz de la API.');
    if (abs === resolve(root)) throw new ApiLinkError('Esa es la carpeta del proyecto abierto. Elige la carpeta de la API.');
    const path = storedPath(root, abs);
    const dup = links.find((l) => l.kind === 'folder' && apiLinkDir(root, l) === abs);
    if (dup) throw new ApiLinkError(`Esa carpeta ya está conectada como «${dup.name}».`);
    const name = input.name?.trim() || pkgName(abs) || basename(abs);
    link = { id: uniqueId(links, slug(name)), kind: 'folder', name, path, script: input.script ?? defaultApiScript(abs), addedAt: new Date().toISOString() };
  } else {
    const url = cleanApiUrl(input.url ?? '');
    if (links.some((l) => l.kind === 'url' && l.url === url)) throw new ApiLinkError('Esa URL ya está conectada.');
    const name = input.name?.trim() || new URL(url).host;
    link = { id: uniqueId(links, slug(name)), kind: 'url', name, url, addedAt: new Date().toISOString() };
  }
  writeLinks(root, [...links, link]);
  audit(root, 'api.linked', { id: link.id, kind: link.kind, location: link.path ?? link.url });
  return link;
}

export function removeApiLink(root: string, id: string): void {
  const links = readApiLinks(root);
  if (!links.some((l) => l.id === id)) throw new ApiLinkError('Esa API ya no está conectada.');
  writeLinks(root, links.filter((l) => l.id !== id));
  audit(root, 'api.unlinked', { id });
}

export function setApiLinkScript(root: string, id: string, script: string): ApiLink {
  const links = readApiLinks(root);
  const link = links.find((l) => l.id === id);
  if (!link || link.kind !== 'folder') throw new ApiLinkError('Esa API no es una carpeta conectada.');
  if (!Object.keys(pkgOf(apiLinkDir(root, link))?.scripts ?? {}).includes(script)) throw new ApiLinkError(`El script «${script}» no existe en la API.`);
  link.script = script;
  writeLinks(root, links);
  return link;
}

function uniqueId(links: ApiLink[], base: string): string {
  let id = base;
  for (let i = 2; links.some((l) => l.id === id); i++) id = `${base}-${i}`;
  return id;
}

function audit(root: string, type: 'api.linked' | 'api.unlinked', data: Record<string, unknown>): void {
  try {
    new AuditLog(auditFile(root)).append(type, 'api', data);
  } catch {
    /* la auditoría no debe impedir conectar */
  }
}

type Pkg = { name?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
function pkgOf(dir: string): Pkg | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Pkg;
  } catch {
    return undefined;
  }
}
function pkgName(dir: string): string | undefined {
  return pkgOf(dir)?.name;
}
function isApiPkg(pkg: Pkg | undefined): boolean {
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  return API_DEPS.some((d) => d in deps);
}

/** Script para levantar una API: start:dev (Nest), dev, start… */
export function defaultApiScript(dir: string): string | undefined {
  const scripts = Object.keys(pkgOf(dir)?.scripts ?? {});
  return ['start:dev', 'dev', 'serve', 'start', 'start:debug'].find((s) => scripts.includes(s)) ?? scripts.find((s) => /^(dev|start|serve)/.test(s));
}

/** Puerto en el que escucha una API (main.ts listen(3000), PORT en .env.example). */
export function apiPortOf(dir: string): number | undefined {
  for (const f of ['src/main.ts', 'src/main.js', 'src/server.ts', 'src/index.ts', 'src/app.ts', 'server.js', 'index.js', 'app.js']) {
    try {
      const txt = readFileSync(join(dir, f), 'utf8');
      const m = /\.listen\(\s*(?:[\w.]+\s*(?:\?\?|\|\|)\s*)?['"]?(\d{4,5})/.exec(txt) ?? /\bPORT\b[^\n;]*?(?:\?\?|\|\|)\s*['"]?(\d{4,5})/.exec(txt);
      if (m) return Number(m[1]);
    } catch {
      /* siguiente */
    }
  }
  for (const f of ['.env.example', '.env.sample', '.env.template']) {
    try {
      const m = /^\s*PORT\s*=\s*(\d{4,5})\s*$/m.exec(readFileSync(join(dir, f), 'utf8'));
      if (m) return Number(m[1]);
    } catch {
      /* siguiente */
    }
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/*  A dónde llama el app                                                */
/* ------------------------------------------------------------------ */

function lineAt(text: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function portOf(value: string): number | undefined {
  const m = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})/i.exec(value);
  return m ? Number(m[1]) : undefined;
}

/** Valor sin credenciales: usuario:clave y la query se ocultan. */
function safeUrl(v: string): string {
  return v.replace(/\/\/[^/@\s]+@/, '//').replace(/\?.*$/, '');
}

function readText(file: string, max = 400_000): string | undefined {
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > max) return undefined;
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

const BASE_KEY = /([\w$]*(?:api|backend|server|base|host|endpoint|graphql)[\w$]*)\s*[:=]\s*(['"`])((?:https?:\/\/|\/)[^'"`\s]*)\2/gi;

/**
 * URLs base del app: environments de Angular, .env* (solo variables de URL de la API y su
 * valor sin credenciales), proxy.conf de Angular y el proxy de Vite.
 */
export function detectApiBases(root: string, appPath = '.'): ApiBase[] {
  const dir = join(root, appPath);
  const out: ApiBase[] = [];
  const add = (b: ApiBase) => {
    if (!out.some((x) => x.key === b.key && x.value === b.value && x.file === b.file)) out.push(b);
  };
  const rel = (f: string) => normalizePath(relative(root, f));
  // environments (Angular) y archivos de configuración típicos.
  const envDirs = ['src/environments', 'src/environment', 'environments', 'src/config', 'src/app/config', 'config'];
  const files: string[] = [];
  for (const d of envDirs) {
    try {
      for (const n of readdirSync(join(dir, d))) if (/\.[cm]?[jt]s$/.test(n) && !isTestFile(n)) files.push(join(dir, d, n));
    } catch {
      /* no existe */
    }
  }
  for (const n of ['src/environment.ts', 'src/app/app.config.ts', 'src/config.ts', 'src/api.ts', 'src/lib/api.ts', 'src/services/api.ts', 'src/app/core/api.ts']) if (existsSync(join(dir, n))) files.push(join(dir, n));
  for (const f of files) {
    const txt = readText(f);
    if (!txt) continue;
    for (const m of txt.matchAll(BASE_KEY)) {
      const value = safeUrl(m[3]!);
      if (value === '/' || /\.(png|svg|jpe?g|json|css|ico)$/i.test(value)) continue;
      add({ key: m[1]!, value, kind: /environment/.test(f) ? 'environment' : 'config', file: rel(f), line: lineAt(txt, m.index ?? 0), port: portOf(value) });
    }
  }
  // .env*: solo variables de URL de la API (nunca otros valores).
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => /^\.env(\.|$)/.test(n));
  } catch {
    /* sin carpeta */
  }
  for (const n of names) {
    const txt = readText(join(dir, n), 100_000);
    if (!txt) continue;
    txt.split(/\r?\n/).forEach((l, i) => {
      const m = /^\s*(?:export\s+)?([A-Z0-9_]*(?:API|BACKEND|SERVER|BASE)[A-Z0-9_]*(?:URL|URI|HOST|ENDPOINT|BASE)[A-Z0-9_]*)\s*=\s*['"]?(https?:\/\/[^\s'"#]+)/i.exec(l);
      if (m) add({ key: m[1]!, value: safeUrl(m[2]!), kind: 'env', file: rel(join(dir, n)), line: i + 1, port: portOf(m[2]!) });
    });
  }
  // proxy.conf.json / .js (Angular CLI)
  for (const n of ['proxy.conf.json', 'src/proxy.conf.json', 'proxy.config.json', 'proxy.conf.js', 'proxy.conf.mjs', 'src/proxy.conf.js']) {
    const txt = readText(join(dir, n), 100_000);
    if (!txt) continue;
    if (n.endsWith('.json')) {
      try {
        const doc = JSON.parse(txt) as Record<string, { target?: string }> | { context?: string[]; target?: string }[];
        const entries = Array.isArray(doc) ? doc.flatMap((e) => (e.context ?? []).map((c) => [c, e.target] as const)) : Object.entries(doc).map(([k, v]) => [k, v?.target] as const);
        for (const [ctx, target] of entries)
          if (typeof target === 'string') add({ key: ctx.replace(/\/\*+$/, ''), value: safeUrl(target), kind: 'proxy', file: rel(join(dir, n)), line: Math.max(1, txt.split(/\r?\n/).findIndex((l) => l.includes(ctx)) + 1), port: portOf(target) });
      } catch {
        /* JSON inválido */
      }
    } else for (const m of txt.matchAll(/['"](\/[\w/-]*)['"]\s*:\s*\{[^}]*?target\s*:\s*['"](https?:\/\/[^'"]+)/g)) add({ key: m[1]!, value: safeUrl(m[2]!), kind: 'proxy', file: rel(join(dir, n)), line: lineAt(txt, m.index ?? 0), port: portOf(m[2]!) });
  }
  // vite.config: server.proxy { '/api': 'http://…' } o { '/api': { target: 'http://…' } }
  for (const n of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'next.config.js', 'next.config.mjs', 'nuxt.config.ts']) {
    const txt = readText(join(dir, n), 100_000);
    if (!txt) continue;
    for (const m of txt.matchAll(/['"](\/[\w/-]*)['"]\s*:\s*(?:\{[^}]*?target\s*:\s*)?['"](https?:\/\/[^'"]+)['"]/g)) add({ key: m[1]!, value: safeUrl(m[2]!), kind: 'proxy', file: rel(join(dir, n)), line: lineAt(txt, m.index ?? 0), port: portOf(m[2]!) });
  }
  return out.slice(0, 40);
}

/** Quita la base (${environment.apiUrl}, ${this.url}, http://host:puerto) y normaliza. */
function splitUrl(raw: string): { base?: string; rest: string } {
  const lead = /^\$\{\s*([^}]+?)\s*\}/.exec(raw);
  if (lead) return { base: lead[1]!, rest: raw.slice(lead[0].length) };
  const abs = /^(https?:\/\/[^/]+)/i.exec(raw);
  if (abs) return { base: abs[1]!, rest: raw.slice(abs[1]!.length) };
  return { rest: raw };
}

function looksLikeApi(path: string): boolean {
  if (!path.startsWith('/') && !path.startsWith(':')) return false;
  if (/^\/(assets|static|public|images?|img|fonts|i18n)\b/i.test(path)) return false;
  if (/\.(png|svg|jpe?g|gif|webp|css|html|ico|woff2?|ttf|md)$/i.test(path)) return false;
  return true;
}

/**
 * Llamadas HTTP del app: `this.http.get(...)`, `api.post(...)`, `axios.put(...)`,
 * `fetch(url, { method })`. Resuelve bases definidas en el mismo archivo
 * (`private url = \`${environment.apiUrl}/students\`` → `${this.url}/${id}` = /students/:p).
 */
export function detectClientCalls(files: { file: string; content: string }[]): ClientCall[] {
  const out: ClientCall[] = [];
  const seen = new Set<string>();
  for (const { file, content } of files) {
    if (isTestFile(file) || !/\.[cm]?[jt]sx?$/.test(file)) continue;
    if (!/\b(fetch|http|axios|api|client|request|ky)\b/i.test(content)) continue;
    // Bases locales: nombre → { base, rest }
    const vars = new Map<string, { base?: string; rest: string }>();
    for (const m of content.matchAll(/(?:^|[\s;{(,])(?:(?:private|protected|public|readonly|static|const|let|var)\s+)*([\w$]+)\s*(?::\s*string\s*)?=\s*(['"`])((?:\$\{[^}`]+\}|https?:\/\/|\/)[^'"`]*)\2/gm)) {
      const v = splitUrl(m[3]!);
      if (v.base || v.rest.startsWith('/')) vars.set(m[1]!, v);
    }
    const resolveBase = (raw: string): { base?: string; rest: string } => {
      const s = splitUrl(raw);
      if (!s.base) return s;
      const name = s.base.replace(/^this\./, '');
      const v = vars.get(name);
      if (v && v.base !== s.base) return { base: v.base ?? s.base, rest: `${v.rest}${s.rest}` };
      return s;
    };
    const push = (method: string, raw: string, index: number) => {
      const { base, rest } = resolveBase(raw.trim());
      const path = normalizeRoute(rest || '/');
      if (!looksLikeApi(path) || (path === '/' && !base)) return;
      const key = `${method} ${path} ${file}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ method, path, base, file: normalizePath(file), line: lineAt(content, index) });
    };
    // receptor.metodo<T>( 'url' | `url` | base + '/url'
    // (?<![\\w$.]) evita reintentar desde cada letra de un identificador largo (era lo más lento).
    const chain = new RegExp(`(?<![\\w$.])([\\w$.]+)\\s*\\.\\s*(${METHODS.join('|')})\\s*(?:<[^>()]*(?:<[^>]*>[^>()]*)*>)?\\s*\\(\\s*(?:(['"\`])((?:[^'"\`\\\\]|\\$\\{[^}]*\\})*?)\\3|([\\w$.]+)\\s*\\+\\s*(['"\`])([^'"\`]*)\\6|([\\w$.]+)\\s*[,)])`, 'g');
    for (const m of content.matchAll(chain)) {
      const recv = m[1]!.split('.').pop() ?? '';
      if (!RECEIVER.test(recv)) continue;
      // Argumento suelto (this.url): solo si es una base conocida del archivo.
      if (m[8] !== undefined && !vars.has(m[8].replace(/^this\./, ''))) continue;
      const raw = m[4] !== undefined ? m[4] : m[8] !== undefined ? `\${${m[8]}}` : `\${${m[5]}}${m[7] ?? ''}`;
      push(m[2]!.toUpperCase(), raw, m.index ?? 0);
    }
    // fetch('url', { method: 'POST' })
    for (const m of content.matchAll(/\bfetch\s*\(\s*(?:(['"`])((?:[^'"`\\]|\$\{[^}]*\})*?)\1|([\w$.]+)\s*\+\s*(['"`])([^'"`]*)\4)/g)) {
      const raw = m[2] !== undefined ? m[2] : `\${${m[3]}}${m[5] ?? ''}`;
      const after = content.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 240);
      const method = /^\s*,\s*\{[^}]*?\bmethod\s*:\s*['"`](\w+)/i.exec(after)?.[1]?.toUpperCase() ?? 'GET';
      push(method, raw, m.index ?? 0);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Correspondencia llamada ↔ endpoint                                 */
/* ------------------------------------------------------------------ */

function segs(p: string): string[] {
  return p.split('/').filter(Boolean);
}
const isParam = (s: string) => s.startsWith(':') || s === '*' || /^\{.*\}$/.test(s);

/**
 * ¿La llamada del app corresponde al endpoint? Compara por segmentos desde el final
 * (los parámetros valen cualquier segmento) y admite que la llamada lleve hasta dos
 * segmentos de prefijo (/api, /v1) que el endpoint no tiene, o que el prefijo global
 * del endpoint esté en la URL base del app.
 */
export function callMatches(call: Pick<ClientCall, 'method' | 'path'>, ep: Pick<ApiSourceEndpoint, 'method' | 'path'>, globalPrefix?: string): boolean {
  if (ep.method !== 'ALL' && call.method !== ep.method) return false;
  const c = segs(call.path);
  const candidates = [segs(ep.path)];
  if (globalPrefix) candidates.push([...segs(globalPrefix), ...segs(ep.path)]);
  return candidates.some((e) => {
    if (c.length < e.length || c.length - e.length > 2) return false;
    const off = c.length - e.length;
    // Los segmentos de más al inicio solo pueden ser prefijos (/api, /v1), nunca parámetros.
    const pre = new Set(['api', 'rest', 'backend', ...segs(globalPrefix ?? '').map((s) => s.toLowerCase())]);
    if (!c.slice(0, off).every((s) => pre.has(s.toLowerCase()) || /^v\d+$/i.test(s))) return false;
    if (!e.length) return c.length === 0 || (c.length === 1 && /^(api|v\d+)$/i.test(c[0]!));
    return e.every((s, i) => {
      const x = c[off + i]!;
      return isParam(s) || isParam(x) || s.toLowerCase() === x.toLowerCase();
    });
  });
}

/* ------------------------------------------------------------------ */
/*  Fuentes de la API                                                   */
/* ------------------------------------------------------------------ */

function endpointsOfDir(dir: string, cfg?: ArchitectureConfig): { endpoints: ApiSourceEndpoint[]; globalPrefix?: string } {
  const be = backendOverview(dir, cfg);
  return { globalPrefix: be.globalPrefix, endpoints: be.modules.flatMap((m) => m.endpoints.map((e) => ({ method: e.method, path: e.path, protected: e.protected, file: e.file, line: e.line }))) };
}

const OPENAPI_PATHS = ['', '/openapi.json', '/api-json', '/swagger.json', '/v3/api-docs', '/api/docs-json', '/docs-json', '/swagger/v1/swagger.json', '/docs/openapi.json'];

export interface FetchLike {
  (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }): Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;
}

/** Endpoints del documento OpenAPI/Swagger que publica la URL (si lo publica). */
export async function openApiFromUrl(base: string, fetchImpl: FetchLike = fetch as unknown as FetchLike, timeoutMs = 2500): Promise<{ docsUrl: string; endpoints: ApiSourceEndpoint[] }> {
  const origin = new URL(base).origin;
  const bases = [...new Set([base, origin])];
  const tried: string[] = [];
  for (const b of bases)
    for (const p of OPENAPI_PATHS) {
      if (!p && !/\.(json|ya?ml)$/i.test(b)) continue;
      const url = `${b}${p}`;
      if (tried.includes(url)) continue;
      tried.push(url);
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetchImpl(url, { signal: ctrl.signal, headers: { accept: 'application/json' } });
        if (!res.ok) continue;
        const text = await res.text();
        if (text.length > 8_000_000) continue;
        let doc: { openapi?: string; swagger?: string; basePath?: string; paths?: Record<string, Record<string, { security?: unknown[] }>>; security?: unknown[] };
        try {
          doc = JSON.parse(text) as typeof doc;
        } catch {
          continue;
        }
        if (!doc.paths || !(doc.openapi || doc.swagger)) continue;
        const prefix = doc.basePath && doc.basePath !== '/' ? doc.basePath : '';
        const endpoints: ApiSourceEndpoint[] = [];
        for (const [path, ops] of Object.entries(doc.paths))
          for (const [m, op] of Object.entries(ops ?? {}))
            if (METHODS.includes(m.toLowerCase())) endpoints.push({ method: m.toUpperCase(), path: normalizeRoute(`${prefix}${path}`), protected: !!(op?.security ?? doc.security)?.length });
        return { docsUrl: url, endpoints };
      } catch {
        /* siguiente candidato */
      } finally {
        clearTimeout(t);
      }
      if (tried.length >= 12) break;
    }
  throw new ApiLinkError('La URL no publica un documento OpenAPI (probé /openapi.json, /api-json, /swagger.json, /v3/api-docs). Las llamadas se cruzan solo con las APIs de carpeta.');
}

function appPathOf(root: string, cfg?: ArchitectureConfig): string {
  const web = cfg?.parts.find((p) => p.kind === 'angular');
  if (web) return web.path;
  const apps = findRunApps(root);
  const web2 = apps.find((a) => a.stack.some((s) => ['angular', 'react', 'nextjs', 'vue', 'vite'].includes(s)));
  return web2?.path ?? defaultRunApp(apps, root)?.path ?? '.';
}

/** Carpetas que parecen la API del app: dentro del proyecto o hermanas (mi-app ↔ mi-api). */
export function suggestApiFolders(root: string, appPath: string, links: ApiLink[], ports: number[] = []): ApiSuggestion[] {
  const top = resolve(root);
  const linked = new Set(links.filter((l) => l.kind === 'folder').map((l) => apiLinkDir(root, l)));
  const out: (ApiSuggestion & { score: number })[] = [];
  const appName = basename(appPath === '.' ? top : join(top, appPath)).toLowerCase();
  const stem = appName.replace(/[-_.]?(app|web|front(end)?|client|ui|admin|portal)$/i, '');
  const consider = (abs: string, inside: boolean) => {
    if (linked.has(abs) || abs === join(top, appPath) || abs === top) return;
    const pkg = pkgOf(abs);
    if (!pkg || !isApiPkg(pkg)) return;
    const name = basename(abs);
    const port = apiPortOf(abs);
    let score = 1;
    const why: string[] = [];
    if (/api|backend|server|service/i.test(name)) (score += 2), why.push('su nombre indica que es una API');
    if (stem && name.toLowerCase().startsWith(stem)) (score += 2), why.push(`comparte el nombre «${stem}» con el app`);
    if (port && ports.includes(port)) (score += 4), why.push(`escucha en el puerto ${port}, el mismo de la URL del app`);
    if (!why.length) why.push('usa un framework de API (NestJS, Express…)');
    out.push({ path: storedPath(root, abs), name: pkg.name || name, reason: why.join('; '), port, inside, score });
  };
  for (const a of findRunApps(root)) if (a.path !== '.' && a.path !== appPath) consider(join(top, ...a.path.split('/')), true);
  const parent = dirname(top);
  if (parent !== top) {
    let names: string[] = [];
    try {
      names = readdirSync(parent).sort();
    } catch {
      /* sin permiso */
    }
    for (const n of names.slice(0, 200)) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const abs = join(parent, n);
      try {
        if (abs === top || !statSync(abs).isDirectory()) continue;
      } catch {
        continue;
      }
      consider(abs, false);
    }
  }
  return out
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, 6)
    .map(({ score: _s, ...s }) => s);
}

export interface ApiLinksOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  /** No consultar URLs (pruebas, modo sin red). */
  offline?: boolean;
}

/** Todo lo que muestra la pestaña Backend sobre la API que usa el app. */
export async function apiLinksOverview(root: string, cfg: ArchitectureConfig | undefined = readArchitecture(root), opts: ApiLinksOptions = {}): Promise<ApiLinksOverview> {
  const app = appPathOf(root, cfg);
  const links = readApiLinks(root);
  const bases = detectApiBases(root, app);
  const appFiles = listSources(root, app === '.' ? 'src' : `${app}/src`, 2500);
  const calls = detectClientCalls(appFiles.length ? appFiles : listSources(root, app, 2500));
  const sources: ApiSource[] = [];

  try {
    const own = endpointsOfDir(root, cfg);
    if (own.endpoints.length) sources.push({ id: 'propia', kind: 'propia', name: 'API del proyecto', location: cfg?.parts.find((p) => p.kind === 'nestjs')?.path ?? '.', globalPrefix: own.globalPrefix, endpoints: own.endpoints });
  } catch {
    /* sin API propia */
  }
  for (const l of links) {
    if (l.kind === 'folder') {
      const dir = apiLinkDir(root, l);
      const src: ApiSource = { id: l.id, kind: 'folder', name: l.name, location: l.path!, dir, script: l.script, endpoints: [] };
      if (!existsSync(join(dir, 'package.json'))) src.error = 'La carpeta ya no existe o no tiene package.json.';
      else {
        try {
          const r = endpointsOfDir(dir, readArchitecture(dir));
          src.endpoints = r.endpoints;
          src.globalPrefix = r.globalPrefix;
        } catch (e) {
          src.error = (e as Error).message;
        }
        const pkg = pkgOf(dir);
        src.scripts = Object.keys(pkg?.scripts ?? {}).filter((n) => /^[\w:.-]{1,60}$/.test(n) && !/^(pre|post)/.test(n));
        src.port = apiPortOf(dir);
        src.hasNodeModules = existsSync(join(dir, 'node_modules')) || existsSync(join(dir, '.pnp.cjs'));
        if (!src.endpoints.length && !src.error) src.error = 'No encontré endpoints (NestJS o Express) en esa carpeta.';
      }
      sources.push(src);
    } else {
      const src: ApiSource = { id: l.id, kind: 'url', name: l.name, location: l.url!, port: portOf(l.url!), endpoints: [] };
      if (opts.offline) src.error = 'Sin consultar (modo sin red).';
      else
        try {
          const r = await openApiFromUrl(l.url!, opts.fetchImpl, opts.timeoutMs);
          src.docsUrl = r.docsUrl;
          src.endpoints = r.endpoints;
        } catch (e) {
          src.error = e instanceof ApiLinkError ? e.message : `No respondió: ${(e as Error).message}`;
        }
      sources.push(src);
    }
  }

  const used = new Set<string>();
  const matched: ApiCallMatch[] = calls.map((c) => {
    if (!sources.some((s) => s.endpoints.length)) return { ...c, status: 'sin-api' as const };
    for (const s of sources)
      for (const ep of s.endpoints)
        if (callMatches(c, ep, s.globalPrefix)) {
          used.add(`${s.id} ${ep.method} ${ep.path}`);
          return { ...c, status: 'ok' as const, source: s.id, endpoint: ep };
        }
    return { ...c, status: 'falta' as const };
  });
  const unused = sources.flatMap((s) => s.endpoints.filter((e) => !used.has(`${s.id} ${e.method} ${e.path}`)).map((e) => ({ ...e, source: s.id })));
  const ports = bases.map((b) => b.port).filter((p): p is number => !!p);
  const ownApi = sources.some((s) => s.kind === 'propia');
  return {
    app,
    ownApi,
    bases,
    links,
    sources,
    calls: matched,
    unused: calls.length ? unused : [],
    suggestions: suggestApiFolders(root, app, links, ports),
    totals: { calls: matched.length, ok: matched.filter((c) => c.status === 'ok').length, missing: matched.filter((c) => c.status === 'falta').length, unused: calls.length ? unused.length : 0 },
  };
}
