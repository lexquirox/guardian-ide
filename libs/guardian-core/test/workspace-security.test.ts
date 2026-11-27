import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AuditLog,
  auditFile,
  createWorkspaceEntry,
  writeWorkspaceAsset,
  findFiles,
  initProject,
  listTree,
  loadProject,
  readVersions,
  readWorkspaceFile,
  securityOptions,
  updateSecurityOptions,
  writeWorkspaceFile,
  WorkspaceError,
  type GuardianProject,
} from '../src/core/index.js';

/** PNG válido de 1×1 (para que el bloqueo sea por la ruta, no por la imagen). */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function project(): GuardianProject {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-ws-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  writeFileSync(join(dir, '.env'), 'SECRET=1\n');
  return loadProject(dir);
}

test('árbol: lista carpetas primero y marca rutas prohibidas', () => {
  const p = project();
  const root = listTree(p);
  assert.equal(root[0]?.type, 'dir');
  assert.equal(root.find((e) => e.name === '.env')?.locked, true);
  assert.ok(listTree(p, 'src').some((e) => e.name === 'payments'));
});

test('no se sale del proyecto ni sigue symlinks hacia afuera', () => {
  const p = project();
  assert.throws(() => readWorkspaceFile(p, '../etc/passwd'), WorkspaceError);
  assert.throws(() => readWorkspaceFile(p, '/etc/passwd'), WorkspaceError);
  symlinkSync('/etc', join(p.root, 'fuera'));
  assert.throws(() => readWorkspaceFile(p, 'fuera/hosts'), WorkspaceError);
  // Mismo error exista o no el archivo de fuera (no sirve para averiguar qué hay fuera).
  assert.throws(() => readWorkspaceFile(p, 'fuera/no-existe-de-verdad'), WorkspaceError);
  assert.throws(() => readWorkspaceFile(p, '.env'), /protegido/);
});

test('crear o guardar archivos nuevos dentro de un enlace hacia fuera no escribe fuera del proyecto', () => {
  const p = project();
  const outside = mkdtempSync(join(tmpdir(), 'guardian-out-'));
  symlinkSync(outside, join(p.root, 'fuera'));
  symlinkSync(join(outside, 'no-existe'), join(p.root, 'roto')); // enlace roto hacia fuera
  assert.throws(() => writeWorkspaceFile(p, 'fuera/nuevo.ts', 'export const x = 1;\n'), /apunta fuera del proyecto/);
  assert.throws(() => createWorkspaceEntry(p, 'fuera/otro.ts', 'file'), /apunta fuera del proyecto/);
  assert.throws(() => createWorkspaceEntry(p, 'fuera/sub/a.ts', 'file'), /apunta fuera del proyecto/);
  assert.throws(() => writeWorkspaceAsset(p, 'fuera/img.png', PNG), /apunta fuera del proyecto/);
  assert.throws(() => writeWorkspaceFile(p, 'roto', 'x'), /apunta fuera del proyecto/);
  assert.throws(() => createWorkspaceEntry(p, 'roto/a.ts', 'file'), /apunta fuera del proyecto/);
  assert.deepEqual(readdirSync(outside), [], 'nada se escribió fuera del proyecto');
  // Dentro del proyecto se sigue pudiendo crear en carpetas nuevas.
  assert.equal(createWorkspaceEntry(p, 'src/nueva/carpeta/a.ts', 'file').path, 'src/nueva/carpeta/a.ts');
});

test('abrir devuelve diagnósticos y endpoints en vivo', () => {
  const p = project();
  writeFileSync(join(p.root, 'src', 'routes.ts'), "router.get('/health', (q, s) => s.json({}));\n");
  const f = readWorkspaceFile(p, 'src/routes.ts');
  assert.equal(f.language, 'typescript');
  assert.deepEqual(f.endpoints.map((e) => `${e.method} ${e.path}`), ['GET /health']);
});

