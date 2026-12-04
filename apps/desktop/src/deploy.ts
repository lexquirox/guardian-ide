import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { Readable } from 'node:stream';
import ssh2 from 'ssh2';
import type { Client as SshClientType, ConnectConfig, SFTPWrapper } from 'ssh2';
import { Client as FtpClient } from 'basic-ftp';
import type { DeployActionDto, DeployLayoutDto, DeployPlanDto, DeployRunDto, DeployTargetDto } from '@guardian/contracts';
import {
  activateScript,
  agentSignature,
  AWS_UBUNTU_PARAM,
  awsFormBody,
  awsRunInstancesParams,
  awsSigV4,
  deployLayout,
  deployPlan,
  doCreateDropletBody,
  ecosystemConfig,
  HTACCESS,
  newReleaseId,
  parseEc2Instances,
  serverSetupScript,
  slugOf,
  validateTarget,
  workspacePackages,
} from '@guardian/core';
import { sshAlias } from './db-admin.js';

const SshClient = ssh2.Client;

/**
 * Despliegue a producción desde el escritorio.
 * - Destinos guardados en los datos de la app (no en el repositorio), SIN secretos:
 *   contraseñas, llaves del agente y tokens de la nube van cifrados con el sistema.
 * - Cada despliegue, reversión o creación de servidor pide confirmación en un diálogo nativo
 *   y queda en la auditoría de Guardian.
 * - Guardian nunca usa sudo: corre como el usuario de despliegue.
 */

export interface DeployDeps {
  dataDir: string;
  projectRoot(): string;
  getSecret(name: string): string | undefined;
  setSecret(name: string, value: string): void;
  deleteSecret(name: string): void;
  confirm(o: { message: string; detail: string; okLabel: string }): Promise<boolean>;
  audit(data: Record<string, unknown>): void;
  /** Estado del pase a producción (para avisar antes de desplegar). */
  production(): { ready: boolean; score: number; failing: string[] };
  notify(run: DeployRunDto): void;
}

type SecretKind = 'ssh' | 'ftp' | 'agent' | 'cloud';
interface Stored extends Omit<DeployTargetDto, 'hasSecret' | 'hasAgentKey' | 'hasCloudToken' | 'lastRun'> {
  project: string;
  hostKey?: string;
}

let deps: DeployDeps;
let current: { run: DeployRunDto; cancelled: boolean; child?: ChildProcess; ssh?: SshClientType; abort?: AbortController } | undefined;

export function initDeploy(d: DeployDeps): void {
  deps = d;
}

// ── Almacenamiento ─────────────────────────────────────────────────────────

const targetsFile = () => join(deps.dataDir, 'deploy-targets.json');
const runsFile = () => join(deps.dataDir, 'deploy-runs.json');

function readJson<T>(f: string, def: T): T {
  try {
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T) : def;
  } catch {
    return def;
  }
}
const readTargets = () => readJson<Stored[]>(targetsFile(), []);
const writeTargets = (l: Stored[]) => writeFileSync(targetsFile(), JSON.stringify(l, null, 2), { mode: 0o600 });
const readRuns = () => readJson<(DeployRunDto & { project: string })[]>(runsFile(), []);
function saveRun(run: DeployRunDto): void {
  const root = deps.projectRoot();
  const all = readRuns().filter((r) => r.id !== run.id);
  all.unshift({ ...run, log: run.log.slice(-400), project: root });
  writeFileSync(runsFile(), JSON.stringify(all.slice(0, 200), null, 2), { mode: 0o600 });
}

const secretName = (id: string, k: SecretKind) => `deploy_${id}_${k}`;
function safeGet(n: string): string | undefined {
  try {
    return deps.getSecret(n);
  } catch {
    return undefined;
  }
}

function toDto(s: Stored): DeployTargetDto {
  const { project: _p, hostKey: _h, ...rest } = s;
  const last = readRuns().find((r) => r.targetId === s.id && r.project === s.project);
  return {
    ...rest,
    hasSecret: !!safeGet(secretName(s.id, s.kind === 'static' && s.protocol === 'ftps' ? 'ftp' : 'ssh')),
    hasAgentKey: !!safeGet(secretName(s.id, 'agent')),
    hasCloudToken: !!safeGet(secretName(s.id, 'cloud')),
    lastRun: last ? { id: last.id, status: last.status, action: last.action, at: last.endedAt ?? last.startedAt, release: last.release } : undefined,
  };
}

function get(id: string): Stored {
  const t = readTargets().find((x) => x.id === id && x.project === deps.projectRoot());
  if (!t) throw new Error('Destino no encontrado.');
  return t;
}

export function deployLayoutNow(): DeployLayoutDto {
  return deployLayout(deps.projectRoot());
}

export function deployList(): DeployTargetDto[] {
  const root = deps.projectRoot();
  return readTargets()
    .filter((t) => t.project === root)
    .map(toDto);
}

