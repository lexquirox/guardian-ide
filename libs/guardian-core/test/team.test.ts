import { strict as assert } from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TeamEventDto, TeamEventType } from '@guardian/contracts';
import {
  applyTeamEvent,
  emptyTeamState,
  generateTeamKeys,
  makeTeamEvent,
  normalizeRemote,
  overlappingPaths,
  replayTeamEvents,
  repoFingerprint,
  teamBranch,
  verifyTeamEvent,
  type TeamState,
} from '../src/core/index.js';

/** Clave de ejemplo pública de AWS, armada por partes para que no aparezca literal en el código. */
const FAKE_AWS_KEY = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');

const A = { id: 'dev-a', name: 'Ana', keys: generateTeamKeys() };
const B = { id: 'dev-b', name: 'Beto', keys: generateTeamKeys() };
const T0 = Date.parse('2026-12-22T18:00:00Z');

/** Simula el relay: firma con la clave del autor y pone la secuencia. */
function bus() {
  let seq = 0;
  return (who: typeof A, type: TeamEventType, data: Record<string, unknown>, minutes = seq): TeamEventDto => ({
    ...makeTeamEvent(type, 'team-1', who.id, data, who.keys.privateKey, new Date(T0 + minutes * 60_000)),
    seq: ++seq,
  });
}

function team(): { s: TeamState; ev: ReturnType<typeof bus> } {
  const ev = bus();
  const s = replayTeamEvents(emptyTeamState({ id: 'team-1', name: 'Equipo', repo: 'git.info-mat.com/org/repo#abc', members: [] }), [
    ev(A, 'team.join', { name: A.name, publicKey: A.keys.publicKey }),
    ev(B, 'team.join', { name: B.name, publicKey: B.keys.publicKey }),
  ]);
  return { s, ev };
}

test('equipo: remoto normalizado igual para ssh, https y scp', () => {
  const want = 'git.info-mat.com/Org/Repo';
  assert.equal(normalizeRemote('git@GIT.info-mat.com:Org/Repo.git'), want);
  assert.equal(normalizeRemote('https://user@git.info-mat.com/Org/Repo.git/'), want);
  assert.equal(normalizeRemote('ssh://git@git.info-mat.com:2222/Org/Repo'), want);
  assert.equal(repoFingerprint('git@git.info-mat.com:Org/Repo.git', 'abcdef0123456789'), `${want}#abcdef012345`);
});

test('equipo: firma Ed25519 y rechazo de firma ajena', () => {
  const e = makeTeamEvent('task.upsert', 'team-1', A.id, { id: 't1', title: 'X' }, A.keys.privateKey);
  assert.ok(verifyTeamEvent(e, A.keys.publicKey));
  assert.ok(!verifyTeamEvent(e, B.keys.publicKey));
  assert.ok(!verifyTeamEvent({ ...e, data: { id: 't1', title: 'Y' } }, A.keys.publicKey), 'datos alterados');
});

test('equipo: el primero en unirse es dueño; eventos repetidos o falsos no cambian nada', () => {
  const { s, ev } = team();
  assert.deepEqual(s.team.members.map((m) => [m.devId, m.role]), [['dev-a', 'owner'], ['dev-b', 'member']]);
  const e = ev(A, 'task.upsert', { id: 't1', title: 'Pedidos' });
  const s2 = applyTeamEvent(s, e).state;
  assert.equal(applyTeamEvent(s2, e).applied, false, 'misma secuencia');
  const fake = { ...ev(B, 'task.upsert', { id: 't2', title: 'X' }), devId: A.id };
  assert.match(applyTeamEvent(s2, fake).reason ?? '', /Firma/);
});

test('equipo: reserva, caducidad y quién puede soltar', () => {
  const { s, ev } = team();
  let st = replayTeamEvents(s, [ev(A, 'task.upsert', { id: 't1', title: 'Pedidos', scope: ['src/api/', './src/api/orders.ts', '../x'] }), ev(A, 'task.claim', { taskId: 't1', leaseMinutes: 30 })]);
  const t = st.tasks[0]!;
  assert.deepEqual(t.scope, ['src/api', 'src/api/orders.ts']);
  assert.equal(t.assignee, 'dev-a');
  assert.equal(t.status, 'claimed');
  // Beto no puede tomarla mientras la reserva sigue viva…
  const early = applyTeamEvent(st, ev(B, 'task.claim', { taskId: 't1' }, 10));
  assert.match(early.reason ?? '', /otro miembro/);
  assert.equal(applyTeamEvent(early.state, ev(B, 'task.release', { taskId: 't1' }, 11)).applied, false);
  // …pero sí cuando caduca.
  st = applyTeamEvent(early.state, ev(B, 'task.claim', { taskId: 't1' }, 90)).state;
  assert.equal(st.tasks[0]!.assignee, 'dev-b');
});

