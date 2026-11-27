import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatApplyError, applyChatBlock, applyProposal, applyReplacements, blockTarget, chatCodeBlocks, decide, listPending, loadProject, reviewChatReply, sendChat, type LlmProvider } from '../src/core/index.js';

/**
 * «Aplicar tal cual» desde el chat: el bloque se convierte en propuesta SIN volver a llamar
 * a la IA, pasa por las mismas validaciones y espera aprobación. Los fragmentos no se aplican.
 */

const FILE = 'src/utils/format.ts';
const ORIGINAL = "export function money(n: number): string {\n  return String(n);\n}\n\nexport const SEP = ',';\n";

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-chat-apply-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  mkdirSync(join(dir, 'src/utils'), { recursive: true });
  writeFileSync(join(dir, FILE), ORIGINAL);
  return loadProject(dir);
}

const CONTROLS = [
  '- SEC-INPUT: el monto llega validado como number por el DTO del endpoint',
  '- SEC-ERRORS: la función no lanza errores hacia el cliente',
  '- SEC-SECRETS: el archivo no usa ni expone ningún secreto',
];

function reply(block: string, controls = CONTROLS): string {
  return ['## Resumen', 'Formatear montos con dos decimales.', '', '## Controles y reglas', ...controls, '', '## Riesgos', '- Redondeo inesperado → toFixed(2) es determinista', '', '```ts', block, '```', '', `Controles: ${controls.map((c) => /(SEC-[A-Z]+)/.exec(c)![1]).join(', ')}`].join('\n');
}

const REPLACE = ['// archivo: src/utils/format.ts (reemplazar)', '<<<<<<< ANTES', '  return String(n);', '=======', '  return n.toFixed(2);', '>>>>>>> DESPUÉS'].join('\n');

/** Crea la conversación con una respuesta fija y cuenta las llamadas a la IA. */
async function chatWith(p: ReturnType<typeof project>, text: string) {
  let calls = 0;
  const provider: LlmProvider = { complete: async () => (calls++, text) };
  const r = await sendChat(p, provider, { text: 'Formatea los montos', context: { file: FILE } });
  return { chatId: r.session.id, at: r.reply.at, review: r.reply.review, calls: () => calls };
}

test('chat tal cual: un bloque (reemplazar) se vuelve propuesta sin IA y se aplica exacto', async () => {
  const p = project();
  const c = await chatWith(p, reply(REPLACE));
  assert.equal(c.review?.blocks[0]?.violations.length, 0, JSON.stringify(c.review?.blocks));
  const before = c.calls();

  const r = applyChatBlock(p, { chatId: c.chatId, at: c.at, block: 0 });
  assert.equal(r.status, 'pending_approval', JSON.stringify((r as { violations?: unknown }).violations));
  assert.equal(c.calls(), before, 'no se volvió a llamar a la IA');
  assert.equal(r.mode, 'reemplazar');

  const rec = listPending(p.root).find((x) => x.taskId === r.taskId)!;
  assert.equal(rec.source, 'chat');
  assert.equal(rec.proposal.changes[0]!.content, ORIGINAL.replace('String(n)', 'n.toFixed(2)'), 'el resto del archivo queda intacto');
  assert.ok(rec.proposal.securityChecklist.some((x) => x.control === 'SEC-INPUT' && /validado/.test(x.evidence)));
  assert.equal(rec.proposal.securityRisks[0]?.risk, 'Redondeo inesperado');

  decide(p.root, r.taskId, 'approved');
  await applyProposal(p, r.taskId);
  assert.equal(readFileSync(join(p.root, FILE), 'utf8'), ORIGINAL.replace('String(n)', 'n.toFixed(2)'));
});

