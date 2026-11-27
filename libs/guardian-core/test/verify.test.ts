import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  ApplyBlockedError,
  angularWiring,
  applyProposal,
  checkImportTargets,
  compileStatus,
  decide,
  loadProject,
  nestWiring,
  parseDiagnostics,
  runTask,
  verifyProject,
  type LlmProvider,
} from '../src/core/index.js';

const NODE_MODULES = join(import.meta.dirname, '..', '..', '..', 'node_modules');

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-verify-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  const put = (f: string, c: string) => {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), c);
  };
  symlinkSync(NODE_MODULES, join(dir, 'node_modules'), 'dir');
  put('.guardian/architecture.yaml', 'blueprint: web-api\nmode: existente\nparts:\n  - { name: lib, path: libs/core, kind: contracts }\n');
  put('libs/core/tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'nodenext', moduleResolution: 'nodenext', target: 'es2022', noEmit: true, skipLibCheck: true }, include: ['src'] }));
  put('libs/core/package.json', JSON.stringify({ name: 'core', type: 'module' }));
  put('libs/core/src/total.ts', 'export const total = (a: number, b: number): number => a + b;\n');
  return { dir, put };
}

const CHECK = [
  { control: 'SEC-INPUT', status: 'cumple', evidence: 'Sin entradas externas en esta prueba' },
  { control: 'SEC-ERRORS', status: 'cumple', evidence: 'Sin manejo de errores en esta prueba' },
  { control: 'SEC-SECRETS', status: 'cumple', evidence: 'Sin secretos en el código de prueba' },
];
const proposal = (file: string, content: string) =>
  JSON.stringify({
    plan: 'Cambio de prueba para la verificación de compilación',
    reasoning: 'Validar que Guardian compila antes de dar el cambio por bueno',
    businessImpact: 'Ninguno; prueba automatizada',
    rulesAffected: [],
    securityRisks: [{ risk: 'Ninguno relevante', mitigation: 'No aplica a la prueba' }],
    changes: [{ file, action: 'create', content, explanation: 'archivo de prueba' }],
    tests: [],
    securityChecklist: CHECK,
    requiresApproval: false,
  });

test('verificación real: tsc encuentra los errores y el informe queda guardado', async () => {
  const { dir, put } = project();
  let rep = await verifyProject(dir);
  assert.equal(rep.parts[0]!.status, 'ok');
  put('libs/core/src/malo.ts', "import { nada } from './no-existe.js';\nexport const x: number = 'texto';\n");
  assert.equal(compileStatus(dir)[0]!.stale, true);
  rep = await verifyProject(dir, { onlyStale: true });
  const r = rep.parts[0]!;
  assert.equal(r.status, 'error');
  assert.ok(r.errors.some((e) => e.code === 'TS2307' && e.file === 'libs/core/src/malo.ts'));
  assert.ok(r.errors.some((e) => e.code === 'TS2322'));
});

test('al aplicar: un cambio que no compila se deshace; uno que compila se aplica', async () => {
  const { dir } = project();
  const p = loadProject(dir);
  const mk = async (file: string, content: string) => {
    const r = await runTask(p, { complete: async () => proposal(file, content) } as LlmProvider, 'Cambio', []);
    assert.equal(r.status, 'pending_approval', JSON.stringify((r as { violations?: unknown }).violations));
    decide(p.root, r.taskId, 'approved', 'ok');
    return r.taskId;
  };
  const bad = await mk('libs/core/src/doble.ts', "import { total } from './total.js';\nexport const doble: string = total(1, 2);\n");
  await assert.rejects(() => applyProposal(p, bad), (e: unknown) => e instanceof ApplyBlockedError && /no compila/.test(e.message) && e.violations.some((v) => v.code === 'no-compila'));
  assert.equal(existsSync(join(dir, 'libs/core/src/doble.ts')), false, 'se deshizo');
  const good = await mk('libs/core/src/doble.ts', "import { total } from './total.js';\nexport const doble = (n: number): number => total(n, n);\n");
  // Mientras compila, el proceso sigue atendiendo (antes spawnSync congelaba todo el servidor).
  let ticks = 0;
  const beat = setInterval(() => ticks++, 5);
  try {
    await applyProposal(p, good);
  } finally {
    clearInterval(beat);
  }
  assert.ok(ticks > 0, 'el bucle de eventos siguió respondiendo durante la compilación');
  assert.match(readFileSync(join(dir, 'libs/core/src/doble.ts'), 'utf8'), /total\(n, n\)/);
  assert.equal(compileStatus(dir)[0]!.status, 'ok');
});

