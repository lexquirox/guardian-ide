import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cleanGitOutput, planPublishJoin, runGitCommandAsync, runPublishJoin } from '../src/core/index.js';

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=A', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (root: string, path: string, text: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
};

/**
 * Monorepo que publica «api» en su repositorio con git subtree. Se publica con .guardian dentro;
 * luego el remoto la quita (commit propio) y el monorepo hace lo mismo con otro commit: el código
 * es idéntico pero las historias divergen y el push se rechaza.
 */
function scenario() {
  const base = mkdtempSync(join(tmpdir(), 'g-join-'));
  const remote = join(base, 'remote.git');
  const mono = join(base, 'mono');
  mkdirSync(remote);
  mkdirSync(mono);
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  git(mono, 'init', '-q', '-b', 'main');
  // Identidad propia del repositorio: en CI (GitHub Actions) no hay user.name global y el commit de unión la necesita.
  git(mono, 'config', 'user.email', 'a@b.c');
  git(mono, 'config', 'user.name', 'A');
  put(mono, 'api/a.ts', '1');
  put(mono, 'web/x.ts', 'w');
  git(mono, 'add', '.');
  git(mono, 'commit', '-qm', 'c1');
  put(mono, 'api/a.ts', '2');
  put(mono, 'api/.guardian/f.json', '{}');
  git(mono, 'add', '.');
  git(mono, 'commit', '-qm', 'c2');
  git(mono, 'remote', 'add', 'api', remote);
  git(mono, 'subtree', 'split', '-q', '--prefix=api', '-b', 'split-api');
  git(mono, 'push', '-q', 'api', 'split-api:main');
  const w = join(base, 'w');
  git(base, 'clone', '-q', remote, w);
  git(w, 'rm', '-qr', '.guardian');
  git(w, 'commit', '-qm', 'quita .guardian (remoto)');
  git(w, 'push', '-q');
  git(mono, 'rm', '-qr', 'api/.guardian');
  git(mono, 'commit', '-qm', 'quita .guardian (monorepo)');
  put(mono, 'api/b.ts', '3');
  git(mono, 'add', '.');
  git(mono, 'commit', '-qm', 'c3');
  return { base, remote, mono, w };
}

const act = { kind: 'publish' as const, prefix: 'api', remote: 'api', branch: 'split-api', remoteBranch: 'main' };

test('publicar tras historias divergidas con el mismo código: une sin cambiar archivos y sube sin forzar', async () => {
  const { mono, remote } = scenario();
  git(mono, 'subtree', 'split', '-q', '--prefix=api', '-b', 'split-tmp');
  await assert.rejects(runGitCommandAsync(mono, ['push', 'api', 'split-tmp:main']), /El remoto tiene commits que tú no tienes/);
  const before = git(mono, 'rev-parse', 'HEAD^{tree}');
  const plan = await planPublishJoin(mono, act);
  assert.ok(!('reason' in plan), JSON.stringify(plan));
  if ('reason' in plan) return;
  assert.equal(plan.mainlineSubject, 'quita .guardian (monorepo)');
  assert.equal(plan.remoteOnly, 1);
  const out = await runPublishJoin(mono, plan);
  assert.match(out.join('\n'), /main/);
  assert.equal(git(mono, 'rev-parse', 'HEAD^{tree}'), before, 'tus archivos no cambian');
  assert.equal(git(mono, 'status', '--porcelain'), '');
  const log = git(remote, 'log', '--format=%s', 'main');
  assert.deepEqual(log.split('\n'), ['c3', 'quita .guardian (remoto)', 'c2', 'c1'], 'sobre lo publicado, sin perder el commit del remoto');
  // La próxima publicación normal ya es un fast-forward.
  put(mono, 'api/c.ts', '4');
  git(mono, 'add', '.');
  git(mono, 'commit', '-qm', 'c4');
  await runGitCommandAsync(mono, ['subtree', 'split', '--prefix=api', '-b', 'split-api']);
  await runGitCommandAsync(mono, ['push', 'api', 'split-api:main']);
  assert.equal(git(remote, 'log', '-1', '--format=%s', 'main'), 'c4');
});

test('si el remoto tiene código que tu proyecto no tiene, no se une nada', async () => {
  const { mono, w } = scenario();
  put(w, 'solo-remoto.ts', 'r');
  git(w, 'add', '.');
  git(w, 'commit', '-qm', 'cambio solo en el remoto');
  git(w, 'push', '-q');
  const head = git(mono, 'rev-parse', 'HEAD');
  const plan = await planPublishJoin(mono, act);
  assert.ok('reason' in plan);
  assert.match((plan as { reason: string }).reason, /código que tu proyecto no tiene/);
  assert.equal(git(mono, 'rev-parse', 'HEAD'), head);
});

test('el aviso no muestra el progreso de git subtree ni de push', () => {
  const raw = `798fabfc\n1/     371 (0) [0]2/     371 (1) [0]370/     371 (369) [0]Updated branch 'split-api2027'\nEnumerating objects: 5, done.\nCounting objects:  50% (1/2)\rCounting objects: 100% (2/2), done.\nTo https://x/y.git\n ! [rejected]        split -> main (fetch first)`;
  const clean = cleanGitOutput(raw);
  assert.doesNotMatch(clean, /371 \(/);
  assert.doesNotMatch(clean, /Counting|Enumerating/);
  assert.match(clean, /Updated branch 'split-api2027'/);
  assert.match(clean, /\[rejected\]/);
  void readFileSync;
});