test('equipo: gana quien publica primero; el segundo queda en conflicto si pisa archivos', () => {
  const { s, ev } = team();
  let st = replayTeamEvents(s, [
    ev(A, 'task.upsert', { id: 't1', title: 'Pedidos' }),
    ev(B, 'task.upsert', { id: 't2', title: 'Reintentos' }),
    ev(B, 'task.upsert', { id: 't3', title: 'Docs' }),
    ev(A, 'task.claim', { taskId: 't1' }),
    ev(B, 'task.claim', { taskId: 't2' }),
    ev(B, 'task.claim', { taskId: 't3' }),
    ev(A, 'task.publish', { taskId: 't1', branch: 'guardian/ana/t1', baseSha: '1111111', headSha: 'aaaaaaa', files: ['src/api/orders.ts'] }),
    ev(B, 'task.publish', { taskId: 't2', branch: 'guardian/beto/t2', baseSha: '1111111', headSha: 'bbbbbbb', files: ['src/api'] }),
    ev(B, 'task.publish', { taskId: 't3', branch: 'guardian/beto/t3', baseSha: '1111111', headSha: 'ccccccc', files: ['README.md'] }),
  ]);
  const by = (id: string) => st.tasks.find((t) => t.id === id)!;
  assert.equal(by('t1').status, 'published');
  assert.equal(by('t2').status, 'conflicted');
  assert.equal(by('t2').conflictWith, 't1');
  assert.equal(by('t3').status, 'published', 'otros archivos: sin conflicto');
  // Beto adapta su trabajo sobre la publicación de Ana: ya no hay conflicto.
  st = applyTeamEvent(st, ev(B, 'task.publish', { taskId: 't2', branch: 'guardian/beto/t2', baseSha: 'aaaaaaa', headSha: 'ddddddd', files: ['src/api/retry.ts', 'src/api/orders.ts'] })).state;
  assert.equal(by('t2').status, 'published');
  assert.equal(by('t2').conflictWith, null);
});

test('equipo: la segunda capa la da otro miembro y sobre la versión vigente', () => {
  const { s, ev } = team();
  let st = replayTeamEvents(s, [
    ev(A, 'task.upsert', { id: 't1', title: 'Pedidos' }),
    ev(A, 'task.claim', { taskId: 't1' }),
    ev(A, 'task.publish', { taskId: 't1', branch: 'guardian/ana/t1', baseSha: '1111111', headSha: 'aaaaaaa', files: ['src/a.ts'] }),
  ]);
  assert.match(applyTeamEvent(st, ev(A, 'review.result', { taskId: 't1', headSha: 'aaaaaaa', result: 'validated' })).reason ?? '', /propio/);
  assert.match(applyTeamEvent(st, ev(B, 'review.result', { taskId: 't1', headSha: 'fffffff', result: 'validated' })).reason ?? '', /anterior/);
  st = applyTeamEvent(st, ev(B, 'review.result', { taskId: 't1', headSha: 'aaaaaaa', result: 'improvement', notes: ['Falta idempotencia'], patchRef: 'refs/guardian/reviews/t1/dev-b' })).state;
  assert.equal(st.tasks[0]!.status, 'in_review');
  assert.equal(st.tasks[0]!.reviews[0]!.patchRef, 'refs/guardian/reviews/t1/dev-b');
  st = applyTeamEvent(st, ev(B, 'review.result', { taskId: 't1', headSha: 'aaaaaaa', result: 'validated' })).state;
  assert.equal(st.tasks[0]!.status, 'validated');
  assert.equal(st.tasks[0]!.reviews.length, 1, 'la revisión nueva del mismo revisor reemplaza la anterior');
});

test('equipo: rutas que se pisan y nombre de rama', () => {
  assert.deepEqual(overlappingPaths(['src/api'], ['src/api/a.ts', 'src/web/b.ts']), ['src/api/a.ts']);
  assert.deepEqual(overlappingPaths(['src/apix.ts'], ['src/api']), []);
  assert.equal(teamBranch('José Pérez', 'TSK-104 Pedidos'), 'guardian/jose-perez/tsk-104-pedidos');
});

