import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import { applicableControls } from './controls.js';
import {
  callHits,
  DEFAULT_ENDPOINT_TESTING,
  detectEndpoints,
  extractTestCalls,
  isTestFile,
  loadProjectTests,
  type Endpoint,
} from './endpoints.js';
import { normalizePath } from './paths.js';
import type { GuardianProject } from './types.js';

/**
 * Inspector del editor: para el archivo abierto explica
 * - cada endpoint: método, ruta, parámetros, headers, auth, JSON que recibe
 *   (desde el DTO o el schema zod), qué responde y qué errores emite, y qué
 *   pruebas lo llaman;
 * - qué hizo la IA con este archivo: tareas, plan, explicación del cambio,
 *   controles respondidos y estado (aprobado, aplicado, revertido…).
 * Todo es análisis estático y determinista: no ejecuta código.
 */

export interface FieldInfo {
  name: string;
  type: string;
  required: boolean;
  /** Validadores declarados: IsEmail, MaxLength(50), z.string().email()… */
  rules: string[];
}

export interface SchemaInfo {
  name: string;
  /** Archivo donde se encontró el DTO o schema. */
  file?: string;
  fields: FieldInfo[];
  /** Ejemplo JSON generado a partir de los campos. */
  example: unknown;
}

export interface ParamInfo {
  name: string;
  in: 'path' | 'query' | 'header';
  type?: string;
}

export interface EndpointDetail {
  method: string;
  path: string;
  line: number;
  handler?: string;
  protected: boolean;
  guards: string[];
  params: ParamInfo[];
  body?: SchemaInfo;
  /** Campos del cuerpo leídos directamente (req.body.x) cuando no hay DTO. */
  bodyFields: string[];
  response: { status: number; type?: string; schema?: SchemaInfo };
  /** Errores que puede emitir, deducidos de throw/res.status(). */
  errors: { status: number; reason: string }[];
  rateLimited: boolean;
  idempotent: boolean;
  tests: { file: string; authTested: boolean }[];
}

export interface AiChange {
  taskId: string;
  at: string;
  task: string;
  plan: string;
  reasoning: string;
  businessImpact: string;
  action: string;
  explanation: string;
  rulesAffected: string[];
  controls: { id: string; status?: string; evidence?: string }[];
  risks: { risk: string; mitigation: string }[];
  approvalLevel?: string;
  guardianVersion?: string;
  status: 'pendiente' | 'aprobada' | 'rechazada' | 'aplicada' | 'revertida';
  decidedAt?: string;
  note?: string;
}

export interface FileInspection {
  path: string;
  endpoints: EndpointDetail[];
  controls: { id: string; title: string; reason: string }[];
  aiChanges: AiChange[];
  humanEdits: { at: string; saved: boolean; warnings: string[] }[];
}

// ── utilidades de texto ──────────────────────────────────────────────────

/** Devuelve el bloque { … } balanceado que empieza en `open`. */
function block(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(open, i + 1);
  }
  return text.slice(open);
}

function lineIndex(text: string, line: number): number {
  let idx = 0;
  for (let l = 1; l < line && idx !== -1; l++) idx = text.indexOf('\n', idx) + 1;
  return Math.max(0, idx);
}

const EXCEPTION_STATUS: Record<string, number> = {
  BadRequest: 400,
  Unauthorized: 401,
  Forbidden: 403,
  NotFound: 404,
  MethodNotAllowed: 405,
  NotAcceptable: 406,
  RequestTimeout: 408,
  Conflict: 409,
  Gone: 410,
  PreconditionFailed: 412,
  PayloadTooLarge: 413,
  UnsupportedMediaType: 415,
  UnprocessableEntity: 422,
  TooManyRequests: 429,
  InternalServerError: 500,
  NotImplemented: 501,
  ServiceUnavailable: 503,
};

const STATUS_TEXT: Record<number, string> = {
  400: 'Datos inválidos',
  401: 'Sin credenciales',
  403: 'Sin permiso',
  404: 'No encontrado',
  409: 'Conflicto',
  412: 'Versión no coincide',
  413: 'Cuerpo demasiado grande',
  422: 'No procesable',
  429: 'Demasiadas peticiones',
  500: 'Error interno',
};

// ── DTOs y schemas ───────────────────────────────────────────────────────

