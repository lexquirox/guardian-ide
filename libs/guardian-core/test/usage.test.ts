import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AnthropicProvider } from '../src/adapters/anthropic.js';
import { cliUsage } from '../src/adapters/claude-code.js';
import { OpenAICompatibleProvider } from '../src/adapters/openai-compatible.js';
import {
  auditFile,
  buildHistoryTimeline,
  listPending,
  loadProject,
  priceCall,
  runInLane,
  runTask,
  sendChat,
  usageCsv,
  usageForTask,
  usageReport,
  type LlmCallUsage,
  type LlmProvider,
} from '../src/core/index.js';

/**
 * Consumo de la IA: cada llamada queda en la auditoría con sus tokens y su costo,
 * y el informe suma por día, tipo, modelo y tarea.
 */

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-usage-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

const CHECK = [
  { control: 'SEC-INPUT', status: 'cumple', evidence: 'Sin entradas externas en esta prueba' },
  { control: 'SEC-ERRORS', status: 'cumple', evidence: 'Sin manejo de errores en esta prueba' },
  { control: 'SEC-SECRETS', status: 'cumple', evidence: 'Sin secretos en el código de prueba' },
];
const PROPOSAL = JSON.stringify({
  plan: 'Agregar una utilidad pequeña para la prueba de consumo',
  reasoning: 'Validar que Guardian registra tokens y costo de cada llamada',
  businessImpact: 'Ninguno; prueba automatizada',
  rulesAffected: [],
  securityRisks: [{ risk: 'Ninguno relevante', mitigation: 'No aplica a la prueba' }],
  changes: [{ file: 'src/utils/uno.ts', action: 'create', content: 'export const uno = 1;\n', explanation: 'archivo de prueba' }],
  tests: [],
  securityChecklist: CHECK,
  requiresApproval: false,
});

const OPUS: LlmCallUsage = { provider: 'anthropic', model: 'claude-opus-5-5', inputTokens: 100_000, outputTokens: 10_000 };

/** Proveedor de prueba: responde lo que le digas e informa tokens como uno real. */
function metered(replies: string[], usage: LlmCallUsage = OPUS): LlmProvider {
  let i = 0;
  return {
    complete: async (req) => {
      req.onUsage?.(usage);
      return replies[Math.min(i++, replies.length - 1)]!;
    },
  };
}

test('tarifas: la del proveedor manda, luego la tuya, luego la tabla; sin tarifa no se inventa', () => {
  // Opus 5.5: 100k × $4/M + 10k × $20/M = $0.40 + $0.20
  assert.deepEqual(priceCall(OPUS), { costUsd: 0.6, costSource: 'tarifa', rate: { input: 4, output: 20, cacheRead: 0.2 } });
  assert.equal(priceCall({ ...OPUS, model: 'claude-opus-5-5[1m]' }).costUsd, 0.6, 'variantes del id usan la misma tarifa');
  assert.equal(priceCall({ ...OPUS, costUsd: 1.23 }).costUsd, 1.23);
  assert.equal(priceCall({ ...OPUS, costUsd: 1.23 }).costSource, 'proveedor');
  const own = priceCall(OPUS, { prices: { 'claude-opus-5-5': { input: 1, output: 1 } } });
  assert.equal(own.costUsd, 0.11);
  assert.equal(own.costSource, 'tarifa-propia');
  assert.deepEqual(priceCall({ provider: 'ollama', model: 'llama3.1', inputTokens: 5, outputTokens: 5 }), { costUsd: null, costSource: 'sin-tarifa' });
  // Haiku 5.5: más de 100k tokens de entrada usa la tarifa larga ($0.50 / $2.50).
  assert.equal(priceCall({ provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 200_000, outputTokens: 0 }).costUsd, 0.1);
  assert.equal(priceCall({ provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 50_000, outputTokens: 0 }).costUsd, 0.005);
  // La caché se cobra aparte (lectura más barata).
  assert.equal(priceCall({ provider: 'anthropic', model: 'claude-sonnet-5-5', inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000 }).costUsd, 0.1);
});

test('tarea: cada intento queda en la auditoría y la propuesta guarda lo que costó', async () => {
  const p = project();
  // Primer intento inválido (Guardian lo rechaza y pide corregir), segundo válido: 2 llamadas.
  const r = await runInLane({ title: 'Agregar utilidad uno', source: 'tarea' }, () => runTask(p, metered(['no es json', PROPOSAL]), 'Agrega la utilidad uno', []));
  assert.equal(r.status, 'pending_approval', JSON.stringify((r as { violations?: unknown }).violations));

  const rec = listPending(p.root).find((x) => x.taskId === r.taskId)!;
  assert.equal(rec.usage?.calls, 2);
  assert.equal(rec.usage?.inputTokens, 200_000);
  assert.equal(rec.usage?.costUsd, 1.2);
  assert.deepEqual(usageForTask(p.root, r.taskId), rec.usage);

  const rep = usageReport(p.root);
  assert.equal(rep.totals.calls, 2);
  assert.equal(rep.totals.costUsd, 1.2);
  assert.equal(rep.byKind[0]!.key, 'tarea');
  assert.equal(rep.byTask[0]!.label, 'Agregar utilidad uno');
  assert.equal(rep.byModel[0]!.label, 'claude-opus-5-5 (anthropic)');
  assert.deepEqual(rep.items.map((i) => i.attempt), [2, 1], 'más reciente primero');
  assert.equal(rep.integrity.ok, true);

  // El Historial muestra los tokens de cada intento.
  const tl = buildHistoryTimeline(readFileSync(auditFile(p.root), 'utf8').trim().split('\n').map((l) => JSON.parse(l)), p.rules, p.policy.securityControls);
  const t = tl.tasks.find((x) => x.taskId === r.taskId)!;
  assert.equal(t.usage?.calls, 2);
  assert.match(t.steps.find((s) => s.title.startsWith('Respondió (intento 1)'))!.detail ?? '', /110\.000 tokens .* US\$ 0,6000/);
});

