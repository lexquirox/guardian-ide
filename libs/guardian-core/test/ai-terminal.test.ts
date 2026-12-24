import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  addChatTerminalSession,
  getChat,
  AuditLog,
  auditFile,
  buildHistoryTimeline,
  claudePromptsBetween,
  detectAiCli,
  diffSnapshots,
  finishAiSession,
  loadProject,
  recordAiSessionStart,
  shortCommand,
  snapshotTree,
  type AiTerminalSession,
} from '../src/core/index.js';

/** Clave de ejemplo pública de AWS, armada por partes para que no aparezca literal en el código. */
const FAKE_AWS_KEY = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');

const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-aiterm-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 'a@x');
  sh(dir, 'config', 'user.name', 'A');
  writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'viejo.ts'), 'export const viejo = 1;\n');
  writeFileSync(join(dir, 'src', 'pedidos.ts'), 'export const a = 1;\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'inicio');
  return dir;
}

test('terminal con IA: reconoce las IAs de línea de comandos y no los procesos de Guardian', () => {
  assert.equal(detectAiCli('claude')?.id, 'claude');
  assert.equal(detectAiCli('node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume')?.id, 'claude');
  assert.equal(detectAiCli('/opt/homebrew/bin/codex exec "arregla"')?.id, 'codex');
  assert.equal(detectAiCli('gemini')?.name, 'Gemini CLI');
  assert.equal(detectAiCli('ollama run qwen2.5-coder')?.id, 'ollama');
  assert.equal(detectAiCli('ollama serve'), null);
  assert.equal(detectAiCli('/Applications/Guardian.app/Contents/MacOS/Guardian Helper claude'), null);
  assert.equal(detectAiCli('vim claude.md'), null);
  assert.equal(detectAiCli('grep claude'), null);
  assert.equal(shortCommand('node /usr/lib/@anthropic-ai/claude-code/cli.js --resume'), 'cli.js --resume');
});

test('terminal con IA: la foto no toca el índice ni los archivos y ve lo no versionado', () => {
  const dir = repo();
  writeFileSync(join(dir, 'src', 'pedidos.ts'), 'export const a = 2;\n');
  sh(dir, 'add', 'src/pedidos.ts');
  const indexBefore = sh(dir, 'diff', '--cached', '--name-only');
  const a = snapshotTree(dir);
  writeFileSync(join(dir, 'nuevo.txt'), 'hola\n');
  const b = snapshotTree(dir);
  assert.equal(sh(dir, 'diff', '--cached', '--name-only'), indexBefore, 'el índice de la persona sigue igual');
  assert.equal(sh(dir, 'status', '--porcelain'), 'M  src/pedidos.ts\n?? nuevo.txt'.replace('\n', '\n'));
  assert.deepEqual(diffSnapshots(dir, a, b).files.map((f) => [f.path, f.action]), [['nuevo.txt', 'create']]);
});

