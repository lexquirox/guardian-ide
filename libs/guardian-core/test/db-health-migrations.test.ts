import assert from 'node:assert/strict';
import { test } from 'node:test';
import { databaseHealth } from '../src/core/index.js';

const model = (migrations: string[]) => ({ tables: [], enums: [], relations: [], migrations }) as never;

test('migraciones: números repetidos solo dentro de la misma carpeta, con plan de renombre exacto', () => {
  const files = {
    'migrations/0101_fk_indexes.sql': 'CREATE INDEX a ON x (y);',
    'migrations/0102_drop_dup.sql': 'DROP INDEX b;',
    'migrations/0102_ix_routes.sql': 'CREATE INDEX c ON routes (vehicle_id);',
    'migrations/0103_user_settings.sql': 'ALTER TABLE u ADD c int;',
    'db/migrations/0101_fk_indexes_reports.sql': '-- 0101\nCREATE INDEX r ON reports (school_id);',
    'db/migrations/0103_fk_indexes_reports.sql': '-- 0103 (antes 0101)\nCREATE INDEX r ON reports (school_id);',
  } as Record<string, string>;
  const h = databaseHealth(model(Object.keys(files)), { readFile: (f) => files[f] });
  const ids = h.findings.map((f) => f.id).sort();
  assert.deepEqual(ids, ['migracion-copiada:db/migrations:0101_fk_indexes_reports.sql', 'migracion-repetida:migrations:0102']);
  const rep = h.findings.find((f) => f.id.startsWith('migracion-repetida'))!;
  assert.match(rep.task, /0102_ix_routes\.sql → 0104_ix_routes\.sql/);
  assert.match(rep.task, /action "delete"/);
  const copy = h.findings.find((f) => f.id.startsWith('migracion-copiada'))!;
  assert.match(copy.task, /borra 0103_fk_indexes_reports\.sql/);
});
