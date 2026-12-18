import { findClientApps } from './impact.js';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { parseDocument, parse as parseYaml } from 'yaml';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import { matchesAny, normalizePath } from './paths.js';
import { projectSnapshot, type ProjectSnapshot } from './snapshot.js';
import type { GuardianProject } from './types.js';
import { snapshotGuardian } from './versions.js';
import { readArchitecture } from './architecture.js';
import { buildProgress } from './build-progress.js';
import { latestAuditSummary } from './security-audit.js';
import { hasAngularPlaceholder } from './design-setup.js';
import { benchmarkGate } from './benchmark.js';
import { memoByStamp, sourceStamp } from './tree-cache.js';

/**
 * Pase a producción: controles deterministas que el proyecto debe cumplir antes de
 * desplegar. Guardian los verifica leyendo el código y la configuración (sin IA):
 *
 * - PROD-ACCOUNT-DELETE  La persona puede eliminar su cuenta y sus datos.
 * - PROD-AUDIT-HISTORY   Historial de cambios (quién, qué, cuándo) guardado y escrito.
 * - PROD-BOT-PROTECTION  Login y registro verifican Cloudflare Turnstile o reCAPTCHA en el servidor.
 * - PROD-EDGE            Producción detrás de Cloudflare (o un borde equivalente).
 * - PROD-PWA-MANIFEST    Manifest de la PWA completo e íconos que existen.
 * - PROD-APP-ICONS       Íconos para instalar en dispositivos (favicon, Apple, Android/iOS, escritorio).
 * - PROD-ENDPOINT-TESTS  Todos los endpoints con prueba (y 401/403 si están protegidos).
 * - PROD-SECRETS         Sin archivos .env en el repositorio.
 * - PROD-ASSESSMENT      Diagnóstico de seguridad reciente.
 * - PROD-BENCHMARK       Benchmark confiable (calentamiento, 3 corridas sin ruido) que cumple p95/p99, errores y req/s sin retroceder.
 *
 * Política: .guardian/policies/production.yaml (activar/desactivar con motivo, versionado).
 * El despliegue (scripts/deploy.mjs y `guardian release-check`) se bloquea si alguno falla.
 */
export type CheckStatus = 'pass' | 'fail' | 'warn' | 'na';

export interface ProductionCheck {
  id: string;
  title: string;
  description: string;
  status: CheckStatus;
  evidence: string[];
  files?: string[];
  /** Encargo para resolverlo con Guardian (Nueva tarea). */
  fix?: string;
}

export interface ProductionReport {
  generatedAt: string;
  ready: boolean;
  score: number;
  checks: ProductionCheck[];
  disabled: string[];
}

export interface ProductionPolicy {
  enabled: boolean;
  disabledChecks: string[];
  botProtection: string[];
  edgeProviders: string[];
  maxAssessmentAgeDays: number;
}

export const PRODUCTION_CHECKS: { id: string; title: string; description: string }[] = [
  { id: 'PROD-APP-BUILT', title: 'La app está construida', description: 'Todas las fases de construcción están completas: estructura, API, datos, diseño aplicado y pantallas (sin la plantilla de ejemplo de Angular).' },
  { id: 'PROD-ACCOUNT-DELETE', title: 'Eliminación de cuenta', description: 'La persona puede eliminar su cuenta y sus datos desde la app (endpoint DELETE propio con prueba).' },
  { id: 'PROD-AUDIT-HISTORY', title: 'Historial de cambios', description: 'Cada cambio se guarda en un historial (quién, qué, cuándo) y el código lo escribe.' },
  { id: 'PROD-BOT-PROTECTION', title: 'Protección anti-bots en login y registro', description: 'Login, registro y recuperación verifican Cloudflare Turnstile o reCAPTCHA en el servidor (siteverify).' },
  { id: 'PROD-EDGE', title: 'Cloudflare u otro borde en producción', description: 'El despliegue pasa por Cloudflare (o Fastly, CloudFront, Akamai…) con WAF, SSL y origen protegido.' },
  { id: 'PROD-PWA-MANIFEST', title: 'Manifest de la PWA', description: 'manifest con nombre, start_url, display standalone, colores e íconos 192/512 y maskable que existen.' },
  { id: 'PROD-APP-ICONS', title: 'Íconos para instalar', description: 'Favicon, ícono de Apple (180 px) y los íconos de Android/iOS o escritorio según la plataforma.' },
  { id: 'PROD-ENDPOINT-TESTS', title: 'Endpoints probados', description: 'Cada endpoint tiene prueba; los protegidos, además 401/403.' },
  { id: 'PROD-SECRETS', title: 'Sin secretos en el repositorio', description: 'No hay archivos .env ni llaves dentro del proyecto.' },
  { id: 'PROD-SECURITY-AUDIT', title: 'Auditoría de seguridad (Cloudflare)', description: 'Auditoría completa con el skill security-audit de Cloudflare: sin vulnerabilidades confirmadas críticas o altas abiertas.' },
  { id: 'PROD-BENCHMARK', title: 'Rendimiento medido y confiable', description: 'Benchmark contra staging con calentamiento, red simulada y 3 corridas sin ruido: cumple p95/p99, errores y req/s, sin fugas de memoria ni retroceso frente a la línea base.' },
  { id: 'PROD-ASSESSMENT', title: 'Diagnóstico de seguridad reciente', description: 'Hay un diagnóstico de Adecuación reciente; sus hallazgos se revisan antes de publicar.' },
];

