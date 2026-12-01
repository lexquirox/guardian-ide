import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, mkdirSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitActionCommands, gitDiff, gitDiffAsync, gitLog, gitLogAsync, gitShow, gitShowAsync, gitStatus, gitStatusAsync, gitTopAsync, githubSlug, ignoreGuardianDir, runGitCommand, runGitCommandAsync, safeRepoPath } from '../src/core/index.js';

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'git-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'a@b.c');
  g('config', 'user.name', 'Ana');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.ts'), 'const a = 1;\nconst b = 2;\nexport { a, b };\n');
  writeFileSync(join(root, 'README.md'), '# Demo\n');
  g('add', '-A');
  g('commit', '-q', '-m', 'Primero');
  writeFileSync(join(root, 'src', 'a.ts'), 'const a = 1;\nconst b = 3;\nexport { a, b };\n');
  g('commit', '-q', '-am', 'guardian: cambia b');
  return { root, g };
}

test('estado: rama, cambios preparados y no preparados, archivos nuevos y conteo de líneas', () => {
  const { root, g } = repo();
  writeFileSync(join(root, 'src', 'a.ts'), 'const a = 10;\nconst b = 3;\nexport { a, b };\n');
  writeFileSync(join(root, 'nuevo.txt'), 'hola\n');
  rmSync(join(root, 'README.md'));
  g('add', 'README.md');
  const st = gitStatus(root);
  assert.equal(st.repo, true);
  assert.equal(st.branch, 'main');
  assert.equal(st.head?.subject, 'guardian: cambia b');
  const by = (p: string) => st.changes.find((c) => c.path === p)!;
  assert.deepEqual([by('src/a.ts').status, by('src/a.ts').staged, by('src/a.ts').added, by('src/a.ts').removed], ['M', false, 1, 1]);
  assert.deepEqual([by('README.md').status, by('README.md').staged], ['D', true]);
  assert.equal(by('nuevo.txt').status, '?');
});

test('historial y detalle de commit con archivos, y diff con números de línea', () => {
  const { root } = repo();
  const log = gitLog(root);
  assert.deepEqual(log.map((c) => c.subject), ['guardian: cambia b', 'Primero']);
  assert.equal(log[0]!.guardian, true);
  const d = gitShow(root, log[0]!.hash);
  assert.deepEqual(d.files.map((f) => [f.path, f.status, f.added, f.removed]), [['src/a.ts', 'M', 1, 1]]);
  const first = gitShow(root, log[1]!.hash);
  assert.deepEqual(first.files.map((f) => f.path).sort(), ['README.md', 'src/a.ts']);
  const diff = gitDiff(root, { path: 'src/a.ts', hash: log[0]!.hash });
  assert.equal(diff.added, 1);
  const del = diff.hunks[0]!.lines.find((l) => l.kind === 'del')!;
  const add = diff.hunks[0]!.lines.find((l) => l.kind === 'add')!;
  assert.deepEqual([del.text, del.oldNo, add.text, add.newNo], ['const b = 2;', 2, 'const b = 3;', 2]);
  assert.equal(gitDiff(root, { path: 'README.md', hash: log[1]!.hash }).added, 1, 'commit raíz');
});

test('acciones: comandos exactos y validados; commit solo de los archivos elegidos', () => {
  const { root } = repo();
  writeFileSync(join(root, 'src', 'a.ts'), 'x\n');
  writeFileSync(join(root, 'otro.txt'), 'y\n');
  const st = gitStatus(root);
  const cmds = gitActionCommands({ kind: 'commit', message: 'Cambia a "x"', files: ['src/a.ts'] }, st);
  assert.deepEqual(cmds, [['add', '-A', '--', 'src/a.ts'], ['commit', '-m', 'Cambia a "x"', '--', 'src/a.ts']]);
  for (const c of cmds) runGitCommand(root, c);
  assert.equal(gitLog(root)[0]!.subject, 'Cambia a "x"');
  assert.ok(gitStatus(root).changes.some((c) => c.path === 'otro.txt'), 'lo no elegido queda pendiente');
  assert.throws(() => gitActionCommands({ kind: 'push' }, st), /Conecta primero/);
  assert.throws(() => gitActionCommands({ kind: 'remote', url: 'https://evil.com/x.git' }, st), /URL del repositorio de GitHub/);
  assert.deepEqual(gitActionCommands({ kind: 'remote', url: 'https://github.com/lexquirox/guardian-ide.git' }, st), [['remote', 'add', 'origin', 'https://github.com/lexquirox/guardian-ide.git']]);
  assert.throws(() => safeRepoPath('../etc/passwd'));
  assert.throws(() => safeRepoPath('--output=x'));
  assert.equal(githubSlug('git@github.com:lexquirox/guardian-ide.git'), 'lexquirox/guardian-ide');
});

