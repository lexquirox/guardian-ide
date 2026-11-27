import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addProgressItem, AuditLog, auditFile, loadProject, progressBlock, syncProgress, updateProgressItem } from '../src/core/index.js';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-progress-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

const CONTROLLER = `import { Controller, Get, Post, UseGuards } from '@nestjs/common';
@UseGuards(JwtAuthGuard)
@Controller('orders')
export class OrdersController {
  @Get()
  list() { return []; }
}
`;

test('progreso: endpoints sin prueba faltan y se cierran cuando aparece la prueba', () => {
  const p = project();
  mkdirSync(join(p.root, 'src/orders'), { recursive: true });
  writeFileSync(join(p.root, 'src/orders/orders.controller.ts'), CONTROLLER);
  let r = syncProgress(p);
  const item = r.items.find((i) => i.id === 'endpoint:GET /orders');
  assert.equal(item?.status, 'pending');
  assert.match(item?.task ?? '', /GET \/orders/);
  assert.ok(r.next.some((i) => i.id === 'endpoint:GET /orders'));
  assert.ok(existsSync(join(p.root, '.guardian/progress/PROGRESO.md')));

  mkdirSync(join(p.root, 'test'), { recursive: true });
  writeFileSync(join(p.root, 'test/orders.e2e-spec.ts'), "it('lista', () => request(app).get('/orders').expect(200));\n");
  r = syncProgress(p);
  assert.equal(r.items.find((i) => i.id === 'endpoint:GET /orders')?.status, 'done');
  // Protegido: ahora falta la prueba 401/403.
  assert.equal(r.items.find((i) => i.id === 'endpoint-auth:GET /orders')?.status, 'pending');
  assert.ok(r.log.some((l) => l.kind === 'done' && l.text.includes('GET /orders')));
});

test('progreso: tareas siguen su ciclo y cierran el pendiente propio vinculado', () => {
  const p = project();
  let r = addProgressItem(p, { title: 'Integrar pagos con Azul', detail: 'Checkout y webhook' });
  const manual = r.items.find((i) => i.source === 'manual')!;
  assert.equal(manual.status, 'pending');

  const log = new AuditLog(auditFile(p.root));
  log.append('task.received', 't-1', { task: `# Integrar pagos con Azul\n\n[progreso:${manual.id}]` });
  log.append('proposal.pending', 't-1', { proposal: { plan: 'x', changes: [{ file: 'src/payments/azul.ts' }] } });
  r = syncProgress(p);
  assert.equal(r.items.find((i) => i.id === 'task:t-1')?.status, 'in-progress');
  assert.equal(r.items.find((i) => i.id === manual.id)?.status, 'in-progress');

  log.append('proposal.approved', 't-1', {});
  log.append('proposal.applied', 't-1', { files: ['src/payments/azul.ts'], commit: 'abc12345def' });
  r = syncProgress(p);
  assert.equal(r.items.find((i) => i.id === 'task:t-1')?.status, 'done');
  assert.equal(r.items.find((i) => i.id === manual.id)?.status, 'done');

  log.append('task.received', 't-2', { task: 'Agregar rate limit' });
  log.append('proposal.rejected_by_guardian', 't-2', {});
  r = syncProgress(p);
  assert.equal(r.next[0]?.id, 'task:t-2', 'lo bloqueado va primero');
  assert.match(progressBlock(p.root) ?? '', /Agregar rate limit/);
});

test('progreso: lo que verifica Guardian no se marca hecho a mano; riesgo aceptado pide motivo', () => {
  const p = project();
  mkdirSync(join(p.root, 'src/orders'), { recursive: true });
  writeFileSync(join(p.root, 'src/orders/orders.controller.ts'), CONTROLLER);
  syncProgress(p);
  assert.throws(() => updateProgressItem(p, { id: 'endpoint:GET /orders', status: 'done' }), /Guardian lo marca/);
  assert.throws(() => updateProgressItem(p, { id: 'endpoint:GET /orders', status: 'accepted-risk', note: 'no' }), /motivo/);
  updateProgressItem(p, { id: 'endpoint:GET /orders', status: 'accepted-risk', note: 'Endpoint interno, se prueba en QA manual' });
  const r = syncProgress(p);
  assert.equal(r.items.find((i) => i.id === 'endpoint:GET /orders')?.status, 'accepted-risk', 'la sincronización respeta tu decisión');
  const audit = readFileSync(auditFile(p.root), 'utf8');
  assert.match(audit, /progress\.updated/);
});
