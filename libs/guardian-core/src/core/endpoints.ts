import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { matchesAny, normalizePath } from './paths.js';
import type { Violation } from './types.js';

/**
 * Pruebas de endpoints obligatorias.
 *
 * Guardian detecta de forma determinista cada endpoint del código (NestJS,
 * Express, Fastify, Hono) y exige que exista una prueba que lo LLAME de verdad
 * (método + ruta). Declarar "covers" en la propuesta no basta: se analiza el
 * contenido de los archivos de prueba. Si el endpoint está protegido, además
 * debe existir un caso que verifique el rechazo sin credenciales (401/403).
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'ALL';

export interface Endpoint {
  method: HttpMethod;
  /** Ruta normalizada: "/orders/:id". */
  path: string;
  file: string;
  line: number;
  /** Requiere autenticación (guards, middleware de auth, preHandler). */
  protected: boolean;
}

export interface TestCall {
  method?: HttpMethod;
  path: string;
  /** El caso de prueba verifica 401/403 (sin credenciales). */
  checksAuth: boolean;
  file: string;
}

export interface EndpointTestingPolicy {
  enabled: boolean;
  /** Endpoints protegidos exigen también una prueba 401/403. */
  requireAuthTests: boolean;
  /** Globs de archivos de prueba. */
  testFiles: string[];
  /** Decoradores o marcas que vuelven público un endpoint protegido a nivel de clase. */
  publicMarkers: string[];
}

export const DEFAULT_ENDPOINT_TESTING: EndpointTestingPolicy = {
  enabled: true,
  requireAuthTests: true,
  testFiles: ['**/*.spec.*', '**/*.test.*', '**/*.e2e-spec.*', '**/test/**', '**/tests/**', '**/e2e/**', '**/__tests__/**', 'test/**', 'tests/**', 'e2e/**'],
  publicMarkers: ['@Public(', '@AllowAnonymous(', '@SkipAuth('],
};

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'all'] as const;
const AUTH_WORDS = /\b(?:auth\w*|guard\w*|jwt\w*|requireUser|requireAuth|isAuthenticated|verifyToken|protect\w*|session\w*)\b/i;

/** ¿La posición está dentro de un comentario de línea o de bloque (aprox.)? */
function inComment(text: string, index: number): boolean {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  const before = text.slice(lineStart, index);
  if (/\/\//.test(before) || /^\s*\*/.test(before)) return true;
  const open = text.lastIndexOf('/*', index);
  return open !== -1 && text.lastIndexOf('*/', index) < open;
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** "/api//orders/" → "/api/orders"; "{id}" y "${id}" → ":id". */
export function normalizeRoute(raw: string): string {
  let p = raw.trim().split('?')[0]!.split('#')[0]!;
  p = p.replace(/^https?:\/\/[^/]+/i, '');
  p = p.replace(/\$\{[^}]*\}/g, ':p').replace(/\{[^}]*\}/g, ':p');
  p = `/${p}`.replace(/\/{2,}/g, '/');
  if (p.length > 1) p = p.replace(/\/$/, '');
  return p;
}

function joinRoute(...parts: string[]): string {
  return normalizeRoute(parts.filter(Boolean).join('/'));
}

export function isTestFile(path: string, policy: EndpointTestingPolicy = DEFAULT_ENDPOINT_TESTING): boolean {
  return matchesAny(normalizePath(path), policy.testFiles);
}

/* ------------------------------------------------------------------ */
/*  Detección de endpoints                                              */
/* ------------------------------------------------------------------ */