function sampleFor(f: FieldInfo): unknown {
  const t = f.type.replace(/\s/g, '');
  const name = f.name.toLowerCase();
  const rules = f.rules.join(' ');
  if (t.endsWith('[]') || t.startsWith('Array<')) return [];
  if (/email/i.test(rules) || name.includes('email')) return 'usuario@ejemplo.com';
  if (/uuid/i.test(rules) || name === 'id' || name.endsWith('id')) return '7f3c2a10-…';
  if (/url/i.test(rules) || name.includes('url')) return 'https://ejemplo.com';
  if (/^(number|int|float|bigint)$/i.test(t) || /IsInt|IsNumber|IsPositive|Min\(|z\.number/.test(rules)) return 1;
  if (/^boolean$/i.test(t) || /IsBoolean|z\.boolean/.test(rules)) return true;
  if (/^Date$/i.test(t) || /IsDate|IsISO8601|z\.date/.test(rules)) return '2026-11-20T15:00:00Z';
  if (/^['"]/.test(t)) return t.split('|')[0]!.replace(/['"]/g, '');
  if (/^string$/i.test(t) || /IsString|z\.string/.test(rules)) {
    if (name.includes('password')) return '••••••••••••';
    return name.includes('name') || name.includes('nombre') ? 'Ana Pérez' : 'texto';
  }
  return {};
}

function exampleOf(fields: FieldInfo[]): Record<string, unknown> {
  return Object.fromEntries(fields.map((f) => [f.name, sampleFor(f)]));
}

/** class XDto { @IsEmail() email!: string; @IsOptional() note?: string } */
function parseClass(name: string, text: string): FieldInfo[] | undefined {
  const m = new RegExp(`class\\s+${name}\\b[^{]*\\{`).exec(text);
  if (!m) return undefined;
  const body = block(text, m.index + m[0].length - 1).slice(1, -1);
  const fields: FieldInfo[] = [];
  let pending: string[] = [];
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue;
    const decos = [...line.matchAll(/@(\w+)\s*\(([^)]*)\)/g)].map((d) => (d[2]?.trim() ? `${d[1]}(${d[2].trim()})` : d[1]!));
    pending.push(...decos);
    const rest = line.replace(/@\w+\s*\([^)]*\)\s*/g, '').trim();
    if (!rest || /^[A-Za-z_$][\w$]*\s*\(/.test(rest) || /^(constructor|get |set |static )/.test(rest)) continue;
    const prop = /^(?:readonly\s+|public\s+|private\s+|protected\s+)*([A-Za-z_$][\w$]*)\s*([?!])?\s*:\s*([^;=]+)/.exec(rest);
    if (!prop) continue;
    fields.push({
      name: prop[1]!,
      type: prop[3]!.trim(),
      required: prop[2] !== '?' && !pending.includes('IsOptional'),
      rules: pending.filter((d) => d !== 'IsOptional'),
    });
    pending = [];
  }
  return fields;
}

/** const CreateX = z.object({ email: z.string().email(), age: z.number().optional() }) */
function parseZod(name: string, text: string): FieldInfo[] | undefined {
  const m = new RegExp(`(?:const|let)\\s+${name}\\s*=\\s*z\\.object\\(\\s*\\{`).exec(text);
  if (!m) return undefined;
  const body = block(text, m.index + m[0].length - 1).slice(1, -1);
  const fields: FieldInfo[] = [];
  for (const f of body.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*(z\.[^,\n]+)/g)) {
    const chain = f[2]!.trim();
    const base = /z\.(\w+)/.exec(chain)?.[1] ?? 'unknown';
    fields.push({ name: f[1]!, type: base === 'enum' ? (/\[([^\]]+)\]/.exec(chain)?.[1] ?? 'enum').replace(/\s/g, '').replace(/,/g, '|') : base, required: !/\.optional\(\)|\.nullish\(\)|\.default\(/.test(chain), rules: [chain] });
  }
  return fields;
}

