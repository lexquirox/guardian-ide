import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { detectStack, initProject } from './init.js';
import { findRunApps } from './run-apps.js';
import { applyDesignSetup, designApplyTask } from './design-setup.js';
import { loadDesign } from './design.js';
import type { DesignSetupDto } from '@guardian/contracts';
import type { Violation } from './types.js';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import { projectDataModel } from './data-model.js';
import { databaseHealth } from './db-health.js';

/**
 * Arquitectura del proyecto: cómo se organiza el código y qué base de seguridad
 * se exige. Vive en .guardian/architecture.yaml y Guardian la hace cumplir:
 *   - la IA la recibe en cada tarea (architecturePromptBlock),
 *   - las propuestas que no la respetan se rechazan (checkArchitecture),
 *   - el estado base se verifica sin IA sobre los archivos reales (architectureStatus).
 *
 * Los proyectos nuevos se crean con las CLIs oficiales (Angular CLI, Nest CLI), que
 * siempre generan la estructura vigente de cada framework; Guardian define dónde va
 * cada pieza y endurece la seguridad encima.
 */

export type PartKind = 'angular' | 'nestjs' | 'contracts' | 'capacitor' | 'electron';
export type ArchitectureMode = 'nueva' | 'existente';

export interface ArchitecturePart {
  name: string;
  /** Carpeta de la parte, relativa a la raíz (p. ej. apps/web). */
  path: string;
  kind: PartKind;
}

/** Fase 1 de toda app nueva: el diseño de datos y de negocio, antes del código. */
export type ChargeKind = 'recurrentes' | 'mora' | 'impuestos' | 'descuentos' | 'comisiones';
export interface DataDesign {
  /** Qué hace el negocio, en palabras de la persona. */
  domain: string;
  /** Entidades principales (clientes, facturas, reservas…). */
  entities: string[];
  /** Varias empresas o clientes en la misma base (tenant_id + RLS). */
  multiTenant: boolean;
  /** ninguno · simple (montos en tablas) · libro (libro contable de movimientos inmutables). */
  money: 'ninguno' | 'simple' | 'libro';
  currency: string;
  /** Procesos automáticos de cargos y montos. */
  charges: ChargeKind[];
  /** pequeña < 100 mil filas · mediana < 10 millones · grande ≥ 10 millones en las tablas principales. */
  scale: 'pequena' | 'mediana' | 'grande';
  /** Vistas y vistas materializadas para reportes. */
  reports: boolean;
  /** Historial de cambios por registro (quién, cuándo, antes y después). */
  audit: boolean;
}

export const DEFAULT_DATA_DESIGN: DataDesign = {
  domain: '',
  entities: [],
  multiTenant: false,
  money: 'ninguno',
  currency: 'DOP',
  charges: [],
  scale: 'mediana',
  reports: true,
  audit: true,
};

/**
 * Facción: un público de la app con su propia web y su parte de la API.
 * Ej.: clientes (consumidores), negocios (proveedores) y administración.
 */
export interface Faccion {
  /** Identificador en minúsculas: prefijo de la API (/api/<id>/…) y carpeta src/facciones/<id>/. */
  id: string;
  title: string;
  /** Carpeta de su web Angular (una parte del proyecto), si tiene. */
  web?: string;
}

export const DEFAULT_FACCIONES: Faccion[] = [
  { id: 'cliente', title: 'Clientes (consumidores)', web: 'apps/web-cliente' },
  { id: 'negocio', title: 'Negocios (proveedores)', web: 'apps/web-negocio' },
  { id: 'admin', title: 'Administración', web: 'apps/web-admin' },
];

export interface ArchitectureConfig {
  blueprint: string;
  /** nueva: todo el código sigue la arquitectura. existente: solo lo nuevo (el código heredado no bloquea). */
  mode: ArchitectureMode;
  parts: ArchitecturePart[];
  database: 'postgres' | 'ninguna';
  auth: 'sesion-cookie' | 'jwt-rotativo' | 'ninguna';
  /** Diseño de datos y negocio (solo con base de datos). */
  data?: DataDesign;
  /** Públicos de la app, cada uno con su web y su parte de la API. */
  facciones?: Faccion[];
  createdAt: string;
  reason?: string;
}

export interface Blueprint {
  id: string;
  title: string;
  summary: string;
  recommended?: boolean;
  stack: string[];
  parts: ArchitecturePart[];
}

export const BLUEPRINTS: Blueprint[] = [
  {
    id: 'web-api',
    title: 'Web + API',
    summary: 'Angular para la interfaz, NestJS para la API y PostgreSQL, con contratos de tipos compartidos. Monorepo con workspaces.',
    recommended: true,
    stack: ['Angular 22 (standalone, zoneless, Signals)', 'NestJS', 'PostgreSQL + Drizzle', 'Contratos TS compartidos'],
    parts: [
      { name: 'web', path: 'apps/web', kind: 'angular' },
      { name: 'api', path: 'apps/api', kind: 'nestjs' },
      { name: 'contracts', path: 'libs/contracts', kind: 'contracts' },
    ],
  },
  {
    id: 'facciones',
    title: 'Webs por facción + API',
    summary: 'Una web Angular por cada público (clientes, negocios y administración) y una sola API NestJS dividida por facción (/api/cliente, /api/negocio, /api/admin) sobre un dominio compartido. Cada parte se desarrolla y despliega por su lado.',
    stack: ['Angular 22 por facción (standalone, zoneless, Signals)', 'NestJS por facción + dominio compartido', 'PostgreSQL + Drizzle', 'Contratos TS compartidos'],
    parts: [
      { name: 'web-cliente', path: 'apps/web-cliente', kind: 'angular' },
      { name: 'web-negocio', path: 'apps/web-negocio', kind: 'angular' },
      { name: 'web-admin', path: 'apps/web-admin', kind: 'angular' },
      { name: 'api', path: 'apps/api', kind: 'nestjs' },
      { name: 'contracts', path: 'libs/contracts', kind: 'contracts' },
    ],
  },
  {
    id: 'web',
    title: 'Solo web (PWA)',
    summary: 'Aplicación Angular instalable (PWA) que consume una API existente.',
    stack: ['Angular 22 (standalone, zoneless, Signals)', 'PWA'],
    parts: [{ name: 'web', path: 'apps/web', kind: 'angular' }],
  },
  {
    id: 'api',
    title: 'Solo API',
    summary: 'API NestJS por módulos de dominio, con PostgreSQL y validación estricta.',
    stack: ['NestJS', 'PostgreSQL + Drizzle'],
    parts: [{ name: 'api', path: 'apps/api', kind: 'nestjs' }],
  },
  {
    id: 'movil',
    title: 'Móvil + API',
    summary: 'La misma app Angular empaquetada para Android/iOS con Capacitor, más la API NestJS.',
    stack: ['Angular', 'Capacitor', 'NestJS', 'PostgreSQL + Drizzle'],
    parts: [
      { name: 'web', path: 'apps/web', kind: 'angular' },
      { name: 'mobile', path: 'apps/web', kind: 'capacitor' },
      { name: 'api', path: 'apps/api', kind: 'nestjs' },
      { name: 'contracts', path: 'libs/contracts', kind: 'contracts' },
    ],
  },
  {
    id: 'escritorio',
    title: 'Escritorio',
    summary: 'Angular dentro de Electron con proceso principal aislado (contextIsolation, sandbox, IPC con lista blanca).',
    stack: ['Angular', 'Electron'],
    parts: [
      { name: 'web', path: 'apps/web', kind: 'angular' },
      { name: 'desktop', path: 'apps/desktop', kind: 'electron' },
    ],
  },
];

// ── Reglas por tipo de parte ─────────────────────────────────────────────

interface Pattern {
  id: string;
  re: RegExp;
  message: string;
  /** Solo en archivos cuya ruta (relativa a la parte) cumpla esto. */
  only?: RegExp;
  /** Nunca en archivos cuya ruta (relativa a la parte) cumpla esto. */
  except?: RegExp;
  /** Solo si la versión mayor de Angular de la parte es al menos esta (desconocida = vigente). */
  minNg?: number;
  /** Solo si la versión mayor de Angular de la parte es como mucho esta. */
  maxNg?: number;
}

/** Contexto del proyecto en disco que afina las reglas (p. ej. la versión de Angular de cada parte). */
export interface ArchitectureContext {
  /** Versión mayor de @angular/core por ruta de la parte. */
  angular?: Record<string, number>;
  /** Partes de la arquitectura cuya carpeta no existe (arquitectura desactualizada). */
  missingParts?: string[];
}

/** Versión mayor de Angular vigente que Guardian toma como base (angular.dev). */
export const ANGULAR_CURRENT = 22;

/** Versión mayor de @angular/core instalada en una parte (o en la raíz del monorepo). */
export function angularMajor(root: string, partPath: string): number | undefined {
  for (const dir of [partPath, '.']) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      const v = pkg.dependencies?.['@angular/core'] ?? pkg.devDependencies?.['@angular/core'];
      const m = v && /(\d+)/.exec(v);
      if (m) return Number(m[1]);
    } catch {
      /* sin package.json */
    }
  }
  return undefined;
}

export function architectureContext(root: string, cfg: ArchitectureConfig): ArchitectureContext {
  const angular: Record<string, number> = {};
  for (const p of cfg.parts) {
    if (p.kind !== 'angular') continue;
    const m = angularMajor(root, p.path);
    if (m !== undefined) angular[p.path] = m;
  }
  const missingParts = cfg.parts.filter((p) => p.path !== '.' && !existsSync(join(root, p.path))).map((p) => p.path);
  return { angular, missingParts };
}

function ngApplies(p: Pattern, major: number | undefined): boolean {
  const v = major ?? ANGULAR_CURRENT;
  return (p.minNg === undefined || v >= p.minNg) && (p.maxNg === undefined || v <= p.maxNg);
}

interface KindRules {
  label: string;
  /** Dónde puede ir un archivo .ts NUEVO, relativo a la parte. */
  layout?: { base: string; allowed: RegExp; hint: string };
  forbidden: Pattern[];
  conventions: string[];
}

const ANY: Pattern = { id: 'any', re: /:\s*any\b|<any>|\bas any\b/, message: 'Sin `any`: usa tipos explícitos o `unknown` con validación.', except: /\.spec\.ts$/ };