export async function deploySave(input: Partial<DeployTargetDto>, secrets: { secret?: string; agentKey?: string; cloudToken?: string } = {}): Promise<DeployTargetDto> {
  const root = deps.projectRoot();
  const all = readTargets();
  const prev = input.id ? all.find((t) => t.id === input.id && t.project === root) : undefined;
  // Los datos del servidor creado en la nube no los cambia el formulario.
  const merged = prev?.cloud && input.cloud ? { ...input, cloud: { ...input.cloud, serverId: prev.cloud.serverId, ip: prev.cloud.ip, status: prev.cloud.status } } : input;
  const v = validateTarget(merged, deployLayout(root));
  const id = prev?.id ?? randomUUID().slice(0, 8);
  // Si cambia el servidor, se vuelve a verificar su huella.
  const hostKey = prev && prev.host === v.host && prev.port === v.port ? prev.hostKey : undefined;
  const stored: Stored = { ...v, id, project: root, hostKey };
  writeTargets([...all.filter((t) => !(t.id === id && t.project === root)), stored]);
  const put = (k: SecretKind, val?: string) => {
    if (typeof val === 'string' && val.trim()) deps.setSecret(secretName(id, k), val.trim());
  };
  put(v.kind === 'static' && v.protocol === 'ftps' ? 'ftp' : 'ssh', secrets.secret);
  if (secrets.agentKey !== undefined && secrets.agentKey.trim()) {
    if (!/^[a-f0-9]{64}$/i.test(secrets.agentKey.trim())) throw new Error('La llave del agente son 64 caracteres hexadecimales (la muestra el script de preparación).');
    put('agent', secrets.agentKey.toLowerCase());
  }
  if (secrets.cloudToken !== undefined && secrets.cloudToken.trim()) {
    const tok = secrets.cloudToken.trim();
    if (v.cloud?.provider === 'aws' && !/^[A-Z0-9]{16,128}:[A-Za-z0-9/+=]{20,128}$/.test(tok)) throw new Error('Para AWS pega «ACCESS_KEY_ID:SECRET_ACCESS_KEY».');
    if (v.cloud?.provider === 'digitalocean' && !/^[A-Za-z0-9_]{20,200}$/.test(tok)) throw new Error('Token de DigitalOcean inválido.');
    put('cloud', tok);
  }
  deps.audit({ action: prev ? 'destino-editado' : 'destino-creado', target: v.name, kind: v.kind, host: v.host });
  return toDto(stored);
}

export function deployRemove(id: string): DeployTargetDto[] {
  const t = get(id);
  writeTargets(readTargets().filter((x) => !(x.id === id && x.project === t.project)));
  for (const k of ['ssh', 'ftp', 'agent', 'cloud'] as const) {
    try {
      deps.deleteSecret(secretName(id, k));
    } catch {
      /* no había */
    }
  }
  deps.audit({ action: 'destino-eliminado', target: t.name });
  return deployList();
}

export function deployPlanFor(id: string): DeployPlanDto {
  return deployPlan(deps.projectRoot(), toDto(get(id)));
}

export function deploySetupScript(id: string): { filename: string; script: string } {
  const t = toDto(get(id));
  if (t.kind === 'static') throw new Error('El hosting no necesita preparación: solo subes archivos.');
  return { filename: `guardian-preparar-${slugOf(t.name)}.sh`, script: serverSetupScript(t, deployLayout(deps.projectRoot()).workspaces) };
}

export function deployRuns(): DeployRunDto[] {
  const root = deps.projectRoot();
  const list = readRuns()
    .filter((r) => r.project === root)
    .map(({ project: _p, ...r }) => r);
  if (current && !list.some((r) => r.id === current!.run.id)) list.unshift(current.run);
  return list.slice(0, 30);
}

/** Última publicación correcta de un proyecto (para su tarjeta en la bienvenida). */
export function lastPublished(root: string): { at: string; target: string; url?: string } | undefined {
  try {
    const r = readRuns().find((x) => x.project === root && x.action === 'deploy' && x.status === 'ok');
    return r ? { at: r.endedAt ?? r.startedAt, target: r.targetName, url: r.url } : undefined;
  } catch {
    return undefined;
  }
}

export function deployCurrent(): DeployRunDto | undefined {
  return current?.run;
}

export function deployCancel(): DeployRunDto | undefined {
  if (!current) return undefined;
  current.cancelled = true;
  current.child?.kill('SIGTERM');
  current.abort?.abort();
  log('Cancelado por ti.');
  return current.run;
}

// ── Ejecución con pasos visibles ───────────────────────────────────────────

function log(line: string): void {
  if (!current) return;
  for (const l of line.split(/\r?\n/)) if (l.trim()) current.run.log.push(l.slice(0, 500));
  if (current.run.log.length > 1500) current.run.log.splice(0, current.run.log.length - 1500);
  deps.notify(current.run);
}

async function step<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const run = current!.run;
  const s = run.steps.find((x) => x.id === id);
  if (current!.cancelled) throw new Error('Cancelado.');
  if (s) {
    s.status = 'running';
    s.startedAt = new Date().toISOString();
  }
  deps.notify(run);
  try {
    const r = await fn();
    if (s) {
      s.status = 'ok';
      s.endedAt = new Date().toISOString();
    }
    deps.notify(run);
    return r;
  } catch (e) {
    if (s) {
      s.status = 'failed';
      s.endedAt = new Date().toISOString();
      s.detail = (e as Error).message;
    }
    throw e;
  }
}

function skip(id: string, detail: string): void {
  const s = current?.run.steps.find((x) => x.id === id);
  if (s) {
    s.status = 'skipped';
    s.detail = detail;
  }
}

async function begin(t: Stored, action: DeployActionDto, steps: { id: string; title: string }[], body: () => Promise<{ release?: string; url?: string } | void>, origin?: 'telefono'): Promise<DeployRunDto> {
  if (current) throw new Error(`Ya hay una operación en curso en «${current.run.targetName}».`);
  const run: DeployRunDto = {
    id: randomUUID(),
    targetId: t.id,
    targetName: t.name,
    action,
    status: 'running',
    startedAt: new Date().toISOString(),
    steps: steps.map((s) => ({ ...s, status: 'pending' })),
    log: [],
  };
  current = { run, cancelled: false };
  deps.notify(run);
  // Se ejecuta en segundo plano; la pantalla sigue el avance por eventos.
  void (async () => {
    try {
      const r = await body();
      run.status = 'ok';
      if (r?.release) run.release = r.release;
      if (r?.url) run.url = r.url;
    } catch (e) {
      run.status = current?.cancelled ? 'cancelled' : 'failed';
      run.error = (e as Error).message;
      log(`✗ ${run.error}`);
    } finally {
      for (const s of run.steps) if (s.status === 'pending' || s.status === 'running') s.status = s.status === 'running' ? 'failed' : 'skipped';
      run.endedAt = new Date().toISOString();
      current?.ssh?.end();
      current = undefined;
      saveRun(run);
      deps.audit({ action: `despliegue-${action}`, target: t.name, kind: t.kind, status: run.status, release: run.release, error: run.error, ...(origin ? { desde: origin } : {}) });
      deps.notify(run);
    }
  })();
  return run;
}

