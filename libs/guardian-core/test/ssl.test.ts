import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkSsl, loadProject, scanFile } from '../src/core/index.js';

function hasOpenssl(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Certificado autofirmado temporal (no se guarda en el repo). */
function makeCert(days: number) {
  const dir = mkdtempSync(join(tmpdir(), 'ssl-'));
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', String(days), '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'],
    { stdio: 'ignore' },
  );
  return { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) };
}

async function serve(days: number, hsts?: string): Promise<{ server: Server; port: number; ca: Buffer }> {
  const { key, cert } = makeCert(days);
  const server = createServer({ key, cert, minVersion: 'TLSv1.2' }, (_req, res) => {
    if (hsts) res.setHeader('strict-transport-security', hsts);
    res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: (server.address() as AddressInfo).port, ca: cert };
}

const skip = !hasOpenssl();

test('servidor correcto: TLS 1.3, protocolos antiguos rechazados, HSTS de un año', { skip }, async () => {
  const { server, port, ca } = await serve(60, 'max-age=31536000; includeSubDomains; preload');
  const r = await checkSsl({ host: 'localhost', port, ca });
  server.close();
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.equal(r.protocol, 'TLSv1.3');
  assert.ok(r.checks.find((c) => c.id === 'protocolos-antiguos')?.ok);
});

test('sin HSTS falla', { skip }, async () => {
  const { server, port, ca } = await serve(60);
  const r = await checkSsl({ host: 'localhost', port, ca });
  server.close();
  assert.equal(r.ok, false);
  assert.equal(r.checks.find((c) => c.id === 'hsts')?.level, 'fail');
});

test('certificado por vencer falla', { skip }, async () => {
  const { server, port, ca } = await serve(3, 'max-age=31536000; includeSubDomains');
  const r = await checkSsl({ host: 'localhost', port, ca });
  server.close();
  assert.equal(r.checks.find((c) => c.id === 'vencimiento')?.level, 'fail');
});

test('certificado no confiable falla', { skip }, async () => {
  const { server, port } = await serve(60, 'max-age=31536000');
  const r = await checkSsl({ host: 'localhost', port });
  server.close();
  assert.equal(r.ok, false);
  assert.equal(r.checks[0]?.id, 'certificado');
  assert.equal(r.checks[0]?.level, 'fail');
});

test('SEC-TLS bloquea http:// externo y TLS antiguo, permite localhost', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  const p = loadProject(dir);
  const bad = scanFile('src/api.ts', `const u = 'http://api.tudominio.com/x';\nconst t = { minVersion: 'TLSv1.1' };`, p.policy).filter((v) => v.code === 'control:SEC-TLS');
  assert.equal(bad.length, 2);
  const ok = scanFile('src/dev.ts', `const u = 'http://localhost:4200';\nconst s = 'https://api.tudominio.com';`, p.policy).filter((v) => v.code === 'control:SEC-TLS');
  assert.deepEqual(ok, []);
});
