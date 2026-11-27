#!/usr/bin/env node
/**
 * Paso a producción ágil y verificado.
 *
 *   npm run deploy -- docker              # imágenes → VPS por SSH, compose up, health + SSL, rollback automático
 *   npm run deploy -- static              # PWA a hosting compartido por SFTP o FTPS (nunca FTP plano)
 *   npm run deploy -- rollback            # vuelve a la versión anterior en el VPS
 *   npm run deploy -- docker --dry-run    # muestra los comandos sin ejecutar
 *
 * Antes de desplegar: tests, Guardian sobre el código, auditoría íntegra y pase a producción (gate).
 * Cada despliegue queda en la auditoría de Guardian.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [mode = 'docker', ...rest] = process.argv.slice(2);
const dry = rest.includes('--dry-run');
const skipGate = rest.includes('--skip-gate');
const cfg = parse(readFileSync(join(root, 'deploy', 'deploy.config.yaml'), 'utf8'));
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

function sha() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return 'local';
  }
}
const TAG = `${version}-${sha()}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;

const SAFE = /^[A-Za-z0-9._@:/=-]+$/;
function q(s) {
  // Comillas para el shell remoto (los valores vienen de tu config, pero no confiamos ciegamente).
  if (SAFE.test(s)) return s;
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function run(cmd, args, opts = {}) {
  const shown = `${cmd} ${args.join(' ')}`;
  console.log(`$ ${shown.length > 220 ? `${shown.slice(0, 220)}…` : shown}`);
  if (dry) return '';
  const r = spawnSync(cmd, args, { cwd: root, stdio: opts.capture ? ['inherit', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8', input: opts.input, shell: opts.shell ?? false });
  if (r.status !== 0) throw new Error(`Falló: ${cmd} (código ${r.status})`);
  return r.stdout ?? '';
}

function guardian(...a) {
  return run('node', ['libs/guardian-core/dist/cli/index.js', ...a, '--project', '.']);
}

function audit(type, data) {
  if (dry) return;
  // Registro del despliegue en la auditoría de Guardian (cadena de hashes).
  const code = `import('@guardian/core').then(({AuditLog,auditFile})=>new AuditLog(auditFile(process.argv[1])).append(process.argv[2],'deploy',JSON.parse(process.argv[3])))`;
  spawnSync('node', ['-e', code, root, type, JSON.stringify(data)], { cwd: root, stdio: 'inherit' });
}

function gate() {
  if (skipGate) {
    console.warn('⚠ Gate omitido (--skip-gate).');
    return;
  }
  console.log('\n── Gate ──');
  run('npm', ['test']);
  run('node', ['scripts/build.mjs', '--targets=pwa', '--skip-gate']);
  guardian('audit-verify');
  // Pase a producción: eliminación de cuenta, historial, anti-bots, borde (Cloudflare),
  // manifest e íconos, endpoints probados, sin secretos y diagnóstico reciente.
  guardian('release-check');
}

async function waitHealthy(url, seconds = 90) {
  if (dry) return true;
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    try {
      const r = await fetch(url, { cache: 'no-store' });
      if (r.ok) return true;
    } catch {
      /* reintentar */
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}

function compose(remote, tag) {
  const env = Object.entries({ ...cfg.docker.env, TAG: tag })
    .map(([k, v]) => `${k}=${q(String(v))}`)
    .join(' ');
  return `cd ${q(remote)}/current && ${env} docker compose -f docker-compose.yml up -d --remove-orphans`;
}

