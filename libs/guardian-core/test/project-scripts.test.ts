import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { generatedDirs, gitActionCommands, gitSplits, gitStatus, ignoreDirs, projectScripts, runGitCommandAsync } from '../src/core/index.js';

const put = (root: string, f: string, c: string) => {
  mkdirSync(join(root, f, '..'), { recursive: true });
  writeFileSync(join(root, f), c);
};
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

test('scripts del proyecto: package.json y deploy.sh de la carpeta que lo contiene, con sus variantes', () => {
  const top = mkdtempSync(join(tmpdir(), 'mono-'));
  put(top, 'mono/api/package.json', JSON.stringify({ scripts: { build: 'nest build', 'deploy:staging': 'x', start: 'node .' } }));
  put(top, 'mono/deploy/deploy.sh', '#!/usr/bin/env bash\n# Sube la app y la API a pre-producción.\n# Uso: mono/deploy/deploy.sh          (todo)\n#      SOLO=app ./deploy.sh  |  SOLO=api ./deploy.sh\nset -e\n');
  put(top, 'mono/deploy/nginx.conf', '');
  const s = projectScripts(join(top, 'mono/api'), top);
  const ids = s.map((x) => x.id);
  assert.ok(ids.includes('npm:build'));
  assert.ok(ids.includes('npm:deploy:staging'));
  assert.ok(!ids.includes('npm:start'));
  const dep = s.filter((x) => x.source === 'mono/deploy/deploy.sh');
  assert.deepEqual(dep.map((x) => x.command), ['bash deploy/deploy.sh', 'SOLO=app bash deploy/deploy.sh', 'SOLO=api bash deploy/deploy.sh']);
  assert.equal(dep[0]!.where, 'mono');
  assert.equal(dep[0]!.note, 'Sube la app y la API a pre-producción.');
  assert.equal(s[0]!.kind, 'build', 'primero el build');
});

test('git: commit de miles de archivos sin pasar el límite de la línea de comandos', async () => {
  const top = mkdtempSync(join(tmpdir(), 'repo-'));
  git(top, 'init', '-q', '-b', 'main');
  // En CI no hay identidad global de git: el commit que hace Guardian la necesita.
  git(top, 'config', 'user.name', 't');
  git(top, 'config', 'user.email', 't@t');
  put(top, 'a.txt', 'a');
  git(top, 'add', '.');
  git(top, 'commit', '-qm', 'base');
  for (let i = 0; i < 3000; i++) put(top, `muchos/carpeta-con-nombre-largo-para-llenar/archivo-${i}-${'x'.repeat(60)}.txt`, String(i));
  const st = gitStatus(top);
  assert.equal(st.changes.length, 3000);
  const cmds = gitActionCommands({ kind: 'commit', message: 'muchos', files: st.changes.map((c) => c.path) }, st);
  assert.ok(cmds[0]!.some((a) => a.startsWith('--pathspec-from-file=')));
  assert.ok(JSON.stringify(cmds).length < 2000, 'la orden es corta');
  for (const c of cmds) await runGitCommandAsync(top, c);
  assert.equal(gitStatus(top).changes.length, 0);
});

test('git: con varios remotos y sin rama seguida no adivina a dónde subir', () => {
  const st = { branch: 'main', upstream: undefined, remotes: [{ name: 'api', url: 'x' }, { name: 'app', url: 'y' }], guardian: undefined };
  assert.throws(() => gitActionCommands({ kind: 'push' }, st), /elige a cuál subir/);
  assert.deepEqual(gitActionCommands({ kind: 'push', remote: 'app' }, st), [['push', '-u', 'app', 'main']]);
  assert.deepEqual(gitActionCommands({ kind: 'publish', prefix: 'mono/api', remote: 'api', branch: 'split-api', remoteBranch: 'main' }, st), [
    ['subtree', 'split', '--prefix=mono/api', '-b', 'split-api'],
    ['push', 'api', 'split-api:main'],
  ]);
});

test('git: carpetas generadas sin ignorar se agrupan y se pueden ignorar', () => {
  const g = generatedDirs([
    { path: 'web/.angular/cache/a.js', status: '?', staged: false },
    { path: 'web/.angular/cache/b.js', status: '?', staged: false },
    { path: 'api/coverage/index.html', status: '?', staged: false },
    { path: 'api/src/a.ts', status: '?', staged: false },
  ]);
  assert.deepEqual(g, [{ dir: 'web/.angular', files: 2 }, { dir: 'api/coverage', files: 1 }]);
  const top = mkdtempSync(join(tmpdir(), 'ign-'));
  assert.deepEqual(ignoreDirs(top, ['web/.angular']), ['/web/.angular/']);
  assert.deepEqual(ignoreDirs(top, ['web/.angular']), [], 'no se repite');
});

test('git: detecta el monorepo que publica una carpeta con subtree (rama split → remoto)', async () => {
  const top = mkdtempSync(join(tmpdir(), 'split-'));
  git(top, 'init', '-q', '-b', 'main');
  put(top, 'mono/api/package.json', '{}');
  put(top, 'mono/api/src/main.ts', 'x');
  put(top, 'mono/app/package.json', '{}');
  put(top, 'mono/app/angular.json', '{}');
  git(top, 'add', '.');
  git(top, 'commit', '-qm', 'base');
  git(top, 'subtree', 'split', '--prefix=mono/api', '-b', 'split-api');
  git(top, 'remote', 'add', 'api', 'https://example.invalid/api.git');
  git(top, 'config', 'branch.split-api.remote', 'api');
  git(top, 'config', 'branch.split-api.merge', 'refs/heads/main');
  const s = await gitSplits(top);
  assert.deepEqual(s, [{ branch: 'split-api', remote: 'api', remoteBranch: 'main', prefix: 'mono/api' }]);
});