const RULES: Record<PartKind, KindRules> = {
  angular: {
    label: 'Angular',
    layout: {
      base: 'src/app/',
      allowed: /^(app\.[\w.-]+|core\/.+|shared\/.+|layout\/.+|features\/[a-z0-9-]+\/.+)$/,
      hint: 'core/ (servicios únicos, interceptores, guards), shared/ (componentes y pipes reutilizables), layout/ (estructura) o features/<funcionalidad>/ (pages, components, data, state).',
    },
    forbidden: [
      { id: 'ngmodule', re: /@NgModule\s*\(/, message: 'Componentes standalone: no crees NgModules.' },
      { id: 'zone', re: /import\s+['"]zone\.js|from\s+['"]zone\.js['"]/, message: 'La app es zoneless: no importes zone.js; usa Signals.' },
      { id: 'token-storage', re: /localStorage\.setItem\(\s*['"`][^'"`]*(token|jwt|session|refresh)/i, message: 'No guardes tokens en localStorage: la sesión va en cookie httpOnly + SameSite.' },
      { id: 'cd-eager', re: /ChangeDetectionStrategy\.(Default|Eager)\b/, message: 'Sin detección de cambios `Eager`/`Default`: OnPush (el predeterminado desde Angular 22).' },
      { id: 'onpush', re: /@Component\s*\((?![\s\S]*ChangeDetectionStrategy\.OnPush)[\s\S]*\)/, message: 'Antes de Angular 22: componentes con `changeDetection: ChangeDetectionStrategy.OnPush` explícito.', maxNg: 21 },
      { id: 'control-flow-legado', re: /\*ng(If|For|Switch(Case|Default)?)\b|\[ngSwitch\]/, message: 'Control de flujo nativo (`@if`, `@for` con `track`, `@switch`, `@defer`), no `*ngIf`/`*ngFor`/`ngSwitch`.' },
      { id: 'with-fetch', re: /\bwithFetch\s*\(\s*\)/, message: 'Desde Angular 22 `withFetch()` está obsoleto: fetch ya es el predeterminado en provideHttpClient().', minNg: 22 },
      { id: 'report-progress', re: /\breportProgress\s*:/, message: 'Desde Angular 22 `reportProgress` está obsoleto: usa `reportUploadProgress` / `reportDownloadProgress`.', minNg: 22 },
      { id: 'bypass-sanitizer', re: /bypassSecurityTrust(Html|Script|Url|ResourceUrl)\s*\(/, message: 'No desactives el sanitizador de Angular (riesgo XSS).' },
      ANY,
    ],
    conventions: [
      'Angular 22 (versión vigente, ver angular.dev): componentes standalone y zoneless; OnPush es el predeterminado (no declares `Eager`). Estado con Signals: `signal`, `computed`, `linkedSignal`, `effect` solo para efectos externos; entradas con `input()`/`model()` y salidas con `output()`.',
      'Datos asíncronos con `httpResource()` / `resource()` / `rxResource()` (estables en v22; usa `id` si hay SSR) en servicios de `data/`; nada de `subscribe` manual en componentes.',
      'Servicios únicos con `@Service()` (equivale a `@Injectable({ providedIn: \'root\' })`) y siempre `inject()`, nunca inyección por constructor; `injectAsync()` para cargar servicios pesados de forma diferida.',
      'Formularios nuevos con Signal Forms (`form()`, `[formField]`, validadores como `required`, `email`, `minLength`, `validateHttp` con `debounce`); los formularios reactivos existentes se migran al tocarlos.',
      'Plantillas con control de flujo nativo (`@if`, `@for` con `track`, `@switch`, `@let`) y `@defer` para lo pesado o bajo el pliegue; imágenes con `NgOptimizedImage`.',
      'Estados de carga con esqueletos: cada vista con `httpResource()`/`resource()` muestra `app-skeleton` (forma del contenido real) mientras `isLoading()`, luego contenido, vacío o error; cada `@defer` usa el esqueleto en `@placeholder`/`@loading`. Sin spinners de pantalla completa; `aria-busy` en el contenedor.',
      'Accesibilidad con `@angular/aria` (menús, pestañas, listas, combobox) estilizado con los tokens del diseño; `strictTemplates` activo.',
      'Pruebas unitarias con Vitest (el runner de Angular CLI) y `TestBed`; en zoneless se espera con `await fixture.whenStable()`.',
      'Rutas con carga diferida (`loadComponent` / `loadChildren`) por funcionalidad y parámetros como `input()` con `withComponentInputBinding()`.',
      'HTTP solo desde servicios de `core/` o `features/<x>/data/`; interceptores para credenciales, CSRF y errores.',
      'Archivos en kebab-case; plantillas sin lógica de negocio.',
    ],
  },
  nestjs: {
    label: 'NestJS',
    layout: {
      base: 'src/',
      allowed: /^(main\.ts|app\.(module|controller|service)\.ts|config\/.+|common\/(guards|interceptors|filters|pipes|decorators|middleware)\/.+|modules\/[a-z0-9-]+\/.+|facciones\/[a-z0-9-]+\/.+|database\/.+|health\/.+|.+\.spec\.ts)$/,
      hint: 'modules/<dominio>/ (service, repositorio, entities/: el dominio compartido), facciones/<facción>/<módulo>/ (controller y dto/ de cada público), common/ (guards, interceptors, filters, pipes, decorators), config/ (variables validadas), database/ (esquema y migraciones) o health/.',
    },
    forbidden: [
      { id: 'env-directo', re: /process\.env\.[A-Z_]/, message: 'Lee la configuración solo desde src/config/ (validada al arrancar), no con process.env en el resto del código.', except: /^src\/config\/|^src\/main\.ts$|\.spec\.ts$/ },
      { id: 'orm-sync', re: /synchronize\s*:\s*true/, message: 'Nada de `synchronize: true`: los cambios de esquema van por migraciones.' },
      { id: 'cors-abierto', re: /origin\s*:\s*['"]\*['"]|origin\s*:\s*true\b|enableCors\(\s*\)/, message: 'CORS con lista de orígenes permitidos, nunca abierto.' },
      { id: 'body-sin-dto', re: /@(Body|Query)\([^)]*\)\s+\w+\s*:\s*(any|object|unknown|Record<)/, message: 'Toda entrada (@Body/@Query) llega como DTO validado.' },
      { id: 'sql-interpolado', re: /\b(query|execute|raw|unsafe)\s*\(\s*`[^`]*\$\{/, message: 'Consultas parametrizadas: nunca interpolar valores en SQL.' },
      { id: 'console', re: /console\.(log|debug|info)\s*\(/, message: 'Usa el Logger de Nest (registros estructurados), no console.', except: /\.spec\.ts$/ },
      { id: 'hash-debil', re: /createHash\(\s*['"](md5|sha1)['"]\s*\)/, message: 'Contraseñas con argon2 (o bcrypt ≥ 12); nunca md5/sha1.', only: /(auth|user|password|account)/i },
      ANY,
    ],
    conventions: [
      'Un módulo por dominio en `src/modules/<dominio>/` con controller, service, `dto/` y `entities/`; los controladores no tienen lógica de negocio.',
      'ValidationPipe global con `whitelist`, `forbidNonWhitelisted` y `transform`; DTOs con class-validator.',
      'Helmet, CORS con lista blanca, Throttler global, filtro global de excepciones sin trazas al cliente, `/health`.',
      'Configuración validada al arrancar (zod o Joi) en `src/config/`; secretos desde el gestor de secretos, nunca en el repositorio.',
      'PostgreSQL con Drizzle y migraciones versionadas; transacciones para operaciones de varias tablas.',
    ],
  },
  contracts: {
    label: 'Contratos compartidos',
    forbidden: [
      { id: 'framework-en-contratos', re: /from\s+['"]@(angular|nestjs)\//, message: 'Los contratos son solo tipos y esquemas: sin dependencias de Angular ni Nest.' },
      ANY,
    ],
    conventions: ['Solo interfaces, tipos y esquemas de validación compartidos (DTOs de la API).'],
  },
  capacitor: {
    label: 'Capacitor',
    forbidden: [
      { id: 'http-claro', re: /cleartext\s*:\s*true|androidScheme\s*:\s*['"]http['"]/, message: 'Sin tráfico en claro: HTTPS siempre.' },
    ],
    conventions: ['La app móvil reutiliza el mismo código Angular; los plugins nativos se usan desde servicios de `core/`.'],
  },
  electron: {
    label: 'Electron',
    layout: {
      base: 'src/',
      allowed: /^(main\.ts|preload\.c?ts|ipc[\w-]*\.ts|[\w-]+\.ts)$/,
      hint: 'proceso principal en src/main.ts, preload en src/preload.ts y contrato IPC en src/ipc-*.ts.',
    },
    forbidden: [
      { id: 'node-integration', re: /nodeIntegration\s*:\s*true/, message: 'nodeIntegration debe ser false.' },
      { id: 'context-isolation', re: /contextIsolation\s*:\s*false/, message: 'contextIsolation debe ser true.' },
      { id: 'web-security', re: /webSecurity\s*:\s*false/, message: 'No desactives webSecurity.' },
      { id: 'sandbox', re: /sandbox\s*:\s*false/, message: 'El renderer va con sandbox.' },
      { id: 'remote', re: /@electron\/remote|enableRemoteModule/, message: 'Sin el módulo remote: usa IPC con lista blanca.' },
    ],
    conventions: ['IPC con lista blanca de métodos y validación de argumentos; el renderer nunca toca Node directamente.'],
  },
};

// ── Lectura y escritura ──────────────────────────────────────────────────

export function architectureFile(root: string): string {
  return join(root, '.guardian', 'architecture.yaml');
}

export function readArchitecture(root: string): ArchitectureConfig | undefined {
  const file = architectureFile(root);
  if (!existsSync(file)) return undefined;
  try {
    const doc = parseYaml(readFileSync(file, 'utf8')) as Partial<ArchitectureConfig> | null;
    if (!doc?.blueprint || !Array.isArray(doc.parts)) return undefined;
    return {
      blueprint: String(doc.blueprint),
      mode: doc.mode === 'nueva' ? 'nueva' : 'existente',
      parts: doc.parts.filter((p): p is ArchitecturePart => !!p && typeof p.path === 'string' && p.kind in RULES).map((p) => ({ name: String(p.name), path: normPath(p.path), kind: p.kind })),
      database: doc.database === 'ninguna' ? 'ninguna' : 'postgres',
      auth: doc.auth === 'jwt-rotativo' || doc.auth === 'ninguna' ? doc.auth : 'sesion-cookie',
      data: doc.data ? normalizeData(doc.data) : undefined,
      facciones: normalizeFacciones(doc.facciones),
      createdAt: String(doc.createdAt ?? ''),
      reason: doc.reason ? String(doc.reason) : undefined,
    };
  } catch {
    return undefined;
  }
}

export class ArchitectureError extends Error {}

const FACCION_RE = /^[a-z][a-z0-9-]{1,23}$/;

function normalizeFacciones(raw: unknown): Faccion[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined;
  const out: Faccion[] = [];
  for (const f of raw.slice(0, 6) as Partial<Faccion>[]) {
    const id = String(f?.id ?? '').trim();
    if (!FACCION_RE.test(id) || out.some((x) => x.id === id)) continue;
    out.push({ id, title: String(f?.title ?? id).slice(0, 60), ...(f?.web ? { web: normPath(String(f.web)) } : {}) });
  }
  return out.length ? out : undefined;
}

/** Facción a la que pertenece un archivo (por su web o por src/facciones/<id>/ de la API). */
export function faccionOf(file: string, cfg: ArchitectureConfig): string | undefined {
  const f = normPath(file);
  for (const x of cfg.facciones ?? []) if (x.web && (f === x.web || f.startsWith(`${x.web}/`))) return x.id;
  const m = /(?:^|\/)src\/facciones\/([a-z0-9-]+)\//.exec(f);
  return m && cfg.facciones?.some((x) => x.id === m[1]) ? m[1] : undefined;
}

/** Fija la arquitectura de un proyecto (adoptar en uno existente o al crear uno nuevo). */
export function writeArchitecture(root: string, input: { blueprint: string; mode: ArchitectureMode; parts?: ArchitecturePart[]; database?: ArchitectureConfig['database']; auth?: ArchitectureConfig['auth']; data?: Partial<DataDesign>; facciones?: Faccion[]; reason?: string }): ArchitectureConfig {
  const bp = BLUEPRINTS.find((b) => b.id === input.blueprint);
  if (!bp) throw new ArchitectureError('Arquitectura desconocida.');
  if (input.mode !== 'nueva' && input.mode !== 'existente') throw new ArchitectureError('Modo inválido: nueva o existente.');
  if (input.database && !['postgres', 'ninguna'].includes(input.database)) throw new ArchitectureError('Base de datos inválida.');
  if (input.auth && !['sesion-cookie', 'jwt-rotativo', 'ninguna'].includes(input.auth)) throw new ArchitectureError('Autenticación inválida.');
  if ((input.parts?.length ?? 0) > 12) throw new ArchitectureError('Demasiadas partes.');
  const parts = (input.parts?.length ? input.parts : bp.parts).map((p) => {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(String(p.name))) throw new ArchitectureError(`Nombre de parte inválido: ${p.name}`);
    if (!Object.prototype.hasOwnProperty.call(RULES, p.kind)) throw new ArchitectureError(`Tipo de parte desconocido: ${p.kind}`);
    const path = normPath(p.path);
    if (!path || path.startsWith('..') || path.startsWith('/')) throw new ArchitectureError(`Ruta inválida: ${p.path}`);
    return { name: p.name, path, kind: p.kind };
  });
  const cfg: ArchitectureConfig = {
    blueprint: bp.id,
    mode: input.mode,
    parts,
    database: input.database ?? (parts.some((p) => p.kind === 'nestjs') ? 'postgres' : 'ninguna'),
    auth: input.auth ?? 'sesion-cookie',
    createdAt: new Date().toISOString(),
    reason: input.reason,
  };
  if (cfg.database === 'postgres') cfg.data = normalizeData(input.data ?? {});
  const facciones = normalizeFacciones(input.facciones) ?? (bp.id === 'facciones' ? DEFAULT_FACCIONES : undefined);
  if (facciones) {
    for (const f of facciones) if (f.web && !parts.some((p) => p.kind === 'angular' && p.path === f.web)) throw new ArchitectureError(`La web de la facción ${f.id} (${f.web}) no es una parte Angular del proyecto.`);
    cfg.facciones = facciones;
  }
  const file = architectureFile(root);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `# Arquitectura del proyecto (Guardian la hace cumplir en cada propuesta de la IA).\n# mode: nueva = todo el código; existente = solo los archivos nuevos.\n${stringifyYaml(cfg)}`,
  );
  return cfg;
}

/** Arquitectura sugerida para un proyecto existente según lo que tiene. */
export function suggestBlueprint(root: string): { blueprint: string; parts: ArchitecturePart[] } {
  const parts: ArchitecturePart[] = [];
  const known = ['.', 'apps/web', 'apps/frontend', 'apps/client', 'frontend', 'web', 'client', 'apps/api', 'apps/backend', 'apps/server', 'backend', 'api', 'server', 'libs/contracts', 'packages/contracts', 'apps/desktop', 'desktop'];
  // Además de las rutas típicas, cada package.json real del proyecto (p. ej. «producto/producto-app»):
  // así la arquitectura apunta a las carpetas que existen, no a apps/web por defecto.
  const candidates = [...new Set([...known, ...findRunApps(root).map((a) => a.path)])];
  for (const c of candidates) {
    const dir = join(root, c);
    if (!existsSync(join(dir, 'package.json'))) continue;
    const stack = detectStack(dir);
    const name = c === '.' ? basename(root) : basename(c);
    const path = c === '.' ? '.' : c;
    if (stack.includes('angular')) parts.push({ name, path, kind: 'angular' });
    if (stack.includes('nestjs')) parts.push({ name, path, kind: 'nestjs' });
    if (stack.includes('capacitor')) parts.push({ name: `${name}-mobile`, path, kind: 'capacitor' });
    if (stack.includes('electron') && c !== '.') parts.push({ name, path, kind: 'electron' });
    if (/contracts/.test(c)) parts.push({ name, path, kind: 'contracts' });
  }
  const has = (k: PartKind) => parts.some((p) => p.kind === k);
  const blueprint = has('electron') ? 'escritorio' : has('capacitor') ? 'movil' : has('angular') && has('nestjs') ? 'web-api' : has('nestjs') ? 'api' : 'web';
  return { blueprint, parts: parts.length ? dedupe(parts) : BLUEPRINTS.find((b) => b.id === blueprint)!.parts };
}


// ── Datos: PostgreSQL relacional ─────────────────────────────────────────

const CHARGE_KINDS: ChargeKind[] = ['recurrentes', 'mora', 'impuestos', 'descuentos', 'comisiones'];

export function normalizeData(raw: Partial<DataDesign>): DataDesign {
  const d = { ...DEFAULT_DATA_DESIGN, ...(raw ?? {}) };
  return {
    domain: String(d.domain ?? '').slice(0, 2000),
    entities: (Array.isArray(d.entities) ? d.entities : String(d.entities ?? '').split(','))
      .map((e) => String(e).trim())
      .filter(Boolean)
      .slice(0, 40),
    multiTenant: !!d.multiTenant,
    money: d.money === 'simple' || d.money === 'libro' ? d.money : 'ninguno',
    currency: /^[A-Z]{3}$/.test(String(d.currency)) ? String(d.currency) : 'DOP',
    charges: (Array.isArray(d.charges) ? d.charges : []).filter((c): c is ChargeKind => CHARGE_KINDS.includes(c as ChargeKind)),
    scale: d.scale === 'pequena' || d.scale === 'grande' ? d.scale : 'mediana',
    reports: d.reports !== false,
    audit: d.audit !== false,
  };
}

const MONEY = '(monto|importe|amount|precio|price|total|subtotal|saldo|balance|cargo|charge|fee|impuesto|tax|descuento|discount|comision|commission|pago|payment)';

/** Archivos de datos dentro de una parte NestJS: esquema, migraciones, SQL y repositorios. */
const DB_FILE = /(^|\/)(database|drizzle|migrations|db)\/|\.sql$|schema\.ts$|\.repository\.ts$|\.repo\.ts$/;

function dbPatterns(cfg: ArchitectureConfig): Pattern[] {
  const data = cfg.data ?? DEFAULT_DATA_DESIGN;
  const p: Pattern[] = [
    { id: 'monto-flotante', re: new RegExp(`(real|doublePrecision|float)\\s*\\(\\s*['"]\\w*${MONEY}|\\b\\w*${MONEY}\\w*\\s+(real|double precision|float\\d?)\\b`, 'i'), message: 'Los montos van en numeric(14,2) (o enteros en centavos), nunca en real/double/float.' },
    { id: 'fecha-sin-zona', re: /timestamp\(\s*['"][^'"]+['"]\s*\)|withTimezone\s*:\s*false|without time zone|\btimestamp\b(?!\s+with\s+time\s+zone)(?=\s*(,|\)|not null|default|null))/i, message: 'Fechas con zona horaria: timestamptz / timestamp(..., { withTimezone: true }).' },
    { id: 'serial', re: /\b(big)?serial\b|\b(big)?serial\s*\(/i, message: 'Claves con `bigint generated always as identity` (o uuid público), no serial.' },
    { id: 'select-asterisco', re: /select\s+\*\s+from/i, message: 'Sin SELECT *: selecciona solo las columnas necesarias.', except: /migrations?\// },
  ];
  if (data.money === 'libro') {
    p.push({ id: 'libro-inmutable', re: /\b(update|delete\s+from)\s+["'`]?(movimientos|ledger_entries|ledger|movements|asientos)\b/i, message: 'El libro de movimientos es inmutable: nada de UPDATE/DELETE; corrige con un movimiento de reverso.', except: /migrations?\// });
  }
  if (data.scale === 'grande') {
    p.push({ id: 'paginacion-offset', re: /\.offset\s*\(|\bOFFSET\s+(\$|\d|:)/, message: 'Tablas grandes: paginación por cursor (keyset: WHERE id > $cursor ORDER BY id LIMIT n), no OFFSET.' });
  }
  return p;
}

/** Bloque de diseño de datos para la IA. */
export function dataPromptBlock(cfg: ArchitectureConfig): string {
  if (cfg.database !== 'postgres') return '';
  const d = cfg.data ?? DEFAULT_DATA_DESIGN;
  const lines = [
    '### Base de datos: PostgreSQL relacional (Drizzle + migraciones SQL versionadas)',
    d.domain ? `- Negocio: ${d.domain}` : '',
    d.entities.length ? `- Entidades principales: ${d.entities.join(', ')}.` : '',
    '- Normalizada (3FN) con claves foráneas SIEMPRE indexadas; `bigint generated always as identity` como clave interna y `public_id uuid` para exponer en la API.',
    '- Columnas `created_at` / `updated_at timestamptz not null default now()` (updated_at por trigger); estados con enum o CHECK; CHECK para reglas de negocio (montos ≥ 0, fechas coherentes).',
    "- Índices pensados por consulta: compuestos en el orden del WHERE/ORDER BY, parciales para estados frecuentes (`WHERE estado = 'activo'`), GIN para jsonb/búsqueda; documenta en el esquema qué consulta sirve cada índice.",
    '- Transacciones para operaciones de varias tablas; nivel de aislamiento explícito en procesos de dinero.',
  ];
  if (d.multiTenant) lines.push('- Multiempresa: `tenant_id` en cada tabla, primero en los índices compuestos, y Row Level Security (`USING (tenant_id = current_setting(\'app.tenant_id\')::bigint)`) activada en todas las tablas del negocio.');
  if (d.money !== 'ninguno') lines.push(`- Montos: numeric(14,2) en ${d.currency} (o enteros en centavos), con columna de moneda si hay varias; nunca float. Redondeo bancario documentado.`);
  if (d.money === 'libro')
    lines.push('- Libro contable: tablas `cuentas`, `transacciones` y `movimientos` (doble partida: cada transacción suma cero, verificado con trigger diferido). Los movimientos son inmutables; los errores se corrigen con reversos. Saldos desde la vista `v_saldos` (o materializada si hay volumen).');
  if (d.charges.length) {
    const map: Record<ChargeKind, string> = {
      recurrentes: 'cargos recurrentes (tabla `reglas_cargo` con frecuencia y `proxima_fecha`)',
      mora: 'recargos por mora (función que calcula el recargo según días vencidos y tasa vigente)',
      impuestos: 'impuestos con tasas versionadas por fecha de vigencia (`tasas_impuesto`)',
      descuentos: 'descuentos con reglas y vigencia, aplicados antes de impuestos',
      comisiones: 'comisiones calculadas por regla y registradas como movimientos',
    };
    lines.push(`- Procesos automáticos de cargos: ${d.charges.map((c) => map[c]).join('; ')}.`);
    lines.push('- Los procesos automáticos corren en un job programado de Nest (@nestjs/schedule o BullMQ) que toma trabajo con `SELECT … FOR UPDATE SKIP LOCKED` (o advisory lock), es idempotente (UNIQUE (regla_id, periodo) / clave de idempotencia) y deja cada ejecución en `ejecuciones_cargo` con resultado y montos.');
  }
  if (d.reports) lines.push('- Reportes: vistas `v_*` para consultas de negocio y vistas materializadas `mv_*` (con índice único y REFRESH CONCURRENTLY programado) para agregados pesados; la API lee reportes desde esas vistas.');
  if (d.audit) lines.push('- Auditoría: tabla `auditoria` (tabla, registro, actor, acción, antes/después en jsonb, request_id, fecha), particionada por mes si hay volumen.');
  if (d.scale === 'grande')
    lines.push('- Escala grande: tablas de movimientos/eventos/auditoría particionadas por rango de fecha (mensual), índices BRIN en columnas de tiempo, paginación por cursor (keyset), vistas materializadas para reportes, pool de conexiones (pgbouncer) y réplica de lectura para reportes. Verifica las consultas críticas con EXPLAIN (ANALYZE, BUFFERS).');
  else if (d.scale === 'mediana') lines.push('- Escala mediana: índices por consulta, paginación por cursor en listados largos y vistas materializadas solo para agregados costosos.');
  lines.push('- Prohibido: montos en float/real/double, timestamp sin zona, serial, SELECT *, SQL con valores interpolados.');
  return lines.filter(Boolean).join('\n');
}

/**
 * Fase 1 de una app nueva: el encargo de diseño que recibe la IA ANTES de escribir
 * funcionalidades. Produce el documento de arquitectura y el esquema de datos.
 */
export function designTask(cfg: ArchitectureConfig): string {
  const bp = BLUEPRINTS.find((b) => b.id === cfg.blueprint);
  const api = cfg.parts.find((p) => p.kind === 'nestjs');
  const web = cfg.parts.find((p) => p.kind === 'angular');
  const d = cfg.data;
  const out = [
    `# Arquitectura: diseño inicial (${bp?.title ?? cfg.blueprint})`,
    '',
    'Antes de escribir funcionalidades, define la arquitectura completa del sistema. Entrega:',
    '',
    '1. `docs/arquitectura.md`:',
    '   - Sección `## Módulos` con una línea por módulo del negocio, así: `- \`solicitudes\`: responsabilidad, tablas que usa y qué consume la web`. Guardian la usa para guiar y verificar la construcción, módulo por módulo (no incluyas auth, health ni database: se construyen aparte).',
    '   - Modelo de datos en un diagrama Mermaid `erDiagram` con todas las entidades, claves y relaciones (cardinalidad).',
    '   - Por cada tabla: propósito, columnas clave, índices y la consulta que sirve cada índice.',
    '   - Flujos de autenticación y permisos por rol.',
  ];
  if (d?.charges.length || d?.money === 'libro') out.push('   - Flujo de los procesos automáticos de cargos y montos: disparador, cálculo, idempotencia, registro y reintentos; diagrama de secuencia Mermaid.');
  if (d?.reports) out.push('   - Vistas y vistas materializadas: qué reporte alimenta cada una y cada cuánto se refrescan.');
  if (d?.scale === 'grande') out.push('   - Plan de escala: tablas particionadas, estrategia de índices, paginación por cursor y réplica de lectura.');
  if (api && cfg.database === 'postgres') {
    out.push(
      `2. \`${api.path}/src/database/schema.ts\`: esquema Drizzle completo con tipos, claves foráneas, índices${d?.multiTenant ? ', tenant_id' : ''} y CHECKs.`,
      `3. \`${api.path}/drizzle/0001_base.sql\` (migración SQL): extensiones necesarias, triggers de updated_at${d?.money === 'libro' ? ', trigger de doble partida' : ''}${d?.reports ? ', vistas v_* y vistas materializadas mv_* con su índice único' : ''}${d?.multiTenant ? ', políticas RLS' : ''}${d?.scale === 'grande' ? ', particiones por rango de fecha' : ''}${d?.audit ? ', tabla de auditoría' : ''}.`,
    );
  }
  const facs = cfg.facciones ?? [];
  if (facs.length) {
    out.splice(out.indexOf('   - Flujos de autenticación y permisos por rol.'), 1, `   - Sección \`## Facciones\`: qué hace cada público (${facs.map((f) => f.id).join(', ')}), sus pantallas principales y qué módulos usa; permisos por rol y por recurso.`, '   - Flujos de autenticación y permisos por rol.');
  }
  if (api && facs.length) {
    out.push(
      `4. API por facción: \`${api.path}/src/facciones/<facción>/\` (${facs.map((f) => f.id).join(', ')}) con su módulo raíz registrado en \`/api/<facción>\` (RouterModule) y su guard de rol; el dominio compartido en \`${api.path}/src/modules/<dominio>/\` (service, repositorio, entities) SOLO con su estructura. La lógica se implementa después, skill por skill.`,
    );
    for (const f of facs.filter((x) => x.web)) out.push(`5. Web de ${f.title} (\`${f.web}\`): layout, rutas con carga diferida y la carpeta features/<funcionalidad>/ de cada una.`);
  } else {
    if (api) out.push(`4. Un módulo por dominio en \`${api.path}/src/modules/<dominio>/\` SOLO con su estructura (module, controller, service, dto/) para las entidades principales; la lógica se implementa en tareas siguientes.`);
    if (web) out.push(`5. En la web (\`${web.path}\`), las rutas con carga diferida por funcionalidad y la carpeta features/<funcionalidad>/ de cada una.`);
  }
  if (d?.domain) out.push('', `## Negocio\n${d.domain}`);
  if (d?.entities.length) out.push('', `## Entidades principales\n${d.entities.map((e) => `- ${e}`).join('\n')}`);
  out.push(
    '',
    'Si no cabe todo en esta entrega, entrega primero `docs/arquitectura.md` y el esquema, y deja migraciones y módulos en followUps (uno por paso).',
    'Respeta la arquitectura y las reglas de base de datos de Guardian: se rechazan montos en float, fechas sin zona, serial y SELECT *.',
  );
  return out.join('\n');
}

// ── Verificación de propuestas ───────────────────────────────────────────

export interface ArchitectureChange {
  file: string;
  action: 'create' | 'modify' | 'delete';
  content?: string;
}

/** Violaciones de arquitectura en los cambios propuestos por la IA. */
export function checkArchitecture(changes: ArchitectureChange[], cfg: ArchitectureConfig, ctx: ArchitectureContext = {}): Violation[] {
  const out: Violation[] = [];
  for (const ch of changes) {
    if (ch.action === 'delete') continue;
    const file = normPath(ch.file);
    // Código nuevo fuera de toda parte: la IA inventó una carpeta (p. ej. src/auth en la raíz
    // cuando la API vive en module-school-api/). Se rechaza y se dice dónde va.
    // Solo si la arquitectura está al día (todas sus carpetas existen): si no, la regla bloquearía todo.
    if (ch.action === 'create' && CODE_FILE.test(file) && !partsFor(file, cfg).length && !OUTSIDE_PARTS_OK.test(file) && cfg.parts.length && ctx.missingParts !== undefined && !ctx.missingParts.length) {
      out.push({ code: 'arquitectura:fuera-de-partes', message: `${file} no pertenece a ninguna parte del proyecto. ${partsSummary(cfg)} Ponlo dentro de la parte que corresponde.`, file });
    }
    for (const part of partsFor(file, cfg)) {
      // Código de servidor en la web (o de la web en la API): no compila y no es su lugar.
      if (ch.content && /\.(ts|tsx|js|mjs)$/.test(file) && (ch.action === 'create' || part.kind !== 'contracts')) {
        const wrong = wrongSideImport(part.kind, ch.content);
        if (wrong) {
          const api = cfg.parts.find((p) => p.kind === 'nestjs');
          const web = cfg.parts.find((p) => p.kind === 'angular');
          out.push({
            code: `arquitectura:${part.kind}:${part.kind === 'angular' ? 'codigo-de-servidor' : 'codigo-de-web'}`,
            message:
              part.kind === 'angular'
                ? `${file} importa «${wrong.spec}», que es código de servidor: no va en la web.${api ? ` Va en la API (${api.path}/).` : ''}`
                : `${file} importa «${wrong.spec}», que es código de la web: no va en la API.${web ? ` Va en ${web.path}/.` : ''}`,
            file,
            line: wrong.line,
          });
        }
      }
      const rules = RULES[part.kind];
      const rel = part.path === '.' ? file : file.slice(part.path.length + 1);
      const isNew = ch.action === 'create';
      // En proyectos existentes, el código heredado no bloquea: solo lo nuevo sigue la arquitectura.
      const enforce = cfg.mode === 'nueva' || isNew;

      if (isNew && /\.(ts|tsx|html|scss|css)$/.test(rel)) {
        const name = posix.basename(rel);
        if (!/^[a-z0-9]+(?:[-.][a-z0-9]+)*\.(ts|tsx|html|scss|css)$/.test(name)) {
          out.push({ code: `arquitectura:${part.kind}:nombre`, message: `${rules.label}: nombres de archivo en kebab-case (p. ej. ${kebab(name)}).`, file });
        }
      }
      if (isNew && rules.layout && /\.ts$/.test(rel) && rel.startsWith(rules.layout.base)) {
        const inner = rel.slice(rules.layout.base.length);
        if (!rules.layout.allowed.test(inner)) {
          out.push({ code: `arquitectura:${part.kind}:ubicacion`, message: `${rules.label}: ${file} está fuera de la estructura. Va en ${rules.layout.hint}`, file });
        }
      }
      const ngMajor = part.kind === 'angular' ? ctx.angular?.[part.path] : undefined;
      // Plantillas externas: también usan el control de flujo nativo.
      if (enforce && ch.content && part.kind === 'angular' && /\.html$/.test(rel) && rel.startsWith('src/app/')) {
        const cf = rules.forbidden.find((f) => f.id === 'control-flow-legado')!;
        const m = cf.re.exec(ch.content);
        if (m) out.push({ code: `arquitectura:angular:${cf.id}`, message: `${rules.label}: ${cf.message}`, file, line: ch.content.slice(0, m.index).split('\n').length });
      }
      if (!enforce || !ch.content || !/\.(ts|tsx|js|cjs|mjs|json|sql)$/.test(rel)) continue;
      for (const p of /\.sql$/.test(rel) ? [] : rules.forbidden) {
        if (!ngApplies(p, ngMajor)) continue;
        if (p.only && !p.only.test(rel)) continue;
        if (p.except && p.except.test(rel)) continue;
        if (p.id === 'onpush' && !/@Component\s*\(/.test(ch.content)) continue;
        const m = p.re.exec(ch.content);
        if (m) {
          const line = ch.content.slice(0, m.index).split('\n').length;
          out.push({ code: `arquitectura:${part.kind}:${p.id}`, message: `${rules.label}: ${p.message}`, file, line });
        }
      }
      if (part.kind === 'nestjs' && cfg.database === 'postgres' && DB_FILE.test(rel)) {
        for (const p of dbPatterns(cfg)) {
          if (p.except && p.except.test(rel)) continue;
          const m = p.re.exec(ch.content);
          if (m) out.push({ code: `arquitectura:datos:${p.id}`, message: `Base de datos: ${p.message}`, file, line: ch.content.slice(0, m.index).split('\n').length });
        }
      }
      if (cfg.facciones?.length && enforce && /\.ts$/.test(rel)) out.push(...crossFaccion(file, ch.content, cfg));
      if (part.kind === 'nestjs' && enforce && /\/dto\/[^/]+\.ts$/.test(`/${rel}`) && /\bclass\s+\w+/.test(ch.content) && !/@(Is[A-Z]\w*|Min|Max|Length|Matches|ValidateNested|Type)\s*\(|z\.object\(/.test(ch.content)) {
        out.push({ code: 'arquitectura:nestjs:dto-sin-validacion', message: 'NestJS: el DTO no valida nada; añade decoradores de class-validator (o un esquema zod).', file });
      }
    }
  }
  return dedupeViolations(out);
}

/**
 * Facciones aisladas: una web no importa código de otra web, y la parte de la API de una
 * facción no importa la de otra (lo común va en modules/<dominio>/ o en libs/contracts).
 */
function crossFaccion(file: string, content: string, cfg: ArchitectureConfig): Violation[] {
  const mine = faccionOf(file, cfg);
  if (!mine) return [];
  const out: Violation[] = [];
  for (const m of content.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)) {
    const spec = m[1]!;
    if (!spec.startsWith('.')) continue;
    const target = posix.normalize(posix.join(posix.dirname(normPath(file)), spec));
    const other = faccionOf(target.endsWith('.ts') ? target : `${target}.ts`, cfg);
    if (other && other !== mine) {
      out.push({
        code: 'arquitectura:facciones:mezcla',
        message: `Facciones: ${file} (${mine}) importa código de la facción «${other}» (${spec}). Lo compartido va en src/modules/<dominio>/ de la API o en libs/contracts.`,
        file,
        line: content.slice(0, m.index).split('\n').length,
      });
    }
  }
  return out;
}

/** Bloque que recibe la IA en cada tarea. */
export function architecturePromptBlock(cfg: ArchitectureConfig, ctx: ArchitectureContext = {}): string {
  const bp = BLUEPRINTS.find((b) => b.id === cfg.blueprint);
  const lines = [
    `## Arquitectura del proyecto: ${bp?.title ?? cfg.blueprint} (${cfg.mode === 'nueva' ? 'obligatoria en todo el código' : 'obligatoria en archivos nuevos; el código heredado se mejora al tocarlo'})`,
    `Base de datos: ${cfg.database === 'postgres' ? 'PostgreSQL con Drizzle y migraciones' : 'ninguna'}. Autenticación: ${cfg.auth === 'sesion-cookie' ? 'sesión en cookie httpOnly + SameSite=Lax/Strict + CSRF' : cfg.auth === 'jwt-rotativo' ? 'JWT de vida corta con refresh rotativo en cookie httpOnly' : 'sin autenticación'}.`,
    'Guardian RECHAZA la propuesta si un archivo nuevo queda fuera de esta estructura o usa un patrón prohibido.',
    `Dónde va cada cosa: ${partsSummary(cfg)} El código de servidor (NestJS, Node, base de datos) va SOLO en la API; la web no importa nada de servidor. No crees carpetas nuevas fuera de estas partes.`,
  ];
  if (ctx.missingParts?.length) lines.push(`ATENCIÓN: la arquitectura menciona carpetas que no existen (${ctx.missingParts.join(', ')}). Antes de crear código, ubica dónde están de verdad la web y la API y pon cada archivo en su carpeta real; si no estás seguro, pregúntalo en lugar de inventar una carpeta.`);
  for (const p of cfg.parts) {
    const r = RULES[p.kind];
    lines.push(`\n### ${r.label} · ${p.path === '.' ? 'raíz' : p.path}`);
    if (r.layout) lines.push(`- Estructura (${p.path === '.' ? '' : `${p.path}/`}${r.layout.base}): ${r.layout.hint}`);
    const ng = p.kind === 'angular' ? ctx.angular?.[p.path] : undefined;
    if (ng !== undefined && ng < ANGULAR_CURRENT) {
      lines.push(`- Este proyecto usa Angular ${ng} (la vigente es la ${ANGULAR_CURRENT}). Usa solo APIs disponibles en la ${ng}: sin \`@Service()\` ni \`injectAsync()\` (usa \`@Injectable({ providedIn: 'root' })\`), declara \`changeDetection: ChangeDetectionStrategy.OnPush\` en cada componente${ng < 21 ? ' y usa formularios reactivos tipados en lugar de Signal Forms' : ''}. Para actualizar: \`ng update @angular/core @angular/cli\` (con permiso).`);
    }
    for (const c of r.conventions) lines.push(`- ${c}`);
    lines.push(`- Prohibido: ${r.forbidden.filter((f) => ngApplies(f, ng)).map((f) => f.message.replace(/\.$/, '')).join('; ')}.`);
  }
  if (cfg.facciones?.length) lines.push(`\n${faccionesPromptBlock(cfg)}`);
  const data = dataPromptBlock(cfg);
  if (data) lines.push(`\n${data}`);
  return lines.join('\n');
}

export function faccionesPromptBlock(cfg: ArchitectureConfig): string {
  const api = cfg.parts.find((p) => p.kind === 'nestjs');
  const list = (cfg.facciones ?? []).map((f) => `- **${f.id}** (${f.title}): web ${f.web ? `\`${f.web}\`` : '(sin web propia)'}${api ? ` · API \`${api.path}/src/facciones/${f.id}/<módulo>/\` → \`/api/${f.id}/…\`` : ''}`);
  return [
    '### Facciones (públicos de la app)',
    ...list,
    api ? `- La API registra cada facción con su prefijo (RouterModule: \`/api/<facción>\`). En \`src/facciones/<facción>/<módulo>/\` van SOLO el controller y los DTOs de ese público; la lógica y el acceso a datos viven una vez en \`src/modules/<dominio>/\` (dominio compartido).` : '',
    '- Cada facción tiene su guard de rol: clientes no llegan a rutas de negocio ni de administración, y viceversa. Los permisos se comprueban por recurso (que sea suyo), no solo por rol.',
    '- Una web nunca importa código de otra web, y una facción de la API nunca importa la de otra: lo compartido va en el dominio o en `libs/contracts/src/<facción>/`. Guardian lo rechaza.',
  ]
    .filter(Boolean)
    .join('\n');
}

// ── Estado base (sin IA) ─────────────────────────────────────────────────

export interface ArchitectureCheck {
  id: string;
  part: string;
  title: string;
  status: 'pass' | 'fail' | 'pendiente';
  detail?: string;
  /** Encargo listo para la IA si falla. */
  fix?: string;
}

export interface ArchitectureStatus {
  config?: ArchitectureConfig;
  blueprint?: Blueprint;
  suggestion?: { blueprint: string; parts: ArchitecturePart[] };
  checks: ArchitectureCheck[];
  plan: CreationStep[];
  score: number;
  /** Tecnologías elegidas para el proyecto, con la versión instalada si ya existe. */
  technologies?: Technology[];
}

export interface Technology {
  /** Identificador del logo (angular, nestjs, postgresql, drizzle, typescript, electron, capacitor, vitest, pwa). */
  id: string;
  name: string;
  /** Versión mayor.menor instalada; sin instalar, la base que usa Guardian. */
  version?: string;
  role: string;
}

function depVersion(root: string, dirs: string[], dep: string): string | undefined {
  for (const dir of [...dirs, '.']) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      const v = pkg.dependencies?.[dep] ?? pkg.devDependencies?.[dep];
      const m = v && /(\d+)(?:\.(\d+))?/.exec(v);
      if (m) return m[2] !== undefined ? `${m[1]}.${m[2]}` : m[1];
    } catch {
      /* sin package.json */
    }
  }
  return undefined;
}

/** Tecnologías del proyecto según su arquitectura (para mostrarlas con su logo). */
export function projectTechnologies(root: string, cfg: ArchitectureConfig): Technology[] {
  const dirsOf = (k: PartKind) => cfg.parts.filter((p) => p.kind === k).map((p) => p.path);
  const out: Technology[] = [];
  const add = (id: string, name: string, role: string, dirs: string[], dep?: string, base?: string) =>
    out.push({ id, name, role, version: (dep && depVersion(root, dirs, dep)) || base });
  const web = dirsOf('angular');
  const api = dirsOf('nestjs');
  if (web.length) add('angular', 'Angular', web.length > 1 ? `${web.length} webs · zoneless + Signals` : 'Interfaz · zoneless + Signals', web, '@angular/core', String(ANGULAR_CURRENT));
  if (api.length) add('nestjs', 'NestJS', 'API por módulos de dominio', api, '@nestjs/core');
  if (cfg.database === 'postgres') {
    add('postgresql', 'PostgreSQL', 'Base de datos relacional', api);
    add('drizzle', 'Drizzle ORM', 'Esquema tipado y migraciones', api, 'drizzle-orm');
  }
  add('typescript', 'TypeScript', 'Estricto en todo el proyecto' + (dirsOf('contracts').length ? ', con contratos compartidos' : ''), [...web, ...api], 'typescript');
  if (dirsOf('electron').length) add('electron', 'Electron', 'App de escritorio aislada', dirsOf('electron'), 'electron');
  if (dirsOf('capacitor').length) add('capacitor', 'Capacitor', 'App móvil Android e iOS', dirsOf('capacitor'), '@capacitor/core');
  if (cfg.blueprint === 'web') add('pwa', 'PWA', 'Instalable en el teléfono', web);
  if (web.length || api.length) add('vitest', 'Vitest', 'Pruebas unitarias', [...web, ...api], 'vitest');
  return out;
}

export interface CreationStep {
  id: string;
  /** terminal: comando que el usuario aprueba; ia: encargo para la IA (pasa por Guardian). */
  kind: 'terminal' | 'ia';
  title: string;
  command: string;
  /** Encargo para la IA cuando kind = 'ia'. */
  task?: string;
  done: boolean;
  why: string;
}

function read(root: string, rel: string): string {
  try {
    return readFileSync(join(root, rel), 'utf8');
  } catch {
    return '';
  }
}

function filesUnder(dir: string, max = 400): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    if (out.length >= max || !existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.') || e.name === 'dist') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|json)$/.test(e.name)) out.push(p);
      if (out.length >= max) return;
    }
  };
  walk(dir);
  return out;
}

function grepAny(files: string[], re: RegExp): boolean {
  return files.some((f) => {
    try {
      return re.test(readFileSync(f, 'utf8'));
    } catch {
      return false;
    }
  });
}

/** Qué cumple hoy el proyecto de la base de su arquitectura (y qué falta crear). */
export function architectureStatus(root: string): ArchitectureStatus {
  const config = readArchitecture(root);
  if (!config) return { suggestion: suggestBlueprint(root), checks: [], plan: [], score: 0 };
  const checks: ArchitectureCheck[] = [];
  const plan = creationPlan(root, config);

  for (const part of config.parts) {
    const base = join(root, part.path);
    const exists = existsSync(join(base, 'package.json'));
    const add = (id: string, title: string, ok: boolean, fix: string, detail?: string) =>
      checks.push({ id: `${part.name}:${id}`, part: part.name, title, status: exists ? (ok ? 'pass' : 'fail') : 'pendiente', fix: ok ? undefined : fix, detail });
    const where = part.path === '.' ? '' : `${part.path}/`;

    if (part.kind === 'angular') {
      const appConfig = read(base, 'src/app/app.config.ts');
      const tsconfig = read(base, 'tsconfig.json');
      const routes = read(base, 'src/app/app.routes.ts');
      const srcFiles = filesUnder(join(base, 'src', 'app'));
      const ng = angularMajor(root, part.path);
      // Desde Angular 21 zoneless es el predeterminado: basta con no volver a activar zone.js.
      const zoneless =
        /provideZonelessChangeDetection|provideExperimentalZonelessChangeDetection/.test(appConfig) ||
        ((ng ?? 0) >= 21 && !!appConfig && !/provideZoneChangeDetection/.test(appConfig) && !/["']zone\.js["']/.test(read(base, 'angular.json')));
      add('zoneless', 'Detección de cambios sin zone.js', zoneless, `En ${where}src/app/app.config.ts quita provideZoneChangeDetection() (o activa provideZonelessChangeDetection() si usas Angular < 21) y elimina zone.js de polyfills en angular.json.`);
      add('angular-vigente', `Angular ${ANGULAR_CURRENT} (versión vigente)`, (ng ?? 0) >= ANGULAR_CURRENT, `Actualiza ${where} con \`npx ng update @angular/core@${ANGULAR_CURRENT} @angular/cli@${ANGULAR_CURRENT}\` (requiere Node 22.22 o superior); aplica sus migraciones automáticas y revisa el registro de cambios.`, ng ? `Instalado: Angular ${ng}` : undefined);
      add('strict', 'TypeScript estricto', /"strict"\s*:\s*true/.test(tsconfig), `En ${where}tsconfig.json activa "strict": true y "noImplicitOverride", "noPropertyAccessFromIndexSignature".`);
      add('estructura', 'Carpetas core/, shared/ y features/', ['core', 'shared', 'features'].every((d) => existsSync(join(base, 'src', 'app', d))), `Crea en ${where}src/app/ las carpetas core/ (servicios únicos, interceptores, guards), shared/ (componentes reutilizables) y features/ (una carpeta por funcionalidad con pages/, components/ y data/). Mueve lo existente si hace falta.`);
      add('rutas-diferidas', 'Rutas con carga diferida', /loadComponent|loadChildren/.test(routes), `En ${where}src/app/app.routes.ts carga cada funcionalidad con loadComponent/loadChildren.`);
      add('interceptor', 'Interceptor HTTP (credenciales, CSRF y errores)', /HttpInterceptorFn|withInterceptors/.test(appConfig) || grepAny(srcFiles, /HttpInterceptorFn/), `Crea en ${where}src/app/core/http/ un interceptor funcional que envíe credenciales (cookies httpOnly), el token CSRF y traduzca errores sin exponer detalles; regístralo con withInterceptors en app.config.ts.`);
      add('csp', 'Política de seguridad de contenido (CSP)', /Content-Security-Policy/i.test(read(base, 'src/index.html')) || existsSync(join(root, 'deploy')), `Define una CSP estricta para ${part.name}: en src/index.html (meta) o en la configuración del servidor web (default-src 'self'; object-src 'none'; frame-ancestors 'none').`);
    }

    if (part.kind === 'nestjs') {
      const main = read(base, 'src/main.ts');
      const appModule = read(base, 'src/app.module.ts');
      const srcFiles = filesUnder(join(base, 'src'));
      add('helmet', 'Cabeceras de seguridad (helmet)', /helmet/.test(main), `En ${where}src/main.ts aplica app.use(helmet()) con CSP y HSTS.`);
      add('validacion', 'ValidationPipe estricto', /ValidationPipe\s*\(\s*\{[^}]*whitelist\s*:\s*true[^}]*forbidNonWhitelisted\s*:\s*true/s.test(main) || /ValidationPipe\s*\(\s*\{[^}]*forbidNonWhitelisted\s*:\s*true[^}]*whitelist\s*:\s*true/s.test(main), `En ${where}src/main.ts registra un ValidationPipe global con whitelist, forbidNonWhitelisted y transform.`);
      add('cors', 'CORS con lista blanca', /enableCors\s*\(\s*\{[\s\S]*origin/.test(main) && !/origin\s*:\s*(['"]\*['"]|true)/.test(main), `En ${where}src/main.ts habilita CORS solo para los orígenes de la configuración validada (credentials: true).`);
      add('config', 'Configuración validada al arrancar', existsSync(join(base, 'src', 'config')) && grepAny(filesUnder(join(base, 'src', 'config')), /z\.object|Joi\.object|validate/), `Crea ${where}src/config/ con un esquema (zod) que valide todas las variables al arrancar y un ConfigService tipado; el resto del código no lee process.env.`);
      add('throttler', 'Límite de peticiones (Throttler)', /ThrottlerModule/.test(appModule) || grepAny(srcFiles, /ThrottlerModule/), `Registra ThrottlerModule global en ${where}src/app.module.ts con un guard APP_GUARD y límites más estrictos en login/registro.`);
      add('errores', 'Filtro global de errores sin trazas', /useGlobalFilters|APP_FILTER/.test(main + appModule) || grepAny(srcFiles, /APP_FILTER|implements ExceptionFilter/), `Crea en ${where}src/common/filters/ un filtro global que registre el error con requestId y responda al cliente sin trazas ni mensajes internos.`);
      add('health', 'Endpoint /health', existsSync(join(base, 'src', 'health')) || grepAny(srcFiles, /['"]health['"]|TerminusModule/), `Crea ${where}src/health/ con un endpoint GET /health (público, sin datos sensibles) que compruebe la base de datos.`);
      add('modulos', 'Módulos por dominio', existsSync(join(base, 'src', 'modules')), `Organiza ${where}src/ en modules/<dominio>/ (controller, service, dto/, entities/) y common/ para lo transversal.`);
      if (config.database === 'postgres') {
        const d = config.data ?? DEFAULT_DATA_DESIGN;
        const sql = filesUnder(join(base, 'drizzle')).concat(filesUnder(join(base, 'src', 'database'))).filter((f) => /\.(sql|ts)$/.test(f));
        // El esquema real: todos los archivos de Drizzle de la API + las migraciones SQL (no solo schema.ts).
        let model: ReturnType<typeof projectDataModel> | undefined;
        try {
          model = projectDataModel(root, config);
        } catch {
          model = undefined;
        }
        const health = model ? databaseHealth(model) : undefined;
        const has = (prefix: string) => (health?.findings ?? []).filter((f) => f.id.startsWith(prefix));
        const hasSchema = !!model?.tables.some((t) => t.defined?.includes('drizzle'));
        add('documento', 'Documento de arquitectura', existsSync(join(root, 'docs', 'arquitectura.md')), 'Ejecuta el paso «Diseñar la arquitectura y la base de datos» para generar docs/arquitectura.md con el modelo relacional.');
        add('esquema', 'Esquema relacional', hasSchema && !!model?.relations.length, `Define el esquema de Drizzle en ${where}src/database/ con claves foráneas (references o foreignKey) e índices.`, model ? `${model.tables.length} tablas · ${model.relations.length} relaciones` : undefined);
        if (hasSchema) {
          const money = has('dinero-flotante');
          const dates = has('fecha-sin-zona');
          const fkIdx = has('fk-sin-indice');
          add('montos', 'Montos en numeric', !money.length, `Cambia a numeric(14,2) (o bigint en centavos): ${money.map((f) => f.title.replace(/^.*: /, '')).join(', ')}.`);
          add('fechas', 'Fechas con zona horaria', !dates.length, `Usa timestamptz (withTimezone: true) en: ${dates.map((f) => f.title.replace(/^.*: /, '')).join(', ')}.`);
          add('indices', 'Índices en claves foráneas', !!model?.relations.length && !fkIdx.length, fkIdx.length ? `Crea los índices que faltan: ${fkIdx.map((f) => f.title.replace(/^.*: /, '')).join(', ')}.` : `Añade claves foráneas con su índice en ${where}src/database/.`, fkIdx.length ? `${fkIdx.length} clave(s) foránea(s) sin índice` : undefined);
        }
        if (d.multiTenant) add('rls', 'Aislamiento por empresa (RLS)', (grepAny(sql, /ENABLE ROW LEVEL SECURITY|enableRLS|pgPolicy/i) || !!model?.tables.some((t) => t.rls?.enabled)) && !has('sin-rls').length, has('sin-rls').length ? `Activa RLS + FORCE y la política por tenant_id en: ${has('sin-rls').map((f) => f.objects[0]).join(', ')}.` : 'Activa Row Level Security por tenant_id en las tablas del negocio (migración SQL).');
        if (d.reports) add('vistas', 'Vistas de reportes', !!model?.views?.length || grepAny(sql, /CREATE (MATERIALIZED )?VIEW|pgView|pgMaterializedView/i), 'Crea vistas v_* y vistas materializadas mv_* para los reportes.');
        if (d.money === 'libro') add('libro', 'Libro de movimientos inmutable', grepAny(sql, /movimientos|ledger/i) && grepAny(sql, /TRIGGER/i), 'Crea movimientos con doble partida y un trigger que impida UPDATE/DELETE.');
        if (d.charges.length) add('cargos', 'Procesos automáticos de cargos', grepAny(srcFiles, /@Cron\(|@Interval\(|BullMQ|@Processor\(/) && grepAny(srcFiles.concat(sql), /SKIP LOCKED|pg_advisory|idempot/i), `Crea en ${where}src/modules/cargos/ un job programado idempotente (FOR UPDATE SKIP LOCKED + clave única por regla y periodo).`);
        if (d.scale === 'grande') add('particiones', 'Particiones por fecha', !!model?.tables.some((t) => t.partitionBy) || grepAny(sql, /PARTITION BY RANGE/i), 'Particiona por rango de fecha las tablas de movimientos, eventos y auditoría.');
        if (d.audit) add('auditoria', 'Tabla de auditoría', grepAny(sql, /auditoria|audit_log/i), 'Crea la tabla de auditoría (actor, acción, antes/después en jsonb).');
        add('migraciones', 'Migraciones de base de datos', ['drizzle', 'migrations', 'src/database/migrations'].some((d) => existsSync(join(base, d))) || existsSync(join(base, 'drizzle.config.ts')), `Configura Drizzle en ${where} (drizzle.config.ts, src/database/schema.ts) con migraciones versionadas; nunca sincronización automática.`);
      }
    }

    if (part.kind === 'contracts') {
      add('tipos', 'Paquete de contratos compartidos', existsSync(join(base, 'src', 'index.ts')), `Crea ${where}src/index.ts con los DTOs compartidos entre web y api.`);
    }

    if (part.kind === 'electron') {
      const files = filesUnder(join(base, 'src'));
      add('aislamiento', 'Renderer aislado (contextIsolation y sandbox)', grepAny(files, /contextIsolation\s*:\s*true/) && grepAny(files, /sandbox\s*:\s*true/), `En ${where}src/main.ts crea las ventanas con contextIsolation: true, sandbox: true y nodeIntegration: false.`);
      add('ipc', 'IPC con lista blanca', grepAny(files, /contextBridge\.exposeInMainWorld/), `Expón en ${where}src/preload.ts solo métodos concretos con contextBridge y valida el origen y los argumentos en ipcMain.`);
    }
  }

  const relevant = checks.filter((c) => c.status !== 'pendiente');
  const score = relevant.length ? Math.round((relevant.filter((c) => c.status === 'pass').length / relevant.length) * 100) : 0;
  return { config, blueprint: BLUEPRINTS.find((b) => b.id === config.blueprint), checks, plan, score, technologies: projectTechnologies(root, config) };
}

// ── Crear una app nueva ──────────────────────────────────────────────────

/**
 * Pasos para generar cada parte con su CLI oficial. Se ejecutan en la terminal de
 * Guardian (que pide permiso) y se marcan como hechos al detectar los archivos.
 */
export function creationPlan(root: string, cfg: ArchitectureConfig): CreationStep[] {
  const steps: CreationStep[] = [];
  const has = (rel: string) => existsSync(join(root, rel));
  for (const p of cfg.parts) {
    if (p.path === '.') continue;
    const name = basename(p.path);
    if (p.kind === 'angular') {
      steps.push({
        kind: 'terminal',
        id: `${p.name}:crear`,
        title: `Crear la web Angular en ${p.path}`,
        command: `npx -y @angular/cli@latest new ${name} --directory ${p.path} --style=scss --routing --ssr=false --zoneless --test-runner=vitest --ai-config=none --skip-git --package-manager=npm --defaults`,
        done: has(`${p.path}/angular.json`),
        why: `Angular CLI (v${ANGULAR_CURRENT}) genera la estructura oficial vigente: standalone, zoneless, OnPush por defecto, TypeScript estricto y pruebas con Vitest.`,
      });
    }
    if (p.kind === 'nestjs') {
      steps.push({
        kind: 'terminal',
        id: `${p.name}:crear`,
        title: `Crear la API NestJS en ${p.path}`,
        command: `npx -y @nestjs/cli@latest new ${name} --directory ${p.path} --package-manager npm --skip-git --strict`,
        done: has(`${p.path}/nest-cli.json`),
        why: 'Nest CLI genera el proyecto oficial con TypeScript estricto y pruebas.',
      });
      const deps = ['helmet', '@nestjs/throttler', '@nestjs/config', '@nestjs/terminus', 'class-validator', 'class-transformer', 'zod', 'argon2', 'cookie-parser'];
      if (cfg.database === 'postgres') deps.push('drizzle-orm', 'pg');
      if (cfg.data?.charges.length || (cfg.data?.reports && cfg.data.scale !== 'pequena')) deps.push('@nestjs/schedule');
      steps.push({
        kind: 'terminal',
        id: `${p.name}:seguridad`,
        title: `Dependencias de seguridad${cfg.database === 'postgres' ? ' y base de datos' : ''} en ${p.path}`,
        command: `npm install -w ${p.path} ${deps.join(' ')}${cfg.database === 'postgres' ? ` && npm install -D -w ${p.path} drizzle-kit @types/pg @types/cookie-parser` : ` && npm install -D -w ${p.path} @types/cookie-parser`}`,
        done: /"helmet"/.test(read(root, `${p.path}/package.json`)),
        why: 'Helmet, límite de peticiones, configuración validada, health, validación de DTOs y hash de contraseñas con argon2.',
      });
    }
    if (p.kind === 'capacitor') {
      steps.push({
        kind: 'terminal',
        id: `${p.name}:crear`,
        title: `Añadir Capacitor a ${p.path}`,
        command: `npm install -w ${p.path} @capacitor/core @capacitor/android @capacitor/ios && npm install -D -w ${p.path} @capacitor/cli`,
        done: /"@capacitor\/core"/.test(read(root, `${p.path}/package.json`)),
        why: 'La misma app Angular, empaquetada para Android e iOS.',
      });
      steps.push({
        kind: 'terminal',
        id: `${p.name}:plataformas`,
        title: 'Crear los proyectos Android e iOS',
        command: `cd ${p.path} && npx cap init ${basename(root)} com.${basename(root).replace(/[^a-z0-9]/gi, '').toLowerCase()}.app --web-dir dist/${name}/browser && npm run build && npx cap add android && npx cap add ios`,
        done: has(`${p.path}/android`),
        why: 'Capacitor (el sucesor de Cordova) genera los proyectos nativos; npm run build:android y build:ios los empaquetan.',
      });
    }
    if (p.kind === 'electron') {
      steps.push({
        kind: 'terminal',
        id: `${p.name}:crear`,
        title: `Dependencias de Electron en ${p.path}`,
        command: `npm install -D -w ${p.path} electron electron-builder typescript`,
        done: /"electron"/.test(read(root, `${p.path}/package.json`)),
        why: 'Proceso principal aislado; la ventana carga la web Angular.',
      });
    }
  }
  if (cfg.mode === 'nueva') {
    steps.push({
      kind: 'ia',
      id: 'diseno',
      title: 'Diseñar la arquitectura y la base de datos',
      command: '',
      task: designTask(cfg),
      done: has('docs/arquitectura.md'),
      why: 'Primera fase del desarrollo: mapa de módulos, modelo relacional, índices, vistas y procesos automáticos antes de escribir funcionalidades.',
    });
  }
  const web = cfg.parts.find((p) => p.kind === 'angular');
  const ds = loadDesign(root);
  if (web && ds?.brand) {
    steps.push({
      kind: 'ia',
      id: 'aplicar-diseno',
      title: 'Aplicar el diseño (tokens, tema y pantallas)',
      command: '',
      task: designApplyTask(ds, web.path),
      done: has(`${web.path}/src/styles/tokens.scss`) || has(`${web.path}/src/styles/tokens.css`),
      why: 'Lleva al código los colores, la tipografía y la forma elegidos; luego se construye cada pantalla (login, registro…) con sus referencias.',
    });
  }
  return steps;
}

// ── Ejecutar y empaquetar ───────────────────────────────────────────────

/** Scripts de la raíz para ejecutar y construir cada parte (Guardian los usa en «Ejecutar»). */
/** Webs Angular del proyecto con su puerto de desarrollo (4200, 4201…). */
export function webPorts(parts: ArchitecturePart[]): { part: ArchitecturePart; port: number; tag: string }[] {
  const webs = [...new Map(parts.filter((p) => p.kind === 'angular').map((p) => [p.path, p])).values()];
  return webs.map((part, i) => ({ part, port: 4200 + i, tag: webs.length > 1 ? part.name : 'web' }));
}

/** Cómo apuntar npm a una parte: con workspaces, `-w ruta`; sin ellos, `--prefix ruta`. */
function npmAt(path: string, workspaces: boolean): string {
  return workspaces ? `-w ${path}` : `--prefix ${path}`;
}

/** Ruta del proxy de /api vista desde la carpeta de una parte (apps/web → ../../scripts/…). */
function proxyFrom(path: string): string {
  return `${'../'.repeat(path.split('/').filter(Boolean).length)}scripts/proxy.conf.json`;
}

export function runScripts(parts: ArchitecturePart[], workspaces = true): Record<string, string> {
  const at = (p: string) => npmAt(p, workspaces);
  const webs = webPorts(parts);
  const web = webs[0]?.part;
  const api = parts.find((p) => p.kind === 'nestjs');
  const mobile = parts.find((p) => p.kind === 'capacitor');
  const desktop = parts.find((p) => p.kind === 'electron');
  const scripts: Record<string, string> = {};
  const proxy = (path: string) => (api ? ` --proxy-config ${proxyFrom(path)}` : '');
  if (web && (api || webs.length > 1)) scripts['dev'] = 'node scripts/dev.mjs';
  else if (web) scripts['dev'] = `npm run start ${at(web.path)} -- --port 4200`;
  else if (api) scripts['dev'] = `npm run start:dev ${at(api.path)}`;
  if (webs.length > 1) for (const w of webs) scripts[`dev:${w.tag}`] = `npm run start ${at(w.part.path)} -- --port ${w.port}${proxy(w.part.path)}`;
  else if (web) scripts['dev:web'] = `npm run start ${at(web.path)} -- --port 4200${proxy(web.path)}`;
  if (api) scripts['dev:api'] = `npm run start:dev ${at(api.path)}`;
  if (webs.length > 1) {
    for (const w of webs) scripts[`build:${w.tag}`] = `npm run build ${at(w.part.path)}`;
    scripts['build:web'] = webs.map((w) => `npm run build ${at(w.part.path)}`).join(' && ');
  } else if (web) scripts['build:web'] = `npm run build ${at(web.path)}`;
  if (api) scripts['build:api'] = `npm run build ${at(api.path)}`;
  if (mobile) {
    scripts['build:android'] = `npm run build:web && npm exec ${at(mobile.path)} -- cap sync android && npm exec ${at(mobile.path)} -- cap build android`;
    scripts['build:ios'] = `npm run build:web && npm exec ${at(mobile.path)} -- cap sync ios && npm exec ${at(mobile.path)} -- cap open ios`;
  }
  if (desktop) {
    scripts['dev:desktop'] = `npm run build:web && npm run start ${at(desktop.path)}`;
    scripts['build:desktop'] = `npm run build:web && npm run dist ${at(desktop.path)}`;
  }
  return scripts;
}

/**
 * Archivos para ejecutar web + API juntas: scripts/dev.mjs y el proxy de /api.
 * stripApi: la API no usa el prefijo /api (Nest por defecto), así que el proxy lo quita.
 */
export function runFiles(webPath: string | { path: string; port: number; tag: string }[], apiPath: string, stripApi: boolean, workspaces = true): Record<string, string> {
  const flag = workspaces ? '-w' : '--prefix';
  const proxy = { '/api': { target: 'http://localhost:3000', changeOrigin: false, ...(stripApi ? { pathRewrite: { '^/api': '' } } : {}) } };
  const webs = typeof webPath === 'string' ? [{ path: webPath, port: 4200, tag: 'web' }] : webPath;
  const banner = [...webs.map((w) => `${webs.length > 1 ? w.tag : 'App'}: http://localhost:${w.port}/`), 'API: http://localhost:3000/'].join('  ·  ');
  const dev = [
    `// Ejecuta ${webs.length > 1 ? 'las webs' : 'la web'} y la API juntas (npm run dev). Guardian lo usa en «Ejecutar».`,
    "import { spawn } from 'node:child_process';",
    "import { existsSync } from 'node:fs';",
    '',
    "const win = process.platform === 'win32';",
    "const npm = win ? 'npm.cmd' : 'npm';",
    `console.log('${banner}');`,
    'const procs = [',
    ...webs.map((w) => `  ['${w.tag}', ['run', 'start', '${flag}', '${w.path}', '--', '--port', '${w.port}', '--proxy-config', '${proxyFrom(w.path)}'], '${w.port}'],`),
    `  ['api', ['run', 'start:dev', '${flag}', '${apiPath}'], '3000'],`,
    ']',
    '  // Una parte que aún no se creó (p. ej. la web de una facción nueva) se omite con aviso.',
    "  .filter(([tag, args]) => existsSync(`${args[3]}/package.json`) || (console.log(`[${tag}] ${args[3]} aún no existe: se omite (créala desde el plan de Guardian).`), false))",
    '  .map(([tag, args, port]) => {',
    "  // Grupo de procesos propio: al detener se cierra todo (npm, ng serve, nest --watch…).",
    '  // PORT fijo por parte: Angular usa la variable PORT por encima de --port, así que heredarla',
    '  // pondría todas las webs en el mismo puerto («Port … is already in use»).',
    "  const p = spawn(npm, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: win, detached: !win, env: { ...process.env, PORT: port } });",
    '  const out = (d) => String(d).split(/\\r?\\n/).filter(Boolean).forEach((l) => console.log(`[${tag}] ${l}`));',
    "  p.stdout.on('data', out);",
    "  p.stderr.on('data', out);",
    '  p.on(\'exit\', (code) => {',
    '    console.log(`[${tag}] terminó (${code})`);',
    "    if (code === 127) console.log(`[${tag}] Falta un comando del proyecto: instala las dependencias en la raíz (npm install).`);",
    '    // Si una parte falla, se detiene la otra y el script termina con error (no «correctamente»).',
    '    if (!stopping && code !== 0) failed = code ?? 1;',
    '    stop();',
    '    if (procs.every((x) => x.exitCode !== null || x.signalCode !== null)) process.exit(failed);',
    '  });',
    '  return p;',
    '});',
    'let stopping = false;',
    'let failed = 0;',
    'function kill(p) {',
    '  try { if (win) p.kill(); else process.kill(-p.pid, \'SIGTERM\'); } catch { /* ya terminó */ }',
    '}',
    'function stop() { stopping = true; for (const p of procs) if (p.exitCode === null && p.signalCode === null) kill(p); }',
    "for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stop(); process.exit(0); });",
    '',
  ].join('\n');
  return { 'scripts/proxy.conf.json': `${JSON.stringify(proxy, null, 2)}\n`, 'scripts/dev.mjs': dev };
}

export interface RunSetupResult {
  /** Scripts agregados a package.json (los existentes no se tocan). */
  added: string[];
  /** Archivos creados. */
  files: string[];
  /** Script recomendado para ver la app. */
  script?: string;
}

/**
 * Prepara un proyecto con arquitectura para ejecutarse desde Guardian: agrega a la raíz
 * los scripts que falten (dev, dev:web, dev:api, build:*) y, si hay web + API, el lanzador
 * scripts/dev.mjs y el proxy de /api. No reemplaza scripts ni archivos existentes.
 */
export function ensureRunSetup(root: string): RunSetupResult {
  const cfg = readArchitecture(root);
  if (!cfg) throw new ArchitectureError('Este proyecto no tiene arquitectura: defínela en «Arquitectura» para que Guardian sepa cómo ejecutarlo.');
  const pkgFile = join(root, 'package.json');
  if (!existsSync(pkgFile)) throw new ArchitectureError('Falta package.json en la raíz del proyecto.');
  const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as { scripts?: Record<string, string>; workspaces?: unknown };
  const workspaces = !!pkg.workspaces;
  // Solo partes que existen: una ruta que no existe (p. ej. apps/web en un proyecto adoptado
  // con otra estructura) generaría scripts que fallan al ejecutar.
  const real = cfg.parts.filter((p) => existsSync(join(root, p.path, 'package.json')));
  if (!real.length) {
    const paths = [...new Set(cfg.parts.map((p) => p.path))].join(', ');
    throw new ArchitectureError(`La arquitectura apunta a carpetas que no existen en este proyecto (${paths}). Revísala en «Arquitectura» o elige la app a ejecutar en «Ejecutar».`);
  }
  const want = runScripts(real, workspaces);
  const added: string[] = [];
  pkg.scripts ??= {};
  // Un script que apunta a una carpeta que no existe (lo generó una arquitectura anterior
  // equivocada, p. ej. «npm run start -w apps/web») se renueva; los demás no se tocan.
  const stale = (cmd: string) => [...cmd.matchAll(/(?:-w|--prefix)\s+([\w./@-]+)/g)].some((m) => !existsSync(join(root, m[1]!, 'package.json')));
  for (const [k, v] of Object.entries(want)) {
    if (pkg.scripts[k] && !stale(pkg.scripts[k]!)) continue;
    pkg.scripts[k] = v;
    added.push(k);
  }
  if (added.length) writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
  const files: string[] = [];
  const web = real.find((p) => p.kind === 'angular');
  const api = real.find((p) => p.kind === 'nestjs');
  if (web && api) {
    const main = read(root, `${api.path}/src/main.ts`);
    const hasPrefix = /setGlobalPrefix\(\s*['"`]\/?api['"`]/.test(main);
    const webs = webPorts(real).map((w) => ({ path: w.part.path, port: w.port, tag: w.tag }));
    for (const [rel, content] of Object.entries(runFiles(webs, api.path, !hasPrefix, workspaces))) {
      const f = join(root, rel);
      // El lanzador lo genera Guardian: si es suyo y quedó desactualizado, se renueva.
      const ours = rel === 'scripts/dev.mjs' && existsSync(f) && /Guardian lo usa en «Ejecutar»/.test(read(root, rel));
      if (existsSync(f) && (!ours || read(root, rel) === content)) continue;
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, content);
      files.push(rel);
    }
  }
  if (added.length || files.length) {
    new AuditLog(auditFile(root)).append('project.run-setup', 'run-setup', { reason: 'Preparado para ejecutar desde Guardian', scripts: added, files });
  }
  return { added, files, script: pkg.scripts['dev'] ? 'dev' : undefined };
}

/**
 * Renueva scripts/dev.mjs si lo generó Guardian y quedó desactualizado (antes de «Ejecutar»).
 * No toca un lanzador escrito por ti ni crea archivos nuevos. Devuelve true si lo renovó.
 */
export function refreshRunLauncher(root: string): boolean {
  const cfg = readArchitecture(root);
  const api = cfg?.parts.find((p) => p.kind === 'nestjs');
  const rel = 'scripts/dev.mjs';
  const f = join(root, rel);
  if (!cfg || !api || !existsSync(f)) return false;
  const current = read(root, rel);
  if (!/Guardian lo usa en «Ejecutar»/.test(current)) return false;
  const hasPrefix = /setGlobalPrefix\(\s*['"`]\/?api['"`]/.test(read(root, `${api.path}/src/main.ts`));
  const webs = webPorts(cfg.parts).map((w) => ({ path: w.part.path, port: w.port, tag: w.tag }));
  if (!webs.length) return false;
  const ws = !!(JSON.parse(read(root, 'package.json') || '{}') as { workspaces?: unknown }).workspaces;
  const want = runFiles(webs, api.path, !hasPrefix, ws)[rel]!;
  if (want === current) return false;
  writeFileSync(f, want);
  new AuditLog(auditFile(root)).append('project.run-setup', 'run-setup', { reason: 'Lanzador de Guardian actualizado (puertos fijos por parte)', scripts: [], files: [rel] });
  return true;
}

export interface CreateAppInput {
  name: string;
  blueprint: string;
  database?: ArchitectureConfig['database'];
  auth?: ArchitectureConfig['auth'];
  data?: Partial<DataDesign>;
  /** Diseño: marca, colores, forma, tipografía y pantallas (login, registro…). */
  design?: DesignSetupDto;
  /** Empaquetar además como app móvil (Capacitor: Android/iOS) o de escritorio (Electron). */
  platforms?: ('movil' | 'escritorio')[];
}

const NAME_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

/**
 * Prepara la carpeta de una app nueva: monorepo con workspaces, .guardian/ con la
 * arquitectura elegida y las piezas que no dependen de una CLI (contratos, Electron).
 * El resto lo generan las CLIs oficiales desde la terminal (creationPlan).
 */
export function createApp(root: string, input: CreateAppInput): { root: string; config: ArchitectureConfig; plan: CreationStep[] } {
  const dir = resolve(root);
  const name = String(input.name ?? '').trim();
  if (!NAME_RE.test(name)) throw new ArchitectureError('Nombre inválido: minúsculas, números y guiones (2 a 40 caracteres).');
  const bp = BLUEPRINTS.find((b) => b.id === input.blueprint);
  if (!bp) throw new ArchitectureError('Elige una arquitectura.');
  mkdirSync(dir, { recursive: true });
  const leftovers = readdirSync(dir).filter((f) => !['.DS_Store', '.git'].includes(f));
  if (leftovers.length) throw new ArchitectureError('La carpeta de la app nueva debe estar vacía.');

  const parts = [...bp.parts];
  const web = parts.find((p) => p.kind === 'angular');
  if (web && input.platforms?.includes('movil') && !parts.some((p) => p.kind === 'capacitor')) parts.push({ name: 'mobile', path: web.path, kind: 'capacitor' });
  if (web && input.platforms?.includes('escritorio') && !parts.some((p) => p.kind === 'electron')) parts.push({ name: 'desktop', path: 'apps/desktop', kind: 'electron' });
  const workspaces = [...new Set(parts.map((p) => p.path))];
  const api = parts.find((p) => p.kind === 'nestjs');
  const mobile = parts.find((p) => p.kind === 'capacitor');
  const desktop = parts.find((p) => p.kind === 'electron');
  const appId = `com.${name.replace(/[^a-z0-9]/g, '')}.app`;
  const scripts = runScripts(parts);
  const write = (rel: string, content: string) => {
    const f = join(dir, rel);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, content);
  };

  write(
    'package.json',
    `${JSON.stringify(
      {
        name,
        private: true,
        version: '0.1.0',
        workspaces,
        engines: { node: '>=22' },
        scripts: {
          ...scripts,
          build: 'npm run build --workspaces --if-present',
          test: 'npm test --workspaces --if-present',
          lint: 'npm run lint --workspaces --if-present',
        },
      },
      null,
      2,
    )}\n`,
  );
  write('.nvmrc', '22\n');
  write('.editorconfig', 'root = true\n\n[*]\ncharset = utf-8\nindent_style = space\nindent_size = 2\ninsert_final_newline = true\ntrim_trailing_whitespace = true\n');
  write('.gitignore', 'node_modules/\ndist/\n.angular/\ncoverage/\n*.log\n# Nunca secretos en el repositorio (van en el gestor de secretos)\n.env\n.env.*\n');

  if (parts.some((p) => p.kind === 'contracts')) {
    write('libs/contracts/package.json', `${JSON.stringify({ name: `@${name}/contracts`, version: '0.1.0', private: true, type: 'module', main: 'src/index.ts', types: 'src/index.ts' }, null, 2)}\n`);
    write('libs/contracts/tsconfig.json', `${JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', declaration: true, noEmit: true }, include: ['src'] }, null, 2)}\n`);
    write('libs/contracts/src/index.ts', `/** Tipos compartidos entre la web y la API (sin dependencias de framework). */\nexport interface HealthDto {\n  status: 'ok';\n  version: string;\n}\n`);
  }

  if (web && api) for (const [rel, content] of Object.entries(runFiles(webPorts(parts).map((w) => ({ path: w.part.path, port: w.port, tag: w.tag })), api.path, true))) write(rel, content);

  if (parts.some((p) => p.kind === 'electron')) {
    write('apps/desktop/package.json', `${JSON.stringify({ name: `@${name}/desktop`, version: '0.1.0', private: true, main: 'dist/main.js', scripts: { build: 'tsc -p tsconfig.json', start: 'npm run build && electron .', dist: 'npm run build && electron-builder --publish never' } }, null, 2)}\n`);
    write(
      'apps/desktop/electron-builder.yml',
      `# Empaquetado de escritorio (macOS, Windows, Linux). Firmas y certificados: secretos del CI, nunca en el repo.\nappId: ${appId}\nproductName: ${name}\ndirectories:\n  output: ../../release/desktop\nfiles:\n  - dist/**\n  - package.json\nextraResources:\n  - from: ../web/dist/${web ? basename(web.path) : 'web'}/browser\n    to: web\nartifactName: \${productName}-\${version}-\${os}-\${arch}.\${ext}\nmac:\n  target: [dmg, zip]\n  hardenedRuntime: true\nwin:\n  target: [nsis]\nlinux:\n  target: [AppImage, deb]\n  category: Office\n`,
    );
    write('apps/desktop/tsconfig.json', `${JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'CommonJS', outDir: 'dist', esModuleInterop: true }, include: ['src'] }, null, 2)}\n`);
    write(
      'apps/desktop/src/main.ts',
      `import { app, BrowserWindow, ipcMain } from 'electron';\nimport { join } from 'node:path';\n\n// Empaquetada: la web viaja en resources/web (electron-builder.yml → extraResources).\nconst WEB = app.isPackaged ? join(process.resourcesPath, 'web', 'index.html') : join(__dirname, '../../web/dist/${web ? basename(web.path) : 'web'}/browser/index.html');\n\n/** Proceso principal: renderer aislado y sin acceso a Node. */\nfunction createWindow(): void {\n  const win = new BrowserWindow({\n    width: 1280,\n    height: 800,\n    webPreferences: {\n      preload: join(__dirname, 'preload.js'),\n      contextIsolation: true,\n      sandbox: true,\n      nodeIntegration: false,\n      webSecurity: true,\n    },\n  });\n  // Bloquea navegación y ventanas a orígenes externos.\n  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));\n  win.webContents.on('will-navigate', (e) => e.preventDefault());\n  void win.loadFile(WEB);\n}\n\n/** IPC con lista blanca: solo estos métodos existen. */\nipcMain.handle('app:version', (e) => {\n  if (!e.senderFrame?.url.startsWith('file://')) throw new Error('Origen no permitido.');\n  return app.getVersion();\n});\n\napp.whenReady().then(createWindow);\napp.on('window-all-closed', () => app.quit());\n`,
    );
    write(
      'apps/desktop/src/preload.ts',
      `import { contextBridge, ipcRenderer } from 'electron';\n\n/** Lo único que ve la interfaz: métodos concretos, nunca ipcRenderer entero. */\ncontextBridge.exposeInMainWorld('desktop', {\n  version: (): Promise<string> => ipcRenderer.invoke('app:version'),\n});\n`,
    );
  }

  write(
    'README.md',
    `# ${name}\n\n${bp.summary}\n\nArquitectura: **${bp.title}** (${bp.stack.join(' · ')}). Definida en \`.guardian/architecture.yaml\`; Guardian la hace cumplir en cada propuesta de la IA.\n\n## Estructura\n\n${parts.map((p) => `- \`${p.path}\` · ${RULES[p.kind].label}${RULES[p.kind].layout ? ` — ${RULES[p.kind].layout!.hint}` : ''}`).join('\n')}\n\n## Ejecutar y empaquetar\n\n${Object.entries(scripts).map(([k, v]) => `- \`npm run ${k}\` — ${v}`).join('\n')}\n\n## Seguridad base\n\n${[...new Set(parts.flatMap((p) => RULES[p.kind].conventions))].map((c) => `- ${c}`).join('\n')}\n`,
  );

  initProject(dir);
  const config = writeArchitecture(dir, { blueprint: bp.id, mode: 'nueva', parts, database: input.database, auth: input.auth, data: input.data, reason: 'App nueva creada con Guardian' });
  if (input.design) applyDesignSetup(dir, { ...input.design, name: input.design.name || input.name }, { reason: 'Diseño inicial de la app', version: false });
  return { root: dir, config, plan: creationPlan(dir, config) };
}

/** Pasos de endurecimiento para la cadena de automatización (lo que falla de la base). */
export function hardeningSteps(status: ArchitectureStatus): { title: string; task: string }[] {
  return status.checks
    .filter((c) => c.status === 'fail' && c.fix)
    .map((c) => c.id.endsWith(':documento') ? { title: 'Diseñar la arquitectura y la base de datos', task: designTask(status.config!) } : ({
      title: `${c.part}: ${c.title}`,
      task: `# Arquitectura: ${c.title} (${c.part})\n\n${c.fix}\n\nRespeta la arquitectura del proyecto y los controles de seguridad; incluye pruebas si tocas endpoints.`,
    }))
    // El diseño va primero: el resto de pasos se apoya en él.
    .sort((a, b) => Number(b.title.startsWith('Diseñar')) - Number(a.title.startsWith('Diseñar')));
}

// ── Utilidades ───────────────────────────────────────────────────────────

function normPath(p: string): string {
  const n = posix.normalize(String(p).replace(/\\/g, '/')).replace(/^\.\//, '').replace(/\/+$/, '');
  return n === '' ? '.' : n;
}

const CODE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;
/** Lo que sí puede vivir fuera de las partes: docs, scripts, configuración y Guardian. */
const OUTSIDE_PARTS_OK = /^(\.guardian|docs|scripts|tools|\.github|\.vscode|deploy|infra|e2e)\/|^[^/]+\.(c|m)?(js|ts)$/;

function partsSummary(cfg: ArchitectureConfig): string {
  return `Partes: ${cfg.parts.map((p) => `${RULES[p.kind].label} en ${p.path === '.' ? 'la raíz' : `${p.path}/`}`).join(', ')}.`;
}

const SERVER_ONLY = /^(@nestjs\/|typeorm$|@prisma\/client$|prisma$|pg$|express$|fastify$|drizzle-orm\/node-postgres|bcrypt|argon2$|node:|fs$|fs\/promises$|path$|child_process$|crypto$|os$|http$|https$|net$)/;
const WEB_ONLY = /^(@angular\/(core|common|router|forms|platform-browser))/;

/** Primer import del lado equivocado (servidor en la web o web en la API). */
function wrongSideImport(kind: PartKind, content: string): { spec: string; line: number } | undefined {
  const re = kind === 'angular' ? SERVER_ONLY : kind === 'nestjs' ? WEB_ONLY : undefined;
  if (!re) return undefined;
  for (const m of content.matchAll(/(?:^|\n)\s*import\s+(?!type\b)[^'"]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1] ?? m[2]!;
    if (re.test(spec)) return { spec, line: content.slice(0, m.index).split('\n').length + (content[m.index ?? 0] === '\n' ? 1 : 0) };
  }
  return undefined;
}

function partsFor(file: string, cfg: ArchitectureConfig): ArchitecturePart[] {
  return cfg.parts.filter((p) => p.path === '.' || file === p.path || file.startsWith(`${p.path}/`));
}

function kebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[_\s]+/g, '-').toLowerCase();
}

function dedupe(parts: ArchitecturePart[]): ArchitecturePart[] {
  const seen = new Set<string>();
  return parts.filter((p) => {
    const k = `${p.path}|${p.kind}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function dedupeViolations(v: Violation[]): Violation[] {
  const seen = new Set<string>();
  return v.filter((x) => {
    const k = `${x.code}|${x.file}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Para pruebas y diagnósticos: reglas legibles por tipo. */
export function architectureRules(): Record<PartKind, { label: string; layout?: string; conventions: string[]; forbidden: string[] }> {
  const out = {} as Record<PartKind, { label: string; layout?: string; conventions: string[]; forbidden: string[] }>;
  for (const [k, r] of Object.entries(RULES) as [PartKind, KindRules][]) {
    out[k] = { label: r.label, layout: r.layout ? `${r.layout.base} → ${r.layout.hint}` : undefined, conventions: r.conventions, forbidden: r.forbidden.map((f) => f.message) };
  }
  return out;
}

export function isEmptyDir(dir: string): boolean {
  return !existsSync(dir) || (statSync(dir).isDirectory() && readdirSync(dir).filter((f) => !['.DS_Store', '.git'].includes(f)).length === 0);
}

// ── Proyecto sin arquitectura definida: lo que se deduce del propio proyecto ──

/** Carpeta superior con `.guardian/architecture.yaml` (p. ej. abriste solo la API de un monorepo). */
export function parentWithArchitecture(root: string): string | undefined {
  let dir = resolve(root);
  for (let i = 0; i < 4; i++) {
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
    if (existsSync(architectureFile(dir))) return dir;
  }
  return undefined;
}

/** Qué es el proyecto cuando no tiene arquitectura: solo API (NestJS) o solo web (Angular). */
export function implicitKind(root: string): 'nestjs' | 'angular' | undefined {
  const stack = detectStack(root);
  const ng = stack.includes('angular');
  const nest = stack.includes('nestjs');
  if (nest && !ng) return 'nestjs';
  if (ng && !nest) return 'angular';
  return undefined;
}

const ANGULAR_FILE = /\.(component|directive|pipe)\.(ts|html|s?css)$|(^|\/)app\.(config|routes)\.ts$|\.routes\.ts$/;

function implicitHint(root: string, other: string): string {
  const parent = parentWithArchitecture(root);
  return parent
    ? `Este proyecto es parte de «${basename(parent)}»: abre esa carpeta en Guardian para que ${other} vaya a su parte.`
    : `Si el proyecto necesita ${other}, defínelo en Guardian → Arquitectura (con su propia parte).`;
}

/**
 * Sin `architecture.yaml` también hay reglas: en una API NestJS no se crea código de Angular
 * (p. ej. una pantalla en `web/src/app/…`), y en una web Angular no se importa código de servidor.
 */
export function checkImplicitArchitecture(root: string, changes: ArchitectureChange[], kind: 'nestjs' | 'angular' | undefined = implicitKind(root)): Violation[] {
  if (!kind) return [];
  const out: Violation[] = [];
  for (const ch of changes) {
    if (ch.action === 'delete') continue;
    const file = ch.file.replace(/^\.\//, '');
    if (kind === 'nestjs') {
      const wrong = ch.content ? wrongSideImport('nestjs', ch.content) : undefined;
      if (ANGULAR_FILE.test(file) || wrong) {
        out.push({
          code: 'arquitectura:implicita:codigo-de-web',
          message: `${file} es código de Angular, pero este proyecto es una API NestJS (no tiene web). ${implicitHint(root, 'la pantalla')}`,
          file,
          ...(wrong ? { line: wrong.line } : {}),
        });
      }
    } else if (ch.content) {
      const wrong = wrongSideImport('angular', ch.content);
      if (wrong) {
        out.push({
          code: 'arquitectura:implicita:codigo-de-servidor',
          message: `${file} importa «${wrong.spec}», que solo funciona en el servidor, pero este proyecto es una web Angular. ${implicitHint(root, 'el servidor')}`,
          file,
          line: wrong.line,
        });
      }
    }
  }
  return out;
}

/** Instrucciones para la IA cuando el proyecto no tiene arquitectura pero su tipo es claro. */
export function implicitArchitecturePromptBlock(root: string): string | undefined {
  const kind = implicitKind(root);
  if (!kind) return undefined;
  const parent = parentWithArchitecture(root);
  const where = parent ? ` Forma parte de «${basename(parent)}»; lo que no sea de este lado va en la otra parte de ese proyecto, no aquí.` : '';
  return kind === 'nestjs'
    ? `## Arquitectura\nEste proyecto es SOLO una API NestJS. No crees componentes, rutas ni pantallas de Angular (ni carpetas web/ o src/app/ con Angular): Guardian los rechaza.${where} Si la tarea pide una pantalla, haz solo la parte de la API y dilo en el resumen.`
    : `## Arquitectura\nEste proyecto es SOLO una web Angular. No importes código de servidor (@nestjs, base de datos, node:fs…): Guardian lo rechaza.${where} Si la tarea necesita servidor, haz solo la parte web y dilo en el resumen.`;
}