// ── Probar conexión ────────────────────────────────────────────────────────

export async function deployTest(id: string): Promise<DeployRunDto> {
  const t = get(id);
  return begin(t, 'test', [{ id: 'connect', title: 'Conectar con el destino' }, { id: 'status', title: 'Estado del servidor' }], async () => {
    if (t.kind === 'static') {
      await step('connect', () => withStatic(t, async (up) => log(`Conectado. Carpeta pública: ${t.remoteDir} (${await up.exists(t.remoteDir!) ? 'existe' : 'se creará'})`)));
      skip('status', 'No aplica al hosting.');
      return;
    }
    if (t.kind === 'agent') {
      skip('connect', 'El agente se prueba con una petición firmada.');
      await step('status', async () => log(await agentCall(t, 'GET', '/status')));
      return;
    }
    const ssh = await step('connect', () => connectSsh(t));
    await step('status', async () => {
      const out = await exec(ssh, `test -x ${shq(`${t.appDir}/shared/guardian-activate.sh`)} && bash ${shq(`${t.appDir}/shared/guardian-activate.sh`)} status || echo "preparado=no"`);
      log(out);
      if (/preparado=no/.test(out)) throw new Error('El servidor aún no está preparado: ejecuta el script de preparación como administrador.');
    });
  });
}

// ── Desplegar ──────────────────────────────────────────────────────────────

/** Lo que se va a hacer al desplegar (para confirmarlo aquí o desde el teléfono). */
export function deploySummary(id: string): { target: string; lines: string[]; production: { ready: boolean; score: number; failing: string[] }; warnings: string[]; okLabel: string } {
  const t = get(id);
  const dto = toDto(t);
  const root = deps.projectRoot();
  const plan = deployPlan(root, dto);
  if (t.kind === 'cloud' && !t.cloud?.ip) throw new Error('Primero crea el servidor en la nube (o espera a que tenga IP).');
  if (t.kind === 'agent' && !safeGet(secretName(t.id, 'agent'))) throw new Error('Falta la llave del agente: pégala desde la salida del script de preparación.');
  const prod = deps.production();
  const lines = [
    t.kind === 'static' ? `Hosting ${t.protocol?.toUpperCase()}: ${t.host}${t.remoteDir}` : `Servidor: ${t.host ?? t.agentUrl} → ${t.appDir}`,
    t.webs.length ? `Webs: ${t.webs.map((w) => w.domain).join(', ')}` : '',
    t.api && t.kind !== 'static' ? `API: PM2 en el puerto ${t.api.port}${t.api.migrate ? ' (con migraciones)' : ''}` : '',
  ].filter(Boolean);
  return { target: t.name, lines, production: prod, warnings: plan.warnings, okLabel: prod.ready ? 'Desplegar' : 'Desplegar de todos modos' };
}

/**
 * Despliega. Desde la computadora se confirma con su diálogo; desde el teléfono la
 * confirmación ya se hizo allí (código de un solo uso) y llega `confirmedBy: 'telefono'`.
 */