/** Busca el DTO/schema en el archivo o en sus imports relativos dentro del proyecto. */
function resolveSchema(project: GuardianProject, file: string, content: string, typeName: string | undefined): SchemaInfo | undefined {
  if (!typeName) return undefined;
  const name = typeName.replace(/^Promise<(.+)>$/, '$1').replace(/\[\]$/, '').replace(/^z\.infer<typeof\s+(\w+)>$/, '$1').trim();
  if (!/^[A-Z][\w$]*$/.test(name) || ['Promise', 'Record', 'Partial', 'Object'].includes(name)) return undefined;
  const tryText = (text: string, at?: string): SchemaInfo | undefined => {
    const fields = parseClass(name, text) ?? parseZod(name, text) ?? parseZod(name.replace(/Dto$/, ''), text);
    return fields ? { name, file: at, fields, example: exampleOf(fields) } : undefined;
  };
  const local = tryText(content, file);
  if (local) return local;
  const base = realpathSync(project.root);
  for (const imp of content.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
    if (!imp[1]!.split(',').some((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0] === name)) continue;
    const spec = imp[2]!.replace(/\.js$/, '');
    for (const cand of [`${spec}.ts`, `${spec}/index.ts`, `${spec}.tsx`, spec]) {
      const abs = resolve(base, dirname(file), cand);
      if (!abs.startsWith(base + sep) || !existsSync(abs) || !statSync(abs).isFile()) continue;
      const found = tryText(readFileSync(abs, 'utf8'), normalizePath(relative(base, abs)));
      if (found) return found;
    }
  }
  return { name, fields: [], example: {} };
}

// ── endpoints ────────────────────────────────────────────────────────────