async function deployDocker() {
  const d = cfg.docker;
  gate();
  console.log(`\n── Imágenes ${TAG} ──`);
  run('docker', ['build', '-f', 'deploy/docker/Dockerfile.server', '-t', `guardian-server:${TAG}`, '.']);
  run('docker', ['build', '-f', 'deploy/docker/Dockerfile.web', '-t', `guardian-web:${TAG}`, '.']);

  console.log('\n── Envío al servidor (SSH) ──');
  const rel = `${d.path}/releases/${TAG}`;
  run('ssh', [d.host, `mkdir -p ${q(rel)}`]);
  run('scp', ['deploy/docker-compose.yml', `${d.host}:${rel}/docker-compose.yml`]);
  // docker save | gzip | ssh docker load (sin registro intermedio)
  run('sh', ['-c', `docker save guardian-server:${TAG} guardian-web:${TAG} | gzip | ssh ${q(d.host)} 'gunzip | docker load'`]);

  console.log('\n── Activación ──');
  const prev = dry ? '' : run('ssh', [d.host, `readlink ${q(d.path)}/current || true`], { capture: true }).trim();
  run('ssh', [d.host, `ln -sfn ${q(rel)} ${q(d.path)}/current && ${compose(d.path, TAG)}`]);

  console.log('\n── Verificación ──');
  const healthy = await waitHealthy(d.healthUrl);
  let sslOk = true;
  if (healthy && d.sslCheck?.length) {
    try {
      guardian('ssl-check', ...d.sslCheck);
    } catch {
      sslOk = false;
    }
  }
  if (!healthy || !sslOk) {
    console.error(`✗ ${!healthy ? 'La API no responde' : 'Las reglas SSL no se cumplen'}: rollback automático.`);
    if (prev) {
      const prevTag = prev.split('/').pop();
      run('ssh', [d.host, `ln -sfn ${q(prev)} ${q(d.path)}/current && ${compose(d.path, prevTag)}`]);
    }
    audit('deploy.rolled_back', { tag: TAG, previous: prev, reason: !healthy ? 'health' : 'ssl' });
    process.exit(1);
  }

  // Limpieza: conservar las últimas N versiones
  run('ssh', [d.host, `cd ${q(d.path)}/releases && ls -1t | tail -n +${Number(d.keepReleases) + 1} | xargs -r rm -rf`]);
  audit('deploy.completed', { target: 'docker', tag: TAG, host: d.host });
  console.log(`\n✓ Desplegado ${TAG}`);
}

async function deployStatic() {
  const s = cfg.static;
  if (!['sftp', 'ftps'].includes(s.protocol)) {
    console.error(`Protocolo "${s.protocol}" no permitido: usa sftp o ftps (FTP sin cifrar está prohibido).`);
    process.exit(2);
  }
  gate();
  const local = 'apps/ui/dist/pwa/';
  if (s.protocol === 'sftp') {
    // rsync sobre SSH: sube solo lo que cambió y borra lo que ya no existe.
    // Sin --chmod: el rsync de macOS (openrsync) no lo acepta; los permisos se fijan después por SSH.
    run('rsync', ['-rlz', '--delete', '-e', `ssh -p ${Number(s.port ?? 22)}`, local, `${s.user}@${s.host}:${s.remotePath}/`]);
    run('ssh', ['-p', String(Number(s.port ?? 22)), `${s.user}@${s.host}`, `chmod -R u=rwX,go=rX ${q(s.remotePath)}`]);
  } else {
    // FTPS explícito con verificación de certificado; la clave viene del Keychain (variable de entorno solo para lftp).
    const account = String(s.passwordRef).replace(/^vault:\/\//, '');
    const password = dry ? '***' : execFileSync('security', ['find-generic-password', '-s', 'guardian', '-a', account, '-w'], { encoding: 'utf8' }).trim();
    const script = `set ftp:ssl-force true; set ftp:ssl-protect-data true; set ssl:verify-certificate yes; open -u ${q(s.user)} --env-password ftp://${q(s.host)}:${Number(s.port ?? 21)}; mirror -R --delete --verbose ${q(local)} ${q(s.remotePath)}; bye`;
    console.log(`$ lftp -c "${script}"`);
    if (!dry) {
      const r = spawnSync('lftp', ['-c', script], { cwd: root, stdio: 'inherit', env: { ...process.env, LFTP_PASSWORD: password } });
      if (r.status !== 0) throw new Error('Falló la subida FTPS');
    }
  }
  audit('deploy.completed', { target: 'static', protocol: s.protocol, host: s.host, tag: TAG });
  console.log('\n✓ PWA publicada');
}

async function rollback() {
  const d = cfg.docker;
  const list = dry ? 'A\nB' : run('ssh', [d.host, `ls -1t ${q(d.path)}/releases`], { capture: true });
  const releases = list.split('\n').filter(Boolean);
  if (releases.length < 2) {
    console.error('No hay una versión anterior a la cual volver.');
    process.exit(1);
  }
  const target = releases[1];
  run('ssh', [d.host, `ln -sfn ${q(`${d.path}/releases/${target}`)} ${q(d.path)}/current && ${compose(d.path, target)}`]);
  audit('deploy.rolled_back', { tag: target, manual: true });
  console.log(`✓ Volviste a ${target}`);
}

const actions = { docker: deployDocker, static: deployStatic, rollback };
if (!actions[mode]) {
  console.error('Uso: npm run deploy -- docker | static | rollback [--dry-run]');
  process.exit(2);
}
await actions[mode]();
