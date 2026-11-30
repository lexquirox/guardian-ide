import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addProgressItem, createChain, getChain, linkChainProgress, linkedProgressId, loadProject, projectReadiness, sameStep, tickChain, updateProgressItem, type LlmProvider } from '../src/core/index.js';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-sync-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

/** Si la IA se llama, la prueba falla: todo esto debe resolverse sin gastar. */
const noAi: LlmProvider = {
  complete: async () => {
    throw new Error('No debía llamarse a la IA');
  },
};

function manualItem(p: ReturnType<typeof project>, title: string): string {
  const r = addProgressItem(p, { title });
  return r.items.find((i) => i.title === title)!.id;
}

test('pasos equivalentes con otras palabras de relleno se reconocen como el mismo', () => {
  assert.ok(sameStep('Corregir XSS en video-embed.ts', 'XSS en video-embed.ts'));
  assert.ok(sameStep('Protección contra XSS', 'Proteccion contra xss'));
  assert.ok(!sameStep('XSS en video-embed.ts', 'XSS en comments.ts'));
  assert.ok(!sameStep('Pruebas de pagos', 'Pruebas de usuarios'));
});

test('un paso ya resuelto en otra parte se marca hecho sin llamar a la IA', async () => {
  const p = project();
  const id = manualItem(p, 'Integrar pagos con Azul');
  const chain = createChain(p, { title: 'Pagos', steps: [{ title: 'Integrar pagos con Azul', task: 'Integrar la pasarela de pagos Azul en el checkout.', progressId: id }] });
  // Lo cerraste en otra ventana (o en el chat): la cadena no lo vuelve a hacer.
  updateProgressItem(p, { id, status: 'done' });
  const r = await tickChain(p, noAi, chain.id);
  assert.equal(r.aiCalled, false);
  assert.equal(r.chain.steps[0]!.status, 'done');
  assert.match(r.chain.steps[0]!.note ?? '', /Ya estaba resuelto/);
  const again = await tickChain(p, noAi, chain.id);
  assert.equal(again.chain.status, 'done');
});

test('una cadena que Guardian pausó se reanuda sola cuando el paso ya está resuelto', async () => {
  const p = project();
  const a = manualItem(p, 'Revisar textos legales');
  const b = manualItem(p, 'Publicar la política de privacidad');
  const chain = createChain(p, {
    title: 'Legal',
    steps: [
      { title: 'Revisar textos legales', task: 'Revisar los textos legales de la app.', progressId: a },
      { title: 'Publicar la política de privacidad', task: 'Publicar la política de privacidad.', progressId: b },
    ],
  });
  const file = join(p.root, '.guardian', 'automation', `${chain.id}.json`);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  saved.status = 'paused';
  saved.reason = '«Revisar textos legales» sigue incompleto tras 2 correcciones.';
  writeFileSync(file, JSON.stringify(saved));

  let r = await tickChain(p, noAi, chain.id);
  assert.equal(r.chain.status, 'paused', 'sin resolver: sigue en pausa y sin IA');

  updateProgressItem(p, { id: a, status: 'done' });
  updateProgressItem(p, { id: b, status: 'done' });
  r = await tickChain(p, noAi, chain.id);
  assert.equal(r.aiCalled, false);
  assert.notEqual(r.chain.status, 'paused');
  assert.ok(r.chain.log.some((l) => /Reanudada sola/.test(l.text)));
  assert.equal(r.chain.steps[0]!.status, 'done');
});

test('una cadena que pausaste tú no se reanuda sola', async () => {
  const p = project();
  const a = manualItem(p, 'Configurar dominio');
  const chain = createChain(p, { title: 'Dominio', steps: [{ title: 'Configurar dominio', task: 'Configurar el dominio propio de la app.', progressId: a }] });
  const file = join(p.root, '.guardian', 'automation', `${chain.id}.json`);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  saved.status = 'paused';
  saved.reason = 'Pausada por ti.';
  writeFileSync(file, JSON.stringify(saved));
  updateProgressItem(p, { id: a, status: 'done' });
  const r = await tickChain(p, noAi, chain.id);
  assert.equal(getChain(p.root, chain.id).status, 'paused');
  assert.equal(r.aiCalled, false);
});

test('el estado del proyecto dice qué se trabaja, qué te espera y qué falta, sin repetir', () => {
  const p = project();
  const a = manualItem(p, 'Integrar pagos con Azul');
  manualItem(p, 'Agregar recuperación de contraseña');
  const chain = createChain(p, { title: 'Pagos', steps: [{ title: 'Integrar pagos con Azul', task: 'Integrar la pasarela de pagos Azul en el checkout.', progressId: a }] });
  const r = projectReadiness(p);
  assert.ok(r.inProgress.some((i) => i.chain?.id === chain.id && i.title === 'Integrar pagos con Azul'));
  assert.ok(!r.missing.some((i) => i.title === 'Integrar pagos con Azul'), 'lo que trabaja una cadena no sale como «falta»');
  assert.ok(r.missing.some((i) => i.title === 'Agregar recuperación de contraseña'));
  assert.notEqual(r.state, 'lista');
  assert.ok(r.stages.find((s) => s.id === 'correcciones')!.total >= 2);
});

test('una cadena que viene de un ítem del Progreso no termina hasta que el ítem pase', () => {
  const steps = [
    { id: 's0', title: 'Crear el servicio', task: 'Crear Turnstile.\n\n[progreso:prod:PROD-BOT-PROTECTION]', checks: [], status: 'done' as const, attempts: 1 },
    { id: 's1', title: 'Aplicarlo', task: 'Aplicar el guard en auth.', checks: [], status: 'waiting' as const, attempts: 0 },
  ];
  assert.equal(linkChainProgress(steps), true);
  assert.equal(steps[1]!.progressId, 'prod:PROD-BOT-PROTECTION');
  assert.deepEqual(steps[1]!.checks, [{ kind: 'progress-done', id: 'prod:PROD-BOT-PROTECTION' }]);
  assert.equal(linkChainProgress(steps), false, 'no se duplica');
  assert.equal(linkedProgressId('sin marca'), undefined);
});

test('cadenas ya creadas: el último paso pasa a comprobar el ítem y se cierra sin IA si ya está resuelto', async () => {
  const p = project();
  const id = manualItem(p, 'Proteger el registro con captcha');
  const chain = createChain(p, {
    title: 'Captcha',
    steps: [
      { title: 'Crear el servicio de captcha', task: `Crear el servicio.\n\n[progreso:${id}]` },
      { title: 'Aplicarlo en el registro', task: 'Aplicar el guard en el registro.' },
    ],
  });
  const file = join(p.root, '.guardian', 'automation', `${chain.id}.json`);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  saved.steps[0].status = 'done';
  writeFileSync(file, JSON.stringify(saved));
  updateProgressItem(p, { id, status: 'done' });
  const r = await tickChain(p, noAi, chain.id);
  assert.equal(r.aiCalled, false);
  assert.equal(r.chain.steps[1]!.progressId, id);
  assert.equal(r.chain.steps[1]!.status, 'done');
});
