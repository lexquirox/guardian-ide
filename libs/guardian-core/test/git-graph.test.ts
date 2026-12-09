import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gitBranches, gitGraph, gitPullRequests, layoutGraph, parseRefs, parseRemote } from '../src/core/index.js';

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' });

test('gráfico: carriles de una rama que se separa y vuelve (merge)', () => {
  // M(merge de F en main) → A (main) y F (feature) → B (base)
  const rows = layoutGraph([
    { hash: 'M', parents: ['A', 'F'] },
    { hash: 'F', parents: ['B'] },
    { hash: 'A', parents: ['B'] },
    { hash: 'B', parents: [] },
  ]);
  assert.equal(rows[0]!.lane, 0);
  assert.deepEqual(rows[0]!.bottom.map((s) => [s.from, s.to]), [[0, 0], [0, 1]]);
  assert.equal(rows[1]!.lane, 1, 'la rama va en su propio carril');
  assert.equal(rows[2]!.lane, 0);
  // B lo esperan los dos carriles: convergen en el suyo.
  assert.equal(rows[3]!.lane, 0);
  assert.ok(rows[3]!.top.some((s) => s.from === 1 && s.to === 0));
  assert.equal(rows[3]!.bottom.length, 0, 'sin padres: termina');
});

test('gráfico: referencias de cada commit', () => {
  assert.deepEqual(parseRefs('HEAD -> main, origin/main, origin/HEAD, tag: v1.0, feature'), [
    { name: 'main', kind: 'head' },
    { name: 'origin/main', kind: 'remote' },
    { name: 'v1.0', kind: 'tag' },
    { name: 'feature', kind: 'local' },
  ]);
});

test('gráfico: repositorio real con rama y merge, y sus ramas', async () => {
  const top = mkdtempSync(join(tmpdir(), 'graph-'));
  git(top, 'init', '-q', '-b', 'main');
  git(top, 'config', 'user.name', 't');
  git(top, 'config', 'user.email', 't@t');
  const c = (f: string, m: string) => {
    writeFileSync(join(top, f), m);
    git(top, 'add', '.');
    git(top, 'commit', '-qm', m);
  };
  c('a', 'base');
  git(top, 'switch', '-qc', 'feature');
  c('b', 'feature');
  git(top, 'switch', '-q', 'main');
  c('c', 'main');
  git(top, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature');
  const rows = await gitGraph(top);
  assert.equal(rows.length, 4);
  assert.equal(rows[0]!.subject, 'merge');
  assert.ok(rows[0]!.refs.some((r) => r.kind === 'head' && r.name === 'main'));
  assert.equal(rows[0]!.bottom.length, 2, 'un merge abre dos líneas');
  const branches = await gitBranches(top);
  assert.equal(branches.find((b) => b.name === 'main')?.current, true);
  assert.equal(branches.find((b) => b.name === 'feature')?.current, false);
});

test('remotos: GitHub, Gitea por https y por ssh', () => {
  assert.deepEqual(parseRemote('https://github.com/lexquirox/guardian-ide.git'), { host: 'github.com', owner: 'lexquirox', repo: 'guardian-ide', https: true });
  assert.deepEqual(parseRemote('https://git.info-mat.com/alexquiroz/moduleSchoolApi2027.git'), { host: 'git.info-mat.com', owner: 'alexquiroz', repo: 'moduleSchoolApi2027', https: true });
  assert.deepEqual(parseRemote('git@github.com:a/b.git'), { host: 'github.com', owner: 'a', repo: 'b', https: false });
});

test('pull requests de Gitea: revisión y comprobaciones de cada uno', async () => {
  const fake = (async (u: string) => {
    const url = String(u);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url.endsWith('/version')) return json({ version: '1.22' });
    if (/\/pulls\?state=open/.test(url)) return json([{ number: 7, title: 'Pagos', user: { login: 'ana' }, head: { ref: 'pagos', sha: 'abc' }, base: { ref: 'main' }, html_url: 'https://g/x/7', mergeable: true }]);
    if (/\/pulls\/7\/reviews/.test(url)) return json([{ state: 'REQUEST_CHANGES', user: { login: 'leo' } }, { state: 'APPROVED', user: { login: 'leo' } }]);
    if (/\/commits\/abc\/status/.test(url)) return json({ state: 'pending', total_count: 2 });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  const top = mkdtempSync(join(tmpdir(), 'prs-'));
  git(top, 'init', '-q');
  const r = await gitPullRequests(top, [{ name: 'api', url: 'https://git.example.com/me/api.git' }], fake);
  assert.deepEqual(r.errors, []);
  assert.equal(r.prs.length, 1);
  assert.equal(r.prs[0]!.review, 'aprobada', 'cuenta la última revisión de cada revisor');
  assert.equal(r.prs[0]!.checks, 'en-curso');
  assert.equal(r.prs[0]!.head, 'pagos');
});
