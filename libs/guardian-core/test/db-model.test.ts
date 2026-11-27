import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { databaseHealth, databasePromptBlock, parseDrizzleSchema, parseSqlMigrations, projectDataModel } from '../src/core/index.js';

const DOMINIO = `import { sql } from 'drizzle-orm';
import * as pgCore from 'drizzle-orm/pg-core';
import { bigint, check, foreignKey, index, integer, numeric, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
const timestamptz = (nombre: string) => pgCore.timestamp(nombre, { withTimezone: true, mode: 'date' });
const idInterno = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const tenantId = () => bigint('tenant_id', { mode: 'number' }).notNull();
export const clientes = pgTable(
  'clientes',
  {
    id: idInterno(),
    publicId: uuid('public_id').notNull().defaultRandom(),
    tenantId: tenantId(),
    email: text('email').notNull(),
    borradoEn: timestamptz('borrado_en'),
  },
  (t) => [
    unique('ux_clientes_tenant_id').on(t.tenantId, t.id),
    uniqueIndex('ux_clientes_email').on(t.tenantId, sql\`lower(\${t.email})\`).where(sql\`\${t.borradoEn} IS NULL\`),
    check('ck_clientes_email', sql\`char_length(\${t.email}) BETWEEN 3 AND 254\`),
  ],
);
export const pedidos = pgTable(
  'pedidos',
  {
    id: idInterno(),
    tenantId: tenantId(),
    clienteId: bigint('cliente_id', { mode: 'number' }).notNull(),
    total: numeric('total', { precision: 14, scale: 2 }).notNull(),
    creadoEn: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: 'fk_pedidos_cliente', columns: [t.tenantId, t.clienteId], foreignColumns: [clientes.tenantId, clientes.id] }).onDelete('restrict'),
  ],
);
`;
// Copia vieja: vuelve a definir clientes y además una tabla que ninguna migración crea.
const VIEJO = `import { pgTable, bigint, text, real, timestamp } from 'drizzle-orm/pg-core';
export const clientes = pgTable('clientes', { id: bigint('id', { mode: 'number' }).primaryKey(), email: text('email') });
export const customers = pgTable('customers', { id: bigint('id', { mode: 'number' }).primaryKey(), saldo: real('saldo'), alta: timestamp('alta') });
`;
const M0 = `-- Identidad
CREATE TABLE clientes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id bigint NOT NULL,
  email text NOT NULL,
  borrado_en timestamptz,
  CONSTRAINT ux_clientes_tenant_id UNIQUE (tenant_id, id),
  CONSTRAINT ck_clientes_email CHECK (char_length(email) BETWEEN 3 AND 254)
);
CREATE UNIQUE INDEX ux_clientes_email ON clientes (tenant_id, lower(email)) WHERE borrado_en IS NULL;
CREATE TABLE pedidos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id bigint NOT NULL,
  cliente_id bigint NOT NULL,
  total numeric(14,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_pedidos_cliente FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id) ON DELETE RESTRICT
);
CREATE TABLE eventos (
  id bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id bigint NOT NULL,
  fecha timestamptz NOT NULL,
  datos jsonb,
  PRIMARY KEY (id, fecha)
) PARTITION BY RANGE (fecha);
CREATE TABLE eventos_2026_11 PARTITION OF eventos FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END;
$$;
CREATE TRIGGER trg_clientes_updated_at BEFORE UPDATE ON clientes FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE clientes ENABLE ROW LEVEL SECURITY;
ALTER TABLE clientes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_aislamiento ON clientes USING (tenant_id = current_setting('app.tenant_id', true)::bigint) WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::bigint);
ALTER TABLE pedidos ENABLE ROW LEVEL SECURITY;
CREATE POLICY todo_abierto ON pedidos FOR SELECT USING (true);
`;
const M1 = `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lector') THEN CREATE ROLE lector NOLOGIN NOBYPASSRLS; END IF; END $$;
CREATE ROLE reportes LOGIN BYPASSRLS;
CREATE POLICY lector_ve ON clientes FOR SELECT TO lector USING (true);
CREATE OR REPLACE FUNCTION resolver(p_token text) RETURNS TABLE (tenant_id bigint, cliente_id bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$ BEGIN RETURN QUERY SELECT c.tenant_id, c.id FROM clientes c WHERE c.public_id::text = p_token; END $$;
CREATE MATERIALIZED VIEW mv_ventas_por_cliente AS
  SELECT p.tenant_id, p.cliente_id, sum(p.total) AS total_vendido, count(*) AS pedidos
  FROM pedidos p JOIN clientes c ON c.id = p.cliente_id
  GROUP BY p.tenant_id, p.cliente_id;
`;
const M1b = `CREATE INDEX ix_pedidos_creado ON pedidos (created_at);`;

