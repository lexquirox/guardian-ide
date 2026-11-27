import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { OpenApiDto } from '@guardian/contracts';
import { GuardianClient, type ApiTryResult } from '../core/guardian-client';
import { Icon } from './icon';

type Schema = { $ref?: string; type?: string; format?: string; enum?: unknown[]; items?: Schema; properties?: Record<string, Schema>; required?: string[]; description?: string; minLength?: number; maxLength?: number; minimum?: number; maximum?: number };
interface Param { name: string; in: string; required?: boolean; schema?: Schema; description?: string }
interface Op {
  key: string;
  method: string;
  path: string;
  tag: string;
  summary: string;
  source?: string;
  tested?: boolean;
  secured: boolean;
  security: string[];
  params: Param[];
  body?: Schema;
  responses: { code: string; description: string }[];
}

/**
 * Documentación de la API tipo Swagger a partir del OpenAPI que genera Guardian:
 * cómo conectarse, operaciones por módulo con parámetros y cuerpos, «Probar» contra tu API
 * local y los webhooks. Exporta openapi.json para Postman, Insomnia o generadores de SDK.
 */
@Component({
  selector: 'app-api-docs',
  imports: [FormsModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './api-docs.html',
  styleUrl: './api-docs.css',
})
export class ApiDocs {
  private readonly client = inject(GuardianClient);
  readonly doc = input.required<OpenApiDto>();
  readonly openFile = output<string>();
  protected readonly filter = signal('');
  protected readonly server = signal(0);
  protected readonly openOp = signal('');
  protected readonly tryHeaders = signal('');
  protected readonly tryBody = signal('');
  protected readonly tryPath = signal('');
  protected readonly tryResult = signal<ApiTryResult | undefined>(undefined);
  protected readonly tryError = signal('');
  protected readonly trying = signal(false);
  protected readonly copied = signal(false);
  protected readonly canTry = this.client.isDesktop;

  protected readonly servers = computed(() => (this.doc()['servers'] as { url: string; description: string }[] | undefined) ?? []);
  protected readonly base = computed(() => this.servers()[this.server()]?.url ?? '');
  protected readonly schemes = computed(() => Object.entries(((this.doc()['components'] as { securitySchemes?: Record<string, { type: string; in?: string; name?: string; scheme?: string; description?: string }> } | undefined)?.securitySchemes) ?? {}));
  protected readonly meta = computed(() => this.doc()['x-guardian'] as { dtoFound: number; dtoMissing: number; generatedAt: string } | undefined);
  protected readonly webhooks = computed(() => Object.entries((this.doc()['webhooks'] as Record<string, { post?: { summary?: string } }> | undefined) ?? {}).map(([name]) => name));

  protected readonly ops = computed<Op[]>(() => {
    const out: Op[] = [];
    for (const [path, item] of Object.entries(this.doc().paths)) {
      for (const [method, raw] of Object.entries(item)) {
        const o = raw as { tags?: string[]; summary?: string; 'x-source'?: string; 'x-tested'?: boolean; security?: Record<string, unknown>[]; parameters?: Param[]; requestBody?: { content?: Record<string, { schema?: Schema }> }; responses?: Record<string, { description?: string; $ref?: string }> };
        const security = (o.security ?? []).flatMap((s) => Object.keys(s));
        out.push({
          key: `${method} ${path}`,
          method: method.toUpperCase(),
          path,
          tag: o.tags?.[0] ?? 'general',
          summary: o.summary ?? '',
          source: o['x-source'],
          tested: o['x-tested'],
          secured: security.length > 0,
          security,
          params: o.parameters ?? [],
          body: o.requestBody?.content?.['application/json']?.schema,
          responses: Object.entries(o.responses ?? {}).map(([code, r]) => ({ code, description: r.description ?? this.refName(r.$ref) })),
        });
      }
    }
    return out;
  });

  protected readonly groups = computed(() => {
    const q = this.filter().trim().toLowerCase();
    const map = new Map<string, Op[]>();
    for (const o of this.ops()) {
      if (q && !`${o.method} ${o.path} ${o.tag}`.toLowerCase().includes(q)) continue;
      map.set(o.tag, [...(map.get(o.tag) ?? []), o]);
    }
    return [...map].map(([tag, ops]) => ({ tag, ops }));
  });

  protected readonly curl = computed(() => {
    const first = this.ops().find((o) => o.method === 'GET' && o.secured) ?? this.ops()[0];
    let origin = 'http://localhost:3000';
    try {
      origin = new URL(this.base()).origin;
    } catch {
      /* sin servidores */
    }
    const url = `${origin}${first?.path ?? '/'}`;
    const sec = first?.security ?? [];
    const auth = sec.includes('bearer')
      ? ` \\\n  -H 'Authorization: Bearer <token>'`
      : sec.includes('sesion')
        ? ` \\\n  -H 'Cookie: __Host-sid=<sesión>'`
        : sec.includes('apiKey')
          ? ` \\\n  -H 'X-API-Key: <tu-llave>'`
          : '';
    return `curl '${url.replace(/\{(\w+)\}/g, '<$1>')}'${auth}`;
  });

  protected readonly verifySnippet = `import { createHmac, timingSafeEqual } from 'node:crypto';

// cuerpo: el texto CRUDO recibido (no el JSON ya parseado)
export function verificarWebhook(cuerpo: string, cabecera: string, secreto: string): boolean {
  const partes = Object.fromEntries(cabecera.split(',').map((p) => p.split('=') as [string, string]));
  const t = Number(partes.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false; // más de 5 min: se rechaza
  const esperada = createHmac('sha256', secreto).update(\`\${t}.\${cuerpo}\`).digest('hex');
  const a = Buffer.from(esperada);
  const b = Buffer.from(partes.v1 ?? '');
  return a.length === b.length && timingSafeEqual(a, b);
}`;

  private refName(ref?: string): string {
    const n = ref?.split('/').pop() ?? '';
    return ({ Invalido: 'Datos inválidos', NoAutenticado: 'Falta iniciar sesión', Prohibido: 'Sin permiso', Limite: 'Demasiadas peticiones' } as Record<string, string>)[n] ?? n;
  }

  protected resolve(s?: Schema): Schema | undefined {
    if (!s?.$ref) return s;
    const name = s.$ref.split('/').pop()!;
    return ((this.doc()['components'] as { schemas?: Record<string, Schema> })?.schemas ?? {})[name];
  }

  protected fields(s?: Schema): { name: string; type: string; required: boolean; rules: string }[] {
    const r = this.resolve(s);
    return Object.entries(r?.properties ?? {}).map(([name, p]) => ({
      name,
      type: this.typeOf(p),
      required: r?.required?.includes(name) ?? false,
      rules: [p.minLength !== undefined ? `mín. ${p.minLength}` : '', p.maxLength !== undefined ? `máx. ${p.maxLength}` : '', p.minimum !== undefined ? `≥ ${p.minimum}` : '', p.maximum !== undefined ? `≤ ${p.maximum}` : '', p.enum ? `uno de: ${p.enum.join(', ')}` : ''].filter(Boolean).join(' · '),
    }));
  }

  protected typeOf(p?: Schema): string {
    if (!p) return '';
    if (p.type === 'array') return `${this.typeOf(p.items)}[]`;
    return p.format ? `${p.type} (${p.format})` : (p.type ?? p.description ?? 'objeto');
  }

  private example(s?: Schema): unknown {
    const r = this.resolve(s);
    if (!r) return {};
    if (r.enum?.length) return r.enum[0];
    if (r.type === 'object') return Object.fromEntries(Object.entries(r.properties ?? {}).map(([k, v]) => [k, this.example(v)]));
    if (r.type === 'array') return [this.example(r.items)];
    if (r.type === 'integer' || r.type === 'number') return r.minimum ?? 1;
    if (r.type === 'boolean') return true;
    if (r.format === 'email') return 'ana@ejemplo.com';
    if (r.format === 'uuid') return '00000000-0000-4000-8000-000000000000';
    if (r.format === 'date-time') return new Date().toISOString();
    if (r.format === 'uri') return 'https://ejemplo.com/webhook';
    return 'texto';
  }

  protected toggle(o: Op): void {
    if (this.openOp() === o.key) return this.openOp.set('');
    this.openOp.set(o.key);
    this.tryResult.set(undefined);
    this.tryError.set('');
    this.tryPath.set(o.path);
    const h: string[] = [];
    if (o.security.includes('bearer')) h.push('Authorization: Bearer <token>');
    if (o.security.includes('apiKey')) h.push('X-API-Key: <tu-llave>');
    if (o.security.includes('sesion')) h.push('Cookie: __Host-sid=<sesión>', 'X-XSRF-TOKEN: <token>');
    this.tryHeaders.set(h.join('\n'));
    this.tryBody.set(o.body ? JSON.stringify(this.example(o.body), null, 2) : '');
  }

  protected async send(o: Op): Promise<void> {
    this.trying.set(true);
    this.tryError.set('');
    this.tryResult.set(undefined);
    try {
      const headers: Record<string, string> = {};
      for (const line of this.tryHeaders().split('\n')) {
        const i = line.indexOf(':');
        if (i > 0 && !/<[^>]+>/.test(line)) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      }
      const origin = new URL(this.servers()[0]?.url ?? 'http://localhost:3000').origin;
      const url = origin + this.tryPath();
      this.tryResult.set(await this.client.apiTry({ method: o.method, url, headers, body: o.body ? this.tryBody() : undefined }));
    } catch (e) {
      this.tryError.set((e as Error).message);
    } finally {
      this.trying.set(false);
    }
  }

  protected pretty(body: string): string {
    try {
      return JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      return body;
    }
  }

  protected download(): void {
    const blob = new Blob([JSON.stringify(this.doc(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'openapi.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  protected async copy(text: string): Promise<void> {
    await navigator.clipboard.writeText(text);
    this.copied.set(true);
    setTimeout(() => this.copied.set(false), 1500);
  }

  protected schemeLabel(k: string): string {
    return ({ sesion: 'Sesión (cookie)', bearer: 'Token Bearer', apiKey: 'Llave de API' } as Record<string, string>)[k] ?? k;
  }

  protected json(v: unknown): string {
    return JSON.stringify(v, null, 2);
  }
}
