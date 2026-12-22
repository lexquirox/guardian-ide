import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { createRelay, type Relay } from '../src/relay.js';

let relay: Relay;
let url = '';
let stateFile = '';
before(async () => {
  stateFile = join(mkdtempSync(join(tmpdir(), 'relay-team-')), 'estado.json');
  relay = createRelay({ stateFile, publicOrigin: 'https://g.example.test' });
  await new Promise<void>((r) => relay.server.listen(0, '127.0.0.1', () => r()));
  url = `ws://127.0.0.1:${(relay.server.address() as { port: number }).port}/relay/desktop`;
});
after(() => relay.close());

async function desk() {
  const ws = new WebSocket(url);
  const inbox: Record<string, unknown>[] = [];
  const waiters: ((m: Record<string, unknown>) => boolean)[] = [];
  ws.on('message', (d) => {
    const m = JSON.parse(String(d)) as Record<string, unknown>;
    inbox.push(m);
    for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i]!(m)) waiters.splice(i, 1);
  });
  const next = (type: string) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`sin ${type}`)), 3000);
      waiters.push((m) => (m.type === type ? (clearTimeout(t), resolve(m), true) : false));
    });
  await new Promise<void>((r) => ws.on('open', () => r()));
  ws.send(JSON.stringify({ type: 'hello', deviceId: randomBytes(16).toString('hex'), secret: randomBytes(32).toString('hex'), name: 'Mac' }));
  await next('ready');
  const say = (m: Record<string, unknown>) => ws.send(JSON.stringify(m));
  return { ws, next, say, inbox };
}
const ev = (type: string, teamId: string, devId: string, data: Record<string, unknown> = {}) => ({
  id: randomBytes(8).toString('hex'),
  type,
  teamId,
  devId,
  at: new Date().toISOString(),
  data,
  sig: 'firma',
});

test('equipo en el relay: crear, invitar, unirse, ordenar y reenviar', async () => {
  const a = await desk();
  const b = await desk();
  const teamId = 'team-' + randomBytes(6).toString('hex');
  const repo = 'git.info-mat.com/org/repo#abcdef012345';

  a.say({ type: 'team-create', teamId, repo, name: 'Equipo', event: ev('team.join', teamId, 'ana') });
  const ready = await a.next('team-ready');
  assert.equal((ready.team as { seq: number }).seq, 1);

  a.say({ type: 'team-invite', teamId });
  const { code } = (await a.next('team-invite')) as { code: string };

  // Otro repo: se rechaza y la invitación sigue valiendo.
  b.say({ type: 'team-join', code, repo: 'github.com/otro/repo#123', event: ev('team.join', teamId, 'beto') });
  assert.match(String((await b.next('team-error')).error), /mismo repositorio/);
  b.say({ type: 'team-join', code, repo, event: ev('team.join', teamId, 'beto') });
  const joined = await b.next('team-ready');
  assert.equal((joined.events as unknown[]).length, 2);
  // La invitación es de un solo uso.
  b.say({ type: 'team-join', code, repo, event: ev('team.join', teamId, 'otro') });
  assert.match(String((await b.next('team-error')).error), /venció/);

  // Un evento de Ana llega a los dos con la secuencia del relay.
  const got = Promise.all([a.next('team-event'), b.next('team-event')]);
  a.say({ type: 'team-event', teamId, event: ev('task.upsert', teamId, 'ana', { id: 't1', title: 'Pedidos' }) });
  const [ea, eb] = await got;
  assert.equal((ea.event as { seq: number }).seq, 3);
  assert.deepEqual(ea.event, eb.event);

  // Beto no puede firmar como Ana ni colar un alta.
  b.say({ type: 'team-event', teamId, event: ev('task.claim', teamId, 'ana', { taskId: 't1' }) });
  assert.match(String((await b.next('team-error')).error), /no es de este desarrollador/);
  b.say({ type: 'team-event', teamId, event: ev('team.join', teamId, 'beto') });
  assert.match(String((await b.next('team-error')).error), /invitación/);

  // Al reconectar se piden los eventos desde la última secuencia vista.
  b.say({ type: 'team-pull', teamId, since: 2 });
  const pulled = await b.next('team-events');
  assert.deepEqual((pulled.events as { seq: number }[]).map((e) => e.seq), [3]);
  assert.equal(pulled.truncated, false);

  // Un desconocido no ve nada.
  const c = await desk();
  c.say({ type: 'team-pull', teamId, since: 0 });
  assert.match(String((await c.next('team-error')).error), /miembro/);
  for (const d of [a, b, c]) d.ws.close();
});
