import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createAdminKey, saveGithubToken } from '../src/feedback.js';
import { createRelay, type Relay } from '../src/relay.js';

/** Opiniones de la página principal: envío anónimo, publicación transparente y contador público. */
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

test('una opinión se publica al momento, sin datos personales; el correo nunca se publica', async () => {
  const r = await post('/relay/feedback', { kind: 'idea', text: 'Exportar el historial a PDF sería útil. Escríbeme a ana@correo.com o al 809-555-1234', contact: 'ana@correo.com', appVersion: '0.2.6' });
  assert.equal(r.status, 200);
  assert.equal(r.body.stats.received, 1);
  assert.equal(r.body.item.status, 'nuevo');
  let pub = await list();
  assert.equal(pub.items.length, 1, 'transparente: se publica sin esperar');
  assert.equal(pub.items[0]!.status, 'nuevo');
  assert.equal(pub.items[0]!.contact, undefined);
  assert.doesNotMatch(pub.items[0]!.text, /ana@correo\.com|555-1234/, 'correo y teléfono ocultos');
  assert.match(pub.items[0]!.text, /\[correo\].*\[teléfono\]/);

  const all = await admin({ action: 'list' });
  assert.equal(all.status, 200);
  const it = all.body.items[0];
  assert.equal(it.contact, 'ana@correo.com');
  assert.match(it.text, /ana@correo\.com/, 'el administrador ve el original');
  assert.equal(it.voters, undefined);
  const up = await admin({ action: 'update', id: it.id, status: 'hecho', doneIn: '0.2.7', response: 'Listo en Historial → Exportar.', publicText: 'Exportar el historial a PDF' });
  assert.equal(up.status, 200);
  pub = await list();
  assert.equal(pub.items.length, 1);
  assert.equal(pub.items[0]!.text, 'Exportar el historial a PDF');
  assert.equal(pub.items[0]!.doneIn, '0.2.7');
  assert.equal(pub.stats.done, 1);
  assert.equal((statSync(join(stateFile, '..', 'opiniones.json')).mode & 0o777).toString(8), '600');
  assert.doesNotMatch(readFileSync(join(stateFile, '..', 'opiniones.json'), 'utf8'), /127\.0\.0\.1/, 'la IP no se guarda');
});

test('votos: uno por persona; lo oculto por spam no se lista ni se vota', async () => {
  const id = (await list()).items[0]!.id;
  assert.equal((await post('/relay/feedback/vote', { id })).body.votes, 1);
  assert.equal((await post('/relay/feedback/vote', { id })).body.votes, 1);
  const r = await post('/relay/feedback', { text: 'Compra seguidores baratos en mi tienda' });
  assert.equal(r.status, 200);
  const spam = r.body.item.id as string;
  assert.ok((await list()).items.some((i) => i.id === spam), 'primero se publica');
  assert.equal((await admin({ action: 'update', id: spam, status: 'oculto' })).status, 200);
  const pub = await list();
  assert.ok(!pub.items.some((i) => i.id === spam), 'oculto: fuera de la lista');
  assert.equal(pub.stats.hidden, 1, 'y queda contado como oculto');
  assert.equal((await post('/relay/feedback/vote', { id: spam })).status, 404, 'no se vota lo oculto');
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

test('con token, cada opinión se crea como issue en GitHub (sin correo ni datos personales) y su estado se sincroniza', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-gh-'));
  const sf = join(dir, 'estado.json');
  const k = createAdminKey(sf);
  saveGithubToken(sf, 'github_pat_' + 'A'.repeat(30));
  const calls: { method: string; url: string; body: Record<string, any>; auth: string }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ method: String(init.method), url, body, auth: String((init.headers as Record<string, string>).authorization) });
    const n = 7;
    return new Response(JSON.stringify({ number: n, html_url: `https://github.com/lexquirox/guardian-ide/issues/${n}` }), { status: 201 });
  }) as typeof fetch;
  const r2 = createRelay({ stateFile: sf, publicOrigin: ORIGIN, feedback: { fetchImpl: fakeFetch, githubIntervalMs: 0 } });
  await new Promise<void>((r) => r2.server.listen(0, '127.0.0.1', () => r()));
  const b2 = `http://127.0.0.1:${(r2.server.address() as { port: number }).port}`;
  try {
    const send = await fetch(`${b2}/relay/feedback`, { method: 'POST', headers: hdr, body: JSON.stringify({ kind: 'error', text: 'Falla al abrir proyectos, escríbeme a luis@correo.com @alguien #12', contact: 'luis@correo.com' }) });
    assert.equal(send.status, 200);
    await r2.syncFeedback();
    const create = calls.find((c) => c.method === 'POST' && c.url.endsWith('/repos/lexquirox/guardian-ide/issues'));
    assert.ok(create, 'crea el issue');
    assert.equal(create!.auth, `Bearer github_pat_${'A'.repeat(30)}`);
    assert.match(create!.body.title, /^\[Error\] /);
    assert.doesNotMatch(JSON.stringify(create!.body), /luis@correo\.com/, 'ni el texto ni el contacto llevan el correo');
    assert.doesNotMatch(create!.body.body, /@alguien|#12/, 'sin menciones ni referencias involuntarias');
    const pub = (await (await fetch(`${b2}/relay/feedback`)).json()) as { items: Record<string, any>[] };
    assert.equal(pub.items[0]!.issueUrl, 'https://github.com/lexquirox/guardian-ide/issues/7');

    const id = pub.items[0]!.id;
    const up = await fetch(`${b2}/relay/feedback/admin`, { method: 'POST', headers: { ...hdr, authorization: `Bearer ${k}` }, body: JSON.stringify({ action: 'update', id, status: 'hecho', response: 'Corregido.', doneIn: '0.2.7' }) });
    assert.equal(up.status, 200);
    await r2.syncFeedback();
    assert.ok(calls.some((c) => c.method === 'POST' && c.url.endsWith('/issues/7/comments') && /Corregido\./.test(c.body.body)), 'la respuesta va como comentario');
    assert.ok(calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/issues/7') && c.body.state === 'closed' && c.body.state_reason === 'completed'), 'hecha → cerrada como completada');
  } finally {
    await r2.close();
  }
});
