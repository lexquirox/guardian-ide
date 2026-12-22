import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { createRelay, type Relay } from '../../relay/src/relay.js';
import { TeamSync, type TeamStore } from '../src/team-sync.js';
/** Clave de ejemplo pública de AWS, armada por partes para que no aparezca literal en el código. */
const FAKE_AWS_KEY = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');


let relay: Relay;
let url = '';
before(async () => {
  relay = createRelay({ stateFile: join(mkdtempSync(join(tmpdir(), 'ts-relay-')), 'e.json'), publicOrigin: 'https://g.example.test' });
  await new Promise<void>((r) => relay.server.listen(0, '127.0.0.1', () => r()));
  url = `ws://127.0.0.1:${(relay.server.address() as { port: number }).port}/relay/desktop`;
});
after(() => relay.close());

const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Remoto compartido y dos clones del mismo repo. */
function repos() {
  const dir = mkdtempSync(join(tmpdir(), 'ts-git-'));
  const origin = join(dir, 'origin.git');
  sh(dir, 'init', '--bare', '-b', 'main', origin);
  const seed = join(dir, 'seed');
  sh(dir, 'clone', origin, seed);
  for (const c of [['config', 'user.email', 's@x'], ['config', 'user.name', 'S']]) sh(seed, ...c);
  writeFileSync(join(seed, 'README.md'), '# app\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-m', 'inicio');
  sh(seed, 'push', 'origin', 'main');
  const clone = (n: string) => {
    const p = join(dir, n);
    sh(dir, 'clone', origin, p);
    sh(p, 'config', 'user.email', `${n}@x`);
    sh(p, 'config', 'user.name', n);
    return p;
  };
  return { a: clone('ana'), b: clone('beto') };
}

/** Un Guardian: su conexión al relay + TeamSync con llavero y almacén en memoria. */
async function guardian(root: string, fp: string, reviewWithAi?: ConstructorParameters<typeof TeamSync>[0]['reviewWithAi']) {
  const ws = new WebSocket(url);
  let key: string | undefined;
  let store: TeamStore = {};
  let ready = false;
  const sync: TeamSync = new TeamSync({
    root: () => root,
    send: (m) => (ready && ws.readyState === 1 ? (ws.send(JSON.stringify(m)), true) : false),
    connected: () => ready,
    ensureConnected: async () => undefined,
    getKey: () => key,
    setKey: (v) => (key = v),
    readStore: () => store,
    writeStore: (s) => (store = JSON.parse(JSON.stringify(s)) as TeamStore),
    notify: () => undefined,
    fingerprint: () => fp,
    reviewWithAi,
  });
  await new Promise<void>((r) => ws.on('open', () => r()));
  const isReady = new Promise<void>((r) =>
    ws.on('message', (d) => {
      const m = JSON.parse(String(d)) as Record<string, unknown>;
      if (m.type === 'ready') {
        ready = true;
        sync.onReady();
        r();
      } else if (String(m.type).startsWith('team-')) sync.onMessage(m);
    }),
  );
  ws.send(JSON.stringify({ type: 'hello', deviceId: Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32), secret: 'a'.repeat(64), name: 'Mac' }));
  await isReady;
  return { sync, ws, store: () => store };
}
const until = async (ok: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('tiempo agotado');
    await new Promise((r) => setTimeout(r, 20));
  }
};

