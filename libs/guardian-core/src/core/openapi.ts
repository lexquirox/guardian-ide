import type { ArchitectureConfig } from './architecture.js';
import { backendOverview, listSources } from './data-model.js';
import { isTestFile } from './endpoints.js';

/**
 * Documentación de la API en formato OpenAPI 3.1, generada leyendo el código de NestJS:
 * rutas, parámetros, cuerpos (DTO con class-validator o zod), seguridad y webhooks.
 * Guardian la muestra (tipo Swagger) y la exporta; la API puede publicar la suya en /api/docs.
 */

type Schema = Record<string, unknown>;
export interface OpenApiDoc {
  openapi: '3.1.0';
  info: { title: string; version: string; description: string };
  servers: { url: string; description: string }[];
  tags: { name: string; description?: string }[];
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, Schema>; securitySchemes: Record<string, Schema>; responses: Record<string, Schema> };
  webhooks?: Record<string, Record<string, unknown>>;
  'x-guardian': { generatedAt: string; source: 'codigo'; dtoFound: number; dtoMissing: number };
}

interface Dto {
  name: string;
  schema: Schema;
}

const TS_TYPE: Record<string, Schema> = {
  string: { type: 'string' },
  number: { type: 'number' },
  boolean: { type: 'boolean' },
  Date: { type: 'string', format: 'date-time' },
};

