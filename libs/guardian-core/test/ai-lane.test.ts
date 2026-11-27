import assert from 'node:assert/strict';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cancelTaskJob, getTaskJob, laneStatus, loadProject, runInLane, startTaskJob, type LlmProvider } from '../src/core/index.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('carril de la IA: ejecuta de a una, en orden de llegada', async () => {
  let active = 0;
  let maxActive = 0;
  const order: string[] = [];
  const work = (name: string, ms: number) => async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    order.push(`inicio ${name}`);
    await sleep(ms);
    order.push(`fin ${name}`);
    active--;
    return name;
  };
  const results = await Promise.all([
    runInLane({ title: 'A', source: 'tarea' }, work('A', 30)),
    runInLane({ title: 'B', source: 'automatizacion' }, work('B', 5)),
    runInLane({ title: 'C', source: 'directa' }, work('C', 5)),
  ]);
  assert.deepEqual(results, ['A', 'B', 'C']);
  assert.equal(maxActive, 1, 'nunca dos a la vez');
  assert.deepEqual(order, ['inicio A', 'fin A', 'inicio B', 'fin B', 'inicio C', 'fin C']);
  assert.equal(laneStatus().current, undefined);
  assert.equal(laneStatus().recent[0]!.title, 'C');
});

test('un error no traba el carril', async () => {
  await assert.rejects(runInLane({ title: 'falla', source: 'tarea' }, async () => { throw new Error('x'); }));
  assert.equal(await runInLane({ title: 'sigue', source: 'tarea' }, async () => 'ok'), 'ok');
});

test('tareas en segundo plano: quedan en cola, no se duplican y se pueden quitar', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-lane-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  const p = loadProject(dir);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  const provider: LlmProvider = { complete: async () => { calls++; await gate; return '{"plan": "x"'; } };

  const a = startTaskJob(p, provider, 'Primera tarea larga', []);
  const b = startTaskJob(p, provider, 'Segunda tarea', []);
  const c = startTaskJob(p, provider, 'Tercera tarea', []);
  const dup = startTaskJob(p, provider, 'Segunda tarea', []);
  assert.equal(dup.id, b.id, 'la misma tarea no se lanza dos veces');

  await sleep(30);
  assert.equal(getTaskJob(dir, a.id)!.status, 'running');
  const qb = getTaskJob(dir, b.id)!;
  assert.equal(qb.status, 'queued');
  assert.equal(qb.position, 1);
  assert.equal(qb.waitingFor, 'Primera tarea larga');
  assert.equal(getTaskJob(dir, c.id)!.position, 2);

  cancelTaskJob(dir, c.id);
  assert.throws(() => cancelTaskJob(dir, a.id), /aún espera/);
  assert.equal(calls, 1, 'solo la primera llamó a la IA mientras las otras esperan');

  release();
  for (let i = 0; i < 100 && getTaskJob(dir, b.id)!.status !== 'done'; i++) await sleep(20);
  assert.equal(getTaskJob(dir, a.id)!.status, 'done');
  assert.equal(getTaskJob(dir, b.id)!.status, 'done');
  assert.equal(getTaskJob(dir, c.id)!.status, 'error');
});