function put(root: string, f: string, c: string) {
  mkdirSync(dirname(join(root, f)), { recursive: true });
  writeFileSync(join(root, f), c);
}

test('SQL: tablas, FKs compuestas, índices parciales, particiones, funciones, triggers, RLS, políticas, roles y vistas', () => {
  const s = parseSqlMigrations([
    { file: 'm/0000_inicial.sql', content: M0 },
    { file: 'm/0001_lector.sql', content: M1 },
  ]);
  const pedidos = s.tables.find((t) => t.name === 'pedidos')!;
  assert.deepEqual(pedidos.fks[0], { name: 'fk_pedidos_cliente', columns: ['tenant_id', 'cliente_id'], table: 'clientes', toColumns: ['tenant_id', 'id'], onDelete: 'restrict', onUpdate: undefined });
  assert.equal(s.tables.find((t) => t.name === 'eventos')!.partitionBy, 'RANGE (fecha)');
  assert.deepEqual(s.tables.find((t) => t.name === 'eventos')!.pk, ['id', 'fecha']);
  assert.equal(s.tables.find((t) => t.name === 'eventos_2026_11')!.partitionOf, 'eventos');
  const ix = s.indexes.find((i) => i.name === 'ux_clientes_email')!;
  assert.deepEqual([ix.columns, ix.unique, ix.where], [['tenant_id', 'lower(email)'], true, 'borrado_en IS NULL']);
  assert.deepEqual(s.rls.get('clientes'), { enabled: true, forced: true });
  assert.deepEqual(s.rls.get('pedidos'), { enabled: true, forced: false });
  assert.equal(s.policies.find((p) => p.name === 'lector_ve')!.roles, 'lector');
  assert.equal(s.triggers[0]!.fn, 'set_updated_at');
  const fn = s.routines.find((r) => r.name === 'resolver')!;
  assert.deepEqual([fn.security, fn.volatility, fn.language, fn.searchPath], ['definer', 'stable', 'plpgsql', undefined]);
  assert.match(fn.returns!, /^table \(tenant_id bigint/);
  assert.equal(s.routines.find((r) => r.name === 'set_updated_at')!.searchPath, 'pg_catalog');
  const v = s.views[0]!;
  assert.deepEqual([v.name, v.materialized, v.columns], ['mv_ventas_por_cliente', true, ['tenant_id', 'cliente_id', 'total_vendido', 'pedidos']]);
  assert.deepEqual(v.dependsOn.sort(), ['clientes', 'pedidos']);
  assert.deepEqual(
    s.roles.map((r) => [r.name, r.login, r.bypassRls]),
    [['lector', false, false], ['reportes', true, true]],
  );
});

test('Drizzle: columnas por funciones auxiliares, FK compuesta, índice parcial con expresión y CHECK', () => {
  const m = parseDrizzleSchema([{ file: 'api/src/database/schema/dominio.ts', content: DOMINIO }]);
  const c = m.tables.find((t) => t.name === 'clientes')!;
  const id = c.columns.find((x) => x.name === 'id')!;
  assert.deepEqual([id.type, id.pk, id.identity, id.default], ['bigint', true, true, 'identity']);
  assert.equal(c.columns.find((x) => x.name === 'borrado_en')!.type, 'timestamptz');
  assert.deepEqual(c.indexes.find((i) => i.name === 'ux_clientes_email'), { name: 'ux_clientes_email', columns: ['tenant_id', 'lower(email)'], unique: true, where: 'borrado_en IS NULL', method: undefined, source: 'drizzle' });
  assert.deepEqual(c.checks, [{ name: 'ck_clientes_email', expr: 'char_length(email) BETWEEN 3 AND 254' }]);
  assert.equal(m.tables.find((t) => t.name === 'pedidos')!.columns.find((x) => x.name === 'total')!.type, 'numeric(14,2)');
  assert.deepEqual(m.relations, [{ from: 'pedidos', column: 'cliente_id', to: 'clientes', toColumn: 'id', onDelete: 'restrict', columns: ['tenant_id', 'cliente_id'], toColumns: ['tenant_id', 'id'], name: 'fk_pedidos_cliente' }]);
});

test('modelo del proyecto: une Drizzle y migraciones; la revisión encuentra los problemas reales y reconoce lo bueno', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-db-'));
  put(root, 'apps/api/package.json', '{}');
  put(root, 'apps/api/src/database/schema/dominio.ts', DOMINIO);
  put(root, 'apps/api/src/database/schema.ts', VIEJO);
  put(root, 'apps/api/src/database/migrations/0000_inicial.sql', M0);
  put(root, 'apps/api/src/database/migrations/0001_lector.sql', M1);
  put(root, 'apps/api/src/database/migrations/0001_indices.sql', M1b);
  const m = projectDataModel(root, { parts: [{ kind: 'nestjs', path: 'apps/api', name: 'api' }] } as never);

  const clientes = m.tables.find((t) => t.name === 'clientes')!;
  assert.deepEqual(clientes.defined, ['drizzle', 'sql']);
  assert.equal(clientes.duplicates?.length, 1, 'la copia de schema.ts queda anotada');
  assert.equal(clientes.columns.length, 5, 'se queda la definición más completa');
  assert.deepEqual(clientes.rls, { enabled: true, forced: true });
  assert.deepEqual(clientes.policies!.map((p) => p.name).sort(), ['lector_ve', 'tenant_aislamiento']);
  assert.equal(clientes.triggers?.[0]?.name, 'trg_clientes_updated_at');
  assert.deepEqual(m.tables.find((t) => t.name === 'eventos')!.partitions, ['eventos_2026_11']);
  assert.ok(!m.tables.some((t) => t.name === 'eventos_2026_11'), 'las particiones no son tablas aparte');
  assert.equal(m.views?.[0]?.name, 'mv_ventas_por_cliente');
  assert.deepEqual(m.routines?.find((r) => r.name === 'set_updated_at')?.usedBy, ['clientes.trg_clientes_updated_at']);

  const h = databaseHealth(m);
  const ids = h.findings.map((f) => f.id.split(':')[0]);
  for (const id of ['duplicada-drizzle', 'sin-migracion', 'gemelas', 'dinero-flotante', 'fecha-sin-zona', 'rls-sin-force', 'politica-abierta', 'rol-privilegiado', 'definer-sin-search-path', 'migracion-repetida', 'fk-sin-indice', 'updated-sin-trigger', 'sin-rls'])
    assert.ok(ids.includes(id), `falta el hallazgo ${id}: ${ids.join(', ')}`);
  // La política USING (true) dirigida a un rol dedicado NO es un hallazgo; la abierta a todos sí.
  assert.ok(h.findings.some((f) => f.id === 'politica-abierta:pedidos.todo_abierto'));
  assert.ok(!h.findings.some((f) => f.id.includes('lector_ve')));
  // La FK compuesta de pedidos no tiene índice que empiece por (tenant_id, cliente_id).
  assert.ok(h.findings.some((f) => f.id === 'fk-sin-indice:pedidos:tenant_id,cliente_id'));
  // eventos tiene tenant_id y no tiene RLS.
  assert.ok(h.findings.some((f) => f.id === 'sin-rls:eventos'));
  assert.ok(h.strengths.some((s) => /Particiones/.test(s)) && h.strengths.some((s) => /parciales/.test(s)));
  assert.ok(h.score < 100 && h.score >= 0);
  assert.ok(h.findings.every((f) => f.task.length > 20));

  const block = databasePromptBlock(m, h);
  assert.match(block, /Base de datos \(estándar de Guardian/);
  assert.match(block, /search_path/);
  assert.match(block, /Hallazgos actuales/);
});