/** Requisitos que se envían a la IA (prompt) para que los cumpla al construir. */
export const PRODUCTION_REQUIREMENTS: Record<string, string> = {
  'PROD-SECURITY-AUDIT': 'Ejecuta Producción → Auditoría de seguridad y corrige con Guardian cada hallazgo confirmado crítico o alto; los medios y bajos se corrigen o se aceptan con motivo antes de publicar.',
  'PROD-APP-BUILT': 'La construcción de la app (Progreso) está al 100%: cada fase hecha y la web sin la plantilla de ejemplo de Angular.',
  'PROD-ACCOUNT-DELETE': 'Si hay usuarios: endpoint DELETE /users/me (o /account) que elimina o anonimiza la cuenta y sus datos personales, pide confirmación (contraseña o código), revoca sesiones y queda en el historial; con prueba e2e (200/204 y 401 sin token) y pantalla "Eliminar mi cuenta".',
  'PROD-AUDIT-HISTORY': 'Tabla/entidad de historial (audit_log: actor, acción, entidad, id, diff saneado antes/después, requestId, fecha) append-only, escrita en cada creación, cambio y borrado.',
  'PROD-BOT-PROTECTION': 'Login, registro y recuperación de contraseña: widget de Cloudflare Turnstile (o reCAPTCHA) en el cliente y verificación en el servidor contra siteverify con la clave secreta inyectada por guardian run (nunca en .env ni en el código); token inválido → 400/403 sin revelar detalles. Orden obligatorio: primero el widget y el envío del token en el app cliente (aunque viva en otra carpeta); el guard del servidor se activa solo cuando el app ya lo envía, o nadie podría iniciar sesión. No cambies CORS ni otras rutas de auth.',
  'PROD-EDGE': 'Producción detrás de Cloudflare: proxy activo, SSL Full (strict), WAF y rate-limit, túnel cloudflared o allowlist de IPs de Cloudflare, cabecera de borde verificada y IP real desde CF-Connecting-IP.',
  'PROD-PWA-MANIFEST': 'manifest.webmanifest con name, short_name, description, start_url, scope, display "standalone", theme_color, background_color e íconos PNG 192 y 512 y uno "maskable"; enlazado en index.html.',
  'PROD-APP-ICONS': 'Íconos: favicon, apple-touch-icon 180x180, PWA 192/512/maskable; en Capacitor, íconos y splash de Android/iOS (@capacitor/assets); en Electron, build/icon.png de 1024.',
};

const DEFAULT_POLICY: ProductionPolicy = {
  enabled: true,
  disabledChecks: [],
  botProtection: ['turnstile', 'recaptcha', 'hcaptcha'],
  edgeProviders: ['cloudflare', 'fastly', 'cloudfront', 'akamai', 'vercel', 'netlify'],
  maxAssessmentAgeDays: 14,
};

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.angular', '.next', '.nuxt', '.guardian', 'vendor', 'android', 'ios', 'release', 'tmp', '.cache', '.turbo', 'www', 'dist-test']);
const TEXT = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|html|json|webmanifest|ya?ml|toml|prisma|sql|py|go|rb|php|java|kt|cs|sh)$/i;

export function productionPolicyFile(root: string): string {
  return join(root, '.guardian', 'policies', 'production.yaml');
}

export function readProductionPolicy(root: string): ProductionPolicy {
  const file = productionPolicyFile(root);
  if (!existsSync(file)) return { ...DEFAULT_POLICY };
  try {
    const raw = (parseYaml(readFileSync(file, 'utf8')) ?? {}) as Partial<ProductionPolicy>;
    return {
      enabled: raw.enabled !== false,
      disabledChecks: Array.isArray(raw.disabledChecks) ? raw.disabledChecks.filter((x) => typeof x === 'string') : [],
      botProtection: Array.isArray(raw.botProtection) && raw.botProtection.length ? raw.botProtection : DEFAULT_POLICY.botProtection,
      edgeProviders: Array.isArray(raw.edgeProviders) && raw.edgeProviders.length ? raw.edgeProviders : DEFAULT_POLICY.edgeProviders,
      maxAssessmentAgeDays: Number(raw.maxAssessmentAgeDays) > 0 ? Number(raw.maxAssessmentAgeDays) : DEFAULT_POLICY.maxAssessmentAgeDays,
    };
  } catch {
    return { ...DEFAULT_POLICY };
  }
}

interface Source {
  file: string;
  content: string;
}

function collect(root: string, forbidden: string[], max = 5000): Source[] {
  const out: Source[] = [];
  const walk = (dir: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (out.length >= max) return;
      if (SKIP.has(n)) continue;
      if (n.startsWith('.') && !/^\.(github|env.*|npmrc)$/.test(n)) continue;
      const full = join(dir, n);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const rel = normalizePath(relative(root, full));
      if (st.isDirectory()) walk(full);
      else if (st.isFile() && st.size < 400_000) {
        // Los secretos no se leen: solo se registra que existen.
        if (matchesAny(rel, forbidden) || /^\.env/.test(n)) out.push({ file: rel, content: '' });
        else if (TEXT.test(n)) {
          try {
            const content = readFileSync(full, 'utf8');
            // El propio verificador de Guardian contiene estos patrones: no cuenta como evidencia.
            out.push({ file: rel, content: content.includes('PRODUCTION_CHECKS') ? '' : content });
          } catch {
            /* ilegible */
          }
        }
      }
    }
  };
  walk(root);
  return out;
}

/** Rutas que eliminan la cuenta propia: /me, /users/me, /account(s)/me, /account, /cuenta, /profile… con /delete opcional. */
const ACCOUNT_DELETE = /(?:^|\/)(?:(?:users?|usuarios?|accounts?|cuentas?)\/me|me|account|cuenta|profile|perfil)(?:\/(?:delete|deletion|eliminar|baja))?$/i;

const isTest = (f: string) => /(\.|-|_)(spec|test|e2e-spec|e2e)\.[cm]?[jt]sx?$/.test(f) || /(^|\/)(test|tests|__tests__|e2e)\//.test(f);