test('chat: las llamadas se registran como «chat» y el CSV sirve para contabilidad', async () => {
  const p = project();
  await sendChat(p, metered(['Hola, ¿en qué te ayudo?'], { provider: 'openai', model: 'gpt-x', inputTokens: 1200, outputTokens: 80 }), { text: '=SUMA(A1)' });
  const rep = usageReport(p.root);
  assert.equal(rep.byKind[0]!.key, 'chat');
  assert.equal(rep.totals.unpriced, 1, 'modelo sin tarifa: se cuenta pero no se inventa el monto');
  assert.equal(rep.byTask[0]!.label, '=SUMA(A1)');
  const csv = usageCsv(p.root).trim().split('\n');
  assert.equal(csv.length, 2);
  assert.match(csv[0]!, /^fecha,tipo,titulo/);
  assert.match(csv[1]!, /,chat,'=SUMA\(A1\),/, 'una hoja de cálculo no lo ejecuta como fórmula');
});

test('CSV y auditoría: sin fórmulas disfrazadas de número ni secretos en el título', async () => {
  const p = project();
  const key = 'sk-ant-' + 'a'.repeat(30);
  await sendChat(p, metered(['ok']), { text: `usa esta clave ${key}` });
  await runInLane({ title: "-2+3+cmd|' /C calc'!A0", source: 'automatizacion' }, () => runTask(p, metered([PROPOSAL]), 'Agrega la utilidad uno', []));
  const audit = readFileSync(auditFile(p.root), 'utf8');
  assert.ok(!audit.includes(key), 'la clave no queda en la auditoría');
  const csv = usageCsv(p.root);
  assert.ok(!csv.includes(key), 'ni en el CSV');
  assert.match(csv, /\[REDACTED:anthropic-key\]/);
  assert.match(csv, /,automatizacion,'-2\+3\+cmd/, 'empieza con número pero es fórmula: se protege');
  assert.match(csv, /,0\.6,/, 'los números de verdad siguen siendo números');
});

test('auditoría: si alguien cambia un monto, la verificación lo detecta', async () => {
  const p = project();
  await runInLane({ title: 'Tarea', source: 'tarea' }, () => runTask(p, metered([PROPOSAL]), 'Agrega la utilidad uno', []));
  const file = auditFile(p.root);
  writeFileSync(file, readFileSync(file, 'utf8').replace('"costUsd":0.6', '"costUsd":0.01'));
  const rep = usageReport(p.root);
  assert.equal(rep.totals.costUsd, 0.01);
  assert.equal(rep.integrity.ok, false);
});

test('presupuesto mensual: cuánto llevas este mes', async () => {
  const p = project();
  await runInLane({ title: 'Tarea', source: 'automatizacion', ref: 'cadena-1' }, () => runTask(p, metered([PROPOSAL]), 'Agrega la utilidad uno', []));
  const rep = usageReport(p.root, { budget: 2 });
  assert.equal(rep.budget?.spentUsd, 0.6);
  assert.equal(rep.budget?.pct, 30);
  assert.equal(rep.items[0]!.ref, 'cadena-1');
  assert.equal(rep.items[0]!.kind, 'automatizacion');
});

test('adaptadores: leen los tokens de cada API', async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 7, cache_creation_input_tokens: 2 } }))) as typeof fetch;
    let got: LlmCallUsage | undefined;
    await new AnthropicProvider(async () => 'k', 'claude-sonnet-5-5', 100).complete({ system: 's', messages: [{ role: 'user', content: 'x' }], onUsage: (u) => (got = u) });
    assert.deepEqual(got, { provider: 'anthropic', model: 'claude-sonnet-5-5', inputTokens: 10, outputTokens: 3, cacheReadTokens: 7, cacheWriteTokens: 2 });

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ model: 'gpt-x', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 50, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 20 } } }))) as typeof fetch;
    await new OpenAICompatibleProvider({ baseUrl: 'https://api.example.com/v1', model: 'gpt-x', maxTokens: 10, providerId: 'openai' }).complete({ system: 's', messages: [{ role: 'user', content: 'x' }], onUsage: (u) => (got = u) });
    assert.deepEqual(got, { provider: 'openai', model: 'gpt-x', inputTokens: 30, outputTokens: 5, cacheReadTokens: 20 });
  } finally {
    globalThis.fetch = realFetch;
  }

  assert.deepEqual(
    cliUsage({ type: 'result', total_cost_usd: 0.05, modelUsage: { 'claude-haiku-5-5': { inputTokens: 1, outputTokens: 1 }, 'claude-opus-5-5': { inputTokens: 100, outputTokens: 40, cacheReadInputTokens: 9 } } }),
    { provider: 'claude-code', model: 'claude-opus-5-5', inputTokens: 101, outputTokens: 41, cacheReadTokens: 9, cacheWriteTokens: 0, costUsd: 0.05 },
  );
});
