import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pruneChats } from '../src/core/chat.js';

test('conversaciones: se guardan 5 días; lo abierto se conserva', () => {
  const r = mkdtempSync(join(tmpdir(), 'chat-'));
  const dir = join(r, '.guardian/chat');
  mkdirSync(dir, { recursive: true });
  const now = Date.parse('2026-12-15T12:00:00Z');
  const day = (d: number) => new Date(now - d * 86_400_000).toISOString();
  const a = '11111111-1111-1111-1111-111111111111', b = '22222222-2222-2222-2222-222222222222';
  writeFileSync(join(dir, a + '.json'), JSON.stringify({ id: a, title: 'vieja', createdAt: day(9), updatedAt: day(8), messages: [{ role: 'user', content: 'x', at: day(9) }] }));
  writeFileSync(join(dir, b + '.json'), JSON.stringify({ id: b, title: 'mixta', createdAt: day(9), updatedAt: day(0), providerSession: 's', messages: [
    { role: 'user', content: 'vieja', at: day(9) },
    { role: 'assistant', content: 'abierta', at: day(7), task: { title: 't', status: 'propuesta' } },
    { role: 'user', content: 'hoy', at: day(0) },
  ] }));
  const res = pruneChats(r, 5, now);
  assert.deepEqual(res, { removedChats: 1, removedMessages: 2 });
  assert.equal(existsSync(join(dir, a + '.json')), false);
  const s = JSON.parse(readFileSync(join(dir, b + '.json'), 'utf8'));
  assert.deepEqual(s.messages.map((m: { content: string }) => m.content), ['abierta', 'hoy']);
  assert.equal(s.providerSession, undefined);
});
