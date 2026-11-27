import assert from 'node:assert/strict';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkProposal, loadProject, runTask, scanFile, type LlmRequest } from '../src/core/index.js';

function freshProject() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

const CHECK = [
  { control: 'SEC-INPUT', status: 'cumple', evidence: 'sin entradas externas aquí' },
  { control: 'SEC-ERRORS', status: 'cumple', evidence: 'sin manejo de errores aquí' },
  { control: 'SEC-SECRETS', status: 'cumple', evidence: 'sin secretos en el archivo' },
];

function prop(file: string, content: string, designReferences: unknown[] = [], extraChecklist: unknown[] = []) {
  return JSON.stringify({
    plan: 'Crear componente de interfaz de prueba',
    reasoning: 'Validar las reglas de diseño de Guardian',
    businessImpact: 'Ninguno; prueba automatizada',
    rulesAffected: [],
    securityRisks: [{ risk: 'ninguno', mitigation: 'no aplica' }],
    changes: [{ file, action: 'create', content, explanation: 'componente' }],
    tests: [],
    securityChecklist: [...CHECK, ...extraChecklist],
    designReferences,
    requiresApproval: false,
  });
}

test('carga design.yaml y las referencias (texto e imagen)', () => {
  const p = freshProject();
  assert.ok(p.design);
  const paths = p.design!.references.map((r) => r.path);
  assert.ok(paths.includes('cards/producto.md'));
  const img = p.design!.references.find((r) => r.path === 'cards/producto-ejemplo.png');
  assert.equal(img?.kind, 'image');
  assert.equal(img?.mediaType, 'image/png');
  assert.ok(!paths.some((x) => x.endsWith('.keep')));
});

test('bloquea colores, tamaños de fuente y movimiento fuera de los tokens', () => {
  const p = freshProject();
  const css = `.x { color: #ff0000; background: #4f46e5; font-size: 15px; transition: transform 300ms ease-in; }\n.y { animation: fade 220ms cubic-bezier(0.2, 0, 0, 1); font-size: 16px; }`;
  const codes = scanFile('src/app/x.component.scss', css, p.policy, p.design).map((v) => v.code);
  assert.equal(codes.filter((c) => c === 'design:color').length, 1, 'solo #ff0000; #4f46e5 es token');
  assert.equal(codes.filter((c) => c === 'design:font-size').length, 1);
  assert.ok(codes.includes('design:duration'));
  assert.ok(codes.includes('design:easing'));
  assert.equal(scanFile('src/styles/tokens.scss', ':root{--x:#ff0000}', p.policy, p.design).length, 0, 'tokens exentos');
  assert.equal(scanFile('src/app/a.ts', 'const a = 1;', p.policy, p.design).length, 0, 'TS sin componente no aplica');
});

test('sin inventar: card sin referencia se rechaza; con referencia válida pasa', () => {
  const p = freshProject();
  const html = `<article class="card"><h3>Hola</h3></article>`;
  const file = 'src/app/product-card.component.html';
  const none = checkProposal(prop(file, html), p.policy, p.rules, p.design);
  assert.ok(none.violations.some((v) => v.code === 'design:referencia-faltante'));

  const bad = checkProposal(prop(file, html, [{ component: 'card', file, reference: 'cards/inventada.png' }]), p.policy, p.rules, p.design);
  assert.ok(bad.violations.some((v) => v.code === 'design:referencia-invalida'));

  const good = checkProposal(prop(file, html, [{ component: 'card', file, reference: 'cards/producto-ejemplo.png' }]), p.policy, p.rules, p.design);
  assert.deepEqual(good.violations, []);
  assert.deepEqual(good.design, [{ file, component: 'card', reference: 'cards/producto-ejemplo.png' }]);
});

test('componente sin ejemplos en su carpeta: no bloquea (no hay nada que copiar) y queda anotado', () => {
  const p = freshProject();
  const r = checkProposal(prop('src/app/hero.component.html', '<div class="slideshow"></div>'), p.policy, p.rules, p.design);
  assert.ok(!r.violations.some((v) => v.code.startsWith('design:')), JSON.stringify(r.violations));
  assert.ok(r.design?.some((d) => d.component === 'slideshow' && (d as { withoutExamples?: boolean }).withoutExamples));
});

