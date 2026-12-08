import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DeployTargetDto } from '@guardian/contracts';
import {
  activateScript,
  agentScript,
  agentSignature,
  awsFormBody,
  awsRunInstancesParams,
  awsSigV4,
  deployLayout,
  deployPlan,
  newReleaseId,
  nginxSite,
  parseEc2Instances,
  RELEASE_ID,
  serverSetupScript,
  validateTarget,
  verifyAgentSignature,
  webOutput,
} from '../src/core/deploy.js';

function project() {
  const root = mkdtempSync(join(tmpdir(), 'guardian-deploy-'));
  const put = (f: string, c: string) => {
    mkdirSync(join(root, f, '..'), { recursive: true });
    writeFileSync(join(root, f), c);
  };
  put('package.json', JSON.stringify({ name: 'demo', workspaces: ['apps/web-cliente', 'apps/web-admin', 'apps/api', 'libs/contracts'] }));
  put('apps/web-cliente/angular.json', JSON.stringify({ projects: { 'web-cliente': { architect: { build: { options: {} } } } } }));
  put('apps/web-admin/angular.json', JSON.stringify({ projects: { 'web-admin': { architect: { build: { options: { outputPath: { base: 'dist/admin' } } } } } } }));
  put(
    '.guardian/architecture.yaml',
    'blueprint: facciones\nmode: estricto\nparts:\n  - { name: web-cliente, path: apps/web-cliente, kind: angular }\n  - { name: web-admin, path: apps/web-admin, kind: angular }\n  - { name: api, path: apps/api, kind: nestjs }\n',
  );
  return root;
}

const VPS: Partial<DeployTargetDto> = {
  name: 'Producción',
  kind: 'vps',
  host: '203.0.113.10',
  user: 'deploy',
  webs: [
    { path: 'apps/web-cliente', domain: 'app.ejemplo.com' },
    { path: 'apps/web-admin', domain: 'admin.ejemplo.com' },
  ],
  api: { path: 'apps/api', port: 3000, healthPath: '/health', instances: 1, migrate: true },
  email: 'ops@ejemplo.com',
};

test('layout: webs con su salida de Angular y la API del proyecto', () => {
  const root = project();
  const l = deployLayout(root);
  assert.deepEqual(l.webs.map((w) => w.output), ['apps/web-cliente/dist/web-cliente/browser', 'apps/web-admin/dist/admin/browser']);
  assert.equal(l.api?.path, 'apps/api');
  assert.equal(l.workspaces, true);
  assert.equal(webOutput(root, 'apps/no-existe'), 'apps/no-existe/dist/no-existe/browser');
});

test('validación: rechaza root, FTP sin cifrar, agente sin HTTPS y dominios repetidos', () => {
  const l = deployLayout(project());
  const v = validateTarget(VPS, l);
  assert.equal(v.appDir, '/srv/produccion');
  assert.equal(v.api?.port, 3000);
  assert.throws(() => validateTarget({ ...VPS, user: 'root' }, l), /root/);
  assert.throws(() => validateTarget({ ...VPS, host: 'a;rm -rf /' }, l), /Servidor inválido/);
  assert.throws(() => validateTarget({ ...VPS, appDir: '/etc/x' }, l), /Carpeta de la app/);
  assert.throws(() => validateTarget({ ...VPS, webs: [{ path: 'apps/web-cliente', domain: 'a.com' }, { path: 'apps/web-admin', domain: 'a.com' }] }, l), /propio dominio/);
  assert.throws(() => validateTarget({ name: 'H', kind: 'static', protocol: 'ftp' as never, host: 'ftp.x.com', user: 'u', remoteDir: '/public_html', staticWeb: 'apps/web-cliente', webs: [] }, l), /FTP sin cifrar/);
  assert.throws(() => validateTarget({ ...VPS, kind: 'agent', agentUrl: 'http://x.com/__guardian' }, l), /HTTPS/);
  const ag = validateTarget({ ...VPS, kind: 'agent' }, l);
  assert.equal(ag.agentUrl, 'https://app.ejemplo.com/__guardian');
  assert.throws(() => validateTarget({ ...VPS, kind: 'cloud', cloud: { provider: 'aws', region: 'us-east-1', size: 't3.small' } }, l), /par de llaves/);
  const st = validateTarget({ name: 'Hosting', kind: 'static', protocol: 'ftps', host: 'ftp.ejemplo.com', user: 'web', remoteDir: '/public_html/', staticWeb: 'apps/web-cliente', webs: [{ path: 'apps/web-cliente', domain: 'www.ejemplo.com' }] }, l);
  assert.equal(st.port, 21);
  assert.equal(st.remoteDir, '/public_html');
  assert.equal(st.auth, 'contrasena');
});

