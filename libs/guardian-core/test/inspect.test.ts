import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AuditLog, auditFile, endpointIndex, inspectFile, loadProject } from '../src/core/index.js';

const CTRL = `import { Body, Controller, Get, HttpCode, Param, Post, UseGuards, NotFoundException, ConflictException } from '@nestjs/common';
import { CreateOrderDto } from './dto';

@UseGuards(JwtAuthGuard)
@Controller('orders')
export class OrdersController {
  @Get(':id')
  async one(@Param('id') id: string): Promise<OrderView> {
    const o = await this.svc.find(id);
    if (!o) throw new NotFoundException('Pedido no existe');
    return o;
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateOrderDto, @Headers('idempotency-key') key: string) {
    if (this.svc.dup(key)) throw new ConflictException();
    return this.svc.create(dto);
  }
}

class OrderView {
  id!: string;
  total!: number;
}
`;

const DTO = `import { IsEmail, IsInt, IsOptional, IsString, Min } from 'class-validator';
export class CreateOrderDto {
  @IsEmail()
  email!: string;

  @IsInt() @Min(1)
  quantity!: number;

  @IsOptional() @IsString()
  note?: string;
}
`;

test('inspector: contrato del endpoint, errores, pruebas e historial de la IA', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-insp-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  mkdirSync(join(dir, 'src/orders'), { recursive: true });
  writeFileSync(join(dir, 'src/orders/orders.controller.ts'), CTRL);
  writeFileSync(join(dir, 'src/orders/dto.ts'), DTO);
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(join(dir, 'test/orders.e2e-spec.ts'), "it('sin token', () => request(app).post('/orders').expect(401));\n");
  const p = loadProject(dir);
  new AuditLog(auditFile(dir)).append('task.received', 't1', { task: 'Crear pedidos' });
  new AuditLog(auditFile(dir)).append('proposal.pending', 't1', {
    proposal: { plan: 'Crear endpoint de pedidos', reasoning: 'r', businessImpact: 'Ventas', rulesAffected: ['BR-1'], securityRisks: [], securityChecklist: [{ control: 'SEC-INPUT', status: 'cumple', evidence: 'DTO' }],
      changes: [{ file: 'src/orders/orders.controller.ts', action: 'create', explanation: 'Controlador de pedidos' }] },
    controls: [{ id: 'SEC-INPUT', status: 'cumple' }],
  });
  new AuditLog(auditFile(dir)).append('proposal.applied', 't1', { files: ['src/orders/orders.controller.ts'] });

  const r = inspectFile(p, 'src/orders/orders.controller.ts', CTRL);
  const [get, post] = r.endpoints;
  assert.equal(get?.path, '/orders/:id');
  assert.deepEqual(get?.params, [{ name: 'id', in: 'path', type: 'string' }]);
  assert.deepEqual(get?.errors, [{ status: 404, reason: 'Pedido no existe' }]);
  assert.deepEqual(get?.response.schema?.example, { id: '7f3c2a10-…', total: 1 });
  assert.equal(post?.response.status, 201);
  assert.equal(post?.body?.file, 'src/orders/dto.ts');
  assert.deepEqual(post?.body?.example, { email: 'usuario@ejemplo.com', quantity: 1, note: 'texto' });
  assert.equal(post?.body?.fields.find((f) => f.name === 'note')?.required, false);
  assert.ok(post?.idempotent);
  assert.deepEqual(post?.errors.map((e) => e.status), [409]);
  assert.deepEqual(post?.tests, [{ file: 'test/orders.e2e-spec.ts', authTested: true }]);
  assert.ok(get?.guards.includes('JwtAuthGuard'));

  assert.equal(r.aiChanges.length, 1);
  assert.equal(r.aiChanges[0]?.status, 'aplicada');
  assert.equal(r.aiChanges[0]?.explanation, 'Controlador de pedidos');
  assert.ok(endpointIndex(p).some((x) => x.file === 'src/orders/orders.controller.ts' && x.endpoints.length === 2));
});