test('falsos positivos de color: refs de plantilla, selectores, entidades y fragmentos no son colores', () => {
  const p = freshProject();
  const html = `<input #add type="text" /><a href="#bad">x</a><span>&#1234;</span><div style="color: var(--color-primary)"></div>`;
  assert.deepEqual(scanFile('src/app/x.component.html', html, p.policy, p.design).filter((v) => v.code === 'design:color'), []);
  const scss = `#fade, #add-btn { color: var(--color-primary); }\n.a:hover { background: rgba(var(--color-primary-rgb), 0.5); }`;
  assert.deepEqual(scanFile('src/app/x.component.scss', scss, p.policy, p.design).filter((v) => v.code === 'design:color'), []);
  const ts = `@Component({ selector: 'x', template: '<input #fab />', styles: [\`.x { color: var(--color-primary); }\`] })\nexport class X { go() { document.querySelector('#abc'); } }`;
  assert.deepEqual(scanFile('src/app/x.component.ts', ts, p.policy, p.design).filter((v) => v.code === 'design:color'), []);
});

test('colores reales fuera de la paleta se siguen bloqueando (style=, <style>, styles: y valores sueltos en TS)', () => {
  const p = freshProject();
  const html = `<div style="color: #ff0000"></div><style>.a { border-color: rgb(1, 2, 3); }</style>`;
  assert.equal(scanFile('src/app/x.component.html', html, p.policy, p.design).filter((v) => v.code === 'design:color').length, 2);
  const ts = `@Component({ selector: 'x', template: '', styles: [\`.x { background: #123456; }\`] })\nexport class X { chart = { color: '#abcdef' }; }`;
  assert.equal(scanFile('src/app/x.component.ts', ts, p.policy, p.design).filter((v) => v.code === 'design:color').length, 2);
});

test('font-size construido con tokens (calc/clamp con var) es válido; uno inventado no', () => {
  const p = freshProject();
  const ok = `.a { font-size: clamp(var(--font-sm), 2vw, var(--font-lg)); } .b { font-size: calc(var(--font-base) * 1.2); }`;
  assert.deepEqual(scanFile('src/app/a.component.scss', ok, p.policy, p.design).filter((v) => v.code === 'design:font-size'), []);
  assert.equal(scanFile('src/app/a.component.scss', '.a { font-size: 13px; }', p.policy, p.design).filter((v) => v.code === 'design:font-size').length, 1);
});

test('al modificar: solo cuenta lo que el cambio agrega (componentes y colores que ya estaban no bloquean)', () => {
  const p = freshProject();
  const file = 'src/app/product-card.component.html';
  const before = `<article class="card"><h3>Hola</h3></article>\n<p style="color: #ff0000">viejo</p>`;
  const after = `<article class="card"><h3>Hola, mundo</h3></article>\n<p style="color: #ff0000">viejo</p>`;
  const modify = (content: string) => JSON.stringify({ ...JSON.parse(prop(file, content)), changes: [{ file, action: 'modify', content, explanation: 'texto' }] });
  const readFile = (f: string) => (f === file ? before : undefined);
  const r = checkProposal(modify(after), p.policy, p.rules, p.design, { readFile });
  assert.ok(!r.violations.some((v) => v.code.startsWith('design:')), JSON.stringify(r.violations));

  const worse = after.replace('Hola, mundo', '<span style="color: #00ff00">nuevo</span>');
  const r2 = checkProposal(modify(worse), p.policy, p.rules, p.design, { readFile });
  assert.equal(r2.violations.filter((v) => v.code === 'design:color').length, 1, 'solo el color nuevo');
});

test('el modelo recibe el sistema de diseño y las imágenes de referencia de la tarea', async () => {
  const p = freshProject();
  let req: LlmRequest | undefined;
  await runTask(p, { complete: async (r) => ((req = r), 'x') }, 'Crear una card de producto para el catálogo', []);
  assert.ok(req!.system.includes('Sistema de diseño'));
  assert.ok(req!.system.includes('cards/producto.md'));
  assert.ok(req!.system.includes('Inicio[home→/inicio]'));
  assert.deepEqual(req!.attachments?.map((a) => a.label), ['cards/producto-ejemplo.png']);
});

test('las variables CSS de tokens no generan falsos positivos', () => {
  const p = freshProject();
  const css = `.b { transition: transform var(--dur-fast) var(--ease-standard); animation: in var(--dur-base) var(--ease-emphasized) both; }`;
  assert.deepEqual(scanFile('src/app/b.component.scss', css, p.policy, p.design), []);
  const mixed = `.b { transition: opacity var(--dur-fast) ease-in; }`;
  assert.deepEqual(scanFile('src/app/b.component.scss', mixed, p.policy, p.design).map((v) => v.code), ['design:easing']);
});

