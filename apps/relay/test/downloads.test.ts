import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createDownloads } from '../src/downloads.js';
import { createRelay, type Relay } from '../src/relay.js';

/** Contador de descargas de la página principal: personas distintas, sin bots y sin guardar la IP. */
const ORIGIN = 'https://guardian.example.test';
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';
let relay: Relay;
let base = '';
let stateFile = '';

before(async () => {
  stateFile = join(mkdtempSync(join(tmpdir(), 'relay-dl-')), 'estado.json');
  relay = createRelay({ stateFile, publicOrigin: ORIGIN });
  await new Promise<void>((r) => relay.server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(relay.server.address() as { port: number }).port}`;
});
after(() => relay.close());

const hit = async (body: unknown, ua = CHROME, ip = '203.0.113.7', extra: Record<string, string> = { origin: ORIGIN, 'x-guardian-relay': '1' }) => {
  const res = await fetch(`${base}/relay/downloads`, { method: 'POST', headers: { ...extra, 'content-type': 'application/json', 'user-agent': ua, 'x-real-ip': ip }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const stats = async () => (await (await fetch(`${base}/relay/downloads`)).json()) as Record<string, any>;

test('la misma persona no suma dos veces; otra persona sí; bots y otros sitios no cuentan', async () => {
  assert.equal((await hit({ platform: 'macos', version: '0.2.29' })).body.counted, true);
  assert.equal((await hit({ platform: 'macos', version: '0.2.29' })).body.counted, false, 'repite la descarga');
  assert.equal((await hit({ platform: 'macos', version: '0.2.30' })).body.counted, false, 'otra versión, misma persona');
  assert.equal((await hit({ platform: 'windows', version: '0.2.29' }, FIREFOX, '198.51.100.4')).body.counted, true);
  assert.equal((await hit({ platform: 'linux' }, 'curl/8.4.0')).body.counted, false, 'bot');
  assert.equal((await hit({ platform: 'linux' }, CHROME, '1.1.1.1', { origin: 'https://otro.example' })).status, 403);
  assert.equal((await hit({ platform: 'ios' })).status, 400);
  const s = await stats();
  assert.equal(s.total, 2);
  assert.deepEqual(s.byPlatform, { macos: 1, windows: 1 });
  assert.deepEqual(s.byVersion, { '0.2.29': 2, '0.2.30': 1 });
  assert.match(String(s.lastAt), /^\d{4}-\d{2}-\d{2}T/);
});

test('se guarda sin la IP y el total sobrevive al reinicio', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'relay-dl2-')), 'estado.json');
  const a = createDownloads(file);
  a.count('203.0.113.9|ua', 'linux', '0.2.29');
  a.flush();
  const raw = readFileSync(join(file, '..', 'descargas.json'), 'utf8');
  assert.doesNotMatch(raw, /203\.0\.113\.9/);
  const b = createDownloads(file);
  assert.equal(b.count('203.0.113.9|ua', 'linux', '0.2.29'), false, 'ya contada antes del reinicio');
  assert.equal(b.stats().total, 1);
});

test('GitHub: suma los instaladores de todos los releases (sin archivos auxiliares)', async () => {
  const { githubDownloads, assetPlatform } = await import('../src/downloads.js');
  assert.equal(assetPlatform('latest-mac.yml'), undefined);
  assert.equal(assetPlatform('Guardian-0.2.40-arm64.dmg.blockmap'), undefined);
  assert.equal(assetPlatform('Guardian-0.2.40-arm64.dmg'), 'macos');
  assert.equal(assetPlatform('Guardian-Setup-0.2.40.exe'), 'windows');
  assert.equal(assetPlatform('Guardian-0.2.40.AppImage'), 'linux');
  assert.equal(assetPlatform('guardian-0.2.40.apk'), 'android');
  const g = githubDownloads([
    { tag_name: 'v0.2.40', assets: [
      { name: 'Guardian-0.2.40-arm64.dmg', browser_download_url: 'https://github.com/x/y/releases/download/v0.2.40/Guardian-0.2.40-arm64.dmg', download_count: 7 },
      { name: 'latest-mac.yml', browser_download_url: 'https://github.com/x/y/releases/download/v0.2.40/latest-mac.yml', download_count: 90 },
      { name: 'Guardian-Setup-0.2.40.exe', browser_download_url: 'https://github.com/x/y/releases/download/v0.2.40/Guardian-Setup-0.2.40.exe', download_count: 3 },
    ] },
    { tag_name: 'v0.2.39', assets: [{ name: 'Guardian-0.2.39.AppImage', browser_download_url: 'https://github.com/x/y/releases/download/v0.2.39/Guardian-0.2.39.AppImage', download_count: 2 }] },
    { tag_name: 'v0.3.0', draft: true, assets: [{ name: 'a.dmg', browser_download_url: 'https://github.com/x/y/a.dmg', download_count: 50 }] },
  ]);
  assert.equal(g.total, 12);
  assert.deepEqual(g.byPlatform, { macos: 7, windows: 3, linux: 2 });
  assert.deepEqual(g.byVersion, { '0.2.40': 10, '0.2.39': 2 });
  assert.equal(g.assets['0.2.40']!.length, 2);
});
