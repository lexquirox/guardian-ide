import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  applyEdits,
  checkProposal,
  chooseModel,
  costSettings,
  duplicateOf,
  loadProject,
  mergePartialRetry,
  projectReader,
  recordUsage,
  runInLane,
  runTask,
  updateCostSettings,
  usageInsights,
  usageReport,
  worthRedispatch,
  type Chain,
  type LlmProvider,
  type LlmRequest,
} from '../src/core/index.js';

/**
 * Estrategia de costo: modelo por tipo de tarea, reintentos que reanudan la sesión y piden solo
 * lo corregido, ediciones en lugar de archivos completos, cortes de gasto y el análisis de Consumo.
 */

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-cost-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

const CHECK = [
  { control: 'SEC-INPUT', status: 'cumple', evidence: 'Sin entradas externas en esta prueba' },
  { control: 'SEC-ERRORS', status: 'cumple', evidence: 'Sin manejo de errores en esta prueba' },
  { control: 'SEC-SECRETS', status: 'cumple', evidence: 'Sin secretos en el código de prueba' },
];
const base = (changes: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    plan: 'Cambio pequeño para la prueba de costo',
    reasoning: 'Validar la estrategia de costo de Guardian',
    businessImpact: 'Ninguno; prueba automatizada',
    rulesAffected: [],
    securityRisks: [{ risk: 'Ninguno relevante', mitigation: 'No aplica a la prueba' }],
    changes,
    tests: [],
    securityChecklist: CHECK,
    requiresApproval: false,
    ...extra,
  });

const cfg = (strategy: 'calidad' | 'equilibrado' | 'ahorro', name: 'claude-code' | 'anthropic' | 'ollama' = 'claude-code', model = '') => ({
  provider: { name, model, maxTokens: 8000, keychainService: 'g', keychainAccount: 'a' },
  pipeline: { maxRetries: 2, strategy, workModel: '' },
});

test('modelo: las automatizaciones usan el de trabajo y suben al principal en el último intento', () => {
  assert.deepEqual(chooseModel(cfg('equilibrado'), 'automatizacion', 1, 3), { model: 'sonnet', reason: 'trabajo' });
  assert.deepEqual(chooseModel(cfg('equilibrado'), 'automatizacion', 3, 3), { reason: 'escalado' });
  // Lo que lanzas tú sigue en el principal.
  assert.deepEqual(chooseModel(cfg('equilibrado'), 'tarea', 1, 3), { reason: 'principal' });
  assert.deepEqual(chooseModel(cfg('ahorro'), 'tarea', 1, 3), { model: 'sonnet', reason: 'trabajo' });
  assert.deepEqual(chooseModel(cfg('calidad'), 'automatizacion', 1, 3), { reason: 'principal' });
  // Sin modelo de trabajo conocido (Ollama) o si el principal ya es el de trabajo: no se enruta.
  assert.deepEqual(chooseModel(cfg('ahorro', 'ollama'), 'automatizacion', 1, 3), { reason: 'principal' });
  assert.deepEqual(chooseModel(cfg('ahorro', 'anthropic', 'claude-sonnet-5-5'), 'automatizacion', 1, 3), { reason: 'principal' });
});

test('ediciones: buscar y reemplazar exacto y único', () => {
  assert.deepEqual(applyEdits('a\nb\nc\n', [{ find: 'b\n', replace: 'B\n' }]), { content: 'a\nB\nc\n' });
  assert.ok('error' in applyEdits('x x', [{ find: 'x', replace: 'y' }]), 'ambiguo');
  assert.ok('error' in applyEdits('abc', [{ find: 'zz', replace: 'y' }]), 'no existe');
});