test('terminal con IA: sesión completa queda auditada, revisada y en el historial', () => {
  const dir = repo();
  const home = mkdtempSync(join(tmpdir(), 'guardian-home-'));
  const start = new Date();
  const s: AiTerminalSession = { id: 'ai-1', tool: { id: 'claude', name: 'Claude Code' }, root: dir, command: 'claude', startedAt: start.toISOString(), before: snapshotTree(dir, start) };
  recordAiSessionStart(s);

  // La «IA» trabaja: crea, modifica, borra, renombra, planta un secreto y hace un commit.
  writeFileSync(join(dir, 'src', 'pedidos.ts'), 'export const a = 1;\nexport const b = 2;\n');
  writeFileSync(join(dir, 'src', 'config.ts'), `export const key = "${FAKE_AWS_KEY}";\n`);
  rmSync(join(dir, 'src', 'viejo.ts'));
  sh(dir, 'add', 'src/pedidos.ts');
  sh(dir, 'commit', '-qm', 'pedidos: segundo campo');

  // Registro local de Claude Code con lo que la persona pidió (y ruido que no debe entrar).
  const at = new Date(start.getTime() + 1000).toISOString();
  const proj = join(home, '.claude', 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(proj, { recursive: true });
  writeFileSync(
    join(proj, 's.jsonl'),
    [
      { type: 'user', timestamp: at, message: { role: 'user', content: 'Agrega el campo b a pedidos' } },
      { type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } },
      { type: 'user', timestamp: at, message: { role: 'user', content: `<command-name>/clear</command-name>` } },
      { type: 'assistant', timestamp: at, message: { role: 'assistant', content: 'Listo' } },
      { type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'text', text: `usa la clave ${FAKE_AWS_KEY}` }] } },
    ]
      .map((r) => JSON.stringify(r))
      .join('\n'),
  );

  const end = new Date(start.getTime() + 5000);
  const r = finishAiSession(s, loadProject(dir), end, home);
  assert.ok(!r.changes!.files.some((f) => f.path.startsWith('.guardian/audit')), 'la auditoría de Guardian no cuenta como cambio de la IA');
  assert.deepEqual(r.changes!.files.map((f) => [f.path, f.action]).sort(), [['src/config.ts', 'create'], ['src/pedidos.ts', 'modify'], ['src/viejo.ts', 'delete']]);
  assert.equal(r.changes!.files.find((f) => f.path === 'src/pedidos.ts')!.added, 1);
  assert.deepEqual(r.changes!.commits.map((c) => c.subject), ['pedidos: segundo campo']);
  assert.ok(r.violations.some((v) => v.code === 'secreto-detectado' && v.file === 'src/config.ts'), 'Guardian detecta el secreto que dejó la IA');
  assert.equal(r.prompts.length, 2);
  assert.equal(r.prompts[0], 'Agrega el campo b a pedidos');
  assert.ok(!r.prompts[1]!.includes(FAKE_AWS_KEY), 'el secreto escrito en el chat se tapa');

  // Auditoría encadenada válida y legible en el historial.
  const log = new AuditLog(auditFile(dir));
  assert.equal(log.verify().ok, true);
  const entries = log.readAll().filter((e) => e.type === 'terminal.ai-session');
  assert.deepEqual(entries.map((e) => (e.data as { phase: string }).phase), ['start', 'end']);
  assert.ok(!readFileSync(auditFile(dir), 'utf8').includes(FAKE_AWS_KEY), 'la auditoría no guarda el secreto');

  const h = buildHistoryTimeline(log.readAll(), [], []);
  const t = h.tasks.find((x) => x.taskId === 'ai-1')!;
  assert.equal(t.source, 'terminal');
  assert.equal(t.outcome, 'applied');
  assert.match(t.title, /^Claude Code: Agrega el campo b/);
  assert.equal(t.files.length, 3);
  assert.ok(t.steps.some((st) => st.actor === 'ia' && /commit/.test(st.title)));
  assert.ok(t.steps.some((st) => st.actor === 'guardian' && st.tone === 'bad'));
  assert.ok(t.findings?.length);

  // Entra en la conversación: lo que se pidió y el resumen de Guardian, una sola vez.
  const chat = addChatTerminalSession(loadProject(dir), { sessionId: 'ai-1' })!;
  assert.equal(chat.messages.length, 2);
  assert.match(chat.messages[0]!.content, /Agrega el campo b a pedidos/);
  assert.match(chat.messages[1]!.content, /Cambió 3 archivo/);
  assert.match(chat.messages[1]!.content, /Guardian encontró/);
  assert.equal(chat.messages[1]!.terminal?.findings, r.violations.length);
  assert.ok(!JSON.stringify(chat).includes(FAKE_AWS_KEY));
  const again = addChatTerminalSession(loadProject(dir), { chatId: chat.id, sessionId: 'ai-1' })!;
  assert.equal(again.messages.length, 2, 'no se repite');
  assert.equal(getChat(loadProject(dir), chat.id).messages.length, 2);
});