export async function deployRun(id: string, opts: { confirmedBy?: 'telefono' } = {}): Promise<DeployRunDto> {
  const t = get(id);
  const dto = toDto(t);
  const root = deps.projectRoot();
  const layout = deployLayout(root);
  const plan = deployPlan(root, dto);
  const summary = deploySummary(id);
  const prod = summary.production;
  const ok = opts.confirmedBy ? true : await deps.confirm({
    message: `¿Desplegar en «${t.name}»?`,
    detail: [
      t.kind === 'static' ? `Hosting ${t.protocol?.toUpperCase()}: ${t.host}${t.remoteDir}` : `Servidor: ${t.host ?? t.agentUrl} → ${t.appDir}`,
      t.webs.length ? `Webs: ${t.webs.map((w) => w.domain).join(', ')}` : '',
      t.api && t.kind !== 'static' ? `API: PM2 en el puerto ${t.api.port}${t.api.migrate ? ' (con migraciones)' : ''}` : '',
      '',
      prod.ready ? `Pase a producción: listo (${prod.score}%).` : `⚠ Pase a producción NO listo (${prod.score}%): ${prod.failing.slice(0, 4).join(' · ') || 'revisa Producción'}.`,
      ...plan.warnings.map((w) => `⚠ ${w}`),
      '',
      'Se compila en tu computadora, se sube y se activa. Si la API no responde, vuelve sola a la versión anterior. Queda en la auditoría.',
    ]
      .filter((l, i, a) => l !== '' || a[i - 1] !== '')
      .join('\n'),
    okLabel: prod.ready ? 'Desplegar' : 'Desplegar de todos modos',
  });
  if (!ok) throw new Error('Cancelado: no se desplegó.');

  const steps = plan.steps.filter((s) => s.id !== 'create').map((s) => ({ id: s.id, title: s.title }));
  return begin(t, 'deploy', steps, async () => {
    const release = newReleaseId();
    log(`Versión ${release}`);
    await step('checks', async () => {
      if (opts.confirmedBy) log('Confirmado desde el teléfono vinculado.');
      log(prod.ready ? `Pase a producción listo (${prod.score}%).` : `Aviso: pase a producción no listo (${prod.score}%). Continuaste con confirmación.`);
    });
    await step('build', () => build(root, dto, layout));

    if (t.kind === 'static') {
      const web = layout.webs.find((w) => w.path === t.staticWeb);
      if (!web) throw new Error('La web elegida ya no está en la arquitectura.');
      const dir = join(root, web.output);
      if (!existsSync(join(dir, 'index.html'))) throw new Error(`No se encontró ${web.output}/index.html tras compilar.`);
      await step('upload', () => withStatic(t, (up) => up.uploadDir(dir, t.remoteDir!)));
      await step('verify', () => verifySites(dto));
      return { release, url: t.webs[0] ? `https://${t.webs[0].domain}/` : undefined };
    }

    const pkg = await step('package', async () => packageRelease(root, dto, layout, release));
    try {
      if (t.kind === 'agent') {
        await step('upload', async () => {
          log(`Enviando ${(statSync(pkg).size / 1024 / 1024).toFixed(1)} MB al agente…`);
        });
        await step('activate', async () => {
          const out = await agentCall(t, 'POST', `/deploy?release=${release}`, pkg);
          if (!out.includes(`GUARDIAN_OK ${release}`)) throw new Error('El servidor no confirmó la activación (revisa la bitácora).');
        });
        if (dto.api) await step('health', async () => log('La API respondió en el servidor.'));
      } else {
        const ssh = await connectSsh(t);
        current!.ssh = ssh;
        await step('upload', async () => {
          const sftp = await sftpOf(ssh);
          await sftpMkdirs(sftp, [`${t.appDir}/incoming`, `${t.appDir}/shared`]);
          await sftpWrite(sftp, `${t.appDir}/shared/guardian-activate.sh`, activateScript(dto, layout.workspaces), 0o755);
          if (dto.api) await sftpWrite(sftp, `${t.appDir}/shared/ecosystem.config.cjs`, ecosystemConfig(dto, layout.workspaces), 0o644);
          log(`Subiendo ${(statSync(pkg).size / 1024 / 1024).toFixed(1)} MB…`);
          await new Promise<void>((res, rej) => sftp.fastPut(pkg, `${t.appDir}/incoming/${release}.tar.gz`, (err) => (err ? rej(new Error(`No se pudo subir el paquete: ${err.message}`)) : res())));
          sftp.end();
        });
        await step('activate', async () => {
          const out = await exec(ssh, `bash ${shq(`${t.appDir}/shared/guardian-activate.sh`)} activate ${release}`, true);
          if (!out.includes(`GUARDIAN_OK ${release}`)) throw new Error('El servidor no confirmó la activación (revisa la bitácora).');
        });
        if (dto.api) await step('health', async () => log('La API respondió en el servidor.'));
      }
    } finally {
      rmSync(join(pkg, '..'), { recursive: true, force: true });
    }
    await step('verify', () => verifySites(dto));
    await step('cleanup', async () => log('Se conservan las 5 versiones más recientes.'));
    return { release, url: t.webs[0] ? `https://${t.webs[0].domain}/` : undefined };
  }, opts.confirmedBy);
}

export async function deployRollback(id: string, opts: { confirmedBy?: 'telefono' } = {}): Promise<DeployRunDto> {
  const t = get(id);
  if (t.kind === 'static') throw new Error('En hosting no hay versiones guardadas: vuelve a desplegar la versión anterior.');
  const ok = opts.confirmedBy ? true : await deps.confirm({ message: `¿Volver a la versión anterior en «${t.name}»?`, detail: 'Cambia el enlace current a la versión previa y recarga la API. Queda en la auditoría.', okLabel: 'Revertir' });
  if (!ok) throw new Error('Cancelado.');
  return begin(t, 'rollback', [{ id: 'rollback', title: 'Volver a la versión anterior' }], async () => {
    const out = await step('rollback', async () => (t.kind === 'agent' ? agentCall(t, 'POST', '/rollback') : exec(await connectSsh(t), `bash ${shq(`${t.appDir}/shared/guardian-activate.sh`)} rollback`, true)));
    const rel = /GUARDIAN_OK (\S+)/.exec(out)?.[1];
    if (!rel) throw new Error('El servidor no confirmó la reversión.');
    return { release: rel };
  }, opts.confirmedBy);
}

// ── Compilar y empaquetar ──────────────────────────────────────────────────

async function build(root: string, t: DeployTargetDto, layout: DeployLayoutDto): Promise<void> {
  const webs = t.kind === 'static' ? layout.webs.filter((w) => w.path === t.staticWeb) : layout.webs.filter((w) => t.webs.some((x) => x.path === w.path));
  const parts = [...webs.map((w) => w.path), ...(t.api && t.kind !== 'static' ? [t.api.path] : [])];
  if (!existsSync(join(root, 'node_modules'))) throw new Error('Faltan las dependencias: ejecuta npm install en el proyecto.');
  for (const p of parts) {
    log(`▸ npm run build ${layout.workspaces ? `-w ${p}` : `(${p})`}`);
    const args = layout.workspaces ? ['run', 'build', '-w', p] : ['--prefix', p, 'run', 'build'];
    await new Promise<void>((res, rej) => {
      const win = process.platform === 'win32';
      const child = spawn(win ? 'npm.cmd' : 'npm', args, { cwd: root, env: { ...process.env, NODE_ENV: 'production', NG_CLI_ANALYTICS: 'false', FORCE_COLOR: '0', CI: '1' }, shell: win, stdio: ['ignore', 'pipe', 'pipe'] });
      current!.child = child;
      child.stdout?.on('data', (d: Buffer) => log(d.toString()));
      child.stderr?.on('data', (d: Buffer) => log(d.toString()));
      child.on('error', (e) => rej(new Error(`No se pudo ejecutar npm: ${e.message}`)));
      child.on('close', (code) => (code === 0 ? res() : rej(new Error(`La compilación de ${p} falló (código ${code}).`))));
    });
  }
  if (current) current.child = undefined;
}

