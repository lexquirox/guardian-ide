import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { backendOverview, buildOpenApi, parseDrizzleSchema, projectDataModel, writeArchitecture } from '../src/core/index.js';

const SCHEMA = `import { pgTable, pgEnum, uuid, text, varchar, timestamp, integer, index, uniqueIndex, boolean } from 'drizzle-orm/pg-core';
export const estadoPedido = pgEnum('estado_pedido', ['pendiente', 'pagado', 'cancelado']);
// Usuarios de la app
export const usuarios = pgTable('usuarios', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: varchar('email', { length: 160 }).notNull().unique(),
  nombre: text('nombre'),
  activo: boolean('activo').notNull().default(true),
  creadoEn: timestamp('creado_en', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('usuarios_email_idx').on(t.email)]);
export const pedidos = pgTable('pedidos', {
  id: uuid('id').primaryKey().defaultRandom(),
  usuarioId: uuid('usuario_id').notNull().references(() => usuarios.id, { onDelete: 'cascade' }),
  estado: estadoPedido('estado').notNull().default('pendiente'),
  total: integer('total').notNull(),
}, (t) => [index('pedidos_usuario_idx').on(t.usuarioId, t.estado)]);
`;

const CONTROLLER = `import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
@Controller('pedidos')
@UseGuards(SessionGuard)
export class PedidosController {
  @Get()
  listar(@Query() q: ListarPedidosDto) { return []; }
  @Post()
  crear(@Body() dto: CrearPedidoDto) { return dto; }
  @Get(':id')
  uno(@Param('id') id: string) { return id; }
  @Delete(':id')
  borrar(@Param('id') id: string) { return id; }
}
`;
const DTO = `import { IsInt, IsOptional, IsIn, Min, MaxLength } from 'class-validator';
export class CrearPedidoDto {
  @IsInt() @Min(1)
  total!: number;
  @IsOptional() @MaxLength(200)
  nota?: string;
}
export class ListarPedidosDto {
  @IsOptional() @IsIn(['pendiente', 'pagado'])
  estado?: string;
}
`;
const WEBHOOKS = `export const WEBHOOK_EVENTS = ['pedido.creado', 'pedido.pagado'] as const;`;
const MAIN = `app.setGlobalPrefix('api');`;
const E2E = `it('lista', () => request(app).get('/pedidos').expect(401));`;

function put(root: string, f: string, c: string) {
  mkdirSync(dirname(join(root, f)), { recursive: true });
  writeFileSync(join(root, f), c);
}

test('modelo de datos de Drizzle: tablas, columnas, relaciones, índices y enums', () => {
  const m = parseDrizzleSchema([{ file: 'apps/api/src/db/schema.ts', content: SCHEMA }]);
  assert.deepEqual(m.tables.map((t) => t.name), ['usuarios', 'pedidos']);
  const u = m.tables[0]!;
  assert.deepEqual(u.columns.map((c) => c.name), ['id', 'email', 'nombre', 'activo', 'creado_en']);
  assert.equal(u.columns[0]!.pk, true);
  assert.equal(u.columns[0]!.default, 'gen_random_uuid()');
  assert.equal(u.columns[1]!.type, 'varchar(160)');
  assert.equal(u.columns[1]!.unique, true);
  assert.equal(u.columns[2]!.notNull, false);
  assert.equal(u.indexes[0]!.unique, true);
  const p = m.tables[1]!;
  assert.deepEqual(p.columns[1]!.references, { table: 'usuarios', column: 'id', onDelete: 'cascade' });
  assert.equal(p.columns[2]!.type, 'enum estado_pedido');
  assert.deepEqual(p.indexes[0]!.columns, ['usuario_id', 'estado']);
  assert.deepEqual(m.relations, [{ from: 'pedidos', column: 'usuario_id', to: 'usuarios', toColumn: 'id', onDelete: 'cascade', columns: ['usuario_id'], toColumns: ['id'] }]);
  assert.deepEqual(m.enums[0]!.values, ['pendiente', 'pagado', 'cancelado']);
});

test('backend y OpenAPI desde el código de NestJS', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-oa-'));
  const cfg = writeArchitecture(dir, { blueprint: 'web-api', mode: 'nueva' });
  const api = cfg.parts.find((p) => p.kind === 'nestjs')!.path;
  put(dir, `${api}/src/db/schema.ts`, SCHEMA);
  put(dir, `${api}/src/main.ts`, MAIN);
  put(dir, `${api}/src/modules/pedidos/pedidos.controller.ts`, CONTROLLER);
  put(dir, `${api}/src/modules/pedidos/dto/pedidos.dto.ts`, DTO);
  put(dir, `${api}/src/modules/webhooks/eventos.ts`, WEBHOOKS);
  put(dir, `${api}/test/pedidos.e2e-spec.ts`, E2E);

  assert.equal(projectDataModel(dir, cfg).tables.length, 2);
  const be = backendOverview(dir, cfg);
  assert.equal(be.globalPrefix, 'api');
  assert.equal(be.modules[0]!.name, 'pedidos');
  assert.equal(be.totals.endpoints, 4);
  assert.equal(be.modules[0]!.endpoints.find((e) => e.method === 'GET' && e.path === '/pedidos')!.tested, true);

  const doc = buildOpenApi(dir, cfg, { title: 'Servicios', prodUrl: 'https://api.ejemplo.com' });
  assert.equal(doc.openapi, '3.1.0');
  assert.deepEqual(doc.servers.map((s) => s.url), ['http://localhost:3000/api', 'https://api.ejemplo.com/api']);
  const post = doc.paths['/api/pedidos']!.post as { requestBody: { content: { 'application/json': { schema: { $ref: string } } } }; security: unknown[] };
  assert.equal(post.requestBody.content['application/json'].schema.$ref, '#/components/schemas/CrearPedidoDto');
  assert.deepEqual(post.security, [{ sesion: [] }]);
  const crear = doc.components.schemas.CrearPedidoDto as { properties: Record<string, { type: string; minimum?: number; maxLength?: number }>; required: string[] };
  assert.equal(crear.properties.total!.type, 'integer');
  assert.equal(crear.properties.total!.minimum, 1);
  assert.equal(crear.properties.nota!.maxLength, 200);
  assert.deepEqual(crear.required, ['total']);
  const list = doc.paths['/api/pedidos']!.get as { parameters: { name: string; in: string; schema: { enum?: string[] } }[] };
  assert.deepEqual(list.parameters.find((p) => p.name === 'estado')!.schema.enum, ['pendiente', 'pagado']);
  assert.ok(doc.paths['/api/pedidos/{id}']!.delete);
  assert.deepEqual(Object.keys(doc.webhooks ?? {}), ['pedido.creado', 'pedido.pagado']);
});