test('terminal con IA: sin Git se registra igual, sin comparar', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-sin-git-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  const s: AiTerminalSession = { id: 'ai-2', tool: { id: 'codex', name: 'OpenAI Codex' }, root: dir, command: 'codex', startedAt: new Date().toISOString(), before: null };
  recordAiSessionStart(s);
  const r = finishAiSession(s, loadProject(dir));
  assert.equal(r.changes, null);
  const t = buildHistoryTimeline(new AuditLog(auditFile(dir)).readAll(), [], []).tasks.find((x) => x.taskId === 'ai-2')!;
  assert.ok(t.steps.some((st) => st.tone === 'warn' && /Sin Git/.test(st.title)));
});

test('terminal con IA: la foto funciona con la carpeta de auditoría en .gitignore', () => {
  const dir = repo();
  writeFileSync(join(dir, '.gitignore'), 'node_modules\n.guardian/audit\n');
  mkdirSync(join(dir, '.guardian', 'audit'), { recursive: true });
  writeFileSync(join(dir, '.guardian', 'audit', 'audit.jsonl'), '{}\n');
  const a = snapshotTree(dir);
  writeFileSync(join(dir, 'src', 'pedidos.ts'), 'export const a = 3;\n');
  assert.deepEqual(diffSnapshots(dir, a, snapshotTree(dir)).files.map((f) => f.path), ['src/pedidos.ts']);
});

test('conversación activa: compartida entre dispositivos y la más reciente por defecto', async () => {
  const { getCurrentChat, setCurrentChat } = await import('../src/core/index.js');
  const dir = repo();
  const p = loadProject(dir);
  assert.deepEqual(getCurrentChat(p), { id: null, updatedAt: null });
  const s = finishAiSession({ id: 'ai-9', tool: { id: 'claude', name: 'Claude Code' }, root: dir, command: 'claude', startedAt: new Date().toISOString(), before: snapshotTree(dir) }, p);
  void s;
  writeFileSync(join(dir, 'src', 'pedidos.ts'), 'export const a = 9;\n');
  const a = addChatTerminalSession(p, { sessionId: 'ai-9' })!;
  assert.equal(getCurrentChat(p).id, a.id, 'sin elección: la más reciente');
  setCurrentChat(p, a.id);
  assert.equal(getCurrentChat(p).id, a.id);
  assert.throws(() => setCurrentChat(p, '00000000-0000-0000-0000-000000000000'), /no existe/);
});

test('addChatTerminalMessage guarda el mensaje para la IA de la terminal en la conversación', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { addChatTerminalMessage, addChatTerminalSession, getChat } = await import('../src/core/chat.ts');
  const root = mkdtempSync(join(tmpdir(), 'g-chat-'));
  const project = { root } as never;
  const s = addChatTerminalMessage(project, { sessionId: 'terminal-claude-abc123', tool: 'claude', text: 'agrega pruebas\nal login', from: 'Mi teléfono' });
  assert.equal(s.messages.length, 1);
  assert.match(s.messages[0]!.content, /^Para claude \(terminal\) · desde Mi teléfono: agrega pruebas al login$/);
  assert.equal(s.messages[0]!.terminal?.sessionId, 'terminal-claude-abc123');
  const again = addChatTerminalMessage(project, { chatId: s.id, sessionId: 'terminal-claude-abc123', tool: 'claude', text: 'y documenta' });
  assert.equal(getChat(project, again.id).messages.length, 2);
  assert.throws(() => addChatTerminalMessage(project, { sessionId: 'terminal-claude-abc123', tool: 'claude', text: '   ' }));
  // Al terminar la sesión, su resumen entra igual aunque ya le hayas escrito desde el chat.
  const { AuditLog } = await import('../src/core/audit.ts');
  const { auditFile } = await import('../src/core/config.ts');
  new AuditLog(auditFile(root)).append('terminal.ai-session', 'terminal-claude-abc123', { phase: 'end', toolName: 'claude', files: [{ path: 'a.ts', action: 'modify' }], prompts: ['x'] });
  const withEnd = addChatTerminalSession(project, { chatId: s.id, sessionId: 'terminal-claude-abc123' });
  assert.equal(withEnd?.messages.length, 3);
  assert.equal(withEnd?.messages.at(-1)?.role, 'assistant');
});
