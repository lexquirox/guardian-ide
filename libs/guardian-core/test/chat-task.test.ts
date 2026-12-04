import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addChatTask, getChat, initProject, listChats, loadProject, updateChatTask } from '../src/core/index.js';

test('Nueva tarea y chat: la tarea queda en la conversación y se anota cómo terminó', () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-task-'));
  writeFileSync(join(root, 'package.json'), '{"name":"x"}');
  initProject(root);
  const p = loadProject(root);
  const s = addChatTask(p, { task: '## Agregar captcha\nAplicar Turnstile al registro.', jobId: 'job-1' });
  assert.equal(s.title, 'Agregar captcha');
  assert.equal(s.messages.length, 2);
  assert.equal(s.messages[0]!.task?.status, 'enviada');
  // Segunda tarea en la misma conversación.
  const s2 = addChatTask(p, { chatId: s.id, task: 'Otra tarea pequeña', jobId: 'job-2' });
  assert.equal(s2.id, s.id);
  assert.equal(s2.messages.length, 4);
  const done = updateChatTask(p, { chatId: s.id, jobId: 'job-1', status: 'propuesta', taskId: 't-123' });
  const reply = done.messages[1]!;
  assert.equal(reply.task?.status, 'propuesta');
  assert.equal(reply.task?.taskId, 't-123');
  assert.match(reply.content, /Propuesta lista/);
  updateChatTask(p, { chatId: s.id, jobId: 'job-2', status: 'rechazada', detail: '[SEC-1] falta validación' });
  assert.match(getChat(p, s.id).messages[3]!.content, /SEC-1/);
  assert.equal(listChats(p).length, 1);
  assert.throws(() => addChatTask(p, { task: ' ' }), /vacía/);
});