function firstStringArg(args: string): string {
  const m = /^\s*(?:\{[^}]*path\s*:\s*)?(['"`])([^'"`]*)\1/.exec(args);
  return m?.[2] ?? '';
}

function detectNest(file: string, content: string, policy: EndpointTestingPolicy): Endpoint[] {
  const out: Endpoint[] = [];
  const ctrl = /@Controller\s*\(([^)]*)\)/g;
  const starts: { index: number; prefix: string; classGuarded: boolean }[] = [];
  let m: RegExpExecArray | null;
  while ((m = ctrl.exec(content)) !== null) {
    // Decoradores encima de la clase (entre el decorador anterior y "class").
    const before = content.slice(Math.max(0, m.index - 600), m.index);
    const classEnd = content.indexOf('class', m.index);
    const decoBlock = before.slice(before.lastIndexOf('}') + 1) + content.slice(m.index, classEnd === -1 ? m.index : classEnd);
    starts.push({ index: m.index, prefix: firstStringArg(m[1] ?? ''), classGuarded: /@UseGuards\s*\(/.test(decoBlock) || /@Auth\w*\s*\(/.test(decoBlock) });
  }
  if (!starts.length) return out;

  const route = /@(Get|Post|Put|Patch|Delete|All)\s*\(([^)]*)\)/g;
  while ((m = route.exec(content)) !== null) {
    if (inComment(content, m.index)) continue;
    const owner = [...starts].reverse().find((s) => s.index < m!.index);
    if (!owner) continue;
    // Decoradores del método: desde el fin de la sentencia anterior hasta la firma.
    const prevEnd = Math.max(content.lastIndexOf('}', m.index), content.lastIndexOf(';', m.index), owner.index);
    const sigEnd = content.indexOf('{', m.index + m[0].length);
    const deco = content.slice(prevEnd, sigEnd === -1 ? m.index + 300 : sigEnd);
    const isPublic = policy.publicMarkers.some((p) => deco.includes(p));
    const methodGuarded = /@UseGuards\s*\(/.test(deco) || /@Auth\w*\s*\(/.test(deco);
    out.push({
      method: m[1]!.toUpperCase() as HttpMethod,
      path: joinRoute(owner.prefix, firstStringArg(m[2] ?? '')),
      file,
      line: lineOf(content, m.index),
      protected: !isPublic && (owner.classGuarded || methodGuarded),
    });
  }
  return out;
}

function detectRouter(file: string, content: string): Endpoint[] {
  const out: Endpoint[] = [];
  // app.get('/x', auth, handler) · router.post(...) · fastify.delete(...) · server.put(...)
  const re = new RegExp(`\\b(?:app|router|server|fastify|api|routes|instance|r)\\.(${METHODS.join('|')})\\s*\\(\\s*(['"\`])([^'"\`]+)\\2([^\\n]*)`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const path = m[3]!;
    if (!path.startsWith('/') || inComment(content, m.index)) continue;
    const rest = (m[4] ?? '') + content.slice(m.index + m[0].length, m.index + m[0].length + 200);
    const head = rest.split(/=>|\bfunction\b|async\s*\(/)[0] ?? '';
    out.push({
      method: m[1]!.toUpperCase() as HttpMethod,
      path: normalizeRoute(path),
      file,
      line: lineOf(content, m.index),
      protected: AUTH_WORDS.test(head) || /\b(?:preHandler|onRequest|preValidation)\s*:/.test(head),
    });
  }
  // fastify.route({ method: 'POST', url: '/x', preHandler: ... })
  const routeObj = /\.route\s*\(\s*\{([\s\S]{0,600}?)\}\s*\)/g;
  while ((m = routeObj.exec(content)) !== null) {
    if (inComment(content, m.index)) continue;
    const body = m[1]!;
    const method = /method\s*:\s*['"`](\w+)['"`]/i.exec(body)?.[1];
    const url = /(?:url|path)\s*:\s*['"`]([^'"`]+)['"`]/.exec(body)?.[1];
    if (!method || !url) continue;
    out.push({
      method: method.toUpperCase() as HttpMethod,
      path: normalizeRoute(url),
      file,
      line: lineOf(content, m.index),
      protected: /\b(?:preHandler|onRequest|preValidation)\s*:/.test(body) || AUTH_WORDS.test(body),
    });
  }
  return out;
}

/** Endpoints declarados en un archivo de código (no en pruebas). */
export function detectEndpoints(file: string, content: string, policy: EndpointTestingPolicy = DEFAULT_ENDPOINT_TESTING): Endpoint[] {
  const path = normalizePath(file);
  if (!/\.[cm]?[jt]sx?$/.test(path) || isTestFile(path, policy)) return [];
  const all = [...detectNest(path, content, policy), ...detectRouter(path, content)];
  const seen = new Set<string>();
  return all.filter((e) => {
    const k = `${e.method} ${e.path}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/* ------------------------------------------------------------------ */
/*  Llamadas en las pruebas                                             */
/* ------------------------------------------------------------------ */

const AUTH_STATUS = /\b(?:401|403)\b|Unauthorized|Forbidden|UNAUTHORIZED|FORBIDDEN/;

/** Divide un archivo de prueba en casos it()/test(); el resto va como un bloque. */
function splitCases(content: string): string[] {
  const idx: number[] = [];
  const re = /\b(?:it|test)(?:\.only|\.skip)?\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) idx.push(m.index);
  if (!idx.length) return [content];
  return idx.map((start, i) => content.slice(start, idx[i + 1] ?? content.length));
}

/**
 * Funciones de ayuda del archivo de prueba que, además de llamar a la API, comprueban 401/403
 * (p. ej. `async function check(m, url) { …inject… expect(denied.statusCode).toBe(401) }`). Un caso
 * que solo llama `check('GET', '/x')` también prueba el 401, aunque el número no esté en su bloque.
 */
function authHelpers(content: string): string[] {
  const out: string[] = [];
  const decl = /(?:async\s+)?function\s+(\w+)\s*\(|(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>/g;
  let m: RegExpExecArray | null;
  while ((m = decl.exec(content)) !== null) {
    const name = (m[1] ?? m[2])!;
    if (/^(it|test|describe)$/.test(name)) continue;
    const rest = content.slice(m.index, m.index + 3000);
    // Hasta el siguiente caso o la siguiente función (las constantes de adentro no cortan).
    const end = rest.slice(1).search(/\n\s*(?:(?:async\s+)?function\s|(?:it|test|describe)(?:\.only|\.skip)?\s*\()/);
    const body = end > 0 ? rest.slice(0, end + 1) : rest;
    if (AUTH_STATUS.test(body) && /\b(inject|request|fetch|supertest|agent)\b|\.(get|post|put|patch|delete)\s*\(/i.test(body)) out.push(name);
  }
  return out;
}

function callsIn(block: string, file: string, helpers: string[] = []): TestCall[] {
  const out: TestCall[] = [];
  const checksAuth = AUTH_STATUS.test(block) || helpers.some((h) => new RegExp(`\\b${h}\\s*\\(`).test(block));
  let m: RegExpExecArray | null;

  // supertest / pactum / axios / HttpClient: .get('/x'), .post(`/x/${id}`)
  const chain = new RegExp(`\\.(${METHODS.join('|')})\\s*(?:<[^>]*>)?\\s*\\(\\s*(['"\`])([^'"\`]*?)\\2`, 'gi');
  while ((m = chain.exec(block)) !== null) {
    const url = m[3]!;
    if (!/\//.test(url)) continue;
    out.push({ method: m[1]!.toUpperCase() as HttpMethod, path: normalizeRoute(url.replace(/^\$\{[^}]*\}/, '')), checksAuth, file });
  }

  // fastify.inject({ method: 'POST', url: '/x' }) · fetch('/x', { method: 'DELETE' }) · request({method,url})
  const obj = /\b(?:inject|fetch|request|app\.request)\s*\(\s*(?:(['"`])([^'"`]+)\1\s*,?\s*)?(\{[\s\S]{0,400}?\})?/g;
  while ((m = obj.exec(block)) !== null) {
    const body = m[3] ?? '';
    const url = m[2] ?? /(?:url|path)\s*:\s*(['"`])([^'"`]+)\1/.exec(body)?.[2];
    if (!url || !url.includes('/')) continue;
    const method = /method\s*:\s*['"`](\w+)['"`]/i.exec(body)?.[1];
    out.push({
      method: (method ? method.toUpperCase() : m[2] && !body ? 'GET' : undefined) as HttpMethod | undefined,
      path: normalizeRoute(url.replace(/^\$\{[^}]*\}/, '')),
      checksAuth,
      file,
    });
  }
  // Ayudantes propios: call('GET', '/api/x') · api("POST", `/x/${id}`) · http.request('PUT', '/x')
  const helper = /\b[\w.]+\(\s*['"`](GET|POST|PUT|PATCH|DELETE)['"`]\s*,\s*(['"`])([^'"`]+)\2/gi;
  while ((m = helper.exec(block)) !== null) {
    if (!m[3]!.includes('/')) continue;
    out.push({ method: m[1]!.toUpperCase() as HttpMethod, path: normalizeRoute(m[3]!.replace(/^\$\{[^}]*\}/, '')), checksAuth, file });
  }
  return out;
}

export function extractTestCalls(file: string, content: string): TestCall[] {
  const helpers = authHelpers(content);
  return splitCases(content).flatMap((b) => callsIn(b, normalizePath(file), helpers));
}

/* ------------------------------------------------------------------ */
/*  Correspondencia                                                     */
/* ------------------------------------------------------------------ */

const ROUTE_RE = new Map<string, RegExp>();

/** Expresión de una ruta (cacheada: con cientos de endpoints × pruebas se compilaba miles de veces). */
function routeRegex(path: string): RegExp {
  let re = ROUTE_RE.get(path);
  if (!re) {
    re = buildRouteRegex(path);
    if (ROUTE_RE.size > 5000) ROUTE_RE.clear();
    ROUTE_RE.set(path, re);
  }
  return re;
}

function buildRouteRegex(path: string): RegExp {
  const body = path
    .split('/')
    .map((seg) => (seg.startsWith(':') || seg === '*' ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  // Sufijo: admite prefijos globales (/api, /v1) en la prueba.
  return new RegExp(`(?:^|/)${body.replace(/^\//, '')}$`, 'i');
}

export function callHits(endpoint: Endpoint, call: TestCall): boolean {
  if (call.method && endpoint.method !== 'ALL' && call.method !== endpoint.method) return false;
  if (endpoint.path === '/') return call.path === '/' || /^\/(?:api|v\d+)$/i.test(call.path);
  return routeRegex(endpoint.path).test(call.path);
}

export interface EndpointCoverage {
  endpoint: Endpoint;
  tested: boolean;
  authTested: boolean;
  testFiles: string[];
}

export function coverage(endpoints: Endpoint[], calls: TestCall[]): EndpointCoverage[] {
  // Las llamadas repetidas (mismo método y ruta) se comparan una sola vez.
  const unique = new Map<string, TestCall[]>();
  for (const c of calls) {
    const k = `${c.method ?? '*'} ${c.path}`;
    const list = unique.get(k);
    if (list) list.push(c);
    else unique.set(k, [c]);
  }
  const groups = [...unique.values()];
  return endpoints.map((endpoint) => {
    const hits = groups.filter((g) => callHits(endpoint, g[0]!)).flat();
    return {
      endpoint,
      tested: hits.length > 0,
      authTested: hits.some((h) => h.checksAuth),
      testFiles: [...new Set(hits.map((h) => h.file))],
    };
  });
}

export interface EndpointCheckInput {
  /** Archivos que cambia la propuesta. */
  changes: { file: string; action: 'create' | 'modify' | 'delete'; content?: string }[];
  /** Pruebas declaradas en la propuesta. */
  declaredTests: { file: string; covers: string[] }[];
  /** Pruebas ya existentes en el proyecto (el pipeline las lee del disco). */
  existingTests?: { file: string; content: string }[];
  policy?: EndpointTestingPolicy;
}

export interface EndpointCheck {
  violations: Violation[];
  coverage: EndpointCoverage[];
}

/**
 * Verificación determinista: cada endpoint creado o modificado debe tener una
 * prueba que lo llame; los protegidos, además, una prueba 401/403. Las pruebas
 * declaradas deben existir y llamar realmente a un endpoint.
 */
export function checkEndpointTests(input: EndpointCheckInput): EndpointCheck {
  const policy = input.policy ?? DEFAULT_ENDPOINT_TESTING;
  if (!policy.enabled) return { violations: [], coverage: [] };

  const violations: Violation[] = [];
  const live = input.changes.filter((c) => c.action !== 'delete' && c.content !== undefined);
  const deleted = new Set(input.changes.filter((c) => c.action === 'delete').map((c) => normalizePath(c.file)));

  const endpoints = live.flatMap((c) => detectEndpoints(c.file, c.content!, policy));

  // Pruebas: las de la propuesta reemplazan a las del disco con el mismo nombre.
  const tests = new Map<string, string>();
  for (const t of input.existingTests ?? []) if (!deleted.has(normalizePath(t.file))) tests.set(normalizePath(t.file), t.content);
  for (const c of live) if (isTestFile(c.file, policy)) tests.set(normalizePath(c.file), c.content!);
  const calls = [...tests.entries()].flatMap(([f, content]) => extractTestCalls(f, content));

  const cov = coverage(endpoints, calls);
  for (const c of cov) {
    const e = c.endpoint;
    if (!c.tested) {
      violations.push({
        code: 'endpoint-sin-prueba',
        message: `${e.method} ${e.path} no tiene ninguna prueba que lo llame. Agrega una prueba que haga la petición real (supertest/inject) y verifique la respuesta.`,
        file: e.file,
        line: e.line,
      });
    } else if (e.protected && policy.requireAuthTests && !c.authTested) {
      violations.push({
        code: 'endpoint-sin-prueba-auth',
        message: `${e.method} ${e.path} está protegido: falta un caso que lo llame sin credenciales y espere 401/403.`,
        file: e.file,
        line: e.line,
      });
    }
  }

  // Las pruebas declaradas deben existir y ser pruebas reales.
  for (const t of input.declaredTests) {
    const f = normalizePath(t.file);
    if (!tests.has(f)) {
      violations.push({ code: 'prueba-inexistente', message: `La prueba declarada ${f} no está en los cambios ni en el proyecto.`, file: f });
      continue;
    }
    const content = tests.get(f)!;
    if (!/\b(?:it|test)\s*\(/.test(content) || !/\bexpect\s*\(|\bassert\b|\.expect\s*\(/.test(content)) {
      violations.push({ code: 'prueba-vacia', message: `${f} no contiene casos it()/test() con aserciones.`, file: f });
    }
    const declaresEndpoint = t.covers.some((x) => /^(GET|POST|PUT|PATCH|DELETE)\s+\//i.test(x));
    if (declaresEndpoint) {
      for (const x of t.covers.filter((y) => /^(GET|POST|PUT|PATCH|DELETE)\s+\//i.test(y))) {
        const [method, path] = x.split(/\s+/);
        const ep: Endpoint = { method: method!.toUpperCase() as HttpMethod, path: normalizeRoute(path!), file: f, line: 0, protected: false };
        if (!extractTestCalls(f, content).some((call) => callHits(ep, call))) {
          violations.push({ code: 'prueba-no-llama-endpoint', message: `${f} declara cubrir ${x} pero no hace esa petición.`, file: f });
        }
      }
    }
  }

  return { violations, coverage: cov };
}

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.angular', '.next', '.guardian', 'release', 'android', 'ios']);

/** Lee las pruebas existentes del proyecto (para validar endpoints que ya tenían prueba). */
export function loadProjectTests(root: string, policy: EndpointTestingPolicy = DEFAULT_ENDPOINT_TESTING, max = 400): { file: string; content: string }[] {
  const out: { file: string; content: string }[] = [];
  const walk = (dir: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (out.length >= max) return;
      if (SKIP.has(name) || name.startsWith('.')) continue;
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full);
      else if (/\.[cm]?[jt]sx?$/.test(name) && st.size < 300_000) {
        const rel = normalizePath(relative(root, full));
        if (isTestFile(rel, policy)) out.push({ file: rel, content: readFileSync(full, 'utf8') });
      }
    }
  };
  walk(root);
  return out;
}

/** Endpoints del proyecto completo y su cobertura (para el diagnóstico de adecuación). */
export function projectEndpointCoverage(files: { file: string; content: string }[], policy: EndpointTestingPolicy = DEFAULT_ENDPOINT_TESTING): EndpointCoverage[] {
  const endpoints = files.flatMap((f) => detectEndpoints(f.file, f.content, policy));
  const calls = files.filter((f) => isTestFile(f.file, policy)).flatMap((f) => extractTestCalls(f.file, f.content));
  return coverage(endpoints, calls);
}