/** class XDto { @IsEmail() email!: string; @IsOptional() @MaxLength(80) name?: string } */
function parseClassDtos(src: string): Dto[] {
  const out: Dto[] = [];
  for (const m of src.matchAll(/export\s+class\s+(\w+)(?:\s+extends\s+([\w.()]+?))?\s*\{([\s\S]*?)\n\}/g)) {
    const props: Record<string, Schema> = {};
    const required: string[] = [];
    // Cada propiedad: decoradores seguidos de «nombre?: tipo;»
    for (const p of m[3]!.matchAll(/((?:\s*@\w+\([^)]*(?:\([^)]*\)[^)]*)*\)\s*)*)\s*(?:readonly\s+)?(\w+)(\?|!)?\s*:\s*([^;=\n]+)[;=\n]/g)) {
      const decos = p[1] ?? '';
      const name = p[2]!;
      const ts = p[4]!.trim();
      let s: Schema = TS_TYPE[ts.replace(/\[\]$/, '')] ? { ...TS_TYPE[ts.replace(/\[\]$/, '')] } : { type: 'object', description: ts };
      if (/@IsEmail/.test(decos)) s = { type: 'string', format: 'email' };
      if (/@IsUUID/.test(decos)) s = { type: 'string', format: 'uuid' };
      if (/@IsInt/.test(decos)) s = { type: 'integer' };
      if (/@IsUrl/.test(decos)) s = { type: 'string', format: 'uri' };
      if (/@IsDateString|@IsISO8601/.test(decos)) s = { type: 'string', format: 'date-time' };
      const en = /@IsIn\(\s*\[([^\]]*)\]/.exec(decos);
      if (en) s = { type: 'string', enum: [...en[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]) };
      const min = /@MinLength\((\d+)/.exec(decos)?.[1];
      const max = /@MaxLength\((\d+)/.exec(decos)?.[1];
      if (min) s.minLength = Number(min);
      if (max) s.maxLength = Number(max);
      const vmin = /@Min\((-?\d+)/.exec(decos)?.[1];
      const vmax = /@Max\((-?\d+)/.exec(decos)?.[1];
      if (vmin) s.minimum = Number(vmin);
      if (vmax) s.maximum = Number(vmax);
      if (/\[\]$/.test(ts) || /@IsArray/.test(decos)) s = { type: 'array', items: s.type === 'array' ? {} : s };
      props[name] = s;
      if (p[3] !== '?' && !/@IsOptional/.test(decos)) required.push(name);
    }
    if (Object.keys(props).length) out.push({ name: m[1]!, schema: { type: 'object', properties: props, ...(required.length ? { required } : {}), additionalProperties: false } });
  }
  return out;
}

/** export const CrearXSchema = z.object({ email: z.string().email(), edad: z.number().int().optional() }) */
function parseZodDtos(src: string): Dto[] {
  const out: Dto[] = [];
  for (const m of src.matchAll(/export\s+const\s+(\w+)\s*=\s*z\.object\(\s*\{([\s\S]*?)\}\s*\)/g)) {
    const props: Record<string, Schema> = {};
    const required: string[] = [];
    for (const p of m[2]!.matchAll(/(\w+)\s*:\s*z\.(\w+)\(([^)]*)\)([^,\n]*)/g)) {
      const [, name, base, args, chain] = p as unknown as [string, string, string, string, string];
      let s: Schema = base === 'string' ? { type: 'string' } : base === 'number' ? { type: 'number' } : base === 'boolean' ? { type: 'boolean' } : base === 'enum' ? { type: 'string', enum: [...args.matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]) } : base === 'array' ? { type: 'array', items: {} } : { type: 'object' };
      if (/\.email\(\)/.test(chain)) s.format = 'email';
      if (/\.uuid\(\)/.test(chain)) s.format = 'uuid';
      if (/\.url\(\)/.test(chain)) s.format = 'uri';
      if (/\.int\(\)/.test(chain)) s.type = 'integer';
      const mn = /\.min\((\d+)/.exec(chain)?.[1];
      const mx = /\.max\((\d+)/.exec(chain)?.[1];
      if (mn) s[s.type === 'string' ? 'minLength' : 'minimum'] = Number(mn);
      if (mx) s[s.type === 'string' ? 'maxLength' : 'maximum'] = Number(mx);
      props[name] = s;
      if (!/\.optional\(\)|\.default\(/.test(chain)) required.push(name);
    }
    if (Object.keys(props).length) {
      const schema: Schema = { type: 'object', properties: props, ...(required.length ? { required } : {}) };
      out.push({ name: m[1]!, schema });
      out.push({ name: m[1]!.replace(/Schema$/, 'Dto'), schema });
    }
  }
  return out;
}

/** Firma del manejador del endpoint (líneas siguientes al decorador). */
function handlerSignature(content: string, line: number): string {
  const lines = content.split('\n').slice(line - 1, line + 25);
  const sig: string[] = [];
  let open = 0;
  for (const l of lines) {
    sig.push(l);
    open += (l.match(/\(/g) ?? []).length - (l.match(/\)/g) ?? []).length;
    if (/\)\s*(?::\s*[^{]+)?\{\s*$/.test(l) && open <= 0 && sig.length > 1) break;
  }
  return sig.join('\n');
}

export function buildOpenApi(root: string, cfg: ArchitectureConfig | undefined, opts: { title?: string; version?: string; prodUrl?: string; apiPort?: number } = {}): OpenApiDoc {
  const be = backendOverview(root, cfg);
  const base = be.api ?? '.';
  const files = listSources(root, base).filter((f) => !isTestFile(f.file));
  const byFile = new Map(files.map((f) => [f.file, f.content]));
  const dtos = new Map<string, Schema>();
  for (const f of files) for (const d of [...parseClassDtos(f.content), ...parseZodDtos(f.content)]) dtos.set(d.name, d.schema);
  const prefix = be.globalPrefix ? `/${be.globalPrefix}` : '';
  const auth = cfg?.auth ?? 'sesion-cookie';
  const hasApiKeys = files.some((f) => /ApiKeyGuard|x-api-key/i.test(f.content));

  const securitySchemes: Record<string, Schema> = {};
  if (auth === 'sesion-cookie') securitySchemes.sesion = { type: 'apiKey', in: 'cookie', name: '__Host-sid', description: 'Sesión en cookie httpOnly, Secure, SameSite=Strict. Las peticiones que cambian datos envían además la cabecera X-XSRF-TOKEN.' };
  if (auth === 'jwt-rotativo') securitySchemes.bearer = { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Token de acceso de vida corta; se renueva con el token de refresco rotativo.' };
  securitySchemes.apiKey = { type: 'apiKey', in: 'header', name: 'X-API-Key', description: hasApiKeys ? 'Llave para integraciones de terceros (se crea en la web de administración; se guarda solo su hash).' : 'Disponible al instalar el skill «API e integraciones».' };
  const userSec = auth === 'jwt-rotativo' ? [{ bearer: [] }] : auth === 'sesion-cookie' ? [{ sesion: [] }] : [];

  const paths: OpenApiDoc['paths'] = {};
  const tags = new Map<string, string | undefined>();
  let dtoFound = 0;
  let dtoMissing = 0;
  for (const mod of be.modules) {
    const tag = mod.faccion ? `${mod.faccion} · ${mod.name}` : mod.name;
    tags.set(tag, mod.faccion ? `Facción ${mod.faccion}` : undefined);
    for (const e of mod.endpoints) {
      if (e.method === 'ALL') continue;
      const oaPath = prefix + e.path.replace(/:(\w+)/g, '{$1}');
      const sig = handlerSignature(byFile.get(e.file) ?? '', e.line);
      const params = [...e.path.matchAll(/:(\w+)/g)].map((p) => ({ name: p[1], in: 'path', required: true, schema: /id$/i.test(p[1]!) ? { type: 'string' } : { type: 'string' } }));
      const op: Record<string, unknown> = {
        tags: [tag],
        operationId: `${e.method.toLowerCase()}${e.path.replace(/[/:{}-]+(\w)?/g, (_m, c: string | undefined) => (c ? c.toUpperCase() : ''))}`,
        summary: `${e.method} ${e.path}`,
        'x-source': `${e.file}:${e.line}`,
        'x-tested': e.tested,
        parameters: params,
        security: e.protected ? (/ApiKeyGuard/.test(sig) ? [{ apiKey: [] }] : userSec) : [],
        responses: {
          '200': { description: 'Correcto' },
          '400': { $ref: '#/components/responses/Invalido' },
          ...(e.protected ? { '401': { $ref: '#/components/responses/NoAutenticado' }, '403': { $ref: '#/components/responses/Prohibido' } } : {}),
          '429': { $ref: '#/components/responses/Limite' },
        },
      };
      const query = /@Query\(\s*\)\s*\w+\s*:\s*(\w+)/.exec(sig)?.[1];
      if (query && dtos.has(query)) {
        const s = dtos.get(query)! as { properties?: Record<string, Schema>; required?: string[] };
        for (const [n, sch] of Object.entries(s.properties ?? {})) (op.parameters as unknown[]).push({ name: n, in: 'query', required: s.required?.includes(n) ?? false, schema: sch });
      }
      for (const q of sig.matchAll(/@Query\(\s*['"](\w+)['"]\s*\)/g)) (op.parameters as unknown[]).push({ name: q[1], in: 'query', required: false, schema: { type: 'string' } });
      if (['POST', 'PUT', 'PATCH'].includes(e.method) && /@Body\(/.test(sig)) {
        const body = /@Body\(\s*(?:new\s+\w+\(\s*(\w+)\s*\))?\s*\)\s*\w+\s*:\s*(\w+)/.exec(sig);
        const name = body?.[2] ?? body?.[1];
        if (name && dtos.has(name)) {
          dtoFound++;
          op.requestBody = { required: true, content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}` } } } };
        } else {
          dtoMissing++;
          op.requestBody = { required: true, content: { 'application/json': { schema: { type: 'object', description: name ? `Tipo ${name} (no se pudo leer su forma)` : 'Cuerpo sin DTO declarado' } } } };
        }
      }
      if (e.method === 'POST') (op.responses as Record<string, unknown>)['201'] = { description: 'Creado' };
      if (e.method === 'DELETE') (op.responses as Record<string, unknown>)['204'] = { description: 'Eliminado' };
      paths[oaPath] ??= {};
      paths[oaPath]![e.method.toLowerCase()] = op;
    }
  }

  // Webhooks salientes declarados en el código: export const WEBHOOK_EVENTS = ['pedido.creado', …]
  const events = new Set<string>();
  for (const f of files) {
    const m = /WEBHOOK_EVENTS\s*(?::[^=]+)?=\s*\[([\s\S]*?)\]/.exec(f.content);
    if (m) for (const e of m[1]!.matchAll(/['"`]([\w.-]+)['"`]/g)) events.add(e[1]!);
  }
  const webhooks: OpenApiDoc['webhooks'] = {};
  for (const ev of events) {
    webhooks[ev] = {
      post: {
        summary: `Evento ${ev}`,
        description: 'Se envía a las URLs suscritas. Verifica la firma X-Webhook-Signature (t=<unix>,v1=<HMAC-SHA256 de "t.cuerpo">) con tu secreto y rechaza firmas de más de 5 minutos.',
        parameters: [
          { name: 'X-Webhook-Id', in: 'header', required: true, schema: { type: 'string' }, description: 'Id único de la entrega (úsalo para no procesarla dos veces).' },
          { name: 'X-Webhook-Signature', in: 'header', required: true, schema: { type: 'string' } },
        ],
        requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/WebhookEvento' } } } },
        responses: { '2XX': { description: 'Recibido. Cualquier otro código se reintenta con espera creciente hasta 24 h.' } },
      },
    };
  }

  const schemas: Record<string, Schema> = {
    Error: { type: 'object', properties: { statusCode: { type: 'integer' }, message: { type: 'string' }, requestId: { type: 'string' } }, required: ['statusCode', 'message'] },
    WebhookEvento: { type: 'object', properties: { id: { type: 'string' }, type: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' }, data: { type: 'object' } }, required: ['id', 'type', 'createdAt', 'data'] },
  };
  // Solo los DTO que usa alguna operación.
  for (const m of JSON.stringify(paths).matchAll(/#\/components\/schemas\/(\w+)/g)) if (dtos.has(m[1]!)) schemas[m[1]!] = dtos.get(m[1]!)!;

  const port = opts.apiPort ?? 3000;
  return {
    openapi: '3.1.0',
    info: {
      title: opts.title ?? 'API',
      version: opts.version ?? '0.1.0',
      description: 'Generada por Guardian leyendo el código de la API. Cada operación indica su archivo (x-source) y si tiene prueba (x-tested).',
    },
    servers: [
      { url: `http://localhost:${port}${prefix}`, description: 'Desarrollo (en tu computadora)' },
      ...(opts.prodUrl ? [{ url: `${opts.prodUrl.replace(/\/$/, '')}${prefix}`, description: 'Producción' }] : []),
    ],
    tags: [...tags].map(([name, description]) => ({ name, ...(description ? { description } : {}) })),
    paths,
    components: {
      schemas,
      securitySchemes,
      responses: {
        Invalido: { description: 'Datos inválidos', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        NoAutenticado: { description: 'Falta iniciar sesión o la credencial no es válida', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        Prohibido: { description: 'Sin permiso para este recurso', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        Limite: { description: 'Demasiadas peticiones: espera e inténtalo de nuevo' },
      },
    },
    ...(events.size ? { webhooks } : {}),
    'x-guardian': { generatedAt: new Date().toISOString(), source: 'codigo', dtoFound, dtoMissing },
  };
}