test('propuesta: "edits" arma el archivo completo antes de los controles', () => {
  const p = project();
  mkdirSync(join(p.root, 'src/utils'), { recursive: true });
  writeFileSync(join(p.root, 'src/utils/dos.ts'), 'export const dos = 2;\nexport const tres = 3;\n');
  const ok = checkProposal(base([{ file: 'src/utils/dos.ts', action: 'modify', edits: [{ find: 'tres = 3', replace: 'tres = 33' }], explanation: 'cambia tres' }]), p.policy, p.rules, p.design, { readFile: projectReader(p.root) });
  assert.deepEqual(ok.violations, []);
  assert.equal(ok.proposal!.changes[0]!.content, 'export const dos = 2;\nexport const tres = 33;\n');
  assert.equal((ok.proposal!.changes[0] as { edits?: unknown }).edits, undefined, 'lo aprobado guarda el contenido final');
  // Lo que la edición agrega se revisa igual que un archivo completo.
  const bad = checkProposal(base([{ file: 'src/utils/dos.ts', action: 'modify', edits: [{ find: 'tres = 3', replace: 'tres = eval("3")' }], explanation: 'mete eval' }]), p.policy, p.rules, p.design, { readFile: projectReader(p.root) });
  assert.ok(bad.violations.some((v) => v.code.startsWith('patron-bloqueado')));
  const miss = checkProposal(base([{ file: 'src/utils/dos.ts', action: 'modify', edits: [{ find: 'cuatro', replace: 'x' }], explanation: 'no existe' }]), p.policy, p.rules, p.design, { readFile: projectReader(p.root) });
  assert.deepEqual(miss.violations.map((v) => v.code), ['edicion-no-aplica']);
});

test('reintento parcial: conserva los archivos que ya estaban bien', () => {
  const prev = base([
    { file: 'a.ts', action: 'create', content: 'A', explanation: 'archivo a' },
    { file: 'b.ts', action: 'create', content: 'mal', explanation: 'archivo b' },
  ]);
  const merged = JSON.parse(mergePartialRetry(prev, JSON.stringify({ partial: true, changes: [{ file: 'b.ts', action: 'create', content: 'bien', explanation: 'archivo b' }] })));
  assert.deepEqual(merged.changes.map((c: { file: string; content: string }) => `${c.file}=${c.content}`), ['a.ts=A', 'b.ts=bien']);
  assert.equal(merged.partial, undefined);
  assert.equal(merged.plan, 'Cambio pequeño para la prueba de costo');
  const dropped = JSON.parse(mergePartialRetry(prev, JSON.stringify({ partial: true, changes: [], removeFiles: ['a.ts'] })));
  assert.deepEqual(dropped.changes.map((c: { file: string }) => c.file), ['b.ts']);
  // Una respuesta completa no se toca.
  assert.equal(mergePartialRetry(prev, 'hola'), 'hola');
});

test('pipeline: el reintento reanuda la sesión, manda solo el motivo y acepta la respuesta parcial', async () => {
  const p = updateCostSettings(project(), { workModel: 'claude-haiku-5-5' }).project;
  const calls: LlmRequest[] = [];
  const replies = [
    base([
      { file: 'src/utils/uno.ts', action: 'create', content: 'export const uno = 1;\n', explanation: 'archivo uno' },
      { file: 'src/utils/mal.ts', action: 'create', content: 'eval(x)', explanation: 'archivo malo' },
    ]),
    JSON.stringify({ partial: true, changes: [{ file: 'src/utils/mal.ts', action: 'create', content: 'export const ok = 1;\n', explanation: 'corregido' }] }),
  ];
  const provider: LlmProvider = {
    complete: async (req) => {
      calls.push(req);
      req.session?.onId?.('sesion-1');
      req.onUsage?.({ provider: 'claude-code', model: 'claude-sonnet-5-5', inputTokens: 10, outputTokens: 1000 });
      return replies[calls.length - 1]!;
    },
  };
  const r = await runInLane({ title: 'Cadena · Paso', source: 'automatizacion', ref: 'c1' }, () => runTask(p, provider, 'Crear utilidades', []));
  assert.equal(r.status, 'pending_approval');
  assert.equal(calls[0]!.session?.resume, undefined);
  assert.equal(calls[1]!.session?.resume, 'sesion-1', 'el segundo intento reanuda');
  assert.equal(calls[0]!.model, 'claude-haiku-5-5', 'automatización → modelo de trabajo');
  assert.equal(calls[1]!.model, 'claude-haiku-5-5');
  if (r.status === 'pending_approval') assert.deepEqual(r.proposal.changes.map((c) => c.file).sort(), ['src/utils/mal.ts', 'src/utils/uno.ts']);
});