test('guardar: bloquea secretos, protege .guardian y detecta cambios externos', () => {
  const p = project();
  const key = 'sk-ant-api03-' + 'B'.repeat(40);
  const bad = writeWorkspaceFile(p, 'src/x.ts', `export const k = '${key}';\n`);
  assert.equal(bad.saved, false);
  assert.ok(bad.diagnostics.some((d) => d.code === 'secreto-detectado'));

  // La política se puede editar a mano, pero si queda inválida no se guarda (y se registra el intento).
  const pol = writeWorkspaceFile(p, '.guardian/policies/security.yaml', 'x');
  assert.equal(pol.saved, false);
  assert.match(pol.blocked ?? '', /inválida/);
  assert.equal(writeWorkspaceFile(p, '.guardian/secrets.map', 'X=1').saved, false);

  const ok = writeWorkspaceFile(p, 'src/x.ts', 'export const a = 1;\n');
  assert.equal(ok.saved, true);
  writeFileSync(join(p.root, 'src/x.ts'), 'export const a = 2;\n');
  const stale = writeWorkspaceFile(p, 'src/x.ts', 'export const a = 3;\n', { expectedHash: ok.hash });
  assert.equal(stale.saved, false);
  assert.match(stale.blocked ?? '', /cambió fuera/);

  const events = new AuditLog(auditFile(p.root)).readAll().filter((e) => e.type === 'file.saved');
  assert.equal(events.length, 3);
  assert.ok(findFiles(p, 'x.ts').includes('src/x.ts'));
});

test('opciones de seguridad: apagar controles crea versión y deja auditoría', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-opt-'));
  initProject(dir);
  const p = loadProject(dir);
  const opts = securityOptions(p);
  assert.ok(opts.controls.some((c) => c.id === 'SEC-JWT' && c.enabled));
  assert.equal(opts.endpointTesting.enabled, true);

  assert.throws(() => updateSecurityOptions(p, { disabledControls: ['SEC-JWT'], reason: 'corto' }), /motivo/);
  assert.throws(() => updateSecurityOptions(p, { disabledControls: ['SEC-SECRETS'], reason: 'No usamos secretos aquí' }), /obligatorio/);

  const before = readVersions(dir).current;
  const r = updateSecurityOptions(p, { disabledControls: ['SEC-WEBHOOK'], endpointTesting: { requireAuthTests: false }, reason: 'Proyecto sin webhooks por ahora' });
  assert.ok(!r.project.policy.securityControls.some((c) => c.id === 'SEC-WEBHOOK'));
  assert.ok(r.project.policy.catalog?.some((c) => c.id === 'SEC-WEBHOOK'));
  assert.equal(r.project.policy.endpointTesting?.requireAuthTests, false);
  assert.notEqual(r.version, before);
  // Se conservan los comentarios del YAML.
  assert.match(readFileSync(join(dir, '.guardian/policies/security.yaml'), 'utf8'), /# Pruebas de endpoints obligatorias/);
  assert.ok(new AuditLog(auditFile(dir)).readAll().some((e) => e.type === 'policy.updated'));
});

test('crear archivo o carpeta: dentro del proyecto, sin sobrescribir ni tocar rutas protegidas', () => {
  const p = project();
  assert.equal(createWorkspaceEntry(p, 'src/nuevo/servicio.ts', 'file').path, 'src/nuevo/servicio.ts');
  assert.equal(readFileSync(join(p.root, 'src/nuevo/servicio.ts'), 'utf8'), '');
  assert.throws(() => createWorkspaceEntry(p, 'src/nuevo/servicio.ts', 'file'), /ya existe/);
  assert.equal(createWorkspaceEntry(p, 'docs', 'dir').type, 'dir');
  assert.throws(() => createWorkspaceEntry(p, '.env.local', 'file'), /protegido/);
  assert.throws(() => createWorkspaceEntry(p, '.guardian/x.yaml', 'file'), /protegido/);
  assert.throws(() => createWorkspaceEntry(p, '../fuera.ts', 'file'), WorkspaceError);
});