import { parseTeamReview, runTeamReview, teamReviewPrompt } from '../src/core/index.js';

test('revisión de equipo: prompt sin secretos y respuesta de la IA', async () => {
  const p = teamReviewPrompt({ taskId: 'T1', title: 'Pedidos', author: 'Ana', branch: 'guardian/ana/t1', headSha: 'a'.repeat(40), files: ['a.ts'], diff: `+const k = "${FAKE_AWS_KEY}";` });
  assert.ok(!p.user.includes(FAKE_AWS_KEY), 'el secreto no llega a la IA');
  assert.equal(parseTeamReview('ok {"result":"validated","notes":[]} fin').result, 'validated');
  const imp = parseTeamReview('{"result":"improvement","notes":["Falta idempotencia"],"patch":"diff --git a/a.ts b/a.ts\\n--- a/a.ts\\n+++ b/a.ts\\n@@ -1 +1 @@\\n-x\\n+y"}');
  assert.equal(imp.result, 'improvement');
  assert.match(imp.patch ?? '', /^diff --git/);
  assert.equal(parseTeamReview('{"result":"rejected","notes":["Rompe el login"],"patch":"diff --git a"}').patch, null, 'rechazo sin parche');
  assert.equal(parseTeamReview('no sé').result, 'improvement', 'respuesta ilegible: no se inventa un veredicto');
  const fake = { complete: async () => '{"result":"validated","notes":["Bien"]}' };
  const project = { root: mkdtempSync(join(tmpdir(), 'tr-')), config: {} } as never;
  const d = await runTeamReview(project, fake as never, { taskId: 'T1', title: 'X', author: 'Ana', branch: 'b', headSha: 'a'.repeat(40), files: [], diff: '+x' });
  assert.equal(d.result, 'validated');
});

test('equipo: volver a publicar una tarea no choca con otra construida sobre su versión anterior', () => {
  const { s, ev } = team();
  const st = replayTeamEvents(s, [
    ev(A, 'task.upsert', { id: 't1', title: 'Base' }),
    ev(B, 'task.upsert', { id: 't2', title: 'Encima' }),
    ev(A, 'task.claim', { taskId: 't1' }),
    ev(B, 'task.claim', { taskId: 't2' }),
    ev(A, 'task.publish', { taskId: 't1', branch: 'b1', baseSha: '1111111', headSha: 'aaaaaaa', files: ['x.ts'] }),
    ev(B, 'task.publish', { taskId: 't2', branch: 'b2', baseSha: '1111111', headSha: 'bbbbbbb', files: ['x.ts', 'y.ts'], includes: ['aaaaaaa'] }),
    ev(A, 'task.publish', { taskId: 't1', branch: 'b1', baseSha: '1111111', headSha: 'ccccccc', files: ['x.ts'] }),
  ]);
  assert.equal(st.tasks.find((t) => t.id === 't1')!.status, 'published');
  assert.equal(st.tasks.find((t) => t.id === 't2')!.status, 'published');
});

test('equipo: solo se integra lo validado por otro miembro, y una vez', () => {
  const { s, ev } = team();
  let st = replayTeamEvents(s, [
    ev(A, 'task.upsert', { id: 't1', title: 'Pedidos' }),
    ev(A, 'task.claim', { taskId: 't1' }),
    ev(A, 'task.publish', { taskId: 't1', branch: 'b1', baseSha: '1111111', headSha: 'aaaaaaa', files: ['x.ts'] }),
  ]);
  const merge = (who: typeof A) => ev(who, 'task.merge', { taskId: 't1', headSha: 'aaaaaaa', mergeSha: 'eeeeeee', target: 'main' });
  assert.match(applyTeamEvent(st, merge(A)).reason ?? '', /validada/);
  st = applyTeamEvent(st, ev(B, 'review.result', { taskId: 't1', headSha: 'aaaaaaa', result: 'validated' })).state;
  st = applyTeamEvent(st, merge(A)).state;
  const t = st.tasks[0]!;
  assert.equal(t.status, 'merged');
  assert.deepEqual([t.merged?.sha, t.merged?.target], ['eeeeeee', 'main']);
  assert.match(applyTeamEvent(st, ev(A, 'task.publish', { taskId: 't1', branch: 'b1', baseSha: '1111111', headSha: 'fffffff', files: ['x.ts'] })).reason ?? '', /integrada/);
});