test('al aplicar: dos aplicaciones del mismo proyecto van en fila y la segunda ve la primera', async () => {
  const { dir } = project();
  const p = loadProject(dir);
  const mk = async (file: string, content: string) => {
    const r = await runTask(p, { complete: async () => proposal(file, content) } as LlmProvider, 'Cambio', []);
    assert.equal(r.status, 'pending_approval', JSON.stringify((r as { violations?: unknown }).violations));
    decide(p.root, r.taskId, 'approved', 'ok');
    return r.taskId;
  };
  const a = await mk('libs/core/src/a.ts', 'export const a = 1;\n');
  const b = await mk('libs/core/src/b.ts', 'export const b = 2;\n');
  const [ra, rb, again] = await Promise.allSettled([applyProposal(p, a), applyProposal(p, b), applyProposal(p, a)]);
  assert.equal(ra.status, 'fulfilled');
  assert.equal(rb.status, 'fulfilled');
  assert.equal(again.status, 'rejected', 'la misma propuesta no se aplica dos veces');
  assert.match(String((again as PromiseRejectedResult).reason), /ya fue aplicada/);
});

test('antes de aprobar: imports a archivos inexistentes y sin extensión con nodenext', () => {
  const { dir } = project();
  const v = checkImportTargets(dir, [
    { file: 'libs/core/src/a.ts', action: 'create', content: "import { total } from './total';\nimport { k } from '../database/database.constants.js';\nimport { b } from './b.js';\n" },
    { file: 'libs/core/src/b.ts', action: 'create', content: 'export const b = 1;\n' },
  ]);
  assert.deepEqual(v.map((x) => x.code).sort(), ['import-inexistente', 'import-sin-extension']);
  assert.match(v.find((x) => x.code === 'import-sin-extension')!.message, /'\.\/total' → '\.\/total\.js'/);
  assert.match(v.find((x) => x.code === 'import-inexistente')!.message, /database\.constants/);
});

test('cableado: módulos de Nest alcanzables desde AppModule y pantallas en las rutas', () => {
  const { dir, put } = project();
  put('apps/api/src/main.ts', 'const app = await NestFactory.create(AppModule);');
  put('apps/api/src/app.module.ts', '@Module({ imports: [ConfigModule.forRoot(), HealthModule] })\nexport class AppModule {}');
  put('apps/api/src/health/health.module.ts', '@Module({ controllers: [HealthController] })\nexport class HealthModule {}');
  put('apps/api/src/health/health.controller.ts', "@Controller('health')\nexport class HealthController {}");
  put('apps/api/src/facciones/admin/auth/admin-auth.module.ts', '@Module({ controllers: [AdminAuthController] })\nexport class AdminAuthModule {}');
  put('apps/api/src/facciones/admin/auth/admin-auth.controller.ts', "@Controller('admin/auth')\nexport class AdminAuthController {}");
  const w = nestWiring(dir, 'apps/api');
  assert.equal(w.appModule, 'AppModule');
  assert.deepEqual(w.controllers.map((c) => [c.name, c.reachable]).sort(), [['AdminAuthController', false], ['HealthController', true]]);

  put('apps/web/src/app/app.routes.ts', 'export const routes: Routes = [];');
  put('apps/web/src/app/features/inicio/inicio.ts', '@Component({})\nexport class Inicio {}');
  assert.equal(angularWiring(dir, 'apps/web').routeCount, 0);
  put('apps/web/src/app/app.routes.ts', "export const routes: Routes = [{ path: '', loadComponent: () => import('./features/inicio/inicio') }];");
  const a = angularWiring(dir, 'apps/web');
  assert.equal(a.routeCount, 1);
  assert.ok(a.routed.has('apps/web/src/app/features/inicio/inicio.ts'));
});

