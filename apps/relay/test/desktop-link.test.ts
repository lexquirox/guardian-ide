import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import WebSocket from 'ws';
import { createRelay } from '../src/relay.js';

/**
 * De extremo a extremo: la RemoteLink real de la app de escritorio (apps/desktop/dist/remote.js)
 * contra el relay real, y un "teléfono" que vincula y llama por HTTP.
 */
test('escritorio ↔ relay ↔ teléfono: vincular, chatear, aprobar y bloquear lo no permitido', async (t) => {
  // Tipo mínimo de la RemoteLink compilada (sin importar el código fuente de otra app).
  type Status = { state: string; phones: { id: string; label: string }[]; recent?: { method: string; phone: string }[] };
  type Link = {
    setRelay(u: string): Promise<Status>;
    setEnabled(on: boolean): Promise<Status>;
    pair(): Promise<{ code: string; url: string; qrImage: string }>;
    revoke(id: string): Promise<Status>;
    status(): Status;
  };
  type Deps = {
    call(method: string, args: unknown[]): Promise<unknown>;
    info(): Promise<unknown>;
    readSettings(): Record<string, unknown>;
    writeSettings(s: Record<string, unknown>): void;
    getSecret(): string | undefined;
    setSecret(v: string): void;
    notify(st: Status): void;
    WebSocketImpl: unknown;
  };
  let mod: { RemoteLink: new (deps: Deps) => Link };
  try {
    mod = (await import(new URL('../../../desktop/dist/remote.js', import.meta.url).href)) as typeof mod;
  } catch {
    t.skip('Compila apps/desktop primero (npm run build -w @guardian/desktop).');
    return;
  }
  const ORIGIN = 'http://127.0.0.1';
  const relay = createRelay({ stateFile: join(mkdtempSync(join(tmpdir(), 'rl-')), 'e.json'), publicOrigin: ORIGIN });
  await new Promise<void>((r) => relay.server.listen(0, '127.0.0.1', () => r()));
  const port = (relay.server.address() as { port: number }).port;

  const calls: { method: string; args: unknown[] }[] = [];
  let settings: Record<string, unknown> = {};
  let secret: string | undefined;
  const states: string[] = [];
  const link = new mod.RemoteLink({
    call: async (method, args) => {
      calls.push({ method, args });
      if (method === 'chatSend') return { reply: { role: 'assistant', text: 'listo' } };
      return { ok: true };
    },
    info: async () => ({ name: 'cobros', path: '/x/cobros', ready: true }),
    readSettings: () => settings,
    writeSettings: (s) => (settings = s),
    getSecret: () => secret,
    setSecret: (v) => (secret = v),
    notify: (st) => states.push(st.state),
    WebSocketImpl: WebSocket,
  });
  await link.setRelay(`ws://127.0.0.1:${port}/relay/desktop`);
  await link.setEnabled(true);
  for (let i = 0; i < 50 && link.status().state !== 'conectado'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(link.status().state, 'conectado');
  assert.match(String(settings.deviceId), /^[a-f0-9]{32}$/);
  assert.match(String(secret), /^[a-f0-9]{64}$/);

  const pairing = await link.pair();
  assert.match(pairing.url, new RegExp(`^http://127.0.0.1:${port}/app/vincular\\?c=[A-Z2-9]{8}$`));
  assert.match(pairing.qrImage, /^data:image\/png;base64,/);

  const h = { origin: ORIGIN, 'x-guardian-relay': '1', 'content-type': 'application/json' };
  const base = `http://127.0.0.1:${port}`;
  const pr = await fetch(`${base}/relay/pair`, { method: 'POST', headers: h, body: JSON.stringify({ code: pairing.code, label: 'iPhone' }) });
  assert.equal(pr.status, 200);
  const cookie = (pr.headers.getSetCookie()[0] ?? '').split(';')[0]!;
  for (let i = 0; i < 50 && !link.status().phones.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(link.status().phones[0]?.label, 'iPhone');

  const api = (method: string, args: unknown[] = []) =>
    fetch(`${base}/relay/api`, { method: 'POST', headers: { ...h, cookie }, body: JSON.stringify({ method, args }) }).then(async (r) => ({ status: r.status, body: (await r.json()) as { value?: unknown; error?: string } }));

  const info = await api('remoteInfo');
  assert.equal((info.body.value as { project: { name: string } }).project.name, 'cobros');
  const chat = await api('chatSend', [{ text: 'agrega validación al login' }]);
  assert.deepEqual(chat.body.value, { reply: { role: 'assistant', text: 'listo' } });
  await api('approve', ['t1', 'desde el iPhone']);
  await api('apply', ['t1', true]);
  assert.deepEqual(calls.find((c) => c.method === 'apply')?.args, ['t1', false], 'desde el teléfono nunca hace commit');
  assert.equal((await api('workspaceWrite', ['a.ts', 'x'])).status, 403);
  assert.ok(!calls.some((c) => c.method === 'workspaceWrite'));
  assert.ok((link.status().recent ?? []).some((r) => r.method === 'chatSend' && r.phone === 'iPhone'));

  // Revocar desde el escritorio.
  await link.revoke(link.status().phones[0]!.id);
  for (let i = 0; i < 50 && link.status().phones.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await api('chatList')).status, 401);

  await link.setEnabled(false);
  assert.equal(link.status().state, 'apagado');
  await relay.close();
});