test('plan y permisos claros por destino', () => {
  const root = project();
  const t = { ...validateTarget(VPS, deployLayout(root)), id: 'x' } as DeployTargetDto;
  const plan = deployPlan(root, t);
  assert.deepEqual(plan.steps.map((s) => s.id), ['checks', 'build', 'package', 'upload', 'activate', 'health', 'verify', 'cleanup']);
  assert.ok(plan.steps.find((s) => s.id === 'build')!.commands!.includes('npm run build -w apps/api'));
  assert.ok(plan.permissions.some((p) => /nunca usa sudo/.test(p)));
  assert.ok(plan.permissions.some((p) => /api\.env \(permisos 600/.test(p)));
  const cloud = { ...validateTarget({ ...VPS, kind: 'cloud', cloud: { provider: 'digitalocean', region: 'nyc3', size: 's-1vcpu-2gb' } }, deployLayout(root)), id: 'c' } as DeployTargetDto;
  const cp = deployPlan(root, cloud);
  assert.equal(cp.steps[2]!.id, 'create');
  assert.ok(cp.permissions.some((p) => /TIENE COSTO/.test(p)));
});

test('los scripts generados son bash y JavaScript válidos', () => {
  const root = project();
  const dir = mkdtempSync(join(tmpdir(), 'guardian-scripts-'));
  for (const kind of ['vps', 'agent'] as const) {
    const t = { ...validateTarget({ ...VPS, kind }, deployLayout(root)), id: 'x' } as DeployTargetDto;
    writeFileSync(join(dir, `setup-${kind}.sh`), serverSetupScript(t, true));
    writeFileSync(join(dir, `activate-${kind}.sh`), activateScript(t, true));
    execFileSync('bash', ['-n', join(dir, `setup-${kind}.sh`)]);
    execFileSync('bash', ['-n', join(dir, `activate-${kind}.sh`)]);
    const setup = serverSetupScript(t, true);
    assert.match(setup, /useradd -m -s \/bin\/bash "\$USR"/);
    assert.doesNotMatch(setup, /usermod -aG sudo|NOPASSWD/);
    if (kind === 'agent') {
      writeFileSync(join(dir, 'agent.mjs'), agentScript(t));
      execFileSync(process.execPath, ['--check', join(dir, 'agent.mjs')]);
      assert.match(setup, /guardian-agent-produccion\.service/);
    }
  }
  const t = { ...validateTarget(VPS, deployLayout(root)), id: 'x' } as DeployTargetDto;
  const ng = nginxSite(t);
  assert.match(ng, /server_name app\.ejemplo\.com;/);
  assert.match(ng, /root \/srv\/produccion\/current\/web\/web-admin;/);
  assert.match(ng, /location \/api\/ \{\n\s+proxy_pass http:\/\/127\.0\.0\.1:3000;/);
  assert.match(activateScript(t, true), /npm ci --omit=dev --no-audit --no-fund -w 'apps\/api'/);
});

test('firma del agente: válida, vencida, alterada', () => {
  const sha = 'a'.repeat(64);
  const now = Date.now();
  const sig = agentSignature('secreto', 'POST', '/deploy?release=1', String(now), sha);
  assert.ok(verifyAgentSignature('secreto', 'POST', '/deploy?release=1', String(now), sha, sig, now));
  assert.ok(!verifyAgentSignature('secreto', 'POST', '/deploy?release=2', String(now), sha, sig, now));
  assert.ok(!verifyAgentSignature('otro', 'POST', '/deploy?release=1', String(now), sha, sig, now));
  assert.ok(!verifyAgentSignature('secreto', 'POST', '/deploy?release=1', String(now), sha, sig, now + 6 * 60_000));
  assert.match(newReleaseId(), RELEASE_ID);
});

test('AWS SigV4 coincide con el ejemplo de la documentación de AWS', () => {
  const h = awsSigV4({
    method: 'GET',
    url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08',
    region: 'us-east-1',
    service: 'iam',
    body: '',
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    now: new Date('2015-08-30T12:36:00Z'),
  });
  assert.match(h.authorization!, /Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7$/);
  const p = awsRunInstancesParams({ name: 'App', kind: 'cloud', webs: [], cloud: { provider: 'aws', region: 'us-east-1', size: 't3.small', sshKey: 'mi-llave', securityGroup: 'sg-0123456789abcdef0' } } as unknown as DeployTargetDto, 'ami-123', '#!/bin/bash');
  assert.match(awsFormBody(p), /^Action=RunInstances&ImageId=ami-123&InstanceType=t3\.small/);
  assert.deepEqual(parseEc2Instances('<instancesSet><item><instanceId>i-1</instanceId><instanceState><code>16</code><name>running</name></instanceState><ipAddress>1.2.3.4</ipAddress></item></instancesSet>'), [{ id: 'i-1', state: 'running', ip: '1.2.3.4' }]);
});

test('verificación: compara el nginx del servidor con el destino (dominios, carpeta y puerto) y muestra lo que se usa', async () => {
  const { deployConfigView, nginxSiteIssues, publicHealthUrl, nginxSitePath } = await import('../src/core/deploy.js');
  const root = project();
  const layout = deployLayout(root);
  const t = { id: 'x', ...validateTarget({ name: 'Producción', kind: 'vps', host: 'web', user: 'deploy', webs: [{ path: 'apps/web-cliente', domain: 'app.ejemplo.com' }], api: { path: 'apps/api', port: 3000, healthPath: '/api/health', instances: 1, migrate: false } } as Partial<DeployTargetDto>, layout) } as DeployTargetDto;
  // El sitio que instala la preparación corresponde, aunque certbot le agregue HTTPS.
  const conf = nginxSite(t).replace('listen 80;', 'listen 443 ssl; # managed by Certbot\n    listen 80;');
  assert.deepEqual(nginxSiteIssues(conf, t), []);
  // Cambiaste el dominio o el puerto después de preparar: se detecta.
  const moved = { ...t, webs: [{ path: 'apps/web-cliente', domain: 'nuevo.ejemplo.com' }], api: { ...t.api!, port: 4000 } };
  const issues = nginxSiteIssues(conf, moved);
  assert.ok(issues.some((i) => i.includes('nuevo.ejemplo.com')));
  assert.ok(issues.some((i) => i.includes('app.ejemplo.com')));
  assert.ok(issues.some((i) => i.includes('4000')));
  assert.equal(publicHealthUrl(t), 'https://app.ejemplo.com/api/health');
  assert.equal(publicHealthUrl({ ...t, api: { ...t.api!, healthPath: '/health' } }), undefined);
  const view = deployConfigView(t, layout);
  assert.ok(view.paths.some((p) => p.value.includes('https://app.ejemplo.com/')));
  assert.ok(view.files.some((f) => f.where.startsWith(nginxSitePath(t)) && f.content.includes('server_name app.ejemplo.com')));
  assert.ok(view.files.some((f) => f.name.startsWith('ecosystem')));
});