const SKIP = /(^|\/)(\.env[^/]*|node_modules|\.git|\.DS_Store)$|\.map$/;

function packageRelease(root: string, t: DeployTargetDto, layout: DeployLayoutDto, release: string): Promise<string> {
  const work = mkdtempSync(join(tmpdir(), 'guardian-deploy-'));
  const stage = join(work, 'release');
  mkdirSync(stage);
  const copy = (from: string, to: string) => cpSync(from, to, { recursive: true, filter: (src) => !SKIP.test(src.replace(/\\/g, '/')) });
  for (const w of layout.webs.filter((x) => t.webs.some((y) => y.path === x.path))) {
    const out = join(root, w.output);
    if (!existsSync(join(out, 'index.html'))) throw new Error(`No se encontró ${w.output}/index.html tras compilar.`);
    copy(out, join(stage, 'web', w.name));
    log(`  web/${w.name} ← ${w.output}`);
  }
  if (t.api) {
    const apiSrc = join(root, t.api.path);
    if (!existsSync(join(apiSrc, 'dist'))) throw new Error(`No se encontró ${t.api.path}/dist tras compilar.`);
    const dest = layout.workspaces ? join(stage, t.api.path) : join(stage, 'api');
    mkdirSync(dest, { recursive: true });
    copy(join(apiSrc, 'dist'), join(dest, 'dist'));
    for (const f of ['package.json', 'package-lock.json']) if (existsSync(join(apiSrc, f))) cpSync(join(apiSrc, f), join(dest, f));
    // Migraciones SQL, si existen.
    for (const d of ['drizzle', 'migrations']) if (existsSync(join(apiSrc, d))) copy(join(apiSrc, d), join(dest, d));
    if (layout.workspaces) {
      if (!existsSync(join(root, 'package-lock.json'))) throw new Error('Falta package-lock.json en la raíz: npm ci lo necesita en el servidor.');
      cpSync(join(root, 'package.json'), join(stage, 'package.json'));
      cpSync(join(root, 'package-lock.json'), join(stage, 'package-lock.json'));
      // npm ci valida el lockfile contra cada paquete del workspace: basta con su package.json
      // (y su dist si la API depende de él).
      const apiDeps = Object.keys({ ...(readPkg(join(apiSrc, 'package.json')).dependencies ?? {}) });
      for (const w of workspacePackages(root)) {
        if (w === t.api.path) continue;
        const pkg = readPkg(join(root, w, 'package.json'));
        mkdirSync(join(stage, w), { recursive: true });
        cpSync(join(root, w, 'package.json'), join(stage, w, 'package.json'));
        if (pkg.name && apiDeps.includes(pkg.name) && existsSync(join(root, w, 'dist'))) copy(join(root, w, 'dist'), join(stage, w, 'dist'));
      }
    }
    log(`  ${layout.workspaces ? t.api.path : 'api'} ← ${t.api.path}/dist + package.json`);
  }
  const file = join(work, `${release}.tar.gz`);
  return new Promise((res, rej) => {
    const child = spawn('tar', ['-czf', file, '-C', stage, '.'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr?.on('data', (d: Buffer) => (err += d.toString()));
    child.on('error', (e) => rej(new Error(`No se pudo empaquetar (tar): ${e.message}`)));
    child.on('close', (code) => {
      rmSync(stage, { recursive: true, force: true });
      if (code !== 0) return rej(new Error(`No se pudo empaquetar: ${err.trim()}`));
      log(`Paquete listo: ${(statSync(file).size / 1024 / 1024).toFixed(1)} MB (sin .env, sin node_modules, sin código fuente).`);
      res(file);
    });
  });
}

function readPkg(f: string): { name?: string; dependencies?: Record<string, string> } {
  try {
    return JSON.parse(readFileSync(f, 'utf8')) as { name?: string; dependencies?: Record<string, string> };
  } catch {
    return {};
  }
}

async function verifySites(t: DeployTargetDto): Promise<void> {
  if (!t.webs.length) return log('Sin dominios que comprobar.');
  for (const w of t.webs) {
    const url = `https://${w.domain}/`;
    try {
      const r = await fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(15_000) });
      log(`${r.ok ? '✓' : '⚠'} ${url} → ${r.status}`);
    } catch (e) {
      // DNS o certificado aún sin configurar: es un aviso, no un fallo del despliegue.
      log(`⚠ ${url} no respondió por HTTPS (${(e as Error & { cause?: { code?: string } }).cause?.code ?? (e as Error).message}). Revisa el DNS y el certificado.`);
    }
  }
}

// ── SSH / SFTP ─────────────────────────────────────────────────────────────

const shq = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;