test('dos Guardian: equipo, tareas, publicación por Git, conflicto y revisión cruzada', async () => {
  const { a: rootA, b: rootB } = repos();
  const fp = 'local/origin#seed';
  const A = await guardian(rootA, fp);
  let seenDiff = '';
  const B = await guardian(rootB, fp, async (input) => {
    seenDiff = input.diff;
    return {
      result: 'improvement',
      notes: ['Falta exportar el tipo'],
      patch: 'diff --git a/orders.ts b/orders.ts\n--- a/orders.ts\n+++ b/orders.ts\n@@ -1 +1,2 @@\n export const a = 1;\n+export type Pedido = { id: string };\n',
      truncated: false,
    };
  });
  A.sync.setName('Ana');
  B.sync.setName('Beto');
  assert.match(A.store().devId ?? '', /^dev-/);
  assert.equal(JSON.stringify(A.store()).includes('PRIVATE'), false, 'la clave privada no va al almacén');

  await A.sync.create('Pedidos');
  const inv = await A.sync.invite();
  await B.sync.join(inv.code);
  await until(() => A.sync.status().team?.members.length === 2);
  assert.deepEqual(B.sync.status().team!.members.map((m) => m.name), ['Ana', 'Beto']);

  A.sync.upsertTask({ id: 'T1', title: 'Endpoint de pedidos', scope: ['src/api'] });
  B.sync.upsertTask({ id: 'T2', title: 'Reintentos' });
  await until(() => B.sync.status().tasks.length === 2 && A.sync.status().tasks.length === 2);
  A.sync.claim('T1');
  B.sync.claim('T2');
  await until(() => A.sync.status().tasks.every((t) => t.assignee));

  // Ana publica primero.
  writeFileSync(join(rootA, 'orders.ts'), 'export const a = 1;\n');
  sh(rootA, 'add', '.');
  sh(rootA, 'commit', '-m', 'pedidos');
  await A.sync.publish('T1', 'Endpoint y validaciones');
  await until(() => B.sync.status().tasks.find((t) => t.id === 'T1')?.status === 'published');
  assert.match(sh(rootA, 'ls-remote', 'origin'), /refs\/heads\/guardian\/ana\/t1/);

  // Beto toca el mismo archivo sin partir de Ana: queda en conflicto.
  writeFileSync(join(rootB, 'orders.ts'), 'export const b = 2;\n');
  sh(rootB, 'add', '.');
  sh(rootB, 'commit', '-m', 'reintentos');
  await B.sync.publish('T2');
  await until(() => A.sync.status().tasks.find((t) => t.id === 'T2')?.status === 'conflicted');

  // Beto adapta su tarea sobre la de Ana: los dos crearon orders.ts, así que hay conflicto que resolver.
  await assert.rejects(A.sync.adapt('T1'), /no está en conflicto/);
  const ad = await B.sync.adapt('T2');
  assert.equal(ad.ready, false);
  assert.deepEqual(ad.conflicts, ['orders.ts']);
  writeFileSync(join(rootB, 'orders.ts'), 'export const a = 1;\nexport const b = 2;\n');
  writeFileSync(join(rootB, 'retry.ts'), 'export const r = 3;\n');
  sh(rootB, 'add', '.');
  sh(rootB, 'commit', '--no-edit');
  await B.sync.publish('T2');
  await until(() => A.sync.status().tasks.find((t) => t.id === 'T2')?.status === 'published');

  // Sin commit no se publica, y un secreto tampoco.
  writeFileSync(join(rootA, 'orders.ts'), 'cambio\n');
  await assert.rejects(A.sync.publish('T1'), /sin commit/);
  writeFileSync(join(rootA, 'orders.ts'), `const k = "${FAKE_AWS_KEY}";\n`);
  sh(rootA, 'commit', '-am', 'clave');
  await assert.rejects(A.sync.publish('T1'), /secreto/);

  // Fase 3: la IA de Beto revisa lo publicado por Ana y propone una mejora en su propia rama.
  sh(rootA, 'reset', '--hard', 'HEAD~1');
  await assert.rejects(A.sync.aiReview('T1'), /propio trabajo/);
  const draft = await B.sync.aiReview('T1');
  assert.match(seenDiff, /export const a = 1/, 'la IA recibe el diff de la publicación');
  assert.equal(draft.patchRef, 'guardian-review/t1/beto');
  assert.match(sh(rootA, 'ls-remote', 'origin'), /refs\/heads\/guardian-review\/t1\/beto/);
  assert.equal(sh(rootB, 'worktree', 'list').split('\n').length, 1, 'la copia aparte se borró');
  B.sync.review('T1', 'improvement', draft.notes, draft.patchRef!);
  await until(() => A.sync.status().tasks.find((t) => t.id === 'T1')?.status === 'in_review');
  await A.sync.applyImprovement('T1', B.store().devId!);
  assert.match(sh(rootA, 'show', 'HEAD:orders.ts'), /type Pedido/);
  await A.sync.publish('T1', 'Con la mejora de Beto');
  await until(() => B.sync.status().tasks.find((t) => t.id === 'T1')?.status === 'published');

  // Segunda capa: Beto valida a Ana; Ana no puede validarse.
  B.sync.review('T1', 'validated', ['Bien']);
  await until(() => A.sync.status().tasks.find((t) => t.id === 'T1')?.status === 'validated');

  // Fase 4: solo lo validado se integra en main, desde una copia aparte.
  await assert.rejects(B.sync.merge('T2'), /validada/);
  const headA = sh(rootA, 'rev-parse', 'HEAD');
  await A.sync.merge('T1');
  await until(() => B.sync.status().tasks.find((t) => t.id === 'T1')?.status === 'merged');
  sh(rootB, 'fetch', 'origin');
  assert.match(sh(rootB, 'log', '-1', '--format=%s', 'origin/main'), /Integra T1/);
  assert.equal(sh(rootB, 'merge-base', '--is-ancestor', headA, 'origin/main'), '');
  assert.equal(sh(rootA, 'rev-parse', 'HEAD'), headA, 'el proyecto de Ana no cambió');
  assert.equal(sh(rootA, 'worktree', 'list').split('\n').length, 1);
  A.ws.close();
  B.ws.close();
});
