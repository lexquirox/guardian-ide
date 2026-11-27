import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CONTEXT_BUDGET, getTaskJob, listTaskJobs, loadProject, runTask, startTaskJob, type LlmProvider, type TaskProgress } from '../src/core/index.js';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-jobs-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}
const BAD = '{"plan": "x"'; // respuesta cortada

test('progreso de la tarea: contexto, controles, intentos con tiempos y resultado', async () => {
  const p = project();
  const events: TaskProgress[] = [];
  const r = await runTask(p, { complete: async () => BAD }, 'Validar límites en src/payments/limits.service.ts', [], (e) => events.push(e));
  assert.equal(r.status, 'rejected_by_guardian');
  const stages = events.map((e) => e.stage);
  assert.deepEqual(stages.slice(0, 2), ['context', 'controls']);
  assert.ok(stages.includes('model') && stages.includes('validated'));
  assert.equal(stages.at(-1), 'done');
  const v = events.find((e) => e.stage === 'validated');
  assert.ok(v && v.stage === 'validated' && typeof v.ms === 'number');
  assert.ok(v.stage === 'validated' && v.violations.some((x) => x.code === 'respuesta-cortada'), 'detecta la respuesta cortada');
});

test('presupuesto de contexto: solo adjunta hasta el límite y pide el resto en followUps', async () => {
  const p = project();
  const names: string[] = [];
  for (let i = 0; i < CONTEXT_BUDGET.maxFiles + 4; i++) {
    const f = `src/mod${i}/svc${i}.ts`;
    mkdirSync(join(p.root, `src/mod${i}`), { recursive: true });
    writeFileSync(join(p.root, f), `export const v${i} = ${i};\n`);
    names.push(f);
  }
  const events: TaskProgress[] = [];
  const seen: string[] = [];
  const provider: LlmProvider = { complete: async (req) => (seen.push(req.messages[0]!.content), BAD) };
  await runTask(p, provider, `Revisar:\n${names.map((n) => `- ${n}`).join('\n')}`, [], (e) => events.push(e));
  const ctx = events.find((e) => e.stage === 'context');
  assert.ok(ctx && ctx.stage === 'context');
  assert.equal(ctx.autoAttached.length, CONTEXT_BUDGET.maxFiles);
  assert.equal(ctx.skipped.length, 4);
  assert.match(seen[0]!, /Alcance de esta entrega/);
});

test('tareas en segundo plano: id al instante y progreso consultable', async () => {
  const p = project();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const provider: LlmProvider = { complete: async () => (await gate, BAD) };
  const job = startTaskJob(p, provider, '# Validar límites\nen pagos', []);
  assert.equal(job.status, 'running');
  assert.equal(job.title, 'Validar límites');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(getTaskJob(p.root, job.id)!.events.some((e) => e.stage === 'model'));
  release();
  for (let i = 0; i < 50 && getTaskJob(p.root, job.id)!.status === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
  const done = getTaskJob(p.root, job.id)!;
  assert.equal(done.status, 'done');
  assert.equal(done.result?.status, 'rejected_by_guardian');
  assert.ok(listTaskJobs(p.root).some((j) => j.id === job.id));
});
