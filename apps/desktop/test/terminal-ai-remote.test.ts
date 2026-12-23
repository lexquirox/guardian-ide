import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeAiText, terminalAiRemote } from '../src/terminal-ai-remote.ts';

const session = { ptyId: 'p1', sessionId: 's1', tool: 'claude', startedAt: '2026-12-23T10:00:00Z', root: '/r' };

function setup(active = [session]) {
  const writes: [string, string][] = [];
  const audits: unknown[] = [];
  const call = terminalAiRemote({
    sessions: () => active,
    screen: () => ['> hola'],
    write: (id, d) => writes.push([id, d]),
    audit: (_s, e) => audits.push(e),
  });
  return { call, writes, audits };
}

test('solo escribe en una terminal con IA activa', async () => {
  const { call, writes } = setup();
  await assert.rejects(call('terminalAiSend', ['otra', { text: 'rm -rf /' }], 'Tel'));
  await assert.rejects(setup([]).call('terminalAiScreen', ['p1'], 'Tel'));
  assert.equal(writes.length, 0);
});

test('envía texto limpio + Enter y lo audita', async () => {
  const { call, writes, audits } = setup();
  await call('terminalAiSend', ['p1', { text: 'arregla\nel login\x1b[2J' }], 'Mi teléfono');
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(writes, [['p1', 'arregla el login[2J'], ['p1', '\r']]);
  assert.deepEqual(audits, [{ text: 'arregla el login[2J', phone: 'Mi teléfono' }]);
});

test('teclas: solo las permitidas', async () => {
  const { call, writes } = setup();
  await call('terminalAiSend', ['p1', { key: 'esc' }], 'Tel');
  await assert.rejects(call('terminalAiSend', ['p1', { key: 'ctrl-c' }], 'Tel'));
  assert.deepEqual(writes, [['p1', '\x1b']]);
  assert.equal(sanitizeAiText(42), '');
  assert.deepEqual(await call('terminalAiScreen', ['p1'], 'Tel'), { ptyId: 'p1', tool: 'claude', startedAt: session.startedAt, lines: ['> hola'] });
});
