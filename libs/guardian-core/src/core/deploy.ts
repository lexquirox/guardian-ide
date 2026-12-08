import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeployConfigDto, DeployLayoutDto, DeployPlanDto, DeployPlanStepDto, DeployTargetDto } from '@guardian/contracts';
import { readArchitecture } from './architecture.js';

/**
 * Despliegue a producción (funciones puras: el escritorio las ejecuta).
 *
 * Esquema en el servidor (Linux con nginx + PM2):
 *   /srv/<app>/releases/<id>/   cada versión (web/<nombre>/ y la API con sus dependencias)
 *   /srv/<app>/current          enlace a la versión activa (cambio atómico, reversión inmediata)
 *   /srv/<app>/shared/          api.env (600, variables de producción), ecosystem.config.cjs, guardian-activate.sh
 *   /srv/<app>/incoming/        paquetes recibidos antes de activarse
 *
 * Guardian nunca usa sudo: la preparación del servidor (nginx, Node, PM2, usuario deploy,
 * firewall y SSL) es un script que la persona ejecuta UNA vez como administrador.
 * Los despliegues corren como el usuario `deploy`, sin privilegios.
 */

export class DeployError extends Error {}

const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$|^\d{1,3}(?:\.\d{1,3}){3}$|^\[[0-9a-fA-F:]+\]$/;
const DOMAIN = /^(?=.{1,253}$)(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const USER = /^[a-z_][a-z0-9_-]{0,31}$/;
const ABS_DIR = /^\/(?:[A-Za-z0-9._-]+\/?)*$/;
const REL_PATH = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._/-]{1,120}$/;
const EMAIL = /^[^\s@'"`$\\]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/i;
const SLUG = /^[a-z0-9][a-z0-9-]{0,40}$/;
export const RELEASE_ID = /^\d{8}-\d{6}-[a-f0-9]{6}$/;

export const AGENT_PORT = 8787;
export const AGENT_PATH = '/__guardian';
/** Ventana de validez de una petición firmada al agente. */
export const AGENT_WINDOW_MS = 5 * 60_000;

export function slugOf(name: string): string {
  const s = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || 'app';
}

/** Comillas simples seguras para bash (los valores ya vienen validados; esto es defensa extra). */
export function q(v: string | number): string {
  return `'${String(v).replace(/'/g, `'\\''`)}'`;
}

export function newReleaseId(now = new Date(), rand = Math.random()): string {
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  const hex = createHash('sha256').update(`${now.toISOString()}${rand}`).digest('hex').slice(0, 6);
  return `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}-${hex}`;
}

// ── Lo que hay que desplegar ──────────────────────────────────────────────

/** Carpeta de salida del build de una web Angular (outputPath o dist/<proyecto>/browser). */
export function webOutput(root: string, partPath: string): string {
  const file = join(root, partPath, 'angular.json');
  let name = partPath.split('/').pop() ?? 'web';
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { projects?: Record<string, { architect?: { build?: { options?: { outputPath?: string | { base?: string; browser?: string } } } } }> };
    const [proj, conf] = Object.entries(j.projects ?? {})[0] ?? [];
    if (proj) name = proj;
    const out = conf?.architect?.build?.options?.outputPath;
    if (typeof out === 'string') return `${partPath}/${out}/browser`.replace(/\/+/g, '/');
    if (out && typeof out === 'object' && out.base) return `${partPath}/${out.base}/${out.browser ?? 'browser'}`.replace(/\/+/g, '/').replace(/\/$/, '');
  } catch {
    /* sin angular.json: valor por defecto */
  }
  return `${partPath}/dist/${name}/browser`;
}

export function deployLayout(root: string): DeployLayoutDto {
  const cfg = readArchitecture(root);
  const parts = cfg?.parts ?? [];
  const seen = new Set<string>();
  const webs = parts
    .filter((p) => p.kind === 'angular' && !seen.has(p.path) && seen.add(p.path))
    .map((p) => ({ path: p.path, name: slugOf(p.path.split('/').pop() ?? p.name), output: webOutput(root, p.path) }));
  const apiPart = parts.find((p) => p.kind === 'nestjs');
  let workspaces = false;
  try {
    workspaces = Array.isArray((JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { workspaces?: unknown }).workspaces);
  } catch {
    /* sin package.json en la raíz */
  }
  return { webs, api: apiPart ? { path: apiPart.path, name: slugOf(apiPart.path.split('/').pop() ?? apiPart.name) } : undefined, workspaces };
}

/** Paquetes del workspace (package.json de cada uno) que hay que llevar para que `npm ci -w` funcione. */
export function workspacePackages(root: string): string[] {
  try {
    const ws = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { workspaces?: string[] }).workspaces ?? [];
    return ws.filter((w) => REL_PATH.test(w) && !w.includes('*') && existsSync(join(root, w, 'package.json')));
  } catch {
    return [];
  }
}

// ── Validación del destino ────────────────────────────────────────────────

export function validateTarget(input: Partial<DeployTargetDto>, layout: DeployLayoutDto): Omit<DeployTargetDto, 'id' | 'hasSecret' | 'hasAgentKey' | 'hasCloudToken' | 'lastRun'> {
  const name = String(input.name ?? '').trim().slice(0, 60);
  if (!name) throw new DeployError('Ponle un nombre al destino (p. ej. «Producción»).');
  const kind = (['vps', 'static', 'agent', 'cloud'] as const).find((k) => k === input.kind);
  if (!kind) throw new DeployError('Tipo de destino inválido.');
  const out: Omit<DeployTargetDto, 'id' | 'hasSecret' | 'hasAgentKey' | 'hasCloudToken' | 'lastRun'> = { name, kind, webs: [] };
  const known = new Set(layout.webs.map((w) => w.path));

  const email = String(input.email ?? '').trim();
  if (email) {
    if (!EMAIL.test(email)) throw new DeployError('Correo para el certificado SSL inválido.');
    out.email = email;
  }

  if (kind === 'static') {
    out.protocol = input.protocol === 'ftps' ? 'ftps' : 'sftp';
    if ((input.protocol as string) === 'ftp') throw new DeployError('FTP sin cifrar envía tu contraseña en claro: usa SFTP o FTPS.');
    out.host = host(input.host);
    out.port = port(input.port, out.protocol === 'ftps' ? 21 : 22);
    out.user = String(input.user ?? '').trim().slice(0, 64);
    if (!out.user || /[\s'"`$\\]/.test(out.user)) throw new DeployError('Usuario de SFTP/FTPS inválido.');
    out.auth = out.protocol === 'ftps' ? 'contrasena' : auth(input.auth);
    out.keyPath = keyPath(input.keyPath, out.auth);
    const dir = String(input.remoteDir ?? '').trim() || '/public_html';
    if (!ABS_DIR.test(dir) || dir === '/') throw new DeployError('Carpeta pública inválida (p. ej. /public_html).');
    out.remoteDir = dir.replace(/\/$/, '');
    const web = String(input.staticWeb ?? layout.webs[0]?.path ?? '');
    if (!known.has(web)) throw new DeployError('Elige qué web del proyecto se sube al hosting.');
    out.staticWeb = web;
    const domain = String(input.webs?.find((w) => w.path === web)?.domain ?? '').trim().toLowerCase();
    out.webs = domain ? [{ path: web, domain: dom(domain) }] : [];
    return out;
  }

  // vps, agente y nube comparten el esquema del servidor.
  out.webs = (input.webs ?? [])
    .filter((w) => w && known.has(w.path) && String(w.domain ?? '').trim())
    .map((w) => ({ path: w.path, domain: dom(String(w.domain).trim().toLowerCase()) }));
  const domains = out.webs.map((w) => w.domain);
  if (new Set(domains).size !== domains.length) throw new DeployError('Cada web necesita su propio dominio.');
  if (input.api && layout.api) {
    const p = port(input.api.port, 3000);
    if (p < 1024) throw new DeployError('La API debe escuchar en un puerto mayor a 1024 (nginx la publica en 443).');
    const health = String(input.api.healthPath ?? '/health').trim() || '/health';
    if (!/^\/[A-Za-z0-9._/-]{0,100}$/.test(health)) throw new DeployError('Ruta de salud inválida (p. ej. /health).');
    const inst = Math.min(8, Math.max(1, Math.trunc(Number(input.api.instances ?? 1)) || 1));
    out.api = { path: layout.api.path, port: p, healthPath: health, instances: inst, migrate: !!input.api.migrate };
  }
  if (!out.webs.length && !out.api) throw new DeployError('Indica el dominio de al menos una web o activa la API.');
  const app = String(input.appDir ?? '').trim() || `/srv/${slugOf(name)}`;
  if (!ABS_DIR.test(app) || !/^\/(srv|opt|home|var\/www)\/[A-Za-z0-9._-]+/.test(app)) throw new DeployError('Carpeta de la app inválida: usa /srv/<app>, /opt/<app>, /var/www/<app> o /home/<usuario>/<app>.');
  out.appDir = app.replace(/\/$/, '');

  if (kind === 'agent') {
    const url = String(input.agentUrl ?? '').trim() || (out.webs[0] ? `https://${out.webs[0].domain}${AGENT_PATH}` : '');
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new DeployError('URL del agente inválida (p. ej. https://tudominio.com/__guardian).');
    }
    if (u.protocol !== 'https:') throw new DeployError('El agente solo funciona por HTTPS.');
    if (u.username || u.password || u.search || u.hash) throw new DeployError('La URL del agente no lleva usuario, contraseña ni parámetros.');
    out.agentUrl = u.toString().replace(/\/$/, '');
    return out;
  }

  if (kind === 'cloud') {
    const c = input.cloud;
    const provider = c?.provider === 'aws' ? 'aws' : c?.provider === 'digitalocean' ? 'digitalocean' : undefined;
    if (!provider) throw new DeployError('Elige el proveedor (DigitalOcean o AWS).');
    const region = String(c?.region ?? '').trim();
    const size = String(c?.size ?? '').trim();
    if (!/^[a-z0-9-]{2,30}$/.test(region)) throw new DeployError('Región inválida (p. ej. nyc3 en DigitalOcean o us-east-1 en AWS).');
    if (!/^[a-z0-9.-]{2,40}$/.test(size)) throw new DeployError('Tamaño inválido (p. ej. s-1vcpu-2gb o t3.small).');
    const sshKey = String(c?.sshKey ?? '').trim() || undefined;
    if (sshKey && !/^[A-Za-z0-9:._ -]{1,120}$/.test(sshKey)) throw new DeployError('Llave SSH de la nube inválida.');
    const sg = String(c?.securityGroup ?? '').trim() || undefined;
    if (provider === 'aws') {
      if (!sshKey) throw new DeployError('En AWS indica el nombre del par de llaves (Key pair) de EC2.');
      if (!sg || !/^sg-[0-9a-f]{8,17}$/.test(sg)) throw new DeployError('En AWS indica el grupo de seguridad (sg-…) con los puertos 22, 80 y 443 abiertos.');
    }
    out.cloud = { provider, region, size, sshKey, securityGroup: sg, serverId: c?.serverId, ip: c?.ip, status: c?.status };
    if (c?.ip && HOST.test(c.ip)) out.host = c.ip;
    out.port = 22;
    out.user = 'deploy';
    out.auth = auth(input.auth);
    out.keyPath = keyPath(input.keyPath, out.auth);
    return out;
  }

  out.host = host(input.host);
  out.port = port(input.port, 22);
  out.user = String(input.user ?? 'deploy').trim() || 'deploy';
  if (!USER.test(out.user)) throw new DeployError('Usuario del servidor inválido (minúsculas, números, - y _).');
  if (out.user === 'root') throw new DeployError('No despliegues como root: usa el usuario deploy que crea el script de preparación.');
  out.auth = auth(input.auth);
  out.keyPath = keyPath(input.keyPath, out.auth);
  return out;
}