test('las rutas mencionadas en la tarea se adjuntan solas (sin rutas prohibidas)', async () => {
  const { referencedFiles } = await import('../src/core/index.js');
  const p = project();
  writeFileSync(join(p.root, 'src', 'routes.ts'), 'export const r = 1;\n');
  const files = referencedFiles(p, '# Adecuación\n## Archivos\n- src/routes.ts\n- src/payments/limits.service.ts\n- .env\n- no/existe.ts\n- ../fuera.ts', ['src/payments/limits.service.ts']);
  assert.deepEqual(files.map((f) => f.path), ['src/routes.ts']);
});

test('imágenes: solo formatos válidos, sin scripts en SVG y fuera de rutas protegidas', () => {
  const d = mkdtempSync(join(tmpdir(), 'guardian-asset-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), d, { recursive: true });
  const p = loadProject(d);
  const png = Buffer.from('89504E470D0A1A0A0000000D4948445200000001000000010806000000', 'hex').toString('base64');
  const r = writeWorkspaceAsset(p, 'public/icons/icon-192.png', png);
  assert.equal(r.saved, true);
  assert.ok(existsSync(join(p.root, 'public/icons/icon-192.png')));
  assert.throws(() => writeWorkspaceAsset(p, 'public/x.png', Buffer.from('hola').toString('base64')), /no es una imagen/);
  assert.throws(() => writeWorkspaceAsset(p, 'public/x.js', png), /Solo se pueden guardar imágenes/);
  assert.throws(() => writeWorkspaceAsset(p, '.guardian/x.png', png), /protegido/);
  assert.throws(() => writeWorkspaceAsset(p, '../fuera.png', png));
  assert.throws(() => writeWorkspaceAsset(p, 'public/logo.svg', Buffer.from('<svg onload="alert(1)"></svg>').toString('base64')), /scripts/);
  assert.equal(writeWorkspaceAsset(p, 'public/logo.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64')).saved, true);
});

test('archivos grandes (.sql de varios MB): se abren por partes en solo lectura, cortando en líneas', async () => {
  const { MAX_EDIT_BYTES, PREVIEW_CHUNK_BYTES } = await import('../src/core/index.js');
  const p = project();
  const line = "INSERT INTO negocios (id, nombre) VALUES (1, 'Café ñandú');\n";
  writeFileSync(join(p.root, 'dump.sql'), line.repeat(Math.ceil((MAX_EDIT_BYTES + 500_000) / Buffer.byteLength(line))));
  const total = readFileSync(join(p.root, 'dump.sql')).length;

  const a = readWorkspaceFile(p, 'dump.sql');
  assert.equal(a.readOnly, true);
  assert.equal(a.language, 'sql');
  assert.equal(a.size, total);
  assert.equal(a.range!.start, 0);
  assert.ok(a.range!.end <= PREVIEW_CHUNK_BYTES && a.content.endsWith('\n'), 'corta en salto de línea');
  assert.ok(a.content.split('\n').filter(Boolean).every((l) => l + '\n' === line), 'no parte líneas ni caracteres');

  const b = readWorkspaceFile(p, 'dump.sql', { offset: a.range!.end });
  assert.equal(b.range!.start, a.range!.end, 'la siguiente parte empieza donde terminó la anterior');
  const last = readWorkspaceFile(p, 'dump.sql', { offset: total - 10 });
  assert.equal(last.range!.end, total);

  // Hasta 5 MB se abre completo y editable.
  writeFileSync(join(p.root, 'medio.sql'), line.repeat(Math.floor(2_000_000 / Buffer.byteLength(line))));
  const m = readWorkspaceFile(p, 'medio.sql');
  assert.ok(!m.readOnly && m.hash.length > 0);
  assert.equal(writeWorkspaceFile(p, 'medio.sql', m.content + '-- fin\n', { expectedHash: m.hash }).saved, true);
});
