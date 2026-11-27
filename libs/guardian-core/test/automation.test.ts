import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyProposal, cancelProposal, chainQueue, checkProposal, createChain, createChainFromProposal, decide, getChain, listPending, loadProject, runTask, tickChain, updateChain, type LlmProvider } from '../src/core/index.js';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-auto-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

function proposal(over: Record<string, unknown> = {}) {
  return JSON.stringify({
    plan: 'Agregar validación del límite diario en el servicio de pagos',
    reasoning: 'El límite debe validarse en el servidor según BR-014',
    businessImpact: 'Evita que clientes superen su plan; reduce riesgo de fraude',
    rulesAffected: ['BR-014-LIMITES-TRANSACCION'],
    securityRisks: [{ risk: 'Condición de carrera', mitigation: 'Bloqueo por cliente en la transacción de BD' }],
    changes: [
      { file: 'src/payments/limits.service.ts', action: 'modify', content: 'export class LimitsService { canTransact(a: number, b: number, c: number) { return a + b <= c; } }', explanation: 'Validación en servidor' },
      { file: 'src/payments/limits.service.spec.ts', action: 'create', content: "import { LimitsService } from './limits.service';\nit('respeta el límite', () => { expect(new LimitsService().canTransact(1, 2, 3)).toBe(true); });", explanation: 'Prueba de BR-014' },
    ],
    tests: [{ file: 'src/payments/limits.service.spec.ts', covers: ['BR-014-LIMITES-TRANSACCION'] }],
    securityChecklist: [
      { control: 'SEC-INPUT', status: 'cumple', evidence: 'Los montos llegan validados por el DTO con class-validator' },
      { control: 'SEC-ERRORS', status: 'cumple', evidence: 'No se devuelven errores internos al cliente' },
      { control: 'SEC-SECRETS', status: 'cumple', evidence: 'No se usan secretos en este archivo' },
    ],
    requiresApproval: true,
    ...over,
  });
}

test('cadena: la IA solo se llama cuando el paso anterior está completado', async () => {
  const p = project();
  let calls = 0;
  const provider: LlmProvider = {
    complete: async () => {
      calls++;
      return calls === 1
        ? proposal({ followUps: [{ title: 'Reporte de límites', task: 'Crear el reporte de límites diarios en src/payments/report.ts con su prueba.', check: [{ kind: 'file-exists', path: 'src/payments/report.ts' }] }] })
        : proposal();
    },
  };
  const first = await runTask(p, provider, 'Validar el límite diario en pagos', []);
  assert.equal(first.status, 'pending_approval');
  const chain = createChainFromProposal(p, first.taskId);
  assert.equal(chain.steps.length, 2);
  assert.equal(chain.steps[1]!.status, 'waiting');

  // Paso 1 sin aprobar: revisar NO llama a la IA.
  let r = await tickChain(p, provider, chain.id);
  assert.equal(r.aiCalled, false);
  assert.equal(calls, 1);
  assert.equal(r.chain.steps[0]!.status, 'proposed');

  decide(p.root, first.taskId, 'approved');
  r = await tickChain(p, provider, chain.id);
  assert.equal(r.aiCalled, false, 'aprobada pero sin aplicar: sigue sin IA');

  await applyProposal(p, first.taskId, { commit: false });
  r = await tickChain(p, provider, chain.id);
  assert.equal(r.aiCalled, true, 'completado → la IA prepara el siguiente');
  assert.equal(calls, 2);
  assert.equal(r.chain.steps[0]!.status, 'done');
  const step2 = r.chain.steps[1]!;
  assert.equal(step2.status, 'proposed');
  assert.ok(step2.taskId);

  // Aplicado pero su comprobación falla: no avanza ni llama a la IA.
  decide(p.root, step2.taskId!, 'approved');
  await applyProposal(p, step2.taskId!, { commit: false });
  r = await tickChain(p, provider, chain.id);
  assert.equal(r.aiCalled, false);
  assert.equal(r.chain.steps[1]!.status, 'applied');
  assert.match(r.chain.steps[1]!.note ?? '', /src\/payments\/report.ts/);

  writeFileSync(join(p.root, 'src/payments/report.ts'), 'export const report = 1;\n');
  r = await tickChain(p, provider, chain.id);
  assert.equal(r.chain.status, 'done');
  assert.equal(calls, 2);
});

