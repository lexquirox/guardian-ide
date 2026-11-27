import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { contrastRatio, derivePalette } from '@guardian/contracts';
import {
  addDesignReference,
  applyDesignSetup,
  componentsForTask,
  createApp,
  designOverview,
  designPromptBlock,
  designReferenceImage,
  designSetupFrom,
  loadDesign,
  referencesFor,
  removeDesignReference,
  checkDesignReferences,
  initProject,
} from '../src/core/index.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'guardian-design-'));
// PNG de 1x1 válido.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('paleta: contraste AA del texto sobre el color principal, claro y oscuro', () => {
  for (const primary of ['#FACC15', '#4F46E5', '#0F766E', '#F97316']) {
    const { light, dark } = derivePalette(primary, undefined, 'frio');
    assert.ok(contrastRatio(light.primary!, light['primary-contrast']!) >= 4.5 || light['primary-contrast'] === '#111827', primary);
    assert.ok(contrastRatio(light.text!, light.surface!) >= 7, 'texto legible en claro');
    assert.ok(contrastRatio(dark.text!, dark.surface!) >= 7, 'texto legible en oscuro');
    assert.match(light['shadow-primary']!, /^rgba\(/);
  }
  assert.equal(derivePalette('#FACC15').light['primary-contrast'], '#111827', 'amarillo lleva texto oscuro');
});