function host(v: unknown): string {
  const h = String(v ?? '').trim();
  if (!HOST.test(h)) throw new DeployError('Servidor inválido: usa la IP, el dominio o un alias de ~/.ssh/config.');
  return h;
}
function port(v: unknown, def: number): number {
  const n = v === undefined || v === '' || v === null ? def : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new DeployError('Puerto inválido.');
  return n;
}
function dom(d: string): string {
  if (!DOMAIN.test(d) || d.startsWith('*.')) throw new DeployError(`Dominio inválido: ${d}`);
  return d;
}
function auth(v: unknown): 'llave' | 'contrasena' | 'agente' {
  return v === 'contrasena' || v === 'agente' ? v : 'llave';
}
function keyPath(v: unknown, a: string): string | undefined {
  if (a !== 'llave') return undefined;
  const k = String(v ?? '').trim();
  if (!k) return undefined;
  if (k.length > 300 || /[\0\n'"`$]/.test(k)) throw new DeployError('Ruta de la llave inválida.');
  return k;
}

// ── Permisos en claro ─────────────────────────────────────────────────────

export function deployPermissions(t: Pick<DeployTargetDto, 'kind' | 'appDir' | 'user' | 'protocol' | 'remoteDir' | 'cloud' | 'api'>): string[] {
  const app = t.appDir ?? '/srv/<app>';
  const server = [
    `Una sola vez, como administrador (root o sudo): TÚ ejecutas el script de preparación. Instala nginx, Node 22, PM2, firewall (22, 80, 443) y el certificado SSL, y crea el usuario «deploy». Guardian nunca usa sudo.`,
    `Los despliegues corren como «deploy», sin sudo: solo escribe en ${app} y maneja sus procesos de PM2.`,
    t.api ? `Variables de producción de la API en ${app}/shared/api.env (permisos 600, solo «deploy» las lee). Guardian no las sube ni las guarda; las escribes tú en el servidor.` : '',
  ].filter(Boolean);
  if (t.kind === 'vps') {
    return [
      ...server,
      `Acceso SSH como «${t.user ?? 'deploy'}» con llave (recomendado) o contraseña. La contraseña o la frase de la llave se guardan cifradas en el llavero del sistema, nunca en archivos.`,
      'La primera conexión guarda la huella del servidor; si cambia, Guardian se detiene (posible suplantación).',
    ];
  }
  if (t.kind === 'agent') {
    return [
      ...server,
      `El agente corre como «deploy» en 127.0.0.1:${AGENT_PORT}, detrás de nginx con HTTPS en ${AGENT_PATH}. No necesitas abrir SSH hacia tu computadora.`,
      'Solo acepta peticiones firmadas (HMAC-SHA256 con validez de 5 minutos y sin repetición) con la llave que genera el propio servidor; la pegas en Guardian y queda cifrada en el llavero.',
      'El agente solo puede: recibir una versión, activarla, revertirla e informar su estado. No ejecuta comandos arbitrarios.',
    ];
  }
  if (t.kind === 'static') {
    return [
      `Usuario de ${t.protocol === 'ftps' ? 'FTPS' : 'SFTP'} con permiso de escritura en ${t.remoteDir ?? '/public_html'} (idealmente solo en esa carpeta).`,
      t.protocol === 'ftps' ? 'FTPS con TLS obligatorio y certificado válido. FTP sin cifrar no está permitido: envía la contraseña en claro.' : 'SFTP por SSH, con llave o contraseña guardada en el llavero.',
      'Guardian solo sube los archivos de la web (no ejecuta nada en el servidor). La API no se puede desplegar en hosting compartido: usa un VPS para ella.',
      'Las rutas de Angular necesitan que el hosting sirva index.html para cualquier ruta: Guardian sube un .htaccess para Apache.',
    ];
  }
  const c = t.cloud;
  return [
    c?.provider === 'aws'
      ? 'Llave de acceso de IAM con permisos mínimos: ec2:RunInstances, ec2:DescribeInstances, ec2:CreateTags y ssm:GetParameter (para la imagen de Ubuntu). Se guarda cifrada en el llavero.'
      : 'Token personal de DigitalOcean con alcance de escritura en droplets y lectura de llaves SSH. Se guarda cifrado en el llavero.',
    'Crear un servidor TIENE COSTO en tu cuenta: Guardian te muestra proveedor, región y tamaño y te pide confirmación antes de crearlo.',
    'El servidor se prepara solo al arrancar (el mismo script de preparación como cloud-init) y después se despliega como un VPS.',
    c?.provider === 'aws' ? 'El grupo de seguridad debe permitir 22 (SSH), 80 y 443.' : 'La llave SSH que elijas en DigitalOcean es la que Guardian usará para el usuario «deploy».',
    ...server.slice(1),
  ];
}

// ── Plan ──────────────────────────────────────────────────────────────────

export function deployPlan(root: string, t: DeployTargetDto): DeployPlanDto {
  const layout = deployLayout(root);
  const steps: DeployPlanStepDto[] = [];
  const warnings: string[] = [];
  const add = (s: DeployPlanStepDto) => steps.push(s);
  const webs = t.kind === 'static' ? layout.webs.filter((w) => w.path === t.staticWeb) : layout.webs.filter((w) => t.webs.some((x) => x.path === w.path));
  const ws = layout.workspaces;

  add({ id: 'checks', title: 'Revisión previa', where: 'local', detail: 'Pase a producción de Guardian (controles, auditoría de seguridad) y el destino accesible.' });
  if (webs.length || t.api) {
    add({
      id: 'build',
      title: 'Compilar para producción',
      where: 'local',
      detail: 'En tu computadora, con las dependencias ya instaladas.',
      commands: [...webs.map((w) => (ws ? `npm run build -w ${w.path}` : `npm --prefix ${w.path} run build`)), ...(t.api && t.kind !== 'static' ? [ws ? `npm run build -w ${t.api.path}` : `npm --prefix ${t.api.path} run build`] : [])],
    });
  }

  if (t.kind === 'static') {
    const w = webs[0];
    add({ id: 'upload', title: `Subir la web por ${t.protocol === 'ftps' ? 'FTPS' : 'SFTP'}`, where: 'servidor', detail: `${w?.output ?? '(web)'} → ${t.host}:${t.remoteDir} (con .htaccess para las rutas de Angular).` });
    add({ id: 'verify', title: 'Comprobar la web', where: 'servidor', detail: t.webs[0] ? `GET https://${t.webs[0].domain}/ responde 200.` : 'Sin dominio: se omite la comprobación por HTTPS.' });
    if (layout.api) warnings.push('El hosting compartido no ejecuta Node: la API necesita un destino VPS, agente o nube.');
    return { steps, permissions: deployPermissions(t), warnings };
  }

  if (t.kind === 'cloud' && !t.cloud?.ip) {
    add({ id: 'create', title: `Crear el servidor en ${t.cloud?.provider === 'aws' ? 'AWS' : 'DigitalOcean'}`, where: 'nube', detail: `${t.cloud?.size} en ${t.cloud?.region}, Ubuntu 24.04, preparado con el script de Guardian (cloud-init). Tiene costo.` });
  }
  add({
    id: 'package',
    title: 'Empaquetar la versión',
    where: 'local',
    detail: [webs.length ? `webs: ${webs.map((w) => w.output).join(', ')}` : '', t.api ? `API: ${t.api.path}/dist y package.json${ws ? ' + package-lock.json y package.json del workspace' : ''}` : ''].filter(Boolean).join(' · ') + '. Sin .env, sin node_modules, sin código fuente.',
  });
  const app = t.appDir!;
  add({
    id: 'upload',
    title: t.kind === 'agent' ? 'Enviar la versión al agente' : 'Subir la versión por SFTP',
    where: 'servidor',
    detail: t.kind === 'agent' ? `POST firmado a ${t.agentUrl}/deploy` : `${app}/incoming/<versión>.tar.gz como «${t.user}».`,
  });
  add({
    id: 'activate',
    title: 'Instalar y activar',
    where: 'servidor',
    detail: 'Descomprime en releases/<versión>, instala dependencias de producción, cambia el enlace current y recarga PM2.',
    commands: [
      `tar -xzf incoming/<versión>.tar.gz -C releases/<versión>`,
      ...(t.api ? [ws ? `npm ci --omit=dev -w ${t.api.path}` : `npm ci --omit=dev (en ${t.api.path})`] : []),
      ...(t.api?.migrate ? ['npm run migrate --if-present (con shared/api.env)'] : []),
      `ln -sfn releases/<versión> current`,
      ...(t.api ? ['pm2 startOrReload shared/ecosystem.config.cjs --update-env && pm2 save'] : []),
    ],
  });
  if (t.api) add({ id: 'health', title: 'Comprobar la API', where: 'servidor', detail: `GET http://127.0.0.1:${t.api.port}${t.api.healthPath} hasta 30 s; si falla, vuelve sola a la versión anterior.` });
  add({ id: 'verify', title: 'Comprobar el sitio', where: 'servidor', detail: t.webs.length ? t.webs.map((w) => `https://${w.domain}/`).join(', ') : 'Sin webs.' });
  add({ id: 'cleanup', title: 'Limpieza', where: 'servidor', detail: 'Conserva las 5 versiones más recientes para revertir.' });

  if (t.api && !t.webs.length) warnings.push('La API no tendrá dominio público: agrega una web (nginx publica /api/ en cada dominio).');
  if (!t.email) warnings.push('Sin correo para el certificado SSL: el script de preparación no podrá pedir HTTPS automáticamente.');
  if (t.api?.instances && t.api.instances > 1) warnings.push('Con varias instancias, las sesiones y los límites de peticiones deben vivir en Redis o la base de datos, no en memoria.');
  return { steps, permissions: deployPermissions(t), warnings };
}

// ── Configuración del servidor ────────────────────────────────────────────

// add_header en un location reemplaza los del server: se repiten donde hace falta.
const SEC_HEADERS = [
  '    add_header X-Content-Type-Options nosniff always;',
  '    add_header Referrer-Policy strict-origin-when-cross-origin always;',
  '    add_header X-Frame-Options DENY always;',
  '    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;',
  '    add_header Strict-Transport-Security "max-age=31536000" always;',
].join('\n');

export function nginxSite(t: DeployTargetDto): string {
  const app = t.appDir!;
  const slug = slugOf(t.name);
  const blocks = t.webs.map((w) => {
    const name = slugOf(w.path.split('/').pop() ?? 'web');
    return `server {
    listen 80;
    listen [::]:80;
    server_name ${w.domain};
    root ${app}/current/web/${name};
    index index.html;

    # Cabeceras de seguridad (la CSP la define la app).
${SEC_HEADERS}
    server_tokens off;
    client_max_body_size 20m;
${
  t.api
    ? `
    location /api/ {
        proxy_pass http://127.0.0.1:${t.api.port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 60s;
    }
`
    : ''
}${
  t.kind === 'agent' && w === t.webs[0]
    ? `
    location ${AGENT_PATH}/ {
        proxy_pass http://127.0.0.1:${AGENT_PORT}/;
        proxy_request_buffering off;
        client_max_body_size 400m;
        proxy_read_timeout 900s;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
`
    : ''
}
    # Archivos con hash: caché larga. index.html: sin caché.
    location ~* \\.(?:js|css|woff2?|png|jpe?g|webp|avif|svg|ico)$ {
        expires 1y;
        add_header Cache-Control "public, immutable";
${SEC_HEADERS.replace(/^ {4}/gm, '        ')}
        try_files $uri =404;
    }
    location = /index.html {
        add_header Cache-Control "no-cache";
${SEC_HEADERS.replace(/^ {4}/gm, '        ')}
    }
    location / {
        try_files $uri $uri/ /index.html;
    }
}`;
  });
  const upgrade = t.api ? `map $http_upgrade $connection_upgrade {\n    default upgrade;\n    ''      close;\n}\n\n` : '';
  return `# ${slug}: generado por Guardian IDE. Certbot agrega HTTPS (443) y la redirección.\n${upgrade}${blocks.join('\n\n')}\n`;
}

export function ecosystemConfig(t: DeployTargetDto, workspaces: boolean): string {
  if (!t.api) return '';
  const app = t.appDir!;
  const cwd = workspaces ? `${app}/current/${t.api.path}` : `${app}/current/api`;
  const inst = t.api.instances;
  return `// Generado por Guardian IDE. Las variables secretas viven en shared/api.env (600), no aquí.
module.exports = {
  apps: [
    {
      name: ${JSON.stringify(`${slugOf(t.name)}-api`)},
      cwd: ${JSON.stringify(cwd)},
      script: 'dist/main.js',
      node_args: ${JSON.stringify(`--env-file=${app}/shared/api.env`)},
      instances: ${inst},
      exec_mode: ${JSON.stringify(inst > 1 ? 'cluster' : 'fork')},
      max_memory_restart: '512M',
      kill_timeout: 10000,
      env: { NODE_ENV: 'production', PORT: ${JSON.stringify(String(t.api.port))} },
    },
  ],
};
`;
}

/**
 * Script que activa una versión en el servidor (como «deploy»):
 *   guardian-activate.sh activate <versión> | rollback | status
 */
export function activateScript(t: DeployTargetDto, workspaces: boolean): string {
  const app = t.appDir!;
  const api = t.api;
  const apiDir = api ? (workspaces ? api.path : 'api') : '';
  const pm2 = `${slugOf(t.name)}-api`;
  return `#!/usr/bin/env bash
# Generado por Guardian IDE: activa, revierte o informa la versión de ${t.name}.
# Corre como el usuario de despliegue, sin sudo.
set -euo pipefail
APP=${q(app)}
ACTION="\${1:-status}"
cd "$APP"
mkdir -p releases incoming shared

health() {
${
  api
    ? `  for i in $(seq 1 15); do
    if curl -fsS --max-time 3 ${q(`http://127.0.0.1:${api.port}${api.healthPath}`)} >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1`
    : '  return 0'
}
}

reload() {
${api ? `  pm2 startOrReload "$APP/shared/ecosystem.config.cjs" --update-env\n  pm2 save >/dev/null` : '  true'}
}

case "$ACTION" in
  activate)
    ID="\${2:?falta la versión}"
    [[ "$ID" =~ ^[0-9]{8}-[0-9]{6}-[a-f0-9]{6}$ ]] || { echo "Versión inválida" >&2; exit 2; }
    PKG="$APP/incoming/$ID.tar.gz"
    [ -f "$PKG" ] || { echo "No llegó el paquete $PKG" >&2; exit 2; }
    REL="$APP/releases/$ID"
    rm -rf "$REL" && mkdir -p "$REL"
    echo "▸ Descomprimiendo $ID"
    tar -xzf "$PKG" -C "$REL" --no-same-owner
    rm -f "$PKG"
${
  api
    ? `    echo "▸ Dependencias de producción de la API"
    ${workspaces ? `(cd "$REL" && npm ci --omit=dev --no-audit --no-fund -w ${q(api.path)})` : `(cd "$REL/api" && if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi)`}
${
  api.migrate
    ? `    echo "▸ Migraciones"
    (cd "$REL/${apiDir}" && set -a && . "$APP/shared/api.env" && set +a && npm run --if-present migrate)
`
    : ''
}`
    : ''
}    PREV="$(readlink "$APP/current" 2>/dev/null || true)"
    ln -sfn "$REL" "$APP/current.tmp" && mv -Tf "$APP/current.tmp" "$APP/current"
    echo "▸ Activa: $ID"
    reload
    if ! health; then
      echo "✗ La API no respondió ${api ? api.healthPath : ''}: vuelvo a la versión anterior" >&2
      if [ -n "$PREV" ] && [ -d "$PREV" ]; then
        ln -sfn "$PREV" "$APP/current.tmp" && mv -Tf "$APP/current.tmp" "$APP/current"
        reload
      fi
${api ? `      pm2 logs ${q(pm2)} --lines 30 --nostream 2>/dev/null | tail -n 30 >&2 || true\n` : ''}      exit 3
    fi
    # Conserva las 5 versiones más recientes.
    ls -1dt "$APP"/releases/*/ 2>/dev/null | tail -n +6 | xargs -r rm -rf
    echo "GUARDIAN_OK $ID"
    ;;
  rollback)
    CUR="$(basename "$(readlink "$APP/current" 2>/dev/null || echo none)")"
    PREV="$(ls -1dt "$APP"/releases/*/ 2>/dev/null | xargs -n1 basename | grep -vx "$CUR" | head -n1 || true)"
    [ -n "$PREV" ] || { echo "No hay una versión anterior" >&2; exit 2; }
    ln -sfn "$APP/releases/$PREV" "$APP/current.tmp" && mv -Tf "$APP/current.tmp" "$APP/current"
    reload
    health || { echo "La versión anterior tampoco responde" >&2; exit 3; }
    echo "GUARDIAN_OK $PREV"
    ;;
  status)
    echo "current=$(basename "$(readlink "$APP/current" 2>/dev/null || echo ninguna)")"
    echo "releases=$(ls -1t "$APP/releases" 2>/dev/null | tr '\\n' ' ')"
    echo "node=$(node -v 2>/dev/null || echo no)"
    echo "pm2=$(pm2 -v 2>/dev/null || echo no)"
${api ? `    pm2 jlist 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{for(const p of JSON.parse(s))if(p.name===process.argv[1])console.log("api="+p.pm2_env.status)}catch{}})' ${q(pm2)} || true\n` : ''}    ;;
  *)
    echo "Uso: guardian-activate.sh activate <versión> | rollback | status" >&2
    exit 2
    ;;
esac
`;
}

/**
 * Preparación del servidor, UNA vez, como administrador (Ubuntu/Debian).
 * También sirve como cloud-init (user_data) al crear el servidor en la nube.
 */
export function serverSetupScript(t: DeployTargetDto, workspaces: boolean): string {
  const app = t.appDir!;
  const user = t.kind === 'cloud' ? 'deploy' : (t.user ?? 'deploy');
  const domains = t.webs.map((w) => w.domain);
  const slug = slugOf(t.name);
  const agent = t.kind === 'agent';
  const heredoc = (file: string, content: string, mode: string, owner = user) =>
    `cat > ${q(file)} <<'GUARDIAN_EOF'\n${content.replace(/\n$/, '')}\nGUARDIAN_EOF\nchmod ${mode} ${q(file)}\nchown ${owner}:${owner} ${q(file)}`;
  return `#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────
# Guardian IDE · preparación del servidor para «${t.name}» (Ubuntu 22.04/24.04 o Debian 12)
# Ejecútalo UNA vez como administrador:   sudo bash guardian-preparar-servidor.sh
# Qué hace (y nada más):
#   1. Instala nginx, Node.js 22 (NodeSource), PM2, certbot y el firewall ufw.
#   2. Crea el usuario «${user}» SIN sudo, dueño solo de ${app}.
#   3. Configura nginx para ${domains.join(', ') || '(sin dominios)'}${t.api ? ` y publica la API (127.0.0.1:${t.api.port}) en /api/` : ''}.
#   4. Abre solo los puertos 22, 80 y 443.
#   5. Arranca PM2 con el sistema para «${user}»${agent ? ` e instala el agente de despliegue (127.0.0.1:${AGENT_PORT})` : ''}.
#   6. Pide el certificado SSL (Let's Encrypt) si los dominios ya apuntan a este servidor.
# No contiene contraseñas ni llaves. Revísalo antes de ejecutarlo.
# ─────────────────────────────────────────────────────────────────────────
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Ejecútalo con sudo (una sola vez)." >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive
APP=${q(app)}
USR=${q(user)}

echo "▸ Paquetes del sistema"
apt-get update -y
apt-get install -y ca-certificates curl gnupg nginx ufw tar certbot python3-certbot-nginx

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  echo "▸ Node.js 22 (NodeSource)"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
command -v pm2 >/dev/null || npm install -g pm2@latest

echo "▸ Usuario $USR (sin sudo)"
id "$USR" >/dev/null 2>&1 || useradd -m -s /bin/bash "$USR"
install -d -m 700 -o "$USR" -g "$USR" "/home/$USR/.ssh"
# Reutiliza las llaves autorizadas del administrador (o de la imagen de la nube) si existen.
for f in /root/.ssh/authorized_keys /home/ubuntu/.ssh/authorized_keys /home/admin/.ssh/authorized_keys; do
  [ -f "$f" ] && cat "$f" >> "/home/$USR/.ssh/authorized_keys"
done
if [ -f "/home/$USR/.ssh/authorized_keys" ]; then
  sort -u -o "/home/$USR/.ssh/authorized_keys" "/home/$USR/.ssh/authorized_keys"
  chown "$USR:$USR" "/home/$USR/.ssh/authorized_keys"; chmod 600 "/home/$USR/.ssh/authorized_keys"
fi

echo "▸ Carpetas en $APP"
install -d -m 755 -o "$USR" -g "$USR" "$APP" "$APP/releases" "$APP/incoming" "$APP/shared"
# nginx (www-data) necesita poder leer las webs.
chmod 755 "$APP" "$APP/releases"
${
  t.api
    ? `if [ ! -f "$APP/shared/api.env" ]; then
  cat > "$APP/shared/api.env" <<'GUARDIAN_EOF'
# Variables de producción de la API. Solo las lee el usuario de despliegue (600).
# Escribe aquí DATABASE_URL, claves de sesión, etc. Una por línea: NOMBRE=valor
NODE_ENV=production
PORT=${t.api.port}
GUARDIAN_EOF
fi
chown "$USR:$USR" "$APP/shared/api.env"; chmod 600 "$APP/shared/api.env"
${heredoc(`${app}/shared/ecosystem.config.cjs`, ecosystemConfig(t, workspaces), '644')}
`
    : ''
}${heredoc(`${app}/shared/guardian-activate.sh`, activateScript(t, workspaces), '755')}

echo "▸ nginx"
${heredoc(`/etc/nginx/sites-available/${slug}.conf`, nginxSite(t), '644', 'root')}
ln -sfn "/etc/nginx/sites-available/${slug}.conf" "/etc/nginx/sites-enabled/${slug}.conf"
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx
systemctl reload nginx

echo "▸ Firewall (22, 80, 443)"
ufw allow OpenSSH >/dev/null
ufw allow 'Nginx Full' >/dev/null
ufw --force enable >/dev/null

echo "▸ PM2 al arrancar el sistema"
env PATH="$PATH:/usr/bin" pm2 startup systemd -u "$USR" --hp "/home/$USR" >/dev/null
${
  agent
    ? `
echo "▸ Agente de despliegue"
install -d -m 700 -o "$USR" -g "$USR" "$APP/agent"
${heredoc(`${app}/agent/agent.mjs`, agentScript(t), '644')}
if [ ! -f "$APP/agent/secret" ]; then
  (umask 077; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \\n' > "$APP/agent/secret")
  chown "$USR:$USR" "$APP/agent/secret"; chmod 600 "$APP/agent/secret"
fi
cat > /etc/systemd/system/guardian-agent-${slug}.service <<GUARDIAN_EOF
[Unit]
Description=Guardian IDE · agente de despliegue (${slug})
After=network.target

[Service]
User=$USR
Environment=PATH=/usr/bin:/usr/local/bin
ExecStart=/usr/bin/node $APP/agent/agent.mjs
Restart=always
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
GUARDIAN_EOF
systemctl daemon-reload
systemctl enable --now guardian-agent-${slug}.service
`
    : ''
}
${
  domains.length
    ? `echo "▸ Certificado SSL"
${
  t.email
    ? `if certbot --nginx --non-interactive --agree-tos --redirect -m ${q(t.email)} ${domains.map((d) => `-d ${q(d)}`).join(' ')}; then
  echo "  HTTPS activo."
else
  echo "  No se pudo emitir el certificado (¿los dominios ya apuntan a la IP de este servidor?)."
  echo "  Cuando apunten, ejecuta: sudo certbot --nginx --redirect ${domains.map((d) => `-d ${d}`).join(' ')}"
fi`
    : `echo "  Cuando los dominios apunten aquí: sudo certbot --nginx --redirect ${domains.map((d) => `-d ${d}`).join(' ')}"`
}`
    : ''
}

echo
echo "✓ Servidor listo para desplegar como «$USR» en $APP."
${t.api ? `echo "  Escribe las variables de producción en $APP/shared/api.env (sudo -u $USR nano $APP/shared/api.env)."` : ''}
${agent ? `echo "  Llave del agente (cópiala en Guardian → Despliegue; no la compartas):"\necho "  $(cat "$APP/agent/secret")"` : ''}
`;
}

// ── Agente en el servidor ────────────────────────────────────────────────

export function agentSignature(secret: string, method: string, path: string, ts: string, bodySha256: string): string {
  return createHmac('sha256', secret).update(`${method.toUpperCase()}\n${path}\n${ts}\n${bodySha256}`).digest('hex');
}

export function verifyAgentSignature(secret: string, method: string, path: string, ts: string, bodySha256: string, sig: string, now = Date.now()): boolean {
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(now - t) > AGENT_WINDOW_MS) return false;
  if (!/^[a-f0-9]{64}$/.test(sig)) return false;
  const want = Buffer.from(agentSignature(secret, method, path, ts, bodySha256), 'hex');
  return timingSafeEqual(want, Buffer.from(sig, 'hex'));
}

/**
 * Agente mínimo (Node, sin dependencias) que corre como «deploy» detrás de nginx.
 * Rutas (todas firmadas): GET /status · POST /deploy?release=<id> (cuerpo .tar.gz) · POST /rollback.
 */
export function agentScript(t: DeployTargetDto): string {
  const app = t.appDir!;
  return `// Guardian IDE · agente de despliegue. Generado; no lo edites a mano.
// Escucha solo en 127.0.0.1:${AGENT_PORT} (nginx lo publica por HTTPS en ${AGENT_PATH}/).
import { createServer } from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createWriteStream, readFileSync, renameSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';

const APP = ${JSON.stringify(app)};
const SECRET = readFileSync(APP + '/agent/secret', 'utf8').trim();
const WINDOW = ${AGENT_WINDOW_MS};
const MAX = 400 * 1024 * 1024;
const seen = new Map();
let busy = false;

function sign(method, path, ts, sha) {
  return createHmac('sha256', SECRET).update(method + '\\n' + path + '\\n' + ts + '\\n' + sha).digest('hex');
}
function ok(req, path, sha) {
  const ts = String(req.headers['x-guardian-timestamp'] || '');
  const sig = String(req.headers['x-guardian-signature'] || '');
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(Date.now() - t) > WINDOW || !/^[a-f0-9]{64}$/.test(sig)) return false;
  if (seen.has(sig)) return false;
  const want = Buffer.from(sign(req.method, path, ts, sha), 'hex');
  if (!timingSafeEqual(want, Buffer.from(sig, 'hex'))) return false;
  seen.set(sig, t);
  for (const [k, v] of seen) if (Date.now() - v > WINDOW * 2) seen.delete(k);
  return true;
}
function run(args, res) {
  return new Promise((resolve) => {
    const p = spawn('/bin/bash', [APP + '/shared/guardian-activate.sh', ...args], { cwd: APP, env: { ...process.env, PATH: '/usr/bin:/usr/local/bin:/bin' } });
    p.stdout.on('data', (d) => res.write(d));
    p.stderr.on('data', (d) => res.write(d));
    p.on('close', (code) => { res.end('\\nGUARDIAN_EXIT ' + code + '\\n'); resolve(code); });
  });
}
const EMPTY = createHash('sha256').update('').digest('hex');

createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://agente');
  const path = url.pathname + url.search;
  const send = (code, text) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }); res.end(text); };
  if (req.method === 'GET' && url.pathname === '/status') {
    if (!ok(req, path, EMPTY)) return send(401, 'Firma inválida');
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    return void run(['status'], res);
  }
  if (req.method === 'POST' && url.pathname === '/rollback') {
    if (!ok(req, path, EMPTY)) return send(401, 'Firma inválida');
    if (busy) return send(409, 'Hay un despliegue en curso');
    busy = true;
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    return void run(['rollback'], res).finally(() => { busy = false; });
  }
  if (req.method === 'POST' && url.pathname === '/deploy') {
    const id = url.searchParams.get('release') || '';
    if (!/^\\d{8}-\\d{6}-[a-f0-9]{6}$/.test(id)) return send(400, 'Versión inválida');
    const sha = String(req.headers['x-guardian-content-sha256'] || '');
    if (!/^[a-f0-9]{64}$/.test(sha) || !ok(req, path, sha)) return send(401, 'Firma inválida');
    if (busy) return send(409, 'Hay un despliegue en curso');
    busy = true;
    const tmp = APP + '/incoming/.' + id + '.part';
    const hash = createHash('sha256');
    const out = createWriteStream(tmp, { mode: 0o600 });
    let size = 0;
    const fail = (code, text) => { busy = false; rmSync(tmp, { force: true }); send(code, text); };
    req.on('data', (d) => {
      size += d.length;
      if (size > MAX) { req.destroy(); return fail(413, 'Paquete demasiado grande'); }
      hash.update(d);
      out.write(d);
    });
    req.on('end', () => {
      out.end(() => {
        if (hash.digest('hex') !== sha) return fail(400, 'El paquete llegó dañado');
        renameSync(tmp, APP + '/incoming/' + id + '.tar.gz');
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        void run(['activate', id], res).finally(() => { busy = false; });
      });
    });
    req.on('error', () => fail(400, 'Conexión interrumpida'));
    return;
  }
  send(404, 'No existe');
}).listen(${AGENT_PORT}, '127.0.0.1');
`;
}

// ── .htaccess para hosting (Apache) ───────────────────────────────────────

export const HTACCESS = `# Generado por Guardian IDE: rutas de Angular y cabeceras básicas.
<IfModule mod_rewrite.c>
  RewriteEngine On
  RewriteBase /
  RewriteRule ^index\\.html$ - [L]
  RewriteCond %{REQUEST_FILENAME} !-f
  RewriteCond %{REQUEST_FILENAME} !-d
  RewriteRule . /index.html [L]
