import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AuditLog, auditFile, buildHistoryTimeline, loadProject } from '@guardian/core';
import { AiSessionWatcher, type AiSessionEvent } from '../src/ai-sessions.js';

const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('vigilante: claude dentro de una pestaña abre y cierra una sesión auditada', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-watch-'));
  cpSync(join(import.meta.dirname, '..', '..', '..', 'libs', 'guardian-core', 'example-project'), root, { recursive: true });
  sh(root, 'init', '-q', '-b', 'main');
  sh(root, 'config', 'user.email', 'a@x');
  sh(root, 'config', 'user.name', 'A');
  writeFileSync(join(root, 'app.ts'), 'export const x = 1;\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-qm', 'inicio');

  let procs = [
    { pid: 100, ppid: 1, command: '/bin/zsh -l' },
    { pid: 101, ppid: 100, command: 'node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js' },
    { pid: 102, ppid: 101, command: 'npm test' },
  ];
  const events: AiSessionEvent[] = [];
  let fail = false;
  const w = new AiSessionWatcher({
    // Dos pestañas «ven» la misma IA (p. ej. una pestaña vieja que quedó viva): debe contar una vez.
    listPtys: () => [{ id: 'tab-1', pid: 100, cwd: root }, { id: 'tab-2', pid: 100, cwd: root }],
    loadProject: (r) => loadProject(r),
    notify: (e) => events.push(e),
    processes: async () => (fail ? null : procs),
    progressMs: 0,
  });

  await w.tick();
  assert.deepEqual(events.filter((e) => e.phase === 'start').map((e) => e.tool), ['Claude Code']);
  assert.equal(w.sessions().length, 1);
  await w.tick();
  assert.equal(events.filter((e) => e.phase === 'start').length, 1, 'mientras sigue corriendo no se repite');

  // ps falla o tarda: la sesión NO se cierra.
  fail = true;
  await w.tick();
  fail = false;
  assert.equal(w.sessions().length, 1, 'un ps fallido no cierra la sesión');

  // Avance en vivo con los archivos cambiados.
  writeFileSync(join(root, 'app.ts'), 'export const x = 2;\n');
  await w.tick();
  const prog = events.find((e) => e.phase === 'progress');
  assert.deepEqual(prog?.paths, ['app.ts']);

  // Claude termina: se confirma en 3 revisiones seguidas antes de cerrar.
  procs = [{ pid: 100, ppid: 1, command: '/bin/zsh -l' }];
  await w.tick();
  await w.tick();
  assert.equal(w.sessions().length, 1, 'aún no: falta confirmar');
  await w.tick();
  const end = events.find((e) => e.phase === 'end');
  assert.equal(end?.files, 1);
  assert.deepEqual(end?.paths, ['app.ts']);
  assert.equal(w.sessions().length, 0);
  assert.equal(events.filter((e) => e.phase === 'start').length, 1, 'una sola sesión aunque dos pestañas la vieran');

  const t = buildHistoryTimeline(new AuditLog(auditFile(root)).readAll(), [], []).tasks.find((x) => x.source === 'terminal');
  assert.deepEqual(t?.files.map((f) => f.file), ['app.ts']);
});

test('vigilante: al cerrar Guardian se registran las sesiones abiertas', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-watch2-'));
  cpSync(join(import.meta.dirname, '..', '..', '..', 'libs', 'guardian-core', 'example-project'), root, { recursive: true });
  const events: AiSessionEvent[] = [];
  const w = new AiSessionWatcher({
    listPtys: () => [{ id: 't', pid: 5, cwd: root }],
    loadProject: (r) => loadProject(r),
    notify: (e) => events.push(e),
    processes: async () => [{ pid: 6, ppid: 5, command: 'codex' }],
  });
  await w.tick();
  w.finishAll();
  assert.deepEqual(events.map((e) => e.phase), ['start', 'end']);
});