test('cadena: rechazar un paso la pausa; reanudar lo vuelve a preparar', async () => {
  const p = project();
  const provider: LlmProvider = { complete: async () => proposal({ followUps: [{ title: 'Paso dos', task: 'Agregar el paso dos del flujo de pagos con su prueba.', check: [] }] }) };
  const first = await runTask(p, provider, 'Validar el límite diario', []);
  const chain = createChainFromProposal(p, first.taskId);
  decide(p.root, first.taskId, 'rejected');
  const r = await tickChain(p, provider, chain.id);
  assert.equal(r.chain.status, 'paused');
  const resumed = updateChain(p, chain.id, { action: 'resume' });
  assert.equal(resumed.status, 'active');
  assert.equal(resumed.steps[0]!.status, 'waiting');
  assert.equal(getChain(p.root, chain.id).steps[0]!.taskId, undefined);
});

test('followUps: comprobaciones con rutas prohibidas se rechazan', () => {
  const p = project();
  const check = checkProposal(proposal({ followUps: [{ title: 'x paso', task: 'Leer configuración del entorno', check: [{ kind: 'file-exists', path: '.env' }] }] }), p.policy, p.rules, p.design);
  assert.ok(check.violations.some((v) => v.code === 'seguimiento-invalido'));
});

/** Propuesta sin reglas estrictas ni zonas sensibles: Guardian la deja en nivel estándar. */
const SIMPLE = {
  requiresApproval: false,
  rulesAffected: [],
  changes: [
    { file: 'src/utils/format.ts', action: 'create', content: 'export const formato = (n: number) => n.toFixed(2);\n', explanation: 'Formato de montos' },
    { file: 'src/utils/format.spec.ts', action: 'create', content: "import { formato } from './format';\nit('formatea', () => { expect(formato(1)).toBe('1.00'); });\n", explanation: 'Prueba' },
  ],
  tests: [{ file: 'src/utils/format.spec.ts', covers: [] }],
};