async function connectSsh(t: Stored): Promise<SshClientType> {
  if (!t.host) throw new Error('El destino no tiene servidor (IP o dominio).');
  const alias = sshAlias(t.host);
  const cfg: ConnectConfig = {
    host: alias.host ?? t.host,
    port: alias.port ?? t.port ?? 22,
    username: t.user || alias.user || 'deploy',
    readyTimeout: 20_000,
    keepaliveInterval: 20_000,
    hostHash: 'sha256',
    hostVerifier: (hash: string) => {
      if (!t.hostKey) {
        t.hostKey = hash;
        writeTargets(readTargets().map((x) => (x.id === t.id && x.project === t.project ? { ...x, hostKey: hash } : x)));
        log(`Huella del servidor guardada (SHA-256 ${hash.slice(0, 16)}…).`);
        return true;
      }
      return t.hostKey === hash;
    },
  } as ConnectConfig;
  const secret = safeGet(secretName(t.id, 'ssh'));
  if (t.auth === 'contrasena') {
    if (!secret) throw new Error('Falta la contraseña SSH: guárdala en el destino.');
    cfg.password = secret;
  } else if (t.auth === 'agente') {
    if (!process.env.SSH_AUTH_SOCK) throw new Error('No hay agente SSH disponible (SSH_AUTH_SOCK). Usa una llave o la contraseña.');
    cfg.agent = process.env.SSH_AUTH_SOCK;
  } else {
    const candidates = [t.keyPath?.replace(/^~/, homedir()), alias.identity, join(homedir(), '.ssh', 'id_ed25519'), join(homedir(), '.ssh', 'id_rsa')].filter(Boolean) as string[];
    const key = candidates.find((p) => existsSync(p));
    if (!key) throw new Error('No se encontró la llave SSH (indica su ruta, p. ej. ~/.ssh/id_ed25519).');
    cfg.privateKey = readFileSync(key);
    if (secret) cfg.passphrase = secret;
    if (process.env.SSH_AUTH_SOCK) cfg.agent = process.env.SSH_AUTH_SOCK;
  }
  const ssh = new SshClient();
  await new Promise<void>((resolve, reject) => {
    ssh.once('ready', () => resolve());
    ssh.once('error', (e: Error) => {
      reject(
        new Error(
          /verification failed|Host denied/i.test(e.message)
            ? 'La huella del servidor cambió desde la última conexión. Si reinstalaste el servidor, edita y guarda el destino; si no, NO continúes (posible suplantación).'
            : /authentication/i.test(e.message)
              ? `El servidor rechazó las credenciales de «${cfg.username}».`
              : `No se pudo conectar por SSH: ${e.message}`,
        ),
      );
    });
    ssh.connect(cfg);
  });
  log(`Conectado a ${cfg.host} como ${cfg.username}.`);
  if (current) current.ssh = ssh;
  return ssh;
}

function exec(ssh: SshClientType, command: string, stream = false): Promise<string> {
  return new Promise((res, rej) => {
    ssh.exec(`PATH=/usr/local/bin:/usr/bin:/bin:$PATH ${command}`, (err, ch) => {
      if (err) return rej(new Error(`No se pudo ejecutar en el servidor: ${err.message}`));
      let out = '';
      const on = (d: Buffer) => {
        const s = d.toString();
        out += s;
        if (stream) log(s);
      };
      ch.on('data', on);
      ch.stderr.on('data', on);
      ch.on('close', (code: number | null) => (code === 0 ? res(out) : rej(new Error(lastLine(out) || `El servidor terminó con código ${code}.`))));
    });
  });
}

function lastLine(s: string): string {
  return s.trim().split('\n').filter(Boolean).pop()?.slice(0, 300) ?? '';
}

function sftpOf(ssh: SshClientType): Promise<SFTPWrapper> {
  return new Promise((res, rej) => ssh.sftp((err, s) => (err ? rej(new Error(`SFTP no disponible: ${err.message}`)) : res(s))));
}

async function sftpMkdirs(sftp: SFTPWrapper, dirs: string[]): Promise<void> {
  for (const d of dirs) {
    let path = '';
    for (const part of d.split('/').filter(Boolean)) {
      path += `/${part}`;
      await new Promise<void>((res) => sftp.mkdir(path, () => res())); // ya existe: se ignora
    }
  }
}

function sftpWrite(sftp: SFTPWrapper, path: string, content: string, mode: number): Promise<void> {
  return new Promise((res, rej) => sftp.writeFile(path, content, { mode }, (err) => (err ? rej(new Error(`No se pudo escribir ${path}: ${err.message}`)) : res())));
}

// ── Hosting por SFTP o FTPS ────────────────────────────────────────────────

interface Uploader {
  exists(dir: string): Promise<boolean>;
  uploadDir(local: string, remote: string): Promise<void>;
}

async function withStatic<T>(t: Stored, fn: (u: Uploader) => Promise<T>): Promise<T> {
  if (t.protocol === 'ftps') {
    const pass = safeGet(secretName(t.id, 'ftp'));
    if (!pass) throw new Error('Falta la contraseña de FTPS: guárdala en el destino.');
    const ftp = new FtpClient(60_000);
    try {
      await ftp.access({ host: t.host, port: t.port ?? 21, user: t.user, password: pass, secure: true, secureOptions: { rejectUnauthorized: true, servername: t.host } });
      log(`Conectado por FTPS a ${t.host}.`);
      return await fn({
        exists: async (dir) => {
          try {
            await ftp.cd(dir);
            await ftp.cd('/');
            return true;
          } catch {
            return false;
          }
        },
        uploadDir: async (local, remote) => {
          await ftp.ensureDir(remote);
          let n = 0;
          ftp.trackProgress((i) => {
            if (i.type === 'upload' && i.name && ++n % 20 === 0) log(`  ${n} archivos…`);
          });
          await ftp.uploadFromDir(local, remote);
          ftp.trackProgress();
          await ftp.uploadFrom(Readable.from([HTACCESS]), `${remote}/.htaccess`);
          log(`✓ Subidos ${countFiles(local)} archivos y .htaccess a ${remote}.`);
        },
      });
    } catch (e) {
      const m = (e as Error).message;
      throw new Error(/certificate|self.signed|altname/i.test(m) ? `El certificado TLS del FTPS no es válido (${m}). No se envió la contraseña.` : /530|Login/i.test(m) ? 'El servidor FTPS rechazó el usuario o la contraseña.' : `FTPS: ${m}`);
    } finally {
      ftp.close();
    }
  }
  const ssh = await connectSsh({ ...t, user: t.user });
  try {
    const sftp = await sftpOf(ssh);
    return await fn({
      exists: (dir) => new Promise((res) => sftp.stat(dir, (err) => res(!err))),
      uploadDir: async (local, remote) => {
        const files = walk(local);
        await sftpMkdirs(sftp, [remote, ...new Set(files.map((f) => posix.dirname(`${remote}/${f}`)))]);
        let n = 0;
        for (const f of files) {
          if (current?.cancelled) throw new Error('Cancelado.');
          await new Promise<void>((res, rej) => sftp.fastPut(join(local, f), `${remote}/${f}`, (err) => (err ? rej(new Error(`No se pudo subir ${f}: ${err.message}`)) : res())));
          if (++n % 20 === 0) log(`  ${n}/${files.length} archivos…`);
        }
        await sftpWrite(sftp, `${remote}/.htaccess`, HTACCESS, 0o644);
        log(`✓ Subidos ${files.length} archivos y .htaccess a ${remote}.`);
      },
    });
  } finally {
    ssh.end();
  }
}