test('diseño desde el asistente: design.yaml, pantallas con nota e imagen, logo y prompt', () => {
  const dir = tmp();
  initProject(dir);
  assert.equal(designOverview(dir).exists, false);

  const ds = applyDesignSetup(dir, {
    name: 'Cobros RD',
    primary: '#0F766E',
    accent: '#F97316',
    neutral: 'calido',
    themes: 'ambos',
    shape: 'redondeado',
    font: 'poppins',
    notes: '- Botones con texto en mayúscula inicial\nIconos de trazo fino',
    logo: { name: 'logo.png', base64: PNG },
    screens: [
      { id: 'login', notes: 'Fondo con foto del condominio a la izquierda en escritorio.', images: [{ name: 'Login Figma.png', base64: PNG }] },
      { id: 'mi-panel', title: 'Panel del residente' },
    ],
  });
  assert.equal(ds.tokens.colors.primary, '#0F766E');
  assert.equal(ds.tokens.radii.lg, '22px');
  assert.match(ds.tokens.fonts.body!, /Poppins/);
  assert.equal(ds.themes.oscuro?.scheme, 'dark');
  assert.ok(ds.rules.includes('[equipo] Botones con texto en mayúscula inicial'));
  assert.equal(ds.brand?.logo, 'shared/logo-cobros-rd.png');

  const login = ds.components.find((c) => c.kind === 'pantalla-login')!;
  assert.equal(login.folder, 'pantalla-login');
  assert.ok(ds.references.some((r) => r.path === 'pantalla-login/login-figma.png' && r.kind === 'image'));
  assert.match(readFileSync(join(dir, '.guardian/design/pantalla-login/descripcion.md'), 'utf8'), /Fondo con foto del condominio/);
  assert.ok(ds.components.some((c) => c.kind === 'pantalla-panel-del-residente'));

  // La tarea que menciona el login recibe sus referencias.
  const kinds = componentsForTask('Construye la pantalla de inicio de sesión', ds);
  assert.ok(kinds.includes('pantalla-login'));
  const refs = referencesFor(kinds, ds).map((r) => r.path);
  assert.ok(refs.includes('pantalla-login/login-figma.png'));
  assert.ok(refs.includes('shared/logo-cobros-rd.png'));
  assert.match(designPromptBlock(ds, []), /Marca: Cobros RD/);
  assert.match(designPromptBlock(ds, []), /Tipografía: body=/);

  // Código del login sin citar referencia → Guardian lo bloquea; citándola, pasa.
  const code = [{ file: 'apps/web/src/app/app.routes.ts', content: "export const routes = [{ path: 'login', loadComponent: () => import('./login') }];" }];
  assert.ok(checkDesignReferences(code, [], ds).violations.some((v) => v.code === 'design:referencia-faltante'));
  assert.deepEqual(
    checkDesignReferences(code, [{ component: 'pantalla-login', file: code[0]!.file, reference: 'pantalla-login/descripcion.md' }], ds).violations,
    [],
  );

  // Vista general, imagen y edición posterior.
  const ov = designOverview(dir);
  assert.equal(ov.screens.length, 2);
  assert.equal(ov.screens[0]!.refs.length, 2);
  assert.ok(ov.dark && ov.dark.surface);
  assert.match(ov.applyTask, /tokens\.scss/);
  // Con capturas: la tarea pide parecerse a ellas, construir el layout y la primera pantalla.
  assert.match(ov.applyTask, /aspecto de las referencias/);
  assert.match(ov.applyTask, /\.guardian\/design\/pantalla-login\//);
  assert.match(ov.applyTask, /pantalla «Inicio de sesión» completa|pantalla «.+» completa/);
  assert.match(ov.applyTask, /van adjuntas \(1\)/, 'el logo no cuenta como referencia visual');
  assert.match(ov.applyTask, /Reemplaza POR COMPLETO la página de ejemplo de Angular/);
  assert.equal(ov.appPlaceholder, false, 'sin apps/web no hay página de ejemplo');
  mkdirSync(join(dir, 'apps/web/src/app'), { recursive: true });
  writeFileSync(join(dir, 'apps/web/src/app/app.html'), '<!-- * * is only a placeholder * * -->');
  assert.equal(designOverview(dir).appPlaceholder, true);
  // La tarea nombra la carpeta → recibe sus imágenes primero; las ideas generales al final.
  const named = referencesFor([], loadDesign(dir)!, ov.applyTask).map((r) => r.path);
  assert.ok(named[0]!.startsWith('pantalla-login/'));
  assert.ok(named.includes('pantalla-login/login-figma.png'));
  assert.equal(named.at(-1)?.startsWith('shared/'), true);
  assert.match(designPromptBlock(ds, referencesFor(kinds, ds)), /el resultado debe parecerse a ellas/);
  assert.equal(designReferenceImage(dir, 'pantalla-login/login-figma.png').mediaType, 'image/png');

  const again = designSetupFrom(dir)!;
  assert.equal(again.primary, '#0F766E');
  assert.deepEqual(again.screens!.map((s) => s.id), ['login', 'panel-del-residente']);
  assert.match(again.notes!, /Iconos de trazo fino/);

  // Quitar una pantalla del asistente la saca del design.yaml (las carpetas se conservan).
  applyDesignSetup(dir, { ...again, screens: [{ id: 'login' }] });
  assert.ok(!loadDesign(dir)!.components.some((c) => c.kind === 'pantalla-panel-del-residente'));
  assert.match(readFileSync(join(dir, '.guardian/design/pantalla-login/descripcion.md'), 'utf8'), /condominio/, 'la nota anterior se conserva si no se cambia');
});

test('referencias: solo imágenes reales y carpetas conocidas; sin salir de .guardian/design', () => {
  const dir = tmp();
  initProject(dir);
  applyDesignSetup(dir, { primary: '#4F46E5', screens: [{ id: 'registro' }] });
  const added = addDesignReference(dir, { folder: 'pantalla-registro', name: 'captura.png', base64: PNG });
  assert.equal(added.path, 'pantalla-registro/captura.png');
  const note = addDesignReference(dir, { folder: 'pantalla-registro', name: 'Validación', text: 'Mostrar requisitos de la contraseña.' });
  assert.equal(note.path, 'pantalla-registro/validacion.md');

  assert.throws(() => addDesignReference(dir, { folder: 'pantalla-registro', name: 'x.png', base64: Buffer.from('<svg onload=alert(1)>').toString('base64') }), /no es una imagen/);
  assert.throws(() => addDesignReference(dir, { folder: '../../etc', name: 'x', text: 'a' }), /Carpeta inválida/);
  assert.throws(() => addDesignReference(dir, { folder: 'no-existe', name: 'x', text: 'a' }), /no pertenece/);
  assert.throws(() => designReferenceImage(dir, '../guardian.config.yaml'), /inválida/);
  assert.throws(() => removeDesignReference(dir, 'pantalla-registro/../../guardian.config.yaml'), /inválida/);
  assert.throws(() => applyDesignSetup(dir, { primary: 'red' }), /#RRGGBB/);

  removeDesignReference(dir, 'pantalla-registro/captura.png');
  assert.ok(!existsSync(join(dir, '.guardian/design/pantalla-registro/captura.png')));
  const audit = readFileSync(join(dir, '.guardian/audit/audit.jsonl'), 'utf8');
  assert.match(audit, /design\.reference\.removed/);
});

test('app nueva con diseño: plan incluye «Aplicar el diseño» después de la arquitectura', () => {
  // createApp exige una carpeta vacía que ya exista.
  const dir = join(tmp(), 'cobros');
  mkdirSync(dir);
  const { plan } = createApp(dir, {
    name: 'cobros',
    blueprint: 'web-api',
    database: 'postgres',
    design: { primary: '#0F766E', themes: 'claro', screens: [{ id: 'login' }, { id: 'inicio' }] },
  });
  const ids = plan.map((p) => p.id);
  assert.ok(ids.indexOf('aplicar-diseno') > ids.indexOf('diseno'));
  const step = plan.find((p) => p.id === 'aplicar-diseno')!;
  assert.match(step.task!, /Inicio de sesión, Inicio \/ dashboard/);
  assert.equal(loadDesign(dir)!.brand?.name, 'cobros');
  assert.equal(loadDesign(dir)!.themes.oscuro, undefined);
});

test('app nueva: avance por fases (estructura → … → pantallas) y siguiente paso', async () => {
  const { buildProgress, executionBlock } = await import('../src/core/index.js');
  const dir = join(tmp(), 'tienda');
  mkdirSync(dir);
  createApp(dir, { name: 'tienda', blueprint: 'web-api', database: 'postgres', design: { primary: '#0F766E', screens: [{ id: 'login' }] } });
  let b = buildProgress(dir);
  assert.equal(b.active, true);
  assert.deepEqual(b.phases.map((p) => p.id), ['estructura', 'arquitectura', 'compila', 'backend', 'datos', 'conexion', 'autenticacion', 'modulos', 'diseno', 'web', 'app-web', 'pantallas', 'empaquetado']);
  assert.equal(b.current, 'estructura');
  assert.equal(b.next?.kind, 'terminal');
  assert.match(b.next!.command!, /@angular\/cli/);
  assert.match(executionBlock(dir)!, /Construcción de la app nueva/);

  // Con las partes creadas y el documento de arquitectura, la fase pasa al backend.
  const { writeFileSync: w, mkdirSync: md } = await import('node:fs');
  md(join(dir, 'apps/web/src/app'), { recursive: true });
  w(join(dir, 'apps/web/package.json'), JSON.stringify({ dependencies: { '@angular/core': '21' } }));
  w(join(dir, 'apps/web/angular.json'), '{}');
  md(join(dir, 'apps/api/src'), { recursive: true });
  w(join(dir, 'apps/api/package.json'), JSON.stringify({ dependencies: { '@nestjs/core': '11', helmet: '8', '@nestjs/throttler': '6', '@nestjs/config': '4', '@nestjs/terminus': '11', 'class-validator': '0', 'drizzle-orm': '0', pg: '8', '@nestjs/schedule': '6', argon2: '0', 'cookie-parser': '1', zod: '3', 'class-transformer': '0' } }));
  w(join(dir, 'apps/api/nest-cli.json'), '{}');
  md(join(dir, 'docs'));
  w(join(dir, 'docs/arquitectura.md'), '# Arquitectura');
  b = buildProgress(dir);
  assert.equal(b.phases.find((p) => p.id === 'arquitectura')!.status, 'hecho');
  assert.equal(b.current, 'backend');
  assert.equal(b.action, 'Creando el backend');
  assert.equal(b.next?.kind, 'ia');

  // Proyecto existente: no hay fases de construcción.
  const plain = tmp();
  initProject(plain);
  assert.equal(buildProgress(plain).active, false);
});

test('componentes con patrón de Guardian, scripts para ejecutar y empaquetado móvil/escritorio', async () => {
  const { buildProgress, designOverview: ov, AuditLog, auditFile } = await import('../src/core/index.js');
  const dir = join(tmp(), 'citas');
  mkdirSync(dir);
  createApp(dir, {
    name: 'citas',
    blueprint: 'web-api',
    database: 'postgres',
    platforms: ['movil', 'escritorio'],
    design: { primary: '#2563EB', screens: [{ id: 'login' }], components: [{ kind: 'button', notes: 'Botones en píldora.' }] },
  });
  // Componentes base con su patrón (referencia de texto) desde el primer día.
  const o = ov(dir);
  for (const k of ['button', 'input', 'card', 'header', 'mobile-nav', 'table', 'modal', 'alert']) {
    const c = o.components.find((x) => x.kind === k);
    assert.ok(c?.pattern, `patrón de ${k}`);
  }
  assert.match(readFileSync(join(dir, '.guardian/design/buttons/indicaciones-del-equipo.md'), 'utf8'), /píldora/);
  assert.match(readFileSync(join(dir, '.guardian/design/inputs/patron-guardian.md'), 'utf8'), /Etiqueta visible/);

  // Scripts para ejecutar y construir.
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  for (const s of ['dev', 'dev:web', 'dev:api', 'build:web', 'build:api', 'build:android', 'build:ios', 'build:desktop']) assert.ok(pkg.scripts[s], s);
  assert.ok(existsSync(join(dir, 'scripts/dev.mjs')));
  assert.match(readFileSync(join(dir, 'apps/desktop/electron-builder.yml'), 'utf8'), /appId: com\.citas\.app/);
  assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /npm run build:android/);

  const b = buildProgress(dir);
  assert.equal(b.phases.at(-1)!.id, 'empaquetado');
  assert.ok(b.phases.at(-1)!.items.some((i) => /Android/.test(i.title)));
  assert.deepEqual(b.run, { script: 'dev', web: 'http://localhost:4200', api: 'http://localhost:3000/health' });

  // Una propuesta aplicada en la API aparece como validada en la fase Backend.
  const audit = new AuditLog(auditFile(dir));
  audit.append('task.received', 't1', { task: 'Agrega Helmet a la API' });
  audit.append('proposal.pending', 't1', {
    proposal: { plan: 'Helmet', changes: [{ file: 'apps/api/src/main.ts', action: 'modify', explanation: 'helmet' }] },
    controls: [{ id: 'SEC-HEADERS', status: 'cumple' }],
  });
  audit.append('proposal.applied', 't1', { files: ['apps/api/src/main.ts'] });
  const v = buildProgress(dir).phases.find((p) => p.id === 'backend')!.validated;
  assert.equal(v[0]?.taskId, 't1');
  assert.deepEqual(v[0]?.files, ['apps/api/src/main.ts']);
  assert.equal(v[0]?.controlsOk, 1);
});

test('referencias visuales sin diseño definido: se crea la base y la imagen queda con su nota', () => {
  const dir = tmp();
  initProject(dir);
  assert.equal(designOverview(dir).exists, false);
  const r = addDesignReference(dir, { folder: 'buttons', name: 'Captura boton primario.png', base64: PNG, note: 'Tomar el radio y la sombra del botón azul.' });
  assert.equal(r.path, 'buttons/captura-boton-primario.png');
  assert.match(readFileSync(join(dir, '.guardian/design/buttons/captura-boton-primario.md'), 'utf8'), /radio y la sombra/);
  const o = designOverview(dir);
  assert.equal(o.exists, true);
  const btn = o.components.find((c) => c.kind === 'button')!;
  assert.ok(btn.pattern);
  assert.ok(btn.refs.some((x) => x.kind === 'image'));
  // Ideas generales (moodboard) van a shared/.
  assert.equal(addDesignReference(dir, { folder: 'shared', name: 'inspiracion.webp', base64: PNG }).path, 'shared/inspiracion.png');
});
