import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { BuildPhaseDto } from '@guardian/contracts';
import type { ArchitectureConfig } from './architecture.js';
import { hasAngularPlaceholder } from './design-setup.js';
import { angularWiring, nestWiring } from './wiring.js';

/**
 * Construcción FUNCIONAL de una app nueva: lo que hace que la app exista, no solo que la
 * infraestructura cumpla. Cada punto se verifica en el código real (no en lo que dijo la IA):
 *   base de datos conectada → autenticación (login) → módulos del negocio → web real.
 * Así el porcentaje dice cuánto de la app está construido, y el siguiente paso es el que
 * toca según la arquitectura, con los estándares de Guardian en el encargo.
 */

interface Src {
  path: string;
  text: string;
}

function sources(root: string, dir: string, max = 800): Src[] {
  const out: Src[] = [];
  const walk = (abs: string, rel: string, depth: number) => {
    if (depth > 9 || out.length >= max || !existsSync(abs)) return;
    let names: string[];
    try {
      names = readdirSync(abs);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith('.') || name === 'node_modules' || name === 'dist') continue;
      const full = join(abs, name);
      const r = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full, r, depth + 1);
      else if (/\.(ts|html|sql)$/.test(name) && !/\.spec\.ts$|\.d\.ts$/.test(name) && st.size < 400_000) out.push({ path: r, text: readFileSync(full, 'utf8') });
    }
  };
  walk(join(root, dir), dir, 0);
  return out;
}