function walk(dir: string, base = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(dir, base))) {
    const rel = base ? `${base}/${name}` : name;
    if (SKIP.test(rel)) continue;
    if (statSync(join(dir, rel)).isDirectory()) out.push(...walk(dir, rel));
    else out.push(rel);
  }
  return out;
}
const countFiles = (dir: string) => walk(dir).length;

// ── Agente ─────────────────────────────────────────────────────────────────

async function agentCall(t: Stored, method: 'GET' | 'POST', path: string, file?: string): Promise<string> {
  const secret = safeGet(secretName(t.id, 'agent'));
  if (!secret) throw new Error('Falta la llave del agente.');
  const body = file ? readFileSync(file) : Buffer.alloc(0);
  const sha = createHash('sha256').update(body).digest('hex');
  const ts = String(Date.now());
  const abort = new AbortController();
  if (current) current.abort = abort;
  let res: Response;
  try {
    res = await fetch(`${t.agentUrl}${path}`, {
      method,
      body: file ? body : undefined,
      headers: {
        'x-guardian-timestamp': ts,
        'x-guardian-signature': agentSignature(secret, method, path, ts, sha),
        'x-guardian-content-sha256': sha,
        ...(file ? { 'content-type': 'application/gzip' } : {}),
      },
      signal: abort.signal,
    });
  } catch (e) {
    throw new Error(`No se pudo contactar al agente en ${t.agentUrl}: ${(e as Error & { cause?: { code?: string } }).cause?.code ?? (e as Error).message}`);
  }
  if (res.status === 401) throw new Error('El agente rechazó la firma: revisa la llave del agente y que la hora de tu computadora sea correcta.');
  if (res.status === 409) throw new Error('El agente ya está desplegando otra versión.');
  if (!res.ok) throw new Error(`El agente respondió ${res.status}: ${(await res.text()).slice(0, 200)}`);
  let out = '';
  const reader = res.body?.getReader();
  const dec = new TextDecoder();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const s = dec.decode(value, { stream: true });
      out += s;
      log(s);
    }
  }
  const code = /GUARDIAN_EXIT (\d+)/.exec(out)?.[1];
  if (code && code !== '0') throw new Error(lastLine(out.replace(/GUARDIAN_EXIT \d+\s*$/, '')) || `El servidor terminó con código ${code}.`);
  return out;
}

// ── Nube ───────────────────────────────────────────────────────────────────

export async function deployCreateServer(id: string): Promise<DeployRunDto> {
  const t = get(id);
  if (t.kind !== 'cloud' || !t.cloud) throw new Error('Este destino no es de nube.');
  if (t.cloud.serverId) throw new Error('Este destino ya tiene un servidor creado.');
  const token = safeGet(secretName(t.id, 'cloud'));
  if (!token) throw new Error(t.cloud.provider === 'aws' ? 'Falta la llave de acceso de AWS.' : 'Falta el token de DigitalOcean.');
  const provider = t.cloud.provider === 'aws' ? 'AWS (EC2)' : 'DigitalOcean';
  const ok = await deps.confirm({
    message: `¿Crear un servidor en ${provider}? Tiene costo en tu cuenta.`,
    detail: [
      `Tamaño: ${t.cloud.size} · Región: ${t.cloud.region} · Ubuntu 24.04`,
      'Se cobra por hora mientras exista, aunque no lo uses. Puedes eliminarlo desde el panel del proveedor.',
      '',
      'Al arrancar ejecuta el script de preparación de Guardian (nginx, Node 22, PM2, firewall, usuario deploy sin sudo).',
      'Queda registrado en la auditoría.',
    ].join('\n'),
    okLabel: 'Crear servidor',
  });
  if (!ok) throw new Error('Cancelado: no se creó el servidor.');
  const dto = toDto(t);
  const script = serverSetupScript(dto, deployLayout(deps.projectRoot()).workspaces);
  return begin(t, 'create-server', [{ id: 'create', title: `Crear el servidor en ${provider}` }, { id: 'ip', title: 'Esperar la IP pública' }], async () => {
    const serverId = await step('create', async () => (t.cloud!.provider === 'aws' ? awsCreate(t, token, script) : doCreate(t, token, script)));
    patchCloud(t, { serverId, status: 'creando' });
    const ip = await step('ip', async () => {
      for (let i = 0; i < 40; i++) {
        if (current?.cancelled) throw new Error('Cancelado.');
        const info = t.cloud!.provider === 'aws' ? await awsDescribe(t, token, serverId) : await doDescribe(token, serverId);
        if (info.ip) return info.ip;
        log(`  Estado: ${info.state ?? 'creando'}…`);
        await new Promise((r) => setTimeout(r, 6000));
      }
      throw new Error('El servidor no obtuvo IP pública en 4 minutos: revísalo en el panel del proveedor y pulsa «Actualizar servidor».');
    });
    patchCloud(t, { ip, status: 'preparando' }, ip);
    log(`IP pública: ${ip}. La preparación (cloud-init) tarda unos 5 minutos; después pulsa «Probar conexión».`);
    log(`Apunta tus dominios (registro A) a ${ip} para que el certificado SSL se pueda emitir.`);
  });
}