</IfModule>
<IfModule mod_headers.c>
  Header always set X-Content-Type-Options "nosniff"
  Header always set Referrer-Policy "strict-origin-when-cross-origin"
  Header always set X-Frame-Options "DENY"
  <FilesMatch "index\\.html$">
    Header set Cache-Control "no-cache"
  </FilesMatch>
</IfModule>
`;

// ── Nube: DigitalOcean y AWS ──────────────────────────────────────────────

export function doCreateDropletBody(t: DeployTargetDto, userData: string, sshKeys: (string | number)[]): Record<string, unknown> {
  return {
    name: `${slugOf(t.name)}-${Date.now().toString(36)}`,
    region: t.cloud!.region,
    size: t.cloud!.size,
    image: 'ubuntu-24-04-x64',
    ssh_keys: sshKeys,
    backups: false,
    ipv6: true,
    monitoring: true,
    user_data: userData,
    tags: ['guardian-ide', slugOf(t.name)],
  };
}

/** Parámetros de EC2 RunInstances (API de consultas, versión 2016-11-15). */
export function awsRunInstancesParams(t: DeployTargetDto, imageId: string, userData: string): Record<string, string> {
  return {
    Action: 'RunInstances',
    Version: '2016-11-15',
    ImageId: imageId,
    InstanceType: t.cloud!.size,
    MinCount: '1',
    MaxCount: '1',
    KeyName: t.cloud!.sshKey ?? '',
    'SecurityGroupId.1': t.cloud!.securityGroup ?? '',
    UserData: Buffer.from(userData, 'utf8').toString('base64'),
    'TagSpecification.1.ResourceType': 'instance',
    'TagSpecification.1.Tag.1.Key': 'Name',
    'TagSpecification.1.Tag.1.Value': slugOf(t.name),
    'TagSpecification.1.Tag.2.Key': 'creado-por',
    'TagSpecification.1.Tag.2.Value': 'guardian-ide',
    'MetadataOptions.HttpTokens': 'required',
  };
}

/** Parámetro público de SSM con la AMI vigente de Ubuntu 24.04. */
export const AWS_UBUNTU_PARAM = '/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id';

export function awsFormBody(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(params[k]!)}`)
    .join('&');
}