test('diagnósticos de ngc (formato con colores) y de tsc', () => {
  const ngc = '\u001b[96msrc/app/x/x.ts\u001b[0m:\u001b[93m2\u001b[0m:\u001b[93m47\u001b[0m - \u001b[91merror\u001b[0m\u001b[90m TS2339: \u001b[0mProperty \'nada\' does not exist on type \'X\'.';
  assert.deepEqual(parseDiagnostics(ngc, 'apps/web'), [{ file: 'apps/web/src/app/x/x.ts', line: 2, col: 47, code: 'TS2339', message: "Property 'nada' does not exist on type 'X'." }]);
  const tsc = "src/a.ts(4,38): error TS2307: Cannot find module './auth.constants' or its corresponding type declarations.";
  assert.equal(parseDiagnostics(tsc, 'apps/api')[0]!.file, 'apps/api/src/a.ts');
});

const modify = (file: string, content: string) => {
  const p = JSON.parse(proposal(file, content));
  p.changes[0].action = 'modify';
  return JSON.stringify(p);
};

test('al aplicar: si editas el archivo mientras compila lo previo, no se escribe encima', async () => {
  const { dir } = project();
  const p = loadProject(dir);
  const r = await runTask(p, { complete: async () => modify('libs/core/src/total.ts', 'export const total = (a: number, b: number): number => a + b + 0;\n') } as LlmProvider, 'Cambio', []);
  assert.equal(r.status, 'pending_approval');
  decide(p.root, r.taskId, 'approved', 'ok');
  // Sin informe de compilación previo: Guardian compila ANTES de escribir (asíncrono).
  const applying = applyProposal(p, r.taskId);
  await new Promise((ok) => setTimeout(ok, 50));
  const mine = 'export const total = (a: number, b: number): number => b + a; // mi edición\n';
  writeFileSync(join(dir, 'libs/core/src/total.ts'), mine);
  await assert.rejects(applying, (e: unknown) => e instanceof ApplyBlockedError && e.violations.some((v) => v.code === 'archivo-cambiado'));
  assert.equal(readFileSync(join(dir, 'libs/core/src/total.ts'), 'utf8'), mine, 'tu edición sigue ahí');
});

test('al aplicar: si no compila, se deshace pero se respeta lo que guardaste mientras compilaba', async () => {
  const { dir } = project();
  const p = loadProject(dir);
  await verifyProject(dir); // compilación previa vigente: la espera es la de después
  const r = await runTask(p, { complete: async () => proposal('libs/core/src/doble.ts', "import { total } from './total.js';\nexport const doble: string = total(1, 2);\n") } as LlmProvider, 'Cambio', []);
  decide(p.root, r.taskId, 'approved', 'ok');
  const applying = applyProposal(p, r.taskId);
  await new Promise((ok) => setTimeout(ok, 50));
  // Sigue sin compilar (el error es de la propuesta), pero es TU versión: no debe perderse.
  const mine = "import { total } from './total.js';\nexport const doble: string = total(1, 2); // anotado por mí\n";
  writeFileSync(join(dir, 'libs/core/src/doble.ts'), mine);
  await assert.rejects(applying, (e: unknown) => e instanceof ApplyBlockedError && /no compila/.test(e.message) && /doble\.ts, que editaste/.test(e.message));
  assert.equal(readFileSync(join(dir, 'libs/core/src/doble.ts'), 'utf8'), mine, 'no se borró tu versión');
});