function deps(root: string, dir: string): Set<string> {
  const names = new Set<string>();
  for (const f of [join(root, dir, 'package.json'), join(root, 'package.json')]) {
    try {
      const p = JSON.parse(readFileSync(f, 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      for (const n of Object.keys({ ...(p.dependencies ?? {}), ...(p.devDependencies ?? {}) })) names.add(n);
    } catch {
      /* sin package.json */
    }
  }
  return names;
}

const SLUG = /^[a-z][a-z0-9-]{1,40}$/;

/**
 * Módulos del negocio definidos en docs/arquitectura.md: la sección «## Módulos» con una
 * línea por módulo (`- \`solicitudes\`: …`). Sin esa sección, se toman los módulos que ya
 * existen en la API.
 */
export function plannedModules(root: string): string[] {
  let doc = '';
  try {
    doc = readFileSync(join(root, 'docs', 'arquitectura.md'), 'utf8');
  } catch {
    return [];
  }
  const m = /^#{2,3}\s+(?:Mapa de )?m[oó]dulos\b[^\n]*\n([\s\S]*?)(?=^#{1,3}\s|$(?![\s\S]))/im.exec(doc);
  if (!m) return [];
  const out: string[] = [];
  for (const line of m[1]!.split('\n')) {
    const name = /^\s*[-*]\s+(?:\*\*)?`?([A-Za-z][\w-]*)`?(?:\*\*)?\s*[:—–-]/.exec(line)?.[1]?.toLowerCase();
    if (name && SLUG.test(name) && !out.includes(name) && !['auth', 'common', 'shared', 'core', 'health', 'database'].includes(name)) out.push(name);
  }
  return out.slice(0, 30);
}

const AUTH_STD =
  'Sesión en cookie httpOnly + Secure + SameSite=Strict, contraseñas con Argon2id, sesiones guardadas en la base (solo el hash del token), CSRF, límite de intentos y bloqueo temporal, roles y permisos por recurso.';

export function functionalPhases(root: string, cfg: ArchitectureConfig): BuildPhaseDto[] {
  const api = cfg.parts.find((p) => p.kind === 'nestjs');
  const webs = cfg.parts.filter((p) => p.kind === 'angular');
  const web = webs[0];
  const phases: BuildPhaseDto[] = [];
  const apiSrc = api ? sources(root, `${api.path}/src`) : [];
  const apiAll = api ? [...apiSrc, ...sources(root, `${api.path}/drizzle`, 200), ...sources(root, `${api.path}/migrations`, 200)] : [];
  const webSrc = webs.flatMap((w) => sources(root, `${w.path}/src`));
  const apiDeps = api ? deps(root, api.path) : new Set<string>();
  const has = (list: Src[], re: RegExp) => list.some((s) => re.test(s.text));
  // Solo cuenta lo CONECTADO: controladores de módulos alcanzables desde AppModule y
  // componentes de la web alcanzables desde sus rutas.
  const wiring = api ? nestWiring(root, api.path) : undefined;
  const deadControllers = new Set((wiring?.controllers ?? []).filter((c) => !c.reachable).map((c) => c.file));
  const apiLive = apiSrc.filter((s) => !deadControllers.has(s.path));
  const webWiring = webs.map((w) => ({ w, ...angularWiring(root, w.path) }));
  const routedWeb = webSrc.filter((s) => !/@Component\(/.test(s.text) || webWiring.some((x) => x.routed.has(s.path)));
  const phase = (id: string, title: string, action: string, standards: string, items: { title: string; done: boolean; task?: string }[]): BuildPhaseDto => {
    const done = items.filter((i) => i.done).length;
    const next = items.find((i) => !i.done && i.task);
    return {
      id,
      title,
      action,
      standards,
      validated: [],
      done,
      total: items.length,
      status: done === items.length ? 'hecho' : done ? 'en-curso' : 'pendiente',
      items: items.map(({ title: t, done: d }) => ({ title: t, done: d })),
      next: next ? { title: next.title, kind: 'ia', task: next.task } : undefined,
    };
  };

  // ── Base de datos conectada ──────────────────────────────────────────
  if (api && cfg.database === 'postgres') {
    const schema = apiSrc.filter((s) => /\bpgTable\s*\(/.test(s.text));
    const tables = schema.flatMap((s) => [...s.text.matchAll(/pgTable\s*\(\s*['"]([\w]+)['"]/g)].map((m) => m[1]!));
    const conn = apiDeps.has('drizzle-orm') && apiDeps.has('pg') && has(apiSrc, /drizzle-orm\/node-postgres|from ['"]pg['"]/) && has(apiSrc, /\bdrizzle\s*\(/);
    const migrations = apiAll.some((s) => s.path.endsWith('.sql'));
    const ping = has(apiSrc.filter((s) => /health/i.test(s.path)), /select 1|\.execute\(|ping\(/i);
    const task = [
      '# Base de datos: conectar PostgreSQL a la API',
      '',
      `En \`${api.path}\`, según docs/arquitectura.md:`,
      '1. Conexión con Drizzle (`drizzle-orm/node-postgres`) y un `Pool` de `pg` en un módulo `database/` inyectable; la URL llega como variable de entorno inyectada por el sistema (Docker secret o el llavero en desarrollo) y se valida al arrancar. Nunca en archivos .env ni en el código.',
      '2. `src/database/schema.ts` con las tablas del documento: claves identity + uuid público, montos numeric, timestamptz, FKs con índice, CHECKs' + (cfg.data?.multiTenant ? ', tenant_id y RLS' : '') + '.',
      `3. Migraciones SQL versionadas en \`${api.path}/drizzle/\` y el script para aplicarlas.`,
      '4. `/health` comprueba la base (`select 1`) y responde 503 si no hay conexión.',
      '5. `docker-compose.yml` con postgres para desarrollo; la contraseña como Docker secret desde un archivo fuera del repositorio.',
      '',
      'Pruebas: el módulo de base de datos y /health (con la base caída → 503).',
    ].join('\n');
    phases.push(
      phase('conexion', 'Base de datos conectada', 'Conectando la base de datos', 'Drizzle + pg con pool, configuración validada sin .env, esquema relacional, migraciones versionadas y /health que comprueba la base.', [
        { title: 'Conexión a PostgreSQL (Drizzle + pg)', done: conn, task },
        { title: tables.length ? `Esquema de datos (${tables.length} tabla(s))` : 'Esquema de datos (schema.ts)', done: tables.length > 0, task },
        { title: 'Migraciones versionadas', done: migrations, task },
        { title: '/health comprueba la base', done: ping, task },
      ]),
    );
  }

  // ── Autenticación ────────────────────────────────────────────────────
  if (api && cfg.auth !== 'ninguna') {
    const login = has(apiLive, /@Post\(\s*['"][\w/-]*(login|iniciar-sesion)['"]/i);
    const logout = has(apiLive, /@Post\(\s*['"][\w/-]*(logout|cerrar-sesion)['"]/i);
    const me = has(apiLive, /@Get\(\s*['"][\w/-]*(me|yo|perfil|sesion)['"]\s*\)/i);
    const hashing = apiDeps.has('argon2') || apiDeps.has('@node-rs/argon2');
    const sessions = cfg.auth === 'sesion-cookie' ? has(apiSrc, /pgTable\s*\(\s*['"](sessions|sesiones)['"]/) : has(apiSrc, /pgTable\s*\(\s*['"](refresh_tokens|tokens_refresco)['"]/);
    const webLogin = has(webSrc, /path:\s*['"](login|iniciar-sesion|entrar)['"]/);
    const webGuard = has(webSrc.filter((x) => /routes\.ts$/.test(x.path)), /canActivate(?:Child)?\s*:\s*\[/); // usado en rutas, no solo escrito
    const task = [
      '# Autenticación: registro, inicio y cierre de sesión',
      '',
      `API (\`${api.path}/src/modules/auth/\`): POST registro, POST login, POST logout y GET me, con DTOs validados.`,
      `- ${AUTH_STD}`,
      cfg.auth === 'sesion-cookie' ? '- Tabla `sesiones` (usuario, hash del token, expira, ip, user agent) en el esquema Drizzle + migración; el guard de sesión existente la consulta.' : '- Access token corto + refresh token rotativo guardado como hash en `tokens_refresco`.',
      '- Roles del negocio según docs/arquitectura.md; usuarios con email único (citext) y estado.',
      web ? `Web (\`${web.path}\`): pantalla de inicio de sesión (y registro) siguiendo .guardian/design/, guard de rutas privadas, servicio de sesión con signals y cierre de sesión.` : '',
      '',
      'Pruebas: login correcto/incorrecto, bloqueo por intentos, 401 sin sesión, 403 por rol, CSRF.',
    ]
      .filter(Boolean)
      .join('\n');
    phases.push(
      phase('autenticacion', 'Autenticación (login)', 'Creando el inicio de sesión', AUTH_STD, [
        { title: 'Endpoints de login, logout y sesión actual', done: login && logout && me, task },
        { title: 'Contraseñas con Argon2id', done: hashing, task },
        { title: cfg.auth === 'sesion-cookie' ? 'Sesiones guardadas en la base' : 'Refresh tokens guardados en la base', done: sessions, task },
        ...(web ? [{ title: 'Pantalla de inicio de sesión en la web', done: webLogin, task }, { title: 'Rutas privadas protegidas en la web', done: webGuard, task }] : []),
      ]),
    );
  }

  // ── Módulos del negocio ─────────────────────────────────────────────
  if (api) {
    const existing = new Set(apiSrc.map((s) => /^.*?\/src\/modules\/([a-z0-9-]+)\//.exec(s.path)?.[1]).filter((x): x is string => !!x));
    const planned = plannedModules(root);
    const modules = planned.length ? planned : [...existing].filter((m) => m !== 'auth');
    const items = modules.map((m) => {
      const files = apiLive.filter((s) => s.path.includes(`/src/modules/${m}/`));
      const routes = files.some((s) => /@Controller\(/.test(s.text) && /@(Get|Post|Put|Patch|Delete)\(/.test(s.text));
      const data = files.some((s) => /\bdb\b|drizzle|Repository|\.select\(|\.insert\(/.test(s.text));
      const webDone = !web || routedWeb.some((s) => s.path.includes(`/features/${m}/`) && /@Component\(/.test(s.text));
      return {
        title: `${m}: API${web ? ' + web' : ''}`,
        done: routes && data && webDone,
        task: [
          `# Módulo \`${m}\`: implementar`,
          '',
          `Según docs/arquitectura.md (responsabilidades, tablas y permisos de \`${m}\`):`,
          `API (\`${api.path}/src/modules/${m}/\`): module, controller, service y repositorio con Drizzle; DTOs validados; consultas parametrizadas sin SELECT *; paginación por cursor en listados; permisos por rol${cfg.data?.multiTenant ? ' y por tenant' : ''}; contratos compartidos en libs/contracts.`,
          web ? `Web (\`${web.path}/src/app/features/${m}/\`): rutas diferidas, servicio HTTP tipado y pantallas de listado, detalle y formulario con estados (esqueletos de carga con app-skeleton, vacío, error), siguiendo .guardian/design/.` : '',
          '',
          'Pruebas: servicio y endpoints (incluidos 401/403 y validación de entrada).',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    });
    if (!modules.length) {
      items.push({
        title: 'Definir los módulos del negocio (sección «## Módulos» en docs/arquitectura.md)',
        done: false,
        task: '',
      });
    }
    phases.push(
      phase('modulos', 'Módulos del negocio', 'Construyendo los módulos del negocio', 'Un módulo por dominio en la API (controller, service, repositorio, DTOs, permisos y pruebas) con su funcionalidad en la web.', items),
    );
  }

  // ── La web deja de ser la de ejemplo ───────────────────────────────
  if (web) {
    // Con varias webs (una por facción), cada una debe cumplir.
    const placeholder = webs.some((w) => hasAngularPlaceholder(root, w.path));
    const routes = webs.every((w) => webSrc.filter((s) => s.path.startsWith(`${w.path}/`) && /app\.routes\.ts$/.test(s.path)).some((s) => /loadComponent|loadChildren/.test(s.text)));
    // Esqueletos de carga: existe el componente y cada vista con datos lo usa.
    const skeletonComp = webs.every((w) => webSrc.some((s) => s.path.startsWith(`${w.path}/`) && /@Component\(/.test(s.text) && /selector:\s*['"]app-[a-z-]*skeleton/.test(s.text)));
    const dataViews = routedWeb.filter((s) => /\.component\.ts$|\/[a-z0-9-]+\.ts$/.test(s.path) && /@Component\(/.test(s.text) && /\b(?:httpResource|rxResource|resource)\s*(?:<[^>]*>)?\s*\(|\bisLoading\s*\(/.test(s.text));
    const skeletonUse = (s: { path: string; text: string }) => {
      const html = webSrc.find((h) => h.path === s.path.replace(/\.ts$/, '.html'));
      return /<app-[a-z-]*skeleton\b|class="[^"]*\bskeleton\b/i.test(`${s.text}\n${html?.text ?? ''}`);
    };
    const skeletons = skeletonComp && dataViews.length > 0 && dataViews.every(skeletonUse);
    // El layout debe existir Y usarse (en app.html o como componente de las rutas).
    const shell = webs.every(
      (w) =>
        webSrc.some((s) => s.path.startsWith(`${w.path}/`) && /\/(layout|shell)\//.test(s.path) && /@Component\(/.test(s.text)) &&
        webSrc.some((s) => s.path.startsWith(`${w.path}/`) && ((/\/app\.(html|ts)$/.test(s.path) && /<app-[\w-]*(shell|layout)\b/.test(s.text)) || (/routes\.ts$/.test(s.path) && /(Shell|Layout)\w*|\/(layout|shell)\//.test(s.text)))),
    );
    phases.push(
      phase('app-web', 'La app en la web', 'Armando la app en la web', 'Estructura (layout con cabecera y navegación), rutas diferidas por funcionalidad, esqueletos de carga mientras llegan los datos y nada de la página de ejemplo de Angular.', [
        { title: 'Página de ejemplo de Angular reemplazada', done: !placeholder },
        { title: 'Layout con cabecera y navegación', done: shell },
        { title: 'Rutas diferidas por funcionalidad', done: routes },
        { title: 'Esqueletos de carga en las vistas con datos', done: skeletons },
      ]),
    );
  }
  return phases;
}