function describeNest(project: GuardianProject, file: string, content: string, e: Endpoint): Partial<EndpointDetail> {
  const start = lineIndex(content, e.line);
  const open = content.indexOf('{', start);
  const sig = content.slice(start, open === -1 ? undefined : open);
  const prev = Math.max(content.lastIndexOf('}', start), content.lastIndexOf(';', start), 0);
  const decos = content.slice(prev, start) + sig;
  const body = open === -1 ? '' : block(content, open);
  const handler = /\n\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/.exec(sig)?.[1];
  const params: ParamInfo[] = [];
  for (const m of sig.matchAll(/@Param\(\s*['"]([^'"]+)['"][^)]*\)\s*\w+\??\s*:\s*([\w<>[\]| ]+)/g)) params.push({ name: m[1]!, in: 'path', type: m[2]!.trim() });
  for (const m of sig.matchAll(/@Query\(\s*['"]([^'"]+)['"][^)]*\)\s*\w+\??\s*:\s*([\w<>[\]| ]+)/g)) params.push({ name: m[1]!, in: 'query', type: m[2]!.trim() });
  for (const m of sig.matchAll(/@Headers\(\s*['"]([^'"]+)['"]\s*\)/g)) params.push({ name: m[1]!, in: 'header' });
  const queryDto = /@Query\(\s*\)\s*\w+\??\s*:\s*(\w+)/.exec(sig)?.[1];
  const bodyType = /@Body\(\s*(?:['"][^'"]*['"])?[^)]*\)\s*\w+\??\s*:\s*([\w<>[\]. ]+)/.exec(sig)?.[1]?.trim();
  const returnType = /\)\s*:\s*([^{]+?)\s*$/.exec(sig.trim())?.[1]?.trim();
  const http = /@HttpCode\(\s*(?:HttpStatus\.\w+|(\d{3}))\s*\)/.exec(decos)?.[1];
  const guards = [...decos.matchAll(/@UseGuards\(([^)]*)\)/g), ...content.slice(0, Math.max(0, content.indexOf('class'))).matchAll(/@UseGuards\(([^)]*)\)/g)]
    .flatMap((m) => m[1]!.split(',').map((g) => g.trim()))
    .filter(Boolean);
  const qSchema = queryDto ? resolveSchema(project, file, content, queryDto) : undefined;
  for (const f of qSchema?.fields ?? []) params.push({ name: f.name, in: 'query', type: f.type });
  const respSchema = resolveSchema(project, file, content, returnType);
  return {
    handler,
    params,
    guards: [...new Set(guards)],
    body: resolveSchema(project, file, content, bodyType),
    response: { status: http ? Number(http) : e.method === 'POST' ? 201 : 200, type: returnType, schema: respSchema?.fields.length ? respSchema : undefined },
    errors: [...body.matchAll(/throw\s+new\s+(\w+?)Exception\(\s*(['"`]([^'"`]*)['"`])?/g)].map((m) => ({
      status: EXCEPTION_STATUS[m[1]!] ?? 500,
      reason: m[3] || STATUS_TEXT[EXCEPTION_STATUS[m[1]!] ?? 500] || m[1]!,
    })),
    rateLimited: /@Throttle\(|@SkipThrottle\(\s*false/.test(decos),
    idempotent: /idempotency/i.test(sig + body),
  };
}

function describeRouter(content: string, e: Endpoint): Partial<EndpointDetail> {
  const start = lineIndex(content, e.line);
  const open = content.indexOf('{', content.indexOf('=>', start) === -1 ? start : content.indexOf('=>', start));
  const body = open === -1 ? '' : block(content, open);
  const head = content.slice(start, open === -1 ? start + 200 : open);
  const bodyFields = new Set<string>();
  for (const m of body.matchAll(/req(?:uest)?\.body\.([A-Za-z_$][\w$]*)/g)) bodyFields.add(m[1]!);
  for (const m of body.matchAll(/\{\s*([^}]+)\}\s*=\s*req(?:uest)?\.body/g)) m[1]!.split(',').forEach((x) => x.trim() && bodyFields.add(x.split(':')[0]!.split('=')[0]!.trim()));
  const params: ParamInfo[] = [...e.path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1]!, in: 'path' as const }));
  for (const m of body.matchAll(/req(?:uest)?\.query\.([A-Za-z_$][\w$]*)/g)) params.push({ name: m[1]!, in: 'query' });
  for (const m of body.matchAll(/req(?:uest)?\.headers\[\s*['"]([^'"]+)['"]\s*\]/g)) params.push({ name: m[1]!, in: 'header' });
  const statuses = [...body.matchAll(/(?:res|reply)\.(?:status|code)\(\s*(\d{3})\s*\)/g)].map((m) => Number(m[1]));
  const ok = statuses.find((s) => s < 400) ?? 200;
  const middlewares = head.split(',').slice(1).map((s) => s.trim()).filter((s) => /^[A-Za-z_$][\w$.]*$/.test(s));
  return {
    params,
    guards: middlewares,
    bodyFields: [...bodyFields],
    body: bodyFields.size ? { name: 'req.body', fields: [...bodyFields].map((n) => ({ name: n, type: 'unknown', required: true, rules: [] })), example: Object.fromEntries([...bodyFields].map((n) => [n, sampleFor({ name: n, type: '', required: true, rules: [] })])) } : undefined,
    response: { status: ok },
    errors: statuses.filter((s) => s >= 400).map((s) => ({ status: s, reason: STATUS_TEXT[s] ?? '' })),
    rateLimited: /rateLimit|limiter|throttle/i.test(head),
    idempotent: /idempotency/i.test(body),
  };
}

// ── historial de la IA ───────────────────────────────────────────────────

function aiChangesFor(project: GuardianProject, file: string): { ai: AiChange[]; human: FileInspection['humanEdits'] } {
  const entries = new AuditLog(auditFile(project.root)).readAll();
  const tasks = new Map<string, string>();
  const status = new Map<string, { s: AiChange['status']; at?: string; note?: string }>();
  const ai: AiChange[] = [];
  const human: FileInspection['humanEdits'] = [];
  for (const e of entries) {
    const d = (e.data ?? {}) as Record<string, any>;
    if (e.type === 'task.received') tasks.set(e.taskId, String(d['task'] ?? ''));
    if (e.type === 'proposal.approved') status.set(e.taskId, { s: 'aprobada', at: e.ts, note: d['note'] });
    if (e.type === 'proposal.rejected_by_human') status.set(e.taskId, { s: 'rechazada', at: e.ts, note: d['note'] });
    if (e.type === 'proposal.applied') status.set(e.taskId, { s: 'aplicada', at: e.ts, note: status.get(e.taskId)?.note });
    if (e.type === 'proposal.rolled_back') status.set(e.taskId, { s: 'revertida', at: e.ts, note: status.get(e.taskId)?.note });
    if (e.type === 'file.saved' && normalizePath(e.taskId) === file) human.push({ at: e.ts, saved: !!d['saved'], warnings: (d['warnings'] ?? d['blocked'] ?? []) as string[] });
    if (e.type === 'proposal.pending') {
      const p = d['proposal'] as Record<string, any> | undefined;
      const change = (p?.['changes'] as any[] | undefined)?.find((c) => normalizePath(String(c.file)) === file);
      if (!p || !change) continue;
      const answers = new Map(((p['securityChecklist'] ?? []) as any[]).map((a) => [a.control, a]));
      ai.push({
        taskId: e.taskId,
        at: e.ts,
        task: tasks.get(e.taskId) ?? '',
        plan: p['plan'] ?? '',
        reasoning: p['reasoning'] ?? '',
        businessImpact: p['businessImpact'] ?? '',
        action: change.action,
        explanation: change.explanation ?? '',
        rulesAffected: p['rulesAffected'] ?? [],
        controls: ((d['controls'] ?? []) as any[]).map((c) => ({ id: c.id, status: c.status ?? answers.get(c.id)?.status, evidence: c.evidence ?? answers.get(c.id)?.evidence })),
        risks: p['securityRisks'] ?? [],
        approvalLevel: d['approvalLevel'],
        guardianVersion: d['guardianVersion'],
        status: 'pendiente',
      });
    }
  }
  for (const c of ai) {
    const s = status.get(c.taskId);
    if (s) Object.assign(c, { status: s.s, decidedAt: s.at, note: s.note });
  }
  return { ai: ai.reverse(), human: human.reverse().slice(0, 20) };
}

// ── API pública ──────────────────────────────────────────────────────────

export function inspectFile(project: GuardianProject, relPath: string, content: string): FileInspection {
  const file = normalizePath(relPath);
  const policy = project.policy.endpointTesting ?? DEFAULT_ENDPOINT_TESTING;
  const eps = detectEndpoints(file, content, policy);
  const calls = eps.length ? loadProjectTests(project.root, policy).flatMap((t) => extractTestCalls(t.file, t.content)) : [];
  const isNest = /@Controller\s*\(/.test(content);
  const endpoints: EndpointDetail[] = eps.map((e) => {
    const extra = isNest ? describeNest(project, file, content, e) : describeRouter(content, e);
    const hits = calls.filter((c) => callHits(e, c));
    const byFile = new Map<string, boolean>();
    for (const h of hits) byFile.set(h.file, (byFile.get(h.file) ?? false) || h.checksAuth);
    return {
      method: e.method,
      path: e.path,
      line: e.line,
      protected: e.protected,
      guards: [],
      params: [],
      bodyFields: [],
      errors: [],
      rateLimited: false,
      idempotent: false,
      response: { status: 200 },
      ...extra,
      tests: [...byFile.entries()].map(([f, authTested]) => ({ file: f, authTested })),
    };
  });
  const { ai, human } = aiChangesFor(project, file);
  return {
    path: file,
    endpoints,
    controls: applicableControls(file, content, project.policy).map((m) => ({ id: m.control.id, title: m.control.title, reason: m.reason })),
    aiChanges: ai,
    humanEdits: human,
  };
}

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.angular', '.next', '.guardian', 'release', 'android', 'ios']);

/** Índice de endpoints del proyecto (para mostrarlos en el árbol, como una colección de peticiones). */
export function endpointIndex(project: GuardianProject, max = 3000): { file: string; endpoints: { method: string; path: string; line: number; protected: boolean }[] }[] {
  const policy = project.policy.endpointTesting ?? DEFAULT_ENDPOINT_TESTING;
  const base = realpathSync(project.root);
  const out: ReturnType<typeof endpointIndex> = [];
  let seen = 0;
  const walk = (dir: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (seen++ > max) return;
      if (SKIP.has(name) || name.startsWith('.')) continue;
      const full = join(dir, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full);
      else if (st.isFile() && /\.[cm]?[jt]s$/.test(name) && st.size < 300_000) {
        const rel = normalizePath(relative(base, full));
        if (isTestFile(rel, policy)) continue;
        const text = readFileSync(full, 'utf8');
        if (!/@Controller|\.(get|post|put|patch|delete|route)\s*\(/.test(text)) continue;
        const eps = detectEndpoints(rel, text, policy);
        if (eps.length) out.push({ file: rel, endpoints: eps.map((e) => ({ method: e.method, path: e.path, line: e.line, protected: e.protected })) });
      }
    }
  };
  walk(base);
  return out;
}