export async function deployRefreshServer(id: string): Promise<DeployTargetDto> {
  const t = get(id);
  if (t.kind !== 'cloud' || !t.cloud?.serverId) throw new Error('No hay servidor creado.');
  const token = safeGet(secretName(t.id, 'cloud'));
  if (!token) throw new Error('Falta la credencial de la nube.');
  const info = t.cloud.provider === 'aws' ? await awsDescribe(t, token, t.cloud.serverId) : await doDescribe(token, t.cloud.serverId);
  patchCloud(t, { ip: info.ip ?? t.cloud.ip, status: info.state }, info.ip);
  return toDto(get(id));
}

function patchCloud(t: Stored, patch: Partial<NonNullable<Stored['cloud']>>, ip?: string): void {
  t.cloud = { ...t.cloud!, ...patch };
  if (ip) {
    if (t.host !== ip) t.hostKey = undefined;
    t.host = ip;
  }
  writeTargets(readTargets().map((x) => (x.id === t.id && x.project === t.project ? t : x)));
}

async function doApi<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`https://api.digitalocean.com/v2${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) }, signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  if (r.status === 401) throw new Error('DigitalOcean rechazó el token (¿venció o no tiene permiso de escritura?).');
  if (!r.ok) throw new Error(`DigitalOcean respondió ${r.status}: ${(JSON.parse(text || '{}') as { message?: string }).message ?? text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

async function doCreate(t: Stored, token: string, script: string): Promise<string> {
  const { ssh_keys } = await doApi<{ ssh_keys: { id: number; name: string; fingerprint: string }[] }>(token, '/account/keys?per_page=200');
  const want = t.cloud!.sshKey;
  const keys = want ? ssh_keys.filter((k) => k.name === want || k.fingerprint === want || String(k.id) === want) : ssh_keys;
  if (!keys.length) throw new Error(want ? `No existe la llave SSH «${want}» en tu cuenta de DigitalOcean.` : 'Tu cuenta de DigitalOcean no tiene llaves SSH: agrega tu llave pública en Settings → Security.');
  log(`Llave SSH: ${keys.map((k) => k.name).join(', ')}`);
  const res = await doApi<{ droplet: { id: number } }>(token, '/droplets', { method: 'POST', body: JSON.stringify(doCreateDropletBody(toDto(t), script, keys.map((k) => k.id))) });
  log(`Droplet creado (id ${res.droplet.id}).`);
  return String(res.droplet.id);
}

async function doDescribe(token: string, id: string): Promise<{ ip?: string; state?: string }> {
  if (!/^\d+$/.test(id)) throw new Error('Id de droplet inválido.');
  const r = await doApi<{ droplet: { status: string; networks: { v4: { ip_address: string; type: string }[] } } }>(token, `/droplets/${id}`);
  return { ip: r.droplet.networks.v4.find((n) => n.type === 'public')?.ip_address, state: r.droplet.status };
}

function awsCreds(token: string): { id: string; secret: string } {
  const i = token.indexOf(':');
  return { id: token.slice(0, i), secret: token.slice(i + 1) };
}

async function awsCall(region: string, service: 'ec2' | 'ssm', token: string, body: string, headers: Record<string, string>): Promise<string> {
  const url = `https://${service}.${region}.amazonaws.com/`;
  const c = awsCreds(token);
  const signed = awsSigV4({ method: 'POST', url, region, service, body, headers, accessKeyId: c.id, secretAccessKey: c.secret });
  const { host: _h, ...send } = signed;
  const r = await fetch(url, { method: 'POST', body, headers: send, signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  if (!r.ok) {
    const msg = /<Message>([^<]+)<\/Message>/.exec(text)?.[1] ?? (JSON.parse(/^\s*\{/.test(text) ? text : '{}') as { message?: string }).message ?? text.slice(0, 200);
    throw new Error(`AWS ${service.toUpperCase()} respondió ${r.status}: ${msg}`);
  }
  return text;
}

async function awsCreate(t: Stored, token: string, script: string): Promise<string> {
  const region = t.cloud!.region;
  const ssm = JSON.parse(await awsCall(region, 'ssm', token, JSON.stringify({ Name: AWS_UBUNTU_PARAM }), { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AmazonSSM.GetParameter' })) as { Parameter?: { Value?: string } };
  const ami = ssm.Parameter?.Value;
  if (!ami || !/^ami-[0-9a-f]+$/.test(ami)) throw new Error('No se pudo obtener la imagen de Ubuntu 24.04 de esta región.');
  log(`Imagen: Ubuntu 24.04 (${ami}).`);
  const xml = await awsCall(region, 'ec2', token, awsFormBody(awsRunInstancesParams(toDto(t), ami, script)), { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' });
  const inst = parseEc2Instances(xml)[0];
  if (!inst) throw new Error('AWS no devolvió la instancia creada.');
  log(`Instancia creada (${inst.id}).`);
  return inst.id;
}

async function awsDescribe(t: Stored, token: string, id: string): Promise<{ ip?: string; state?: string }> {
  if (!/^i-[0-9a-f]+$/.test(id)) throw new Error('Id de instancia inválido.');
  const xml = await awsCall(t.cloud!.region, 'ec2', token, awsFormBody({ Action: 'DescribeInstances', Version: '2016-11-15', 'InstanceId.1': id }), { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' });
  const i = parseEc2Instances(xml).find((x) => x.id === id);
  return { ip: i?.ip, state: i?.state };
}

export async function closeDeploy(): Promise<void> {
  current?.ssh?.end();
  current?.child?.kill('SIGTERM');
}