test('chat tal cual: (completo) crea el archivo entero', async () => {
  const p = project();
  const block = "// archivo: src/utils/dates.ts (completo)\nexport const iso = (d: Date): string => d.toISOString();";
  const c = await chatWith(p, reply(block));
  const r = applyChatBlock(p, { chatId: c.chatId, at: c.at, block: 0 });
  assert.equal(r.status, 'pending_approval', JSON.stringify((r as { violations?: unknown }).violations));
  const rec = listPending(p.root).find((x) => x.taskId === r.taskId)!;
  assert.equal(rec.proposal.changes[0]!.action, 'create');
  assert.equal(rec.proposal.changes[0]!.content, 'export const iso = (d: Date): string => d.toISOString();\n', 'sin la línea del encabezado');
});

test('chat tal cual: un fragmento sin modo no se aplica (borraría el resto del archivo)', async () => {
  const p = project();
  const c = await chatWith(p, reply('// archivo: src/utils/format.ts\n  return n.toFixed(2);'));
  assert.throws(() => applyChatBlock(p, { chatId: c.chatId, at: c.at, block: 0 }), (e: unknown) => e instanceof ChatApplyError && e.reason === 'fragmento');
  assert.equal(readFileSync(join(p.root, FILE), 'utf8'), ORIGINAL);
});

test('chat tal cual: si el texto ANTES no está (o se repite), el chat lo corrige y no se aplica', async () => {
  const p = project();
  const wrong = REPLACE.replace('  return String(n);', '  return Number(n);');
  const c = await chatWith(p, reply(wrong));
  assert.ok(c.review?.blocks[0]?.violations.some((v) => v.code === 'chat:no-aplicable'), 'la revisión del chat lo marca');
  assert.throws(() => applyChatBlock(p, { chatId: c.chatId, at: c.at, block: 0 }), (e: unknown) => e instanceof ChatApplyError && e.reason === 'reemplazo');
  assert.throws(() => applyReplacements('a\na\n', '<<<<<<< ANTES\na\n=======\nb\n>>>>>>> DESPUÉS'), /aparece 2 veces/);
});

test('chat tal cual: un ⚠ del chat o un control sin evaluar impiden aplicarlo', async () => {
  const p = project();
  const warned = await chatWith(p, reply(REPLACE, [...CONTROLS.slice(0, 2), '- ⚠ SEC-SECRETS: falta mover la clave al vault']));
  assert.throws(() => applyChatBlock(p, { chatId: warned.chatId, at: warned.at, block: 0 }), (e: unknown) => e instanceof ChatApplyError && e.reason === 'riesgo');

  const missing = await chatWith(p, reply(REPLACE, CONTROLS.slice(0, 2)));
  const r = applyChatBlock(p, { chatId: missing.chatId, at: missing.at, block: 0 });
  assert.equal(r.status, 'rejected_by_guardian');
  assert.ok((r as { violations: { code: string }[] }).violations.some((v) => v.code === 'control-sin-evaluar'));
});

test('chat tal cual: encabezados en varios lenguajes', () => {
  assert.deepEqual(blockTarget('<!-- archivo: src/app/a.html (completo) -->\n<p>x</p>'), { file: 'src/app/a.html', mode: 'completo', body: '<p>x</p>' });
  assert.equal(blockTarget('# archivo: scripts/x.py (reemplazar)\n').mode, 'reemplazar');
  assert.equal(blockTarget('// archivo: a.ts (ejemplo)\nx').mode, 'ejemplo');
  assert.equal(blockTarget('const x = 1;').mode, 'fragmento');
});

test('la revisión del chat numera los bloques igual que «Aplicar tal cual» (bloque sin salto tras el lenguaje)', () => {
  const p = project();
  const text = ['Primero instala:', '```bash npm i zod```', 'Luego:', '```ts', `// archivo: ${FILE} (completo)`, "export const KEY = 'sk_" + "live_abcdefghijklmnopqrstuvwx';", '```'].join('\n');
  const blocks = chatCodeBlocks(text);
  assert.equal(blocks.length, 2);
  const review = reviewChatReply(p, text);
  const ts = review.blocks.find((b) => b.file === FILE);
  assert.ok(ts, 'el bloque con archivo se revisa');
  assert.equal(ts.index, 1, 'mismo número que en la pantalla y al aplicar');
  assert.equal(blocks[ts.index]!.lang, 'ts');
});
