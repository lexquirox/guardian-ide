import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { createRelay, type Relay } from '../src/relay.js';

const ORIGIN = 'https://guardian.example.test';
let relay: Relay;
let base = '';
let stateFile = '';

before(async () => {
  stateFile = join(mkdtempSync(join(tmpdir(), 'relay-')), 'estado.json');
  relay = createRelay({ stateFile, publicOrigin: ORIGIN, maxDevices: 3 });
  await new Promise<void>((r) => relay.server.listen(0, '127.0.0.1', () => r()));
  const addr = relay.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});
after(() => relay.close());

const hdr = { origin: ORIGIN, 'x-guardian-relay': '1', 'content-type': 'application/json' };
async function post(path: string, body: unknown, cookie = '', headers: Record<string, string> = hdr) {
  const res = await fetch(base + path, { method: 'POST', headers: { ...headers, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, setCookie: res.headers.getSetCookie()[0] ?? '' };
}

/** Escritorio de prueba: responde a las llamadas con un eco. */
function desktop(id = randomBytes(16).toString('hex'), secret = randomBytes(32).toString('hex')) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/relay/desktop');
  const inbox: Record<string, unknown>[] = [];
  const waiters: ((m: Record<string, unknown>) => boolean)[] = [];
  ws.on('message', (d) => {
    const m = JSON.parse(String(d)) as Record<string, unknown>;
    if (m.type === 'call') {
      if (m.method === 'chatSend') ws.send(JSON.stringify({ type: 'result', id: m.id, ok: true, value: { eco: m.args } }));
      else ws.send(JSON.stringify({ type: 'result', id: m.id, ok: false, error: 'fallo de prueba' }));
    }
    inbox.push(m);
    for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i]!(m)) waiters.splice(i, 1);
  });
  const next = (type: string) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`sin ${type}`)), 3000);
      waiters.push((m) => (m.type === type ? (clearTimeout(t), resolve(m), true) : false));
    });
  const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
  const open = new Promise<void>((r) => ws.on('open', () => r()));
  return { ws, id, secret, inbox, next, closed, open, hello: async () => { await open; ws.send(JSON.stringify({ type: 'hello', deviceId: id, secret, name: 'Mac de prueba' })); return next('ready'); } };
}

test('vinculación con código de un solo uso, cookie segura y llamadas reenviadas', async () => {
  const d = desktop();
  await d.hello();

  d.ws.send(JSON.stringify({ type: 'pair-start' }));
  const { code } = (await d.next('pair-code')) as { code: string };
  assert.match(code, /^[A-Z2-9]{8}$/);

  // Sin la cabecera propia (CSRF) se rechaza.
  assert.equal((await post('/relay/pair', { code }, '', { origin: ORIGIN, 'content-type': 'application/json' })).status, 403);
  // Origen ajeno se rechaza.
  assert.equal((await post('/relay/pair', { code }, '', { ...hdr, origin: 'https://malo.test' })).status, 403);

  const paired = d.next('paired');
  const r = await post('/relay/pair', { code: code.toLowerCase().replace(/(....)/, '$1-'), label: 'iPhone <script>' });
  assert.equal(r.status, 200);
  assert.match(r.setCookie, /^gr=[a-f0-9]{32}\.[A-Za-z0-9_-]{43}; Path=\/relay; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
  assert.equal(((await paired).phone as { label: string }).label, 'iPhone script');
  const cookie = r.setCookie.split(';')[0]!;

  // El código no se puede volver a usar.
  assert.equal((await post('/relay/pair', { code }, '')).status, 400);

  // Sesión.
  const s = (await (await fetch(base + '/relay/session', { headers: { cookie } })).json()) as { paired: boolean; device: { online: boolean; name: string } };
  assert.equal(s.paired, true);
  assert.equal(s.device.online, true);
  assert.equal(s.device.name, 'Mac de prueba');

  // Llamada permitida: llega al escritorio y vuelve.
  const ok = await post('/relay/api', { method: 'chatSend', args: [{ text: 'hola' }] }, cookie);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { value: { eco: [{ text: 'hola' }] } });
  // Error del escritorio → 400 con el motivo.
  const bad = await post('/relay/api', { method: 'listPending', args: [] }, cookie);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'fallo de prueba');
  // Método fuera de la lista: nunca llega al escritorio.
  const before = d.inbox.filter((m) => m.type === 'call').length;
  assert.equal((await post('/relay/api', { method: 'workspaceWrite', args: [] }, cookie)).status, 403);
  assert.equal((await post('/relay/api', { method: 'rollback', args: [] }, cookie)).status, 403);
  assert.equal(d.inbox.filter((m) => m.type === 'call').length, before);
  // Sin cookie o con token falso: 401.
  assert.equal((await post('/relay/api', { method: 'chatList' })).status, 401);
  assert.equal((await post('/relay/api', { method: 'chatList' }, cookie.slice(0, -3) + 'AAA')).status, 401);

  // El estado guarda solo hashes y es privado.
  const raw = readFileSync(stateFile, 'utf8');
  assert.ok(!raw.includes(d.secret));
  assert.ok(!raw.includes(cookie.split('.')[1]!));
  assert.equal(statSync(stateFile).mode & 0o077, 0);

  // Revocar desde el escritorio deja al teléfono fuera.
  const phoneId = cookie.slice(3, 35);
  d.ws.send(JSON.stringify({ type: 'revoke', phoneId }));
  const list = (await d.next('phones')) as { phones: unknown[] };
  assert.equal(list.phones.length, 0);
  assert.equal((await post('/relay/api', { method: 'chatList' }, cookie)).status, 401);
  d.ws.close();
});

test('escritorio desconectado: 503; secreto incorrecto: rechazado', async () => {
  const d = desktop();
  await d.hello();
  d.ws.send(JSON.stringify({ type: 'pair-start' }));
  const { code } = (await d.next('pair-code')) as { code: string };
  const r = await post('/relay/pair', { code });
  const cookie = r.setCookie.split(';')[0]!;
  d.ws.close();
  await d.closed;
  await new Promise((r) => setTimeout(r, 50));
  const off = await post('/relay/api', { method: 'chatList' }, cookie);
  assert.equal(off.status, 503);

  const impostor = desktop(d.id, randomBytes(32).toString('hex'));
  await impostor.open;
  impostor.ws.send(JSON.stringify({ type: 'hello', deviceId: d.id, secret: impostor.secret }));
  assert.equal(await impostor.closed, 4401);
});

test('código vencido no sirve', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-'));
  const r2 = createRelay({ stateFile: join(dir, 'e.json'), publicOrigin: ORIGIN, pairingTtlMs: 1 });
  await new Promise<void>((r) => r2.server.listen(0, '127.0.0.1', () => r()));
  const port = (r2.server.address() as { port: number }).port;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/relay/desktop`);
  await new Promise((r) => ws.on('open', r));
  const msgs: Record<string, unknown>[] = [];
  ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
  ws.send(JSON.stringify({ type: 'hello', deviceId: randomBytes(16).toString('hex'), secret: randomBytes(32).toString('hex') }));
  await new Promise((r) => setTimeout(r, 50));
  ws.send(JSON.stringify({ type: 'pair-start' }));
  await new Promise((r) => setTimeout(r, 50));
  const code = (msgs.find((m) => m.type === 'pair-code') as { code: string }).code;
  const res = await fetch(`http://127.0.0.1:${port}/relay/pair`, { method: 'POST', headers: hdr, body: JSON.stringify({ code }) });
  assert.equal(res.status, 400);
  ws.close();
  await r2.close();
});
