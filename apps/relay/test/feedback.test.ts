import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createAdminKey } from '../src/feedback.js';
import { createRelay, type Relay } from '../src/relay.js';

/** Opiniones de la página principal: envío anónimo, moderación y contador público. */
const ORIGIN = 'https://guardian.example.test';
let relay: Relay;
let base = '';
let stateFile = '';
let key = '';

before(async () => {
  stateFile = join(mkdtempSync(join(tmpdir(), 'relay-op-')), 'estado.json');
  key = createAdminKey(stateFile);
  relay = createRelay({ stateFile, publicOrigin: ORIGIN });
  await new Promise<void>((r) => relay.server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(relay.server.address() as { port: number }).port}`;
});
after(() => relay.close());

const hdr = { origin: ORIGIN, 'x-guardian-relay': '1', 'content-type': 'application/json' };
async function post(path: string, body: unknown, headers: Record<string, string> = hdr) {
  const res = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const admin = (body: unknown, k = key) => post('/relay/feedback/admin', body, { ...hdr, authorization: `Bearer ${k}` });
const list = async () => (await (await fetch(`${base}/relay/feedback`)).json()) as { stats: Record<string, number>; items: Record<string, any>[] };

test('una opinión nueva es privada hasta que se marca; el correo nunca se publica', async () => {
  const r = await post('/relay/feedback', { kind: 'idea', text: 'Exportar el historial a PDF sería útil', contact: 'ana@correo.com', appVersion: '0.2.6' });
  assert.equal(r.status, 200);
  assert.equal(r.body.stats.received, 1);
  let pub = await list();
  assert.equal(pub.items.length, 0, 'sin moderar no se publica');
  assert.equal(pub.stats.received, 1, 'pero cuenta como recibida');

  const all = await admin({ action: 'list' });
  assert.equal(all.status, 200);
  const it = all.body.items[0];
  assert.equal(it.contact, 'ana@correo.com');
  assert.equal(it.voters, undefined);
  const up = await admin({ action: 'update', id: it.id, status: 'hecho', doneIn: '0.2.7', response: 'Listo en Historial → Exportar.', publicText: 'Exportar el historial a PDF' });
  assert.equal(up.status, 200);
  pub = await list();
  assert.equal(pub.items.length, 1);
  assert.equal(pub.items[0]!.text, 'Exportar el historial a PDF');
  assert.equal(pub.items[0]!.doneIn, '0.2.7');
  assert.equal(pub.items[0]!.contact, undefined);
  assert.equal(pub.stats.done, 1);
  assert.equal((statSync(join(stateFile, '..', 'opiniones.json')).mode & 0o777).toString(8), '600');
  assert.doesNotMatch(readFileSync(join(stateFile, '..', 'opiniones.json'), 'utf8'), /127\.0\.0\.1/, 'la IP no se guarda');
});

test('votos: uno por persona', async () => {
  const id = (await list()).items[0]!.id;
  assert.equal((await post('/relay/feedback/vote', { id })).body.votes, 1);
  assert.equal((await post('/relay/feedback/vote', { id })).body.votes, 1);
  const r = await post('/relay/feedback', { text: 'Corto pero válido para votar después' });
  assert.equal(r.status, 200);
  const priv = (await admin({ action: 'list' })).body.items.find((i: { status: string }) => i.status === 'nuevo');
  assert.equal((await post('/relay/feedback/vote', { id: priv.id })).status, 404, 'no se vota lo que no es público');
});

test('protecciones: origen, bots, textos cortos, límite por IP y clave de administración', async () => {
  assert.equal((await post('/relay/feedback', { text: 'desde otro sitio, no debería entrar' }, { 'content-type': 'application/json', origin: 'https://otro.test', 'x-guardian-relay': '1' })).status, 403);
  const before = (await list()).stats.received;
  assert.equal((await post('/relay/feedback', { text: 'soy un bot con enlaces', website: 'http://spam' })).status, 200);
  assert.equal((await list()).stats.received, before, 'la trampa descarta sin avisar');
  assert.equal((await post('/relay/feedback', { text: 'corto' })).status, 400);
  assert.equal((await post('/relay/feedback', { text: 'Correo raro como contacto', contact: 'no-es-correo' })).status, 400);
  assert.equal((await admin({ action: 'list' }, 'clave-equivocada-que-no-sirve-123')).status, 401);
  let last = 200;
  for (let i = 0; i < 6; i++) last = (await post('/relay/feedback', { text: `Opinión número ${i} con texto suficiente` })).status;
  assert.equal(last, 429, 'máximo 5 por hora desde la misma IP');
});