test('renombres en el detalle del commit', () => {
  const { root, g } = repo();
  renameSync(join(root, 'README.md'), join(root, 'LEEME.md'));
  g('add', '-A');
  g('commit', '-q', '-m', 'Renombra');
  const d = gitShow(root, gitLog(root)[0]!.hash);
  assert.deepEqual(d.files.map((f) => [f.status, f.from, f.path]), [['R', 'README.md', 'LEEME.md']]);
});

test('.guardian no aparece entre los cambios ni entra en un commit; se puede sacar de git', () => {
  const { root, g } = repo();
  mkdirSync(join(root, '.guardian', 'audit'), { recursive: true });
  writeFileSync(join(root, '.guardian', 'audit', 'log.jsonl'), '{}\n');
  g('add', '-A');
  g('commit', '-q', '-m', 'con .guardian');
  writeFileSync(join(root, '.guardian', 'audit', 'log.jsonl'), '{}\n{}\n');
  writeFileSync(join(root, 'src', 'a.ts'), 'cambio\n');
  const st = gitStatus(root);
  assert.deepEqual(st.changes.map((c) => c.path), ['src/a.ts']);
  assert.equal(st.guardian?.hidden, 1);
  assert.deepEqual(st.guardian?.tracked, ['.guardian']);
  const cmds = gitActionCommands({ kind: 'commit', message: 'm', files: ['src/a.ts', '.guardian/audit/log.jsonl'] }, st);
  assert.ok(!cmds.flat().some((a) => a.includes('.guardian')));
  assert.throws(() => gitActionCommands({ kind: 'commit', message: 'm', files: ['.guardian/x.json'] }, st), /datos de Guardian/);
  // Sacarla de git: queda en .gitignore y en tu disco.
  assert.ok(ignoreGuardianDir(root, st.guardian!.tracked));
  assert.ok(!ignoreGuardianDir(root, st.guardian!.tracked), 'no se repite');
  for (const c of gitActionCommands({ kind: 'untrack-guardian' }, st)) runGitCommand(root, c);
  const after = gitStatus(root);
  assert.deepEqual(after.guardian?.tracked, []);
  assert.match(g('log', '-1', '--format=%s'), /\.guardian deja de estar en git/);
  assert.ok(existsSync(join(root, '.guardian', 'audit', 'log.jsonl')), 'los archivos siguen en tu disco');
});

test('las versiones sin bloqueo devuelven lo mismo que las síncronas', async () => {
  const { root, g } = repo();
  writeFileSync(join(root, 'src', 'a.ts'), 'const a = 10;\nconst b = 3;\nexport { a, b };\n');
  writeFileSync(join(root, 'nuevo.txt'), 'hola\n');
  g('add', 'nuevo.txt');
  assert.deepEqual(await gitStatusAsync(root), gitStatus(root));
  assert.deepEqual(await gitLogAsync(root, { limit: 5 }), gitLog(root, { limit: 5 }));
  const head = gitLog(root, { limit: 1 })[0]!.hash;
  assert.deepEqual(await gitShowAsync(root, head), gitShow(root, head));
  assert.deepEqual(await gitDiffAsync(root, { path: 'src/a.ts' }), gitDiff(root, { path: 'src/a.ts' }));
  assert.equal((await gitTopAsync(root))?.prefix, '');
  assert.match(await runGitCommandAsync(root, ['rev-parse', '--abbrev-ref', 'HEAD']), /main/);
  const none = mkdtempSync(join(tmpdir(), 'nogit-'));
  assert.equal((await gitStatusAsync(none)).repo, false);
  assert.deepEqual(await gitLogAsync(none), []);
});
