import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ApplyBlockedError, applyProposal, decide, listPending, loadProject, pendingPath, runTask, type LlmProvider } from '../src/core/index.js';

/**
 * Aplicar no pisa cambios posteriores: cada propuesta guarda la huella de los archivos
 * tal como los vio la IA y, si cambiaron, Guardian se detiene sin escribir nada.
 */

const FILE = 'src/payments/limits.service.ts';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-base-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

function proposal(content: string) {
  return JSON.stringify({
    plan: 'Agregar validación del límite diario en el servicio de pagos',
    reasoning: 'El límite debe validarse en el servidor según BR-014',
    businessImpact: 'Evita que clientes superen su plan; reduce riesgo de fraude',
    rulesAffected: ['BR-014-LIMITES-TRANSACCION'],
    securityRisks: [{ risk: 'Condición de carrera', mitigation: 'Bloqueo por cliente en la transacción de BD' }],
    changes: [
      { file: FILE, action: 'modify', content, explanation: 'Validación en servidor' },
      { file: 'src/payments/limits.service.spec.ts', action: 'create', content: "import { LimitsService } from './limits.service';\nit('respeta el límite', () => { expect(new LimitsService().canTransact(1, 2, 3)).toBe(true); });", explanation: 'Prueba de BR-014' },
    ],
    tests: [{ file: 'src/payments/limits.service.spec.ts', covers: ['BR-014-LIMITES-TRANSACCION'] }],
    securityChecklist: [
      { control: 'SEC-INPUT', status: 'cumple', evidence: 'Los montos llegan validados por el DTO con class-validator' },
      { control: 'SEC-ERRORS', status: 'cumple', evidence: 'No se devuelven errores internos al cliente' },
      { control: 'SEC-SECRETS', status: 'cumple', evidence: 'No se usan secretos en este archivo' },
    ],
    requiresApproval: true,
  });
}

const code = (n: number) => `export class LimitsService { canTransact(a: number, b: number, c: number) { return a + b <= c + ${n}; } }`;

async function approved(p: ReturnType<typeof project>, content: string, provider?: LlmProvider): Promise<string> {
  const r = await runTask(p, provider ?? { complete: async () => proposal(content) }, 'Validar el límite diario en pagos', []);
  assert.equal(r.status, 'pending_approval', JSON.stringify((r as { violations?: unknown }).violations));
  decide(p.root, r.taskId, 'approved');
  return r.taskId;
}

test('aplicar: si editaste el archivo después de generar la propuesta, no lo pisa', async () => {
  const p = project();
  const id = await approved(p, code(1));
  const mine = '// mi cambio\nexport class LimitsService {}\n';
  writeFileSync(join(p.root, FILE), mine);

  const pending = listPending(p.root).find((r) => r.taskId === id);
  assert.deepEqual(pending?.stale, [FILE], 'la lista ya avisa antes de aplicar');

  await assert.rejects(
    () => applyProposal(p, id),
    (e: unknown) => e instanceof ApplyBlockedError && /cambió desde que se generó/.test(e.message) && e.violations.some((v) => v.code === 'archivo-cambiado' && v.file === FILE),
  );
  assert.equal(readFileSync(join(p.root, FILE), 'utf8'), mine, 'tu cambio sigue intacto');
  assert.throws(() => readFileSync(join(p.root, 'src/payments/limits.service.spec.ts')), 'no escribió ningún archivo');
});

test('aplicar: dos propuestas sobre el mismo archivo; la segunda no pisa a la primera', async () => {
  const p = project();
  const a = await approved(p, code(1));
  const b = await approved(p, code(2));
  await applyProposal(p, a);
  assert.deepEqual(listPending(p.root).find((r) => r.taskId === b)?.stale?.includes(FILE), true);
  await assert.rejects(() => applyProposal(p, b), /cambió desde que se generó|archivos cambiaron/);
  assert.match(readFileSync(join(p.root, FILE), 'utf8'), /c \+ 1/, 'queda la primera');
});

test('aplicar: si el archivo cambió MIENTRAS la IA trabajaba, también se detecta', async () => {
  const p = project();
  const provider: LlmProvider = {
    complete: async () => {
      writeFileSync(join(p.root, FILE), '// editado durante la tarea\n');
      return proposal(code(1));
    },
  };
  const r = await runTask(p, provider, `Validar el límite diario en ${FILE}`, []);
  assert.equal(r.status, 'pending_approval');
  decide(p.root, r.taskId, 'approved');
  await assert.rejects(() => applyProposal(p, r.taskId), ApplyBlockedError);
  assert.equal(readFileSync(join(p.root, FILE), 'utf8'), '// editado durante la tarea\n');
});

test('aplicar: sin cambios posteriores aplica normal; editar la huella no sirve para saltarse el control', async () => {
  const p = project();
  const ok = await approved(p, code(1));
  assert.equal(listPending(p.root).find((r) => r.taskId === ok)?.stale, undefined);
  await applyProposal(p, ok);
  assert.match(readFileSync(join(p.root, FILE), 'utf8'), /c \+ 1/);

  const id = await approved(p, code(3));
  writeFileSync(join(p.root, FILE), '// cambio tuyo\n');
  const file = pendingPath(p.root, id);
  const rec = JSON.parse(readFileSync(file, 'utf8')) as { base: { file: string; hash: string | null }[] };
  rec.base = rec.base.filter((b) => b.file !== FILE);
  writeFileSync(file, JSON.stringify(rec));
  await assert.rejects(() => applyProposal(p, id), /huella de los archivos de la propuesta fue modificada/);
  assert.equal(readFileSync(join(p.root, FILE), 'utf8'), '// cambio tuyo\n');
});