test('esqueletos de carga: vista con datos sin esqueleto se rechaza; con app-skeleton pasa', async () => {
  const { checkLoadingSkeletons } = await import('../src/core/design.js');
  const p = freshProject();
  const ds = p.design!;
  const ts = (tpl: string) => `@Component({ selector: 'app-lista', template: \`${tpl}\` })
export class Lista { items = httpResource<Item[]>(() => '/api/items'); }`;

  const sin = checkLoadingSkeletons([{ file: 'apps/web/src/app/lista.ts', content: ts('@if (items.isLoading()) { <mat-spinner /> } @else { <ul></ul> }') }], ds);
  assert.equal(sin.length, 1);
  assert.equal(sin[0]!.code, 'design:sin-esqueleto');
  assert.match(sin[0]!.message, /spinner/);

  const con = checkLoadingSkeletons([{ file: 'apps/web/src/app/lista.ts', content: ts('@if (items.isLoading()) { <app-skeleton variant="fila" /> } @else { <ul></ul> }') }], ds);
  assert.deepEqual(con, []);

  // Plantilla aparte: se lee del cambio o del proyecto.
  const comp = `@Component({ selector: 'app-lista', templateUrl: './lista.html' })
export class Lista { items = httpResource<Item[]>(() => '/api/items'); }`;
  const aparte = checkLoadingSkeletons([{ file: 'apps/web/src/app/lista.ts', content: comp }], ds, (f) => (f === 'apps/web/src/app/lista.html' ? '<p>Cargando…</p>' : undefined));
  assert.equal(aparte.length, 1);
  assert.equal(aparte[0]!.file, 'apps/web/src/app/lista.html');

  // @defer sin @placeholder
  const defer = checkLoadingSkeletons([{ file: 'apps/web/src/app/x.html', content: '@defer (on viewport) { <app-grafico /> }' }], ds);
  assert.equal(defer[0]!.code, 'design:defer-sin-esqueleto');
  const deferOk = checkLoadingSkeletons([{ file: 'apps/web/src/app/x.html', content: '@defer (on viewport) { <app-grafico /> } @placeholder { <app-skeleton variant="tarjeta" /> }' }], ds);
  assert.deepEqual(deferOk, []);

  // Se puede desactivar en design.yaml.
  assert.deepEqual(checkLoadingSkeletons([{ file: 'apps/web/src/app/lista.ts', content: ts('<ul></ul>') }], { ...ds, enforce: { ...ds.enforce, loadingSkeletons: false } }), []);
});

test('el prompt de diseño exige esqueletos de carga', async () => {
  const { designPromptBlock } = await import('../src/core/design.js');
  const p = freshProject();
  const block = designPromptBlock(p.design!, []);
  assert.match(block, /Estados de carga \(OBLIGATORIO\)/);
  assert.match(block, /app-skeleton/);
});

test('styles con selectores [atributo]: el ] del CSS no oculta los colores ni tamaños', () => {
  const p = freshProject();
  const ts = "@Component({\n  selector: 'app-x',\n  styles: [`button[disabled] { color: #ff0000; font-size: 15px; }`, `.ok { color: #4f46e5; }`],\n})\nexport class X {}\n";
  const codes = scanFile('src/app/x.component.ts', ts, p.policy, p.design).map((v) => v.code);
  assert.equal(codes.filter((c) => c === 'design:color').length, 1, 'solo #ff0000');
  assert.equal(codes.filter((c) => c === 'design:font-size').length, 1);
  const single = "@Component({ selector: 'app-y', styles: `a[href] { color: #ff0000; }` })\nexport class Y {}\n";
  assert.equal(scanFile('src/app/y.component.ts', single, p.policy, p.design).filter((v) => v.code === 'design:color').length, 1);
});

test('plantillas: [style.x], [style] y [ngStyle] con valores escritos a mano se revisan; con tokens no', () => {
  const p = freshProject();
  const html = [
    `<span [style.background]="'#123456'">a</span>`,
    `<span [ngStyle]="{ 'color': '#ff0000', fontSize: '15px' }">b</span>`,
    `<span [style]="'color: #00ff00'">c</span>`,
    `<span [style.font-size.px]="15">d</span>`,
    `<span [style.color]="ok ? 'var(--color-primary)' : '#4f46e5'" [ngStyle]="{ color: estado() }">e</span>`,
  ].join('\n');
  const v = scanFile('src/app/x.component.html', html, p.policy, p.design);
  assert.deepEqual(v.filter((x) => x.code === 'design:color').map((x) => x.line).sort(), [1, 2, 3], 'un aviso por color fuera de paleta');
  assert.deepEqual(v.filter((x) => x.code === 'design:font-size').map((x) => x.line).sort(), [2, 4]);
  // En una plantilla en línea (TS) el color no se avisa dos veces.
  const ts = "@Component({ selector: 'app-z', template: `<i [style.background]=\"'#123456'\"></i>` })\nexport class Z {}\n";
  assert.equal(scanFile('src/app/z.component.ts', ts, p.policy, p.design).filter((x) => x.code === 'design:color').length, 1);
});