test('pipeline: el tope por tarea corta los reintentos', async () => {
  const p = project();
  updateCostSettings(p, { taskBudgetUsd: 0.5 });
  const q = loadProject(p.root);
  let n = 0;
  const provider: LlmProvider = {
    complete: async (req) => {
      n++;
      req.onUsage?.({ provider: 'anthropic', model: 'claude-opus-5-5', inputTokens: 10, outputTokens: 10, costUsd: 0.6 });
      return 'no es json';
    },
  };
  const r = await runTask(q, provider, 'tarea', []);
  assert.equal(r.status, 'rejected_by_guardian');
  assert.equal(n, 1, 'no reintenta tras pasar el tope');
  if (r.status === 'rejected_by_guardian') assert.ok(r.violations.some((v) => v.code === 'presupuesto-tarea'));
});

test('automatización: solo se relanza un paso rechazado si la respuesta salió cortada', () => {
  assert.equal(worthRedispatch([{ code: 'respuesta-cortada' }, { code: 'formato-invalido' }]), true);
  assert.equal(worthRedispatch([{ code: 'test-faltante' }]), false);
  assert.equal(worthRedispatch([]), false);
});

test('automatización: detecta el mismo paso en otra cadena', () => {
  const now = new Date().toISOString();
  const mk = (id: string, title: string, status: Chain['steps'][number]['status']): Chain => ({
    id,
    title: `Cadena ${id}`,
    status: 'active',
    everyMinutes: 5,
    nextCheckAt: now,
    createdAt: now,
    updatedAt: now,
    origin: { kind: 'manual' },
    steps: [{ id: 's0', title, task: 'tarea larga del paso', checks: [], status, attempts: 0, startedAt: now }],
    aiCalls: [],
    log: [],
  });
  const a = mk('a', 'Declarar typeorm y pg en package.json', 'done');
  const b = mk('b', 'Declarar TypeORM y pg en package.json.', 'waiting');
  assert.equal(duplicateOf([a, b], b, b.steps[0]!)?.chain.id, 'a');
  assert.equal(duplicateOf([a, b], b, { ...b.steps[0]!, title: 'Otro paso' }), undefined);
});

test('ajustes de costo: se guardan en guardian.config.yaml y se auditan', () => {
  const p = project();
  const { settings } = updateCostSettings(p, { strategy: 'ahorro', dailyBudgetUsd: 5, thinkingTokens: 8000 });
  assert.equal(settings.strategy, 'ahorro');
  assert.equal(settings.dailyBudgetUsd, 5);
  assert.equal(settings.effectiveWorkModel, undefined, 'el principal del ejemplo ya es sonnet');
  const yaml = readFileSync(join(p.root, '.guardian/guardian.config.yaml'), 'utf8');
  assert.match(yaml, /strategy: ahorro/);
  assert.match(yaml, /# Veces que Guardian devuelve/, 'conserva los comentarios');
  updateCostSettings(loadProject(p.root), { dailyBudgetUsd: null });
  assert.equal(costSettings(loadProject(p.root)).dailyBudgetUsd, undefined);
  assert.throws(() => updateCostSettings(p, { thinkingTokens: 5 }));
});

test('análisis de consumo: reintentos, duplicados, salida y recomendaciones', () => {
  const p = project();
  const opus = { provider: 'claude-code', model: 'claude-opus-5-5', inputTokens: 6, cacheReadTokens: 13_000, cacheWriteTokens: 20_000, outputTokens: 15_000, costUsd: 0.45 };
  for (const [task, attempt] of [['t1', 1], ['t1', 2], ['t1', 3], ['t2', 1], ['t2', 2]] as const) {
    recordUsage(p.root, task, opus, { kind: 'automatizacion', title: 'Cadena · Declarar typeorm y pg', attempt });
  }
  recordUsage(p.root, 't3', opus, { kind: 'tarea', title: 'Otra cosa', attempt: 1 });
  const settings = costSettings(updateCostSettings(p, { strategy: 'calidad', workModel: 'sonnet' }).project);
  const rep = usageReport(p.root, { settings });
  const ins = rep.insights;
  assert.equal(ins.retries.calls, 3);
  assert.equal(ins.duplicates[0]!.runs, 2);
  assert.ok(ins.outputPct > 60);
  assert.equal(ins.automation.onMainModel, 5);
  const ids = ins.tips.map((t) => t.id);
  for (const id of ['reintentos', 'duplicados', 'salida', 'modelo', 'tope-diario']) assert.ok(ids.includes(id as never), `falta ${id}`);
  assert.deepEqual(ins.tips.find((t) => t.id === 'modelo')!.apply, { strategy: 'equilibrado' });
  assert.equal(usageInsights([], []).tips.length, 0);
});