function rfc3986(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Firma AWS Signature Version 4 (cabeceras). Sin SDK: solo para las pocas llamadas de Guardian.
 */
export function awsSigV4(o: {
  method: string;
  url: string;
  region: string;
  service: string;
  body: string;
  headers: Record<string, string>;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  now?: Date;
  /** Solo S3 lo exige; EC2 y SSM no. */
  contentSha256Header?: boolean;
}): Record<string, string> {
  const u = new URL(o.url);
  const now = o.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const payloadHash = createHash('sha256').update(o.body).digest('hex');
  const headers: Record<string, string> = { ...o.headers, host: u.host, 'x-amz-date': amzDate };
  if (o.contentSha256Header) headers['x-amz-content-sha256'] = payloadHash;
  if (o.sessionToken) headers['x-amz-security-token'] = o.sessionToken;
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')]));
  const names = Object.keys(lower).sort();
  const canonicalHeaders = names.map((n) => `${n}:${lower[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const query = [...u.searchParams.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`)
    .join('&');
  const canonical = [o.method.toUpperCase(), u.pathname || '/', query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${o.region}/${o.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
  const h = (k: Buffer | string, d: string) => createHmac('sha256', k).update(d).digest();
  const kSigning = h(h(h(h(`AWS4${o.secretAccessKey}`, date), o.region), o.service), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(toSign).digest('hex');
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
}

/** Extrae instancias (id, estado, IP pública) de la respuesta XML de EC2. */
export function parseEc2Instances(xml: string): { id: string; state?: string; ip?: string }[] {
  const chunks = xml.split('<instanceId>').slice(1);
  return chunks.map((c) => ({
    id: c.slice(0, c.indexOf('<')),
    state: /<instanceState>[\s\S]*?<name>([^<]+)<\/name>/.exec(c)?.[1],
    ip: /<ipAddress>([^<]+)<\/ipAddress>/.exec(c)?.[1],
  }));
}

// ── Lo que Guardian usa de verdad (para verificarlo) ────────────────────────

/** Archivo del sitio de nginx que instala el script de preparación. */
export const nginxSitePath = (t: Pick<DeployTargetDto, 'name'>) => `/etc/nginx/sites-available/${slugOf(t.name)}.conf`;

/** URL pública de la salud de la API (nginx publica /api/ sin quitar el prefijo), si la hay. */
export function publicHealthUrl(t: DeployTargetDto): string | undefined {
  if (!t.api || !t.webs[0]) return undefined;
  return t.api.healthPath.startsWith('/api/') ? `https://${t.webs[0].domain}${t.api.healthPath}` : undefined;
}

/** Carpetas, direcciones y archivos que salen de los datos del destino. */
export function deployConfigView(t: DeployTargetDto, layout: DeployLayoutDto): Pick<DeployConfigDto, 'paths' | 'files'> {
  const paths: DeployConfigDto['paths'] = [];
  const files: DeployConfigDto['files'] = [];
  if (t.kind === 'static') {
    const web = layout.webs.find((w) => w.path === t.staticWeb);
    paths.push({ label: 'Se compila', value: web ? `${web.path} → ${web.output}` : '(elige la web)' });
    paths.push({ label: 'Se sube a', value: `${t.protocol === 'ftps' ? 'ftps' : 'sftp'}://${t.user}@${t.host}:${t.port ?? (t.protocol === 'ftps' ? 21 : 22)}${t.remoteDir}` });
    if (t.webs[0]?.domain) paths.push({ label: 'Se comprueba', value: `https://${t.webs[0].domain}/` });
    files.push({ name: '.htaccess', where: `${t.remoteDir}/.htaccess`, content: HTACCESS });
    return { paths, files };
  }
  const app = t.appDir!;
  paths.push({ label: 'Carpeta de la app', value: app });
  paths.push({ label: 'Versiones', value: `${app}/releases/<versión> (se conservan 5)` });
  paths.push({ label: 'Versión activa', value: `${app}/current → releases/<versión>` });
  for (const w of t.webs) paths.push({ label: `Web ${w.path}`, value: `https://${w.domain}/ → ${app}/current/web/${slugOf(w.path.split('/').pop() ?? 'web')}` });
  if (t.api) {
    paths.push({ label: 'API', value: `PM2 «${slugOf(t.name)}-api» en 127.0.0.1:${t.api.port}, ${t.api.instances} instancia(s); publicada en /api/ de cada dominio` });
    paths.push({ label: 'Salud de la API', value: `http://127.0.0.1:${t.api.port}${t.api.healthPath}${publicHealthUrl(t) ? ` · ${publicHealthUrl(t)}` : ''}` });
    paths.push({ label: 'Variables de producción', value: `${app}/shared/api.env (600; las escribes tú en el servidor)` });
  }
  if (t.kind === 'agent') paths.push({ label: 'Agente', value: `${t.agentUrl} → 127.0.0.1:${AGENT_PORT}` });
  files.push({ name: `${slugOf(t.name)}.conf (nginx)`, where: `${nginxSitePath(t)} · lo instala el script de preparación; cambiar dominios o puerto exige volver a ejecutarlo`, content: nginxSite(t) });
  files.push({ name: 'guardian-activate.sh', where: `${app}/shared/ · se sube en cada despliegue`, content: activateScript(t, layout.workspaces) });
  if (t.api) files.push({ name: 'ecosystem.config.cjs (PM2)', where: `${app}/shared/ · se sube en cada despliegue`, content: ecosystemConfig(t, layout.workspaces) });
  return { paths, files };
}

/**
 * ¿El nginx del servidor corresponde a este destino? Compara lo esencial (dominios, carpeta y
 * puerto de la API), no el texto: certbot lo modifica al poner HTTPS.
 */
export function nginxSiteIssues(conf: string, t: DeployTargetDto): string[] {
  const issues: string[] = [];
  const names = new Set([...conf.matchAll(/server_name\s+([^;]+);/g)].flatMap((m) => m[1]!.trim().split(/\s+/)));
  for (const w of t.webs) if (!names.has(w.domain)) issues.push(`nginx no tiene el dominio ${w.domain}.`);
  for (const n of names) if (n !== '_' && !t.webs.some((w) => w.domain === n)) issues.push(`nginx publica ${n}, que ya no está en el destino.`);
  if (t.webs.length && !conf.includes(`${t.appDir}/current/web/`)) issues.push(`nginx no sirve desde ${t.appDir}/current/web/.`);
  if (t.api && !conf.includes(`proxy_pass http://127.0.0.1:${t.api.port}`)) issues.push(`nginx no envía /api/ al puerto ${t.api.port}.`);
  return issues;
}