function checkAccountDelete(s: ProjectSnapshot, src: Source[]): Omit<ProductionCheck, 'id' | 'title' | 'description'> {
  const users = s.endpoints.some((e) => /(login|signin|register|signup|registro|users?|usuarios?|account|cuenta|auth)/i.test(e.path)) || src.some((x) => /@Entity\(\s*['"`]?users?|pgTable\(\s*['"`]users?|model\s+User\b/.test(x.content));
  if (!users) return { status: 'na', evidence: ['El proyecto no tiene cuentas de usuario.'] };
  // Solo la RUTA de la cuenta (DELETE /users/me, /account, /me/delete…). Antes bastaba con que la
  // ruta contuviera «/account/» y DELETE /account/payment-reports/:id contaba como «eliminar cuenta».
  const del = s.endpoints.filter((e) => e.method === 'DELETE' && ACCOUNT_DELETE.test(e.path));
  if (!del.length) return { status: 'fail', evidence: ['No hay endpoint DELETE para que la persona elimine su cuenta (p. ej. DELETE /users/me).'], fix: task('PROD-ACCOUNT-DELETE') };
  // Basta con una forma de eliminar la cuenta bien probada; las demás se listan como aviso.
  const ok = del.filter((e) => e.tested && (!e.protected || e.authTested));
  if (!ok.length) {
    return { status: 'fail', evidence: del.map((e) => `${e.method} ${e.path} (${e.file}:${e.line}) sin prueba${e.tested ? ' 401/403' : ''}.`), files: del.map((e) => e.file), fix: task('PROD-ACCOUNT-DELETE') };
  }
  const rest = del.filter((e) => !ok.includes(e));
  return {
    status: 'pass',
    evidence: [...ok.map((e) => `${e.method} ${e.path} (${e.file}:${e.line}) con prueba${e.protected ? ' y 401/403' : ''}.`), ...rest.map((e) => `Además: ${e.method} ${e.path} (${e.file}:${e.line}) sin prueba completa.`)],
    files: ok.map((e) => e.file),
  };
}

function checkAuditHistory(s: ProjectSnapshot, src: Source[]): Omit<ProductionCheck, 'id' | 'title' | 'description'> {
  const mutating = s.endpoints.filter((e) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(e.method));
  if (!mutating.length) return { status: 'na', evidence: ['No hay endpoints que modifiquen datos.'] };
  const name = /audit[_-]?(logs?|events?|trail|entries|records?)|activity[_-]?(logs?|events?)|change[_-]?(logs?|sets?)|histor(y|ies|ial)|bit[aá]cora/i;
  const schema = src.filter(
    (x) =>
      !isTest(x.file) &&
      ((name.test(x.content) && /(@Entity|pgTable|sqliteTable|mysqlTable|model\s+\w+\s*\{|createTable|new Schema\(|defineTable|CREATE TABLE)/i.test(x.content)) ||
        // Historial append-only en archivo (p. ej. JSONL con cadena de hashes).
        /class\s+\w*(Audit|History|Historial)\w*\b[\s\S]{0,4000}appendFileSync/.test(x.content)),
  );
  const writes = src.filter(
    (x) =>
      !isTest(x.file) &&
      /(audit\w*|histor\w*|activity\w*|changeLog\w*)\s*\.\s*(create|insert|save|add|log|record|append|push|write)\s*\(|insert\(\s*\w*(audit|histor|activity|changeLog)\w*\s*\)|@Audit\w*\(|AuditInterceptor|AuditLog(Service)?\b/i.test(x.content),
  );
  if (!schema.length) return { status: 'fail', evidence: ['No encuentro una tabla o entidad de historial de cambios (audit_log, history…).'], fix: task('PROD-AUDIT-HISTORY') };
  if (!writes.length) return { status: 'fail', evidence: [`Hay historial (${schema[0]!.file}) pero el código no lo escribe en los cambios.`], files: schema.map((x) => x.file), fix: task('PROD-AUDIT-HISTORY') };
  return { status: 'pass', evidence: [`Historial en ${schema.slice(0, 2).map((x) => x.file).join(', ')}; se escribe en ${writes.length} archivo(s).`], files: [...schema, ...writes].map((x) => x.file).slice(0, 6) };
}

function checkBotProtection(s: ProjectSnapshot, src: Source[], policy: ProductionPolicy, root?: string): Omit<ProductionCheck, 'id' | 'title' | 'description'> {
  const auth = s.endpoints.filter((e) => e.method === 'POST' && /(login|signin|sign-in|register|signup|sign-up|registro|registrar|forgot|reset-password|recuperar|password\/reset)/i.test(e.path));
  if (!auth.length) return { status: 'na', evidence: ['No hay endpoints de login o registro.'] };
  const providers = new Set(policy.botProtection.map((p) => p.toLowerCase()));
  const verifyRe = [
    providers.has('turnstile') ? 'challenges\\.cloudflare\\.com/turnstile/v0/siteverify' : '',
    providers.has('recaptcha') ? '(www\\.)?google\\.com/recaptcha/api/siteverify|recaptchaenterprise\\.googleapis\\.com' : '',
    providers.has('hcaptcha') ? '(api\\.)?hcaptcha\\.com/siteverify' : '',
  ].filter(Boolean).join('|');
  const verifiers = verifyRe ? src.filter((x) => !isTest(x.file) && new RegExp(verifyRe, 'i').test(x.content)) : [];
  if (!verifiers.length) {
    return { status: 'fail', evidence: [`Login/registro sin verificación en el servidor de ${policy.botProtection.join(' / ')} (siteverify).`, ...auth.map((e) => `${e.method} ${e.path} (${e.file}:${e.line})`)], files: auth.map((e) => e.file), fix: task('PROD-BOT-PROTECTION') };
  }
  const missing = auth.filter((e) => {
    const file = src.find((x) => x.file === e.file)?.content ?? '';
    return !/(turnstile|recaptcha|hcaptcha|captcha)/i.test(file);
  });
  if (missing.length) {
    return { status: 'fail', evidence: [`Hay verificación en ${verifiers[0]!.file}, pero estos endpoints no la usan:`, ...missing.map((e) => `${e.method} ${e.path} (${e.file}:${e.line})`)], files: missing.map((e) => e.file), fix: task('PROD-BOT-PROTECTION') };
  }
  const WIDGET = /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js|google\.com\/recaptcha\/(api|enterprise)\.js|hcaptcha\.com\/1\/api\.js|ngx-turnstile|ng-recaptcha|react-turnstile|@marsidev\/react-turnstile|vue-recaptcha|turnstile\.render|grecaptcha\.execute/i;
  const widget = src.some((x) => WIDGET.test(x.content));
  const hasFrontend = src.some((x) => /(^|\/)index\.html$/.test(x.file));
  // La API sin frontend propio: el app que la llama (otra carpeta) debe mostrar el widget y enviar el token.
  if (!hasFrontend && root) {
    let clients: ReturnType<typeof findClientApps> = [];
    try {
      clients = findClientApps(root, s.endpoints, undefined);
    } catch {
      /* sin acceso a las carpetas vecinas */
    }
    const without = clients.filter((c) => !WIDGET.test(c.text) && !/turnstile|recaptcha|hcaptcha|captcha/.test(c.text));
    if (without.length) {
      return {
        status: 'fail',
        evidence: [
          `El servidor verifica (${verifiers[0]!.file}), pero el app que llama a esta API no envía el token: ${without.map((c) => c.dir).join(', ')}.`,
          'Así nadie podría iniciar sesión ni registrarse. Agrega el widget y el envío del token en ese app antes de exigirlo en la API.',
        ],
        files: verifiers.map((x) => x.file).slice(0, 4),
      };
    }
  }
  return {
    status: widget || !hasFrontend ? 'pass' : 'warn',
    evidence: [`Verificación en el servidor: ${verifiers.slice(0, 2).map((x) => x.file).join(', ')}.`, ...(widget || !hasFrontend ? [] : ['No encuentro el widget en el cliente (Turnstile/reCAPTCHA).'])],
    files: verifiers.map((x) => x.file).slice(0, 4),
  };
}

/** Repositorios de la API de este proyecto que viven en otra carpeta (API vinculada o .idea/vcs.xml). */
export function relatedApiRepos(root: string): string[] {
  const out = new Set<string>();
  try {
    const links = readFileSync(join(root, '.guardian', 'api-links.yaml'), 'utf8');
    for (const m of links.matchAll(/path:\s*['"]?([^'"\n]+)/g)) out.add(basename(m[1]!.trim()));
  } catch {
    /* sin API vinculada */
  }
  try {
    const xml = readFileSync(join(root, '.idea', 'vcs.xml'), 'utf8');
    for (const m of xml.matchAll(/<mapping\s+directory="([^"]+)"\s+vcs="Git"/g)) {
      const name = basename(m[1]!.replace('$PROJECT_DIR$', root));
      if (name && name !== basename(root) && /(^|[-_.])(api|server|backend)([-_.]|$)/i.test(name)) out.add(name);
    }
  } catch {
    /* sin .idea */
  }
  return [...out];
}

function checkEdge(root: string, src: Source[], policy: ProductionPolicy): Omit<ProductionCheck, 'id' | 'title' | 'description'> {
  const found: string[] = [];
  const has = (p: string) => policy.edgeProviders.includes(p);
  const fileNamed = (re: RegExp) => src.filter((x) => re.test(basename(x.file)));
  if (has('cloudflare')) {
    const cf = [
      ...fileNamed(/^wrangler\.(toml|jsonc?)$/),
      ...src.filter((x) => /cloudflared|cf-connecting-ip|requireEdgeHeader|cf-access|cloudflare\/(tunnel|wrangler)|api\.cloudflare\.com|cloudflare_record|cloudflare_zone/i.test(x.content) && !isTest(x.file)),
    ];
    if (cf.length) found.push(`Cloudflare: ${[...new Set(cf.map((x) => x.file))].slice(0, 3).join(', ')}`);
    else {
      // El script de despliegue nombra Cloudflare (p. ej. purgar su caché): está detrás de Cloudflare,
      // aunque su configuración viva en el panel de Cloudflare y no en el repositorio.
      const deploy = src.filter((x) => /(^|\/)(deploy|release|publish)[\w.-]*\.(sh|mjs|js|ts|ya?ml)$|\.github\/workflows\//i.test(x.file) && /cloudflare/i.test(x.content));
      if (deploy.length) found.push(`Cloudflare (según ${deploy[0]!.file}; su configuración está en el panel de Cloudflare)`);
    }
  }
  if (has('vercel') && fileNamed(/^vercel\.json$/).length) found.push('Vercel: vercel.json');
  if (has('netlify') && fileNamed(/^netlify\.toml$/).length) found.push('Netlify: netlify.toml');
  if (has('fastly') && (fileNamed(/^fastly\.toml$/).length || src.some((x) => /fastly_service/i.test(x.content)))) found.push('Fastly');
  if (has('cloudfront') && src.some((x) => /AWS::CloudFront::Distribution|aws_cloudfront_distribution|new\s+cloudfront\.Distribution/.test(x.content))) found.push('AWS CloudFront');
  if (has('akamai') && src.some((x) => /akamai/i.test(x.content) && /\.(tf|ya?ml|json)$/.test(x.file))) found.push('Akamai');
  if (!found.length) {
    return { status: 'fail', evidence: [`No encuentro configuración de ${policy.edgeProviders.join(', ')} para producción (túnel, wrangler, cabecera de borde…).`], fix: task('PROD-EDGE') };
  }
  void root;
  return { status: 'pass', evidence: found };
}

function readJsonSafe(s: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function checkManifest(root: string, src: Source[]): Omit<ProductionCheck, 'id' | 'title' | 'description'> {
  const html = src.filter((x) => /(^|\/)index\.html$/.test(x.file) && !/node_modules/.test(x.file));
  if (!html.length) return { status: 'na', evidence: ['El proyecto no tiene cliente web (index.html).'] };
  const candidates = src.filter((x) => /(^|\/)(manifest\.webmanifest|manifest\.json|site\.webmanifest)$/.test(x.file)).map((x) => ({ ...x, json: readJsonSafe(x.content) })).filter((x) => x.json && ('start_url' in x.json! || 'icons' in x.json!));
  const linked = html.some((h) => /<link[^>]+rel=["']manifest["']/i.test(h.content));
  if (!candidates.length) return { status: 'fail', evidence: ['No hay manifest de la PWA (manifest.webmanifest).', ...(linked ? [] : ['index.html no enlaza ningún manifest.'])], fix: task('PROD-PWA-MANIFEST') };
  const m = candidates[0]!;
  const j = m.json!;
  const problems: string[] = [];
  for (const k of ['name', 'short_name', 'start_url', 'theme_color', 'background_color']) if (!j[k]) problems.push(`Falta "${k}".`);
  if (!['standalone', 'fullscreen', 'minimal-ui'].includes(String(j['display']))) problems.push('"display" debe ser "standalone" (o fullscreen/minimal-ui).');
  const icons = Array.isArray(j['icons']) ? (j['icons'] as { src?: string; sizes?: string; purpose?: string }[]) : [];
  const sizes = new Set(icons.flatMap((i) => String(i.sizes ?? '').split(/\s+/)));
  if (!sizes.has('192x192')) problems.push('Falta ícono 192x192.');
  if (!sizes.has('512x512')) problems.push('Falta ícono 512x512.');
  if (!icons.some((i) => String(i.purpose ?? '').includes('maskable'))) problems.push('Falta un ícono "maskable" (Android).');
  const base = dirname(join(root, m.file));
  for (const i of icons) {
    if (!i.src || /^https?:/.test(i.src)) continue;
    const clean = i.src.replace(/^\.?\//, '');
    const options = [join(base, clean), join(root, clean), join(base, 'public', clean), join(base, 'src', clean)];
    if (!options.some((p) => existsSync(p))) problems.push(`El ícono ${i.src} no existe.`);
  }
  if (!linked) problems.push('index.html no enlaza el manifest (<link rel="manifest">).');
  return problems.length
    ? { status: 'fail', evidence: [`${m.file}:`, ...problems], files: [m.file], fix: task('PROD-PWA-MANIFEST') }
    : { status: 'pass', evidence: [`${m.file} completo con ${icons.length} ícono(s).`], files: [m.file] };
}

function checkIcons(root: string, src: Source[]): Omit<ProductionCheck, 'id' | 'title' | 'description'> {
  const html = src.filter((x) => /(^|\/)index\.html$/.test(x.file));
  const capacitor = src.some((x) => /(^|\/)capacitor\.config\.(json|ts|js)$/.test(x.file));
  const electron = src.some((x) => /(^|\/)electron-builder\.(ya?ml|json)$/.test(x.file) || (/(^|\/)package\.json$/.test(x.file) && /"electron"\s*:/.test(x.content)));
  if (!html.length && !capacitor && !electron) return { status: 'na', evidence: ['No hay app para instalar (web, móvil o escritorio).'] };
  const problems: string[] = [];
  const ok: string[] = [];
  const all = src.map((x) => x.file);
  if (html.length) {
    const favicon = html.some((h) => /<link[^>]+rel=["'](shortcut )?icon["']/i.test(h.content)) || all.some((f) => /(^|\/)favicon\.(ico|svg|png)$/.test(f)) || existsAny(root, ['public/favicon.ico', 'src/favicon.ico', 'public/favicon.svg']);
    const apple = html.some((h) => /<link[^>]+rel=["']apple-touch-icon["']/i.test(h.content));
    favicon ? ok.push('favicon') : problems.push('Falta el favicon.');
    apple ? ok.push('apple-touch-icon') : problems.push('Falta <link rel="apple-touch-icon"> (180x180) para instalar en iPhone/iPad.');
  }
  if (capacitor) {
    const dirs = [...new Set(src.filter((x) => /(^|\/)capacitor\.config\./.test(x.file)).map((x) => dirname(join(root, x.file))))];
    const hasAssets = dirs.some((d) => existsAny(d, ['assets/icon.png', 'assets/icon-only.png', 'resources/icon.png', 'assets/logo.png']));
    const hasNative = dirs.some((d) => existsSync(join(d, 'android/app/src/main/res/mipmap-xxxhdpi')) || existsSync(join(d, 'ios/App/App/Assets.xcassets/AppIcon.appiconset')));
    hasAssets || hasNative ? ok.push('íconos de Android/iOS') : problems.push('Capacitor sin íconos: añade assets/icon-only.png (1024) y genera con npx @capacitor/assets generate.');
  }
  if (electron) {
    const builder = src.filter((x) => /(^|\/)electron-builder\.(ya?ml|json)$/.test(x.file)).map((x) => dirname(join(root, x.file)));
    const has = builder.some((d) => existsAny(d, ['build/icon.png', 'build/icon.icns', 'build/icon.ico']));
    has ? ok.push('ícono de escritorio') : problems.push('Escritorio sin build/icon.png (1024x1024).');
  }
  return problems.length ? { status: 'fail', evidence: problems, fix: task('PROD-APP-ICONS') } : { status: 'pass', evidence: [`Listo: ${ok.join(', ')}.`] };
}

function existsAny(base: string, rels: string[]): boolean {
  return rels.some((r) => existsSync(join(base, r)));
}

function checkSecrets(root: string, src: Source[]): Omit<ProductionCheck, 'id' | 'title' | 'description'> {
  const bad = src.filter((x) => /(^|\/)\.env(\.(?!example$|sample$|template$|dist$)[\w.-]+)?$/.test(x.file) || /\.(pem|key|p12|pfx)$/.test(x.file) || /(^|\/)id_(rsa|ed25519)$/.test(x.file));
  if (!bad.length) return { status: 'pass', evidence: ['No hay archivos .env ni llaves en el proyecto.'] };
  let ignored = '';
  try {
    ignored = readFileSync(join(root, '.gitignore'), 'utf8');
  } catch {
    /* sin .gitignore */
  }
  return {
    status: 'fail',
    evidence: [`Secretos en el proyecto: ${bad.map((x) => x.file).slice(0, 5).join(', ')}. Muévelos a Keychain/Docker secrets (vault://) y bórralos.`, ...(/^\.env/m.test(ignored) ? [] : ['.gitignore no excluye .env.'])],
    files: bad.map((x) => x.file),
  };
}

function checkAssessment(root: string, policy: ProductionPolicy): Omit<ProductionCheck, 'id' | 'title' | 'description'> {
  const dir = join(root, '.guardian', 'reports');
  const last = existsSync(dir) ? readdirSync(dir).filter((f) => /^adecuacion-.*\.json$/.test(f)).sort().at(-1) : undefined;
  if (!last) return { status: 'fail', evidence: ['No hay diagnóstico de Adecuación. Ejecútalo antes de publicar.'] };
  try {
    const r = JSON.parse(readFileSync(join(dir, last), 'utf8')) as { createdAt: string; score: number; findings: number };
    const days = (Date.now() - Date.parse(r.createdAt)) / 86_400_000;
    if (days > policy.maxAssessmentAgeDays) return { status: 'fail', evidence: [`El último diagnóstico tiene ${Math.floor(days)} días (máximo ${policy.maxAssessmentAgeDays}). Vuelve a ejecutarlo.`] };
    return r.findings > 0
      ? { status: 'warn', evidence: [`Diagnóstico del ${r.createdAt.slice(0, 10)}: ${r.score}/100 con ${r.findings} hallazgo(s) por revisar.`] }
      : { status: 'pass', evidence: [`Diagnóstico del ${r.createdAt.slice(0, 10)}: ${r.score}/100 sin hallazgos.`] };
  } catch {
    return { status: 'fail', evidence: ['El último diagnóstico no se puede leer.'] };
  }
}

function checkSecurityAudit(root: string, policy: ProductionPolicy): Omit<ProductionCheck, 'id' | 'title' | 'description'> {
  const s = latestAuditSummary(root);
  if (!s) return { status: 'warn', evidence: ['Aún no se ejecuta la auditoría de seguridad. Lánzala desde esta página (sección Auditoría de seguridad).'] };
  const days = (Date.now() - Date.parse(s.at)) / 86_400_000;
  const sev = s.counts.bySeverity;
  const evidence = [
    `Auditoría ${s.runId} del ${s.at.slice(0, 10)} (perfil ${s.profile ?? '—'}, ${s.status === 'complete' ? 'completa' : s.status === 'incomplete' ? `incompleta: ${s.incompleteReason ?? 'sin motivo'}` : s.status}).`,
    `Confirmados: ${s.counts.confirmed} (críticos ${sev.critical}, altos ${sev.high}, medios ${sev.medium}, bajos ${sev.low}) · por validar ${s.counts.needsValidation} · descartados ${s.counts.rejected}.`,
    ...s.confirmed.filter((f) => f.severity === 'critical' || f.severity === 'high').slice(0, 6).map((f) => `${f.severity?.toUpperCase()}: ${f.title} (${f.files.join(', ')})`),
    ...(s.targetChanged?.length ? [`Atención: durante la auditoría cambiaron archivos del proyecto: ${s.targetChanged.slice(0, 5).join(', ')}.`] : []),
  ];
  const files = [...new Set(s.confirmed.flatMap((f) => f.files))];
  if (sev.critical + sev.high > 0) return { status: 'fail', evidence, files };
  if (s.counts.confirmed > 0 || s.counts.needsValidation > 0 || s.status !== 'complete' || days > policy.maxAssessmentAgeDays || s.targetChanged?.length) {
    if (days > policy.maxAssessmentAgeDays) evidence.push(`Tiene ${Math.floor(days)} días (máximo ${policy.maxAssessmentAgeDays}): vuelve a ejecutarla.`);
    return { status: 'warn', evidence, files };
  }
  return { status: 'pass', evidence };
}

function checkEndpoints(s: ProjectSnapshot): Omit<ProductionCheck, 'id' | 'title' | 'description'> {
  if (!s.endpoints.length) return { status: 'na', evidence: ['No hay endpoints.'] };
  const bad = s.endpoints.filter((e) => !e.tested || (e.protected && !e.authTested));
  if (!bad.length) return { status: 'pass', evidence: [`${s.endpoints.length} endpoint(s) con prueba.`] };
  // «Resolver con Guardian» va por archivo (el que más pendientes tiene): una tarea acotada que la IA
  // puede terminar y Guardian verificar; al volver a revisar, sigue con el siguiente archivo.
  const byFile = new Map<string, typeof bad>();
  for (const e of bad) byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);
  const [file, list] = [...byFile.entries()].sort((x, y) => y[1].length - x[1].length)[0]!;
  const fix = [
    `# Pase a producción: pruebas de ${file}`,
    '',
    `Escribe las pruebas e2e que faltan para estos ${list.length} endpoint(s) de ${file}, siguiendo el estilo de las pruebas que ya tiene el proyecto:`,
    '',
    ...list.map((e) => `- ${e.method} ${e.path} (línea ${e.line})${e.tested ? ': falta la prueba sin sesión (401/403)' : e.protected ? ': respuesta correcta con sesión y 401/403 sin sesión' : ': respuesta correcta'}`),
    '',
    'Cada prueba llama al endpoint real (no al servicio) y comprueba el código de estado. No cambies el código de la API.',
  ].join('\n');
  return {
    status: 'fail',
    evidence: [`${bad.length} de ${s.endpoints.length} endpoint(s) sin prueba completa, en ${byFile.size} archivo(s). El que más tiene: ${file} (${list.length}).`, ...bad.slice(0, 8).map((e) => `${e.method} ${e.path} (${e.file}:${e.line})${e.tested ? ' sin 401/403' : ''}`)],
    files: [...byFile.keys()],
    fix,
  };
}

/** La app nueva debe estar construida antes de pensar en publicarla. */
function checkBuilt(root: string): Omit<ProductionCheck, 'id' | 'title' | 'description'> {
  const bp = buildProgress(root);
  const cfg = readArchitecture(root);
  const placeholders = (cfg?.parts ?? []).filter((p) => p.kind === 'angular' && hasAngularPlaceholder(root, p.path)).map((p) => p.path);
  if (!bp.phases.length && !placeholders.length) return { status: 'na', evidence: ['No es una app nueva en construcción.'] };
  const pending = bp.phases.filter((p) => p.status !== 'hecho');
  if (!pending.length && !placeholders.length) return { status: 'pass', evidence: ['Todas las fases de construcción están completas.'] };
  return {
    status: 'fail',
    evidence: [
      `Construcción al ${bp.percent}%:`,
      ...pending.slice(0, 8).map((p) => `${p.title}: ${p.done}/${p.total}`),
      ...placeholders.map((w) => `${w} todavía muestra la plantilla de ejemplo de Angular (falta aplicar el diseño).`),
      ...(bp.next ? [`Siguiente: ${bp.next.title}`] : []),
    ],
  };
}

function task(id: string): string {
  const c = PRODUCTION_CHECKS.find((x) => x.id === id)!;
  return [`# Pase a producción: ${c.title}`, '', c.description, '', `Requisito (${id}): ${PRODUCTION_REQUIREMENTS[id] ?? ''}`, '', 'Sigue los controles de seguridad, las reglas de negocio y el diseño del proyecto, con pruebas de cada endpoint.'].join('\n');
}

/** Revisa el pase a producción. Determinista: no llama a la IA. */
const LAST_SAVED = new Map<string, string>();

/** Firma del último informe de producción guardado (para no repetirlo tras reiniciar). */
function lastSavedSignature(root: string): string | undefined {
  if (LAST_SAVED.has(root)) return LAST_SAVED.get(root);
  try {
    const dir = join(root, '.guardian', 'reports');
    const last = readdirSync(dir).filter((f) => f.startsWith('produccion-')).sort().at(-1);
    if (!last) return undefined;
    const r = JSON.parse(readFileSync(join(dir, last), 'utf8')) as ProductionReport;
    const sig = JSON.stringify([r.ready, r.score, r.checks.map((c) => `${c.id}:${c.status}`)]);
    LAST_SAVED.set(root, sig);
    return sig;
  } catch {
    return undefined;
  }
}

export function checkProduction(project: GuardianProject, opts: { snapshot?: ProjectSnapshot; save?: boolean } = {}): ProductionReport {
  const root = project.root;
  const policy = readProductionPolicy(root);
  // Las comprobaciones que leen el código (las más costosas) se repiten solo si el código cambió.
  const codeKey = `${sourceStamp(root)}|${JSON.stringify(project.policy.forbiddenPaths)}|${JSON.stringify(project.policy.endpointTesting ?? null)}|${JSON.stringify(policy)}`;
  type Result = Omit<ProductionCheck, 'id' | 'title' | 'description'>;
  const fromCode = memoByStamp(`produccion:${root}`, codeKey, () => {
    const src = collect(root, project.policy.forbiddenPaths);
    const snap = opts.snapshot ?? projectSnapshot(project);
    const out: Record<string, Result> = {};
    const code: Record<string, () => Result> = {
      'PROD-ACCOUNT-DELETE': () => checkAccountDelete(snap, src),
      'PROD-AUDIT-HISTORY': () => checkAuditHistory(snap, src),
      'PROD-BOT-PROTECTION': () => checkBotProtection(snap, src, policy, root),
      'PROD-EDGE': () => checkEdge(root, src, policy),
      'PROD-PWA-MANIFEST': () => checkManifest(root, src),
      'PROD-APP-ICONS': () => checkIcons(root, src),
      'PROD-ENDPOINT-TESTS': () => checkEndpoints(snap),
      'PROD-SECRETS': () => checkSecrets(root, src),
    };
    for (const [id, fn] of Object.entries(code)) if (!policy.disabledChecks.includes(id)) out[id] = fn();
    // La API vive en otro repositorio (API vinculada o asociada en WebStorm): lo que depende de ella
    // no «no aplica», se revisa allí. Antes se marcaba «no aplica» y el puntaje subía sin revisar nada.
    if (!snap.endpoints.length) {
      const api = relatedApiRepos(root);
      if (api.length) {
        for (const id of ['PROD-ACCOUNT-DELETE', 'PROD-AUDIT-HISTORY', 'PROD-BOT-PROTECTION', 'PROD-ENDPOINT-TESTS']) {
          if (out[id]?.status === 'na') out[id] = { status: 'warn', evidence: [`La API está en otro repositorio (${api.join(', ')}): esto se revisa allí. Abre ese proyecto en Guardian y corre su Pase a producción.`] };
        }
      }
    }
    return out;
  });
  const cached = (id: string) => () => fromCode[id] ?? { status: 'na' as const, evidence: [] };
  const run: Record<string, () => Result> = {
    'PROD-APP-BUILT': () => checkBuilt(root),
    'PROD-ACCOUNT-DELETE': cached('PROD-ACCOUNT-DELETE'),
    'PROD-AUDIT-HISTORY': cached('PROD-AUDIT-HISTORY'),
    'PROD-BOT-PROTECTION': cached('PROD-BOT-PROTECTION'),
    'PROD-EDGE': cached('PROD-EDGE'),
    'PROD-PWA-MANIFEST': cached('PROD-PWA-MANIFEST'),
    'PROD-APP-ICONS': cached('PROD-APP-ICONS'),
    'PROD-ENDPOINT-TESTS': cached('PROD-ENDPOINT-TESTS'),
    'PROD-SECRETS': cached('PROD-SECRETS'),
    'PROD-ASSESSMENT': () => checkAssessment(root, policy),
    'PROD-BENCHMARK': () => benchmarkGate(root),
    'PROD-SECURITY-AUDIT': () => checkSecurityAudit(root, policy),
  };
  const disabled = policy.enabled ? policy.disabledChecks : PRODUCTION_CHECKS.map((c) => c.id);
  const checks: ProductionCheck[] = PRODUCTION_CHECKS.map((c) =>
    disabled.includes(c.id) ? { ...c, status: 'na' as const, evidence: ['Desactivado en .guardian/policies/production.yaml.'] } : { ...c, ...run[c.id]!() },
  );
  const relevant = checks.filter((c) => c.status !== 'na');
  const passed = relevant.filter((c) => c.status === 'pass').length + relevant.filter((c) => c.status === 'warn').length * 0.5;
  // Mientras la app no esté construida, el puntaje no puede superar el avance de la construcción.
  const built = checks.find((c) => c.id === 'PROD-APP-BUILT');
  const cap = built?.status === 'fail' ? buildProgress(root).percent : 100;
  const report: ProductionReport = {
    generatedAt: new Date().toISOString(),
    ready: !checks.some((c) => c.status === 'fail'),
    score: Math.min(cap, relevant.length ? Math.round((passed / relevant.length) * 100) : 100),
    checks,
    disabled,
  };
  // Se guarda un informe (y una entrada de auditoría) solo cuando el resultado cambia: antes se
  // escribía uno en cada consulta de cualquier pantalla y la carpeta crecía sin parar.
  const signature = JSON.stringify([report.ready, report.score, checks.map((c) => `${c.id}:${c.status}`)]);
  if (opts.save !== false && LAST_SAVED.get(root) !== signature && lastSavedSignature(root) !== signature) {
    LAST_SAVED.set(root, signature);
    try {
      const dir = join(root, '.guardian', 'reports');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `produccion-${report.generatedAt.replace(/[:.]/g, '-')}.json`), JSON.stringify(report, null, 2));
      new AuditLog(auditFile(root)).append('production.checked', 'produccion', { ready: report.ready, score: report.score, failed: checks.filter((c) => c.status === 'fail').map((c) => c.id) });
    } catch {
      /* el informe no debe impedir la revisión */
    }
  }
  return report;
}

/** Bloque para la IA: requisitos de producción activos. */
export function productionPromptBlock(root: string): string {
  const policy = readProductionPolicy(root);
  if (!policy.enabled) return '';
  const active = Object.entries(PRODUCTION_REQUIREMENTS).filter(([id]) => !policy.disabledChecks.includes(id));
  if (!active.length) return '';
  return [
    '## Requisitos de pase a producción (Guardian los verifica antes de desplegar)',
    'Cuando tu cambio toque estas áreas, cúmplelos; si no aplican, no inventes código para ellos.',
    ...active.map(([id, req]) => `- ${id}: ${req}`),
    `- Protección anti-bots aceptada: ${policy.botProtection.join(', ')}. Borde aceptado: ${policy.edgeProviders.join(', ')}.`,
  ].join('\n');
}

export class ProductionPolicyError extends Error {}

/** Activa o desactiva controles de producción con motivo; versiona la política de Guardian. */
export function updateProductionPolicy(project: GuardianProject, input: { disabledChecks?: string[]; enabled?: boolean; reason: string }): ProductionPolicy & { version: string } {
  const reason = String(input.reason ?? '').trim();
  if (reason.length < 10) throw new ProductionPolicyError('Explica el motivo del cambio (mínimo 10 caracteres).');
  const known = new Set(PRODUCTION_CHECKS.map((c) => c.id));
  const disabled = (input.disabledChecks ?? readProductionPolicy(project.root).disabledChecks).filter((id) => known.has(id));
  if (disabled.includes('PROD-SECRETS')) throw new ProductionPolicyError('PROD-SECRETS no se puede desactivar.');
  if (disabled.includes('PROD-APP-BUILT')) throw new ProductionPolicyError('PROD-APP-BUILT no se puede desactivar.');
  const file = productionPolicyFile(project.root);
  mkdirSync(dirname(file), { recursive: true });
  const doc = existsSync(file) ? parseDocument(readFileSync(file, 'utf8')) : parseDocument(defaultPolicyYaml());
  doc.set('disabledChecks', disabled);
  if (typeof input.enabled === 'boolean') doc.set('enabled', input.enabled);
  writeFileSync(file, doc.toString());
  new AuditLog(auditFile(project.root)).append('policy.updated', 'produccion', { file: '.guardian/policies/production.yaml', disabledChecks: disabled, enabled: input.enabled, reason });
  const v = snapshotGuardian(project.root, { note: `Producción: ${reason}`, bump: 'minor' });
  return { ...readProductionPolicy(project.root), version: v.version };
}

export function defaultPolicyYaml(): string {
  return `# Pase a producción: Guardian verifica estos controles antes de desplegar
# (pantalla Producción, \`guardian release-check\` y scripts/deploy.mjs).
enabled: true
# Controles desactivados (cada cambio se hace desde la pantalla, con motivo, y queda versionado).
# PROD-SECRETS no se puede desactivar.
disabledChecks: []
# Servicios anti-bots aceptados para login y registro (verificación en el servidor).
botProtection: [turnstile, recaptcha, hcaptcha]
# Bordes aceptados en producción (WAF, SSL, origen protegido).
edgeProviders: [cloudflare, fastly, cloudfront, akamai, vercel, netlify]
# Antigüedad máxima del diagnóstico de Adecuación para publicar.
maxAssessmentAgeDays: 14
`;
}