test('cadena con aprobación automática: aprueba y aplica lo que cumple; corrige lo que falta', async () => {
  const p = project();
  const prompts: string[] = [];
  let calls = 0;
  const provider: LlmProvider = {
    complete: async (req) => {
      calls++;
      prompts.push(req.messages.map((m) => m.content).join('\n'));
      return calls === 1
        ? proposal({ ...SIMPLE, followUps: [{ title: 'Reporte de límites', task: 'Crear el reporte en src/payments/report.ts con su prueba.', check: [{ kind: 'file-exists', path: 'src/payments/report.ts' }] }] })
        : proposal(SIMPLE);
    },
  };
  const first = await runTask(p, provider, 'Validar el límite diario en pagos', []);
  const chain = createChainFromProposal(p, first.taskId);
  let r = await tickChain(p, provider, chain.id);
  assert.equal(r.chain.steps[0]!.status, 'proposed', 'sin aprobación automática espera');

  updateChain(p, chain.id, { action: 'auto-on' });
  r = await tickChain(p, provider, chain.id);
  assert.equal(r.chain.steps[0]!.status, 'done', 'aprobado y aplicado solo');
  assert.equal(r.aiCalled, true, 'y la IA preparó el siguiente');
  // El siguiente se aprobó y aplicó en el acto, pero le falta el archivo de su comprobación.
  assert.equal(r.chain.steps[1]!.status, 'applied');
  assert.ok(r.chain.log.some((l) => /aprobada automáticamente/.test(l.text)));

  r = await tickChain(p, provider, chain.id);
  assert.equal(r.aiCalled, false, 'una revisión de margen');
  r = await tickChain(p, provider, chain.id);
  assert.equal(r.aiCalled, true, 'incompleto: la IA prepara solo lo que falta');
  assert.match(prompts.at(-1)!, /## Corrección[\s\S]*Falta el archivo src\/payments\/report.ts/);
  assert.equal(r.chain.steps[1]!.fixes, 1);
});

test('la aprobación automática no aplica lo que exige aprobación reforzada', async () => {
  const p = project();
  const provider: LlmProvider = { complete: async () => proposal({ followUps: [{ title: 'Otro', task: 'Otra cosa en src/payments/x.ts' }] }) };
  const first = await runTask(p, provider, 'Validar el límite diario en pagos', []);
  const chain = createChainFromProposal(p, first.taskId);
  updateChain(p, chain.id, { action: 'auto-on' });
  const r = await tickChain(p, provider, chain.id);
  assert.equal(r.chain.steps[0]!.status, 'proposed');
  assert.match(r.chain.steps[0]!.note ?? '', /Necesita tu aprobación: requiere aprobación reforzada/);
});

test('límite de llamadas: el paso dice cuántas se usaron y cuándo se libera el cupo', async () => {
  const { aiUsage, createChain } = await import('../src/core/index.js');
  const p = project();
  const provider: LlmProvider = { complete: async () => { throw new Error('no debería llamarse'); } };
  const chain = createChain(p, { title: 'Prueba', steps: [{ title: 'Paso', task: 'Crear src/x.ts' }] });
  const base = Date.now() - 30 * 60_000;
  const c = getChain(p.root, chain.id);
  c.aiCalls = Array.from({ length: 6 }, (_, i) => new Date(base + i * 60_000).toISOString());
  writeFileSync(join(p.root, '.guardian', 'automation', `${chain.id}.json`), JSON.stringify(c));

  const usage = aiUsage(p);
  assert.equal(usage.used, 6);
  assert.equal(Date.parse(usage.freeAt!), base + 3_600_000);

  const r = await tickChain(p, provider, chain.id);
  assert.equal(r.aiCalled, false);
  assert.match(r.chain.steps[0]!.note!, /6 de 6 llamadas.*se libera a las/);
  assert.equal(r.chain.steps[0]!.waitUntil, usage.freeAt);
  // La siguiente revisión no espera más allá del cupo libre.
  assert.ok(Date.parse(r.chain.nextCheckAt) <= Date.parse(usage.freeAt!) + 5_000);
});

test('propuestas: se cancela una aprobada que no se aplicó; una aplicada no', async () => {
  const p = project();
  const provider: LlmProvider = { complete: async () => proposal() };
  const a = await runTask(p, provider, 'Validar el límite diario en pagos', []);
  decide(p.root, a.taskId, 'approved');
  assert.ok(listPending(p.root).some((r) => r.taskId === a.taskId), 'aprobada sin aplicar: sigue en la lista');
  const rec = cancelProposal(p.root, a.taskId);
  assert.equal(rec.status, 'rejected');
  assert.ok(rec.cancelledAt);
  assert.ok(!listPending(p.root).some((r) => r.taskId === a.taskId), 'cancelada: sale de la lista');
  await assert.rejects(() => applyProposal(p, a.taskId), /solo se aplican propuestas aprobadas/);

  const b = await runTask(p, provider, 'Validar el límite diario en pagos', []);
  decide(p.root, b.taskId, 'approved');
  await applyProposal(p, b.taskId);
  assert.throws(() => cancelProposal(p.root, b.taskId), /deshazla/);
});

test('fila de cadenas: solo la primera avanza con la IA; priorizar cambia el turno; cancelar quita su propuesta', async () => {
  const p = project();
  let calls = 0;
  const provider: LlmProvider = { complete: async () => (calls++, proposal()) };
  const step = (t: string) => ({ title: t, task: `Validar el límite diario en pagos (${t})` });
  const a = createChain(p, { title: 'Cadena A', steps: [step('A1')] });
  const b = createChain(p, { title: 'Cadena B', steps: [step('B1')] });
  assert.equal(a.priority, 1);
  assert.equal(b.priority, 2);

  let q = chainQueue(p);
  assert.equal(q.get(a.id)?.state, 'en-curso');
  assert.equal(q.get(b.id)?.state, 'en-fila');
  assert.equal(q.get(b.id)?.after, 'Cadena A');

  // B espera su turno: no llama a la IA.
  let r = await tickChain(p, provider, b.id);
  assert.equal(r.aiCalled, false);
  assert.equal(calls, 0);
  assert.match(r.chain.steps[0]!.note ?? '', /En fila/);

  // A sí avanza.
  r = await tickChain(p, provider, a.id);
  assert.equal(r.aiCalled, true);
  const aTask = r.chain.steps[0]!.taskId!;

  // A espera tu aprobación: no gasta IA, así que no retiene el turno y B avanza mientras tanto.
  q = chainQueue(p);
  assert.equal(q.get(a.id)?.state, 'en-curso');
  assert.equal(q.get(b.id)?.state, 'en-curso');
  r = await tickChain(p, provider, b.id);
  assert.equal(r.aiCalled, true, 'B no se queda atascada detrás de una cadena que espera aprobación');

  // Priorizar B: ahora B va primero.
  const moved = updateChain(p, b.id, { action: 'priority-first' });
  assert.equal(moved.priority, 1);
  assert.equal(getChain(p.root, a.id).priority, 2);

  // Cancelar A también cancela su propuesta pendiente.
  const cancelled = updateChain(p, a.id, { action: 'cancel' });
  assert.equal(cancelled.status, 'cancelled');
  assert.ok(!listPending(p.root).some((x) => x.taskId === aTask), 'la propuesta de la cadena cancelada no queda suelta');
  assert.equal(chainQueue(p).get(a.id)?.state, 'cancelada');

  // Dos cadenas que necesitan la IA: solo la primera tiene el turno; pausarla se lo da a la otra.
  const c = createChain(p, { title: 'Cadena C', steps: [step('C1')] });
  const d = createChain(p, { title: 'Cadena D', steps: [step('D1')] });
  assert.equal(chainQueue(p).get(c.id)?.state, 'en-curso');
  assert.equal(chainQueue(p).get(d.id)?.state, 'en-fila');
  assert.equal(chainQueue(p).get(d.id)?.after, 'Cadena C');
  updateChain(p, c.id, { action: 'pause' });
  assert.equal(chainQueue(p).get(d.id)?.state, 'en-curso');
});

test('cancelar una cadena mientras Guardian aplica su paso: la cancelación no se pierde ni llama a la IA', async () => {
  const p = project();
  let calls = 0;
  const provider: LlmProvider = { complete: async () => (calls++, proposal(SIMPLE)) };
  const chain = createChain(p, { title: 'Cadena', steps: [{ title: 'Paso 1', task: 'Validar el límite diario en pagos' }, { title: 'Paso 2', task: 'Validar el límite mensual en pagos' }] });
  assert.equal((await tickChain(p, provider, chain.id)).chain.steps[0]!.status, 'proposed');
  calls = 0;
  updateChain(p, chain.id, { action: 'auto-on' });
  updateChain(p, chain.id, { action: 'interval', everyMinutes: 30 });

  // La revisión aprueba y empieza a aplicar (asíncrono); mientras tanto la cancelas.
  const tick = tickChain(p, provider, chain.id);
  updateChain(p, chain.id, { action: 'cancel' });
  const r = await tick;

  const disk = getChain(p.root, chain.id);
  assert.equal(disk.status, 'cancelled', 'la revisión no devolvió la cadena a activa');
  assert.equal(r.chain.status, 'cancelled');
  assert.equal(calls, 0, 'no se llamó a la IA para una cadena cancelada');
  assert.equal(disk.everyMinutes, 30, 'los demás ajustes siguen');
  assert.ok(disk.log.some((l) => /Cancelada/.test(l.text)), 'tu entrada del registro se conserva');
});

test('volver a aprobar una propuesta aprobada que no se aplicó no dice que está aplicada', async () => {
  const p = project();
  const provider: LlmProvider = { complete: async () => proposal() };
  const r = await runTask(p, provider, 'Validar el límite diario en pagos', []);
  decide(p.root, r.taskId, 'approved');
  assert.throws(() => decide(p.root, r.taskId, 'approved'), (e: Error) => /aún no se aplicó/.test(e.message) && !/aplicada/.test(e.message));
  await applyProposal(p, r.taskId);
  assert.throws(() => decide(p.root, r.taskId, 'approved'), /aprobada y aplicada; para quitarla, deshazla/);
});

test('cadena: si Guardian rechaza un paso por su contenido, se pausa sin volver a gastar; reanudar lleva los motivos', async () => {
  const p = project();
  const tasks: string[] = [];
  const provider: LlmProvider = {
    complete: async (req) => {
      tasks.push(req.messages[0]!.content);
      return proposal({ securityChecklist: [] });
    },
  };
  const chain = createChain(p, { title: 'Cadena de prueba', steps: [{ title: 'Paso que falla', task: 'Validar el límite diario en el servicio de pagos.' }] });
  const r = await tickChain(p, provider, chain.id);
  assert.equal(r.aiCalled, true);
  assert.equal(r.chain.status, 'paused', 'no se relanza solo');
  assert.equal(r.chain.steps[0]!.fixKind, 'rechazo');
  const calls = tasks.length;
  const again = await tickChain(p, provider, chain.id);
  assert.equal(again.aiCalled, false);
  assert.equal(tasks.length, calls, 'pausada: sin llamadas');

  updateChain(p, chain.id, { action: 'resume' });
  await tickChain(p, provider, chain.id);
  assert.match(tasks.at(-1)!, /Guardian rechazó la respuesta anterior/, 'la IA recibe los motivos');
});

test('cadena: un paso igual a otro ya hecho en otra cadena se salta sin IA', async () => {
  const p = project();
  let calls = 0;
  const provider: LlmProvider = { complete: async () => (calls++, proposal()) };
  const a = createChain(p, { title: 'Cadena A', steps: [{ title: 'Documentar migraciones en el README', task: 'Documentar las migraciones en el README del proyecto.' }] });
  const r1 = await tickChain(p, provider, a.id);
  assert.equal(r1.chain.steps[0]!.status, 'proposed');
  updateChain(p, a.id, { action: 'pause' });
  const b = createChain(p, { title: 'Cadena B', steps: [{ title: 'Documentar migraciones en el README', task: 'Documentar las migraciones en el README.' }] });
  const before = calls;
  const r2 = await tickChain(p, provider, b.id);
  assert.equal(r2.aiCalled, false);
  assert.equal(r2.chain.steps[0]!.status, 'skipped');
  assert.equal(calls, before);
});
