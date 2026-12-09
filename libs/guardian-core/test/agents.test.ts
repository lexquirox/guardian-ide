import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AGENT_TEMPLATES,
  agentScope,
  agentsOverview,
  assignedAgents,
  checkAgentProposal,
  findReusableTask,
  getAgent,
  loadAgents,
  loadProject,
  normalizeAgentInput,
  parseAgentSuggestion,
  parseReviewFindings,
  planAgentReview,
  rankRoles,
  recordUsage,
  removeAgent,
  runTask,
  saveAgent,
  saveAgentReview,
  setAssigned,
  suggestAgentByRules,
  updateCostSettings,
  validateProposalText,
  withAgentMarker,
  type LlmProvider,
  type LlmRequest,
} from '../src/core/index.js';

/**
 * Agentes por rol: perfil validado, alcance impuesto por Guardian al revisar, tope diario,
 * sugerencia de quién hace cada tarea, y reutilizar lo ya revisado o hecho sin llamar a la IA.
 */

process.env.GUARDIAN_AGENTS_DIR = join(mkdtempSync(join(tmpdir(), 'guardian-agents-global-')), 'agents');

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-agents-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

const CHECK = [
  { control: 'SEC-INPUT', status: 'cumple', evidence: 'Sin entradas externas en esta prueba' },
  { control: 'SEC-ERRORS', status: 'cumple', evidence: 'Sin manejo de errores en esta prueba' },
  { control: 'SEC-SECRETS', status: 'cumple', evidence: 'Sin secretos en el código de prueba' },
];
const proposal = (changes: unknown[]) =>
  JSON.stringify({
    plan: 'Cambio pequeño para la prueba de agentes',
    reasoning: 'Validar el alcance del agente en Guardian',
    businessImpact: 'Ninguno; prueba automatizada',
    rulesAffected: [],
    securityRisks: [{ risk: 'Ninguno relevante', mitigation: 'No aplica a la prueba' }],
    changes,
    tests: [],
    securityChecklist: CHECK,
    requiresApproval: false,
  });

const QA = { name: 'QA del equipo', role: 'qa-automation', mode: 'propone', sides: ['pruebas'] };

test('plantillas: los 18 roles, con Data Scientist / ML incluido', () => {
  assert.equal(AGENT_TEMPLATES.length, 18);
  assert.ok(AGENT_TEMPLATES.some((t) => t.role === 'ml-engineer'));
  assert.equal(new Set(AGENT_TEMPLATES.map((t) => t.role)).size, 18);
});

test('perfil: completa desde la plantilla, valida el alcance y da un perrito propio', () => {
  const a = normalizeAgentInput({ name: 'Backend de pagos', role: 'backend', sides: ['api'] });
  assert.equal(a.id, 'backend-de-pagos');
  assert.match(a.mission, /APIs/);
  assert.equal(a.mode, 'revisa', 'un agente nuevo empieza revisando');
  assert.equal(a.avatar.breed, 'boxer');
  assert.equal(a.avatar.accessory, 'llave');
  assert.throws(() => normalizeAgentInput({ name: 'Malo', role: 'backend', sides: [], paths: [] }), /alcance/);
  assert.throws(() => normalizeAgentInput({ name: 'Malo', role: 'backend', paths: ['../otro/**'] }), /no permitida/);
  assert.throws(() => normalizeAgentInput({ name: 'Malo', role: 'backend', paths: ['**'] }), /no permitida/);
  assert.throws(() => normalizeAgentInput({ name: 'Malo', role: 'backend', paths: ['/etc/**'] }), /no permitida/);
  // Campos que darían permisos no existen en el formato: se ignoran.
  const b = normalizeAgentInput({ name: 'Otro', role: 'devops', sides: ['infra'], canApprove: true, deploy: true });
  assert.equal('canApprove' in b, false);
  assert.equal('deploy' in b, false);
});

test('guardar, globales, asignar y quitar', () => {
  const p = project();
  saveAgent(p.root, QA);
  saveAgent(p.root, { name: 'Seguridad global', role: 'seguridad', sides: ['api'] }, { global: true });
  const all = loadAgents(p.root);
  assert.deepEqual(all.map((a) => [a.id, a.origin]), [['qa-del-equipo', 'proyecto'], ['seguridad-global', 'global']]);
  setAssigned(p.root, 'qa-del-equipo', true);
  assert.deepEqual(assignedAgents(p.root), ['qa-del-equipo']);
  const view = agentsOverview(p);
  assert.equal(view.agents.find((a) => a.id === 'qa-del-equipo')!.assigned, true);
  assert.equal(view.templates.find((t) => t.role === 'qa-automation')!.created, true);
  removeAgent(p.root, 'qa-del-equipo');
  assert.deepEqual(assignedAgents(p.root), []);
  assert.throws(() => getAgent(p.root, 'qa-del-equipo'), /desconocido/);
});

test('alcance: Guardian rechaza lo que el agente toca fuera de su rol', () => {
  const p = project();
  saveAgent(p.root, QA);
  const task = withAgentMarker('Agrega pruebas a los límites de pago', 'qa-del-equipo');
  assert.deepEqual(checkAgentProposal(p.root, task, [{ file: 'test/limits.spec.ts' }, { file: 'src/payments/limits.spec.ts' }]), []);
  const v = checkAgentProposal(p.root, task, [{ file: 'src/payments/limits.service.ts' }]);
  assert.equal(v[0]?.code, 'agente:fuera-de-alcance');
  // En la revisión completa también (junto con todos los controles de siempre).
  const check = validateProposalText(p, proposal([{ file: 'src/payments/limits.service.ts', action: 'modify', content: 'export const x = 1;\n', explanation: 'fuera del rol' }]), task);
  assert.ok(check.violations.some((x) => x.code === 'agente:fuera-de-alcance'));
  // Un agente que no existe no pasa en silencio.
  assert.equal(checkAgentProposal(p.root, withAgentMarker('x tarea', 'no-existe'), [])[0]?.code, 'agente:desconocido');
  // Sin agente, nada cambia.
  assert.deepEqual(checkAgentProposal(p.root, 'tarea normal', [{ file: 'src/a.ts' }]), []);
});

test('alcance por lados sin architecture.yaml y con «**/» también en la raíz', () => {
  const p = project();
  const scope = agentScope(p.root, { sides: ['pruebas', 'infra'], paths: [] });
  assert.ok(scope.includes('test/**') && scope.includes('**/test/**'));
  assert.ok(scope.includes('deploy/**'));
});

test('pipeline: el agente recibe su rol y su alcance, y su tope diario corta antes de llamar a la IA', async () => {
  const p = project();
  saveAgent(p.root, { ...QA, dailyBudgetUsd: 0.5 });
  const calls: LlmRequest[] = [];
  const provider: LlmProvider = {
    complete: async (req) => {
      calls.push(req);
      req.onUsage?.({ provider: 'anthropic', model: 'claude-opus-5-5', inputTokens: 10, outputTokens: 10, costUsd: 0.6 });
      return proposal([{ file: 'test/limits.spec.ts', action: 'create', content: 'export const prueba = 1;\n', explanation: 'prueba nueva' }]);
    },
  };
  const task = withAgentMarker('Agrega una prueba de límites', 'qa-del-equipo');
  const r1 = await runTask(p, provider, task, []);
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.system ?? '', /Agente de Guardian: QA del equipo/);
  assert.match(calls[0]!.system ?? '', /test\/\*\*/);
  assert.equal(r1.status, 'pending_approval', r1.status === 'rejected_by_guardian' ? JSON.stringify(r1.violations) : '');
  // Ya gastó $0.60 de $0.50: la siguiente tarea del agente no llama a la IA.
  const r2 = await runTask(p, provider, withAgentMarker('Otra prueba más', 'qa-del-equipo'), []);
  assert.equal(calls.length, 1, 'no hubo llamada nueva');
  assert.equal(r2.status, 'rejected_by_guardian');
  if (r2.status === 'rejected_by_guardian') assert.equal(r2.violations[0]?.code, 'presupuesto-agente');
  // El tope por defecto de Ajustes también aplica a un agente sin tope propio.
  saveAgent(p.root, { name: 'Front', role: 'frontend', sides: ['web'] });
  updateCostSettings(p, { agentDailyBudgetUsd: 1 });
  const q = loadProject(p.root);
  recordUsage(q.root, 'x', { provider: 'anthropic', model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 2 }, { kind: 'tarea', agent: 'front' });
  const r3 = await runTask(q, provider, withAgentMarker('Una pantalla', 'front'), []);
  assert.equal(calls.length, 1);
  if (r3.status === 'rejected_by_guardian') assert.equal(r3.violations[0]?.code, 'presupuesto-agente');
  else assert.fail('debía cortar por el tope de Ajustes');
});

test('sugerir: reglas por palabras y archivos, el asignado primero, y la IA solo con opciones reales', () => {
  const p = project();
  const r = rankRoles(p.root, 'Agrega pruebas e2e y cobertura para el login');
  assert.equal(r.ranked[0]?.role, 'qa-automation');
  const s = suggestAgentByRules(p.root, 'Crea el endpoint de reembolsos con su controlador');
  assert.equal(s.role, 'backend');
  assert.equal(s.needsCreate, true, 'sin agente creado: se sugiere la plantilla');
  saveAgent(p.root, { name: 'Backend de pagos', role: 'backend', sides: ['api'] });
  setAssigned(p.root, 'backend-de-pagos', true);
  const s2 = suggestAgentByRules(p.root, 'Crea el endpoint de reembolsos con su controlador');
  assert.equal(s2.agentId, 'backend-de-pagos');
  assert.equal(s2.source, 'asignado');
  // La IA solo puede elegir agentes o roles que existen.
  assert.deepEqual(parseAgentSuggestion(p.root, '{"agentId":"backend-de-pagos","role":"backend","reason":"Es de API"}'), { agentId: 'backend-de-pagos', role: 'backend', reason: 'Es de API' });
  assert.equal(parseAgentSuggestion(p.root, '{"agentId":"inventado","role":"astronauta"}'), undefined);
});

test('reutilizar: lo revisado y sin cambios no se vuelve a enviar a la IA', () => {
  const p = project();
  saveAgent(p.root, { name: 'Revisor de pagos', role: 'seguridad', mode: 'revisa', sides: [], paths: ['src/payments/**'] });
  const plan1 = planAgentReview(p, 'revisor-de-pagos');
  assert.deepEqual(plan1.toReview.map((f) => f.path), ['src/payments/limits.service.ts']);
  const findings = parseReviewFindings(
    JSON.stringify({ findings: [{ file: 'src/payments/limits.service.ts', line: 3, severity: 'alta', title: 'Sin límite', detail: 'Falta validar el monto', task: 'Valida el monto' }, { file: 'otro.ts', title: 'no enviado' }] }),
    plan1.toReview.map((f) => f.path),
  );
  assert.equal(findings.length, 1, 'descarta hallazgos de archivos que no se enviaron');
  saveAgentReview(p.root, plan1, findings);
  // Nada cambió: nada va a la IA y el hallazgo se conserva.
  const plan2 = planAgentReview(p, 'revisor-de-pagos');
  assert.equal(plan2.toReview.length, 0);
  assert.deepEqual(plan2.reused, ['src/payments/limits.service.ts']);
  assert.equal(saveAgentReview(p.root, plan2, []).findings.length, 1);
  // Cambia un archivo: solo ese vuelve a revisarse.
  mkdirSync(join(p.root, 'src/payments'), { recursive: true });
  writeFileSync(join(p.root, 'src/payments/nuevo.ts'), 'export const n = 1;\n');
  const plan3 = planAgentReview(p, 'revisor-de-pagos');
  assert.deepEqual(plan3.toReview.map((f) => f.path), ['src/payments/nuevo.ts']);
  // Cambia el perfil del agente: todo vuelve a revisarse.
  saveAgent(p.root, { name: 'Revisor de pagos', role: 'seguridad', mode: 'revisa', sides: [], paths: ['src/payments/**'], controls: ['Montos siempre validados'] });
  assert.equal(planAgentReview(p, 'revisor-de-pagos').toReview.length, 2);
});

test('reutilizar: una tarea ya aplicada y con los archivos iguales no necesita la IA', () => {
  const p = project();
  const pend = join(p.root, '.guardian', 'pending');
  mkdirSync(pend, { recursive: true });
  writeFileSync(join(p.root, 'src/payments/hecho.ts'), 'export const hecho = 1;\n');
  writeFileSync(
    join(pend, 't1.json'),
    JSON.stringify({ taskId: 't1', task: 'Crea la utilidad hecho', status: 'approved', applied: { at: '2026-12-01T00:00:00Z', files: ['src/payments/hecho.ts'], backupDir: 'x' }, proposal: { changes: [{ file: 'src/payments/hecho.ts', action: 'create', content: 'export const hecho = 1;\n' }] } }),
  );
  assert.deepEqual(findReusableTask(p.root, '  crea la UTILIDAD hecho <!-- guardian:agente qa -->'), { reusable: true, taskId: 't1', at: '2026-12-01T00:00:00Z', files: ['src/payments/hecho.ts'] });
  writeFileSync(join(p.root, 'src/payments/hecho.ts'), 'export const hecho = 2;\n');
  assert.equal(findReusableTask(p.root, 'Crea la utilidad hecho').reusable, false, 'alguien cambió el archivo: hay que rehacerla');
  assert.equal(findReusableTask(p.root, 'Otra tarea distinta').reusable, false);
});

test('piloto: asignado en automático revisa solo lo que cambió, avisa en la conversación y deja tareas para quien corrige', async () => {
  const { runAgentTurn, readAutoState, listChains, listChats, getChat, setAgentChat } = await import('../src/core/index.js');
  const p = project();
  saveAgent(p.root, { name: 'Revisor de pagos', role: 'seguridad', mode: 'revisa', sides: [], paths: ['src/payments/**'], handoffTo: ['backend'] });
  saveAgent(p.root, { name: 'Backend de pagos', role: 'backend', mode: 'propone', sides: ['api'], paths: ['src/**'] });
  setAssigned(p.root, 'revisor-de-pagos', true);
  setAssigned(p.root, 'backend-de-pagos', true);
  const calls: LlmRequest[] = [];
  const provider: LlmProvider = {
    complete: async (req) => {
      calls.push(req);
      req.onUsage?.({ provider: 'anthropic', model: 'm', inputTokens: 10, outputTokens: 10, costUsd: 0.01 });
      return JSON.stringify({ findings: [{ file: 'src/payments/limits.service.ts', line: 2, severity: 'alta', title: 'Monto sin validar', detail: 'Acepta montos negativos', task: 'Valida que el monto sea positivo' }] });
    },
  };
  const r1 = await runAgentTurn(p, provider, 'revisor-de-pagos');
  assert.equal(r1.called, true);
  assert.equal(calls.length, 1);
  // Aviso en la conversación, firmado por el agente.
  const chats = listChats(p);
  assert.equal(chats.length, 1);
  const msg = getChat(p, chats[0]!.id).messages.at(-1)!;
  assert.equal(msg.agent?.id, 'revisor-de-pagos');
  assert.match(msg.content, /Monto sin validar/);
  assert.match(msg.content, /Backend de pagos/);
  // La tarea va a una cadena, con el agente que corrige (pasa por la IA, Guardian y tu aprobación).
  const chain = listChains(p.root).find((c) => c.title === 'Hallazgos de Revisor de pagos')!;
  assert.ok(chain);
  assert.match(chain.steps[0]!.task, /guardian:agente backend-de-pagos/);
  assert.equal(chain.autoApprove ?? false, false, 'nada se aprueba solo');
  // Nada cambió: no vuelve a llamar a la IA.
  const r2 = await runAgentTurn(p, provider, 'revisor-de-pagos');
  assert.equal(r2.called, false);
  assert.equal(calls.length, 1);
  assert.equal(readAutoState(p.root)['revisor-de-pagos']!.state, 'al-dia');
  // Cambia un archivo: revisa solo ese y no repite la tarea del mismo hallazgo.
  writeFileSync(join(p.root, 'src/payments/nuevo.ts'), 'export const n = 1;\n');
  const r3 = await runAgentTurn(p, provider, 'revisor-de-pagos', { force: true });
  assert.equal(r3.called, true);
  assert.equal(calls.length, 2);
  assert.match(calls[1]!.messages[0]!.content as string, /nuevo\.ts/);
  assert.doesNotMatch(calls[1]!.messages[0]!.content as string, /limits\.service\.ts/);
  assert.equal(listChains(p.root).filter((c) => c.title === 'Hallazgos de Revisor de pagos').length, 1, 'el mismo hallazgo no se vuelve a encargar');
  void setAgentChat;
});

test('piloto: sin tope configurado usa uno prudente y avisa al llegar', async () => {
  const { runAgentTurn, readAutoState, AUTO_DEFAULT_DAILY_USD } = await import('../src/core/index.js');
  const p = project();
  saveAgent(p.root, { name: 'Revisor', role: 'seguridad', mode: 'revisa', sides: [], paths: ['src/payments/**'] });
  setAssigned(p.root, 'revisor', true);
  recordUsage(p.root, 'x', { provider: 'anthropic', model: 'm', inputTokens: 1, outputTokens: 1, costUsd: AUTO_DEFAULT_DAILY_USD + 0.5 }, { kind: 'automatizacion', agent: 'revisor' });
  let n = 0;
  const provider: LlmProvider = { complete: async () => (n++, '{"findings":[]}') };
  const r = await runAgentTurn(p, provider, 'revisor');
  assert.equal(n, 0, 'no llama a la IA pasado el tope');
  assert.equal(r.state, 'tope');
  assert.equal(readAutoState(p.root)['revisor']!.state, 'tope');
  // En modo manual no hace nada solo.
  saveAgent(p.root, { name: 'Revisor', role: 'seguridad', mode: 'revisa', sides: [], paths: ['src/payments/**'], autonomy: 'manual' });
  assert.equal((await runAgentTurn(p, provider, 'revisor', { force: true })).state, 'manual');
});

test('equipo: la propuesta de un agente aparece firmada en la conversación del equipo y cambia al decidirla', async () => {
  const { announceAgentProposals, pendingDir, pendingPath, listChats, getChat, agentSays, getAgent } = await import('../src/core/index.js');
  const p = project();
  saveAgent(p.root, { name: 'QA', role: 'qa-manual', mode: 'revisa', sides: [], paths: ['src/**'], handoffTo: ['fullstack'] });
  saveAgent(p.root, { name: 'Full', role: 'fullstack', mode: 'propone', sides: [], paths: ['src/**'] });
  setAssigned(p.root, 'qa', true);
  setAssigned(p.root, 'full', true);
  // QA abre la conversación del equipo; Full se une a la misma.
  const chatId = agentSays(p, getAgent(p.root, 'qa'), 'Me uní al equipo.')!;
  mkdirSync(pendingDir(p.root), { recursive: true });
  const rec = { taskId: '0b5c6a1e-1f2a-4b3c-9d4e-5f6a7b8c9d0e', createdAt: new Date().toISOString(), task: `# Validar monto\n\nDetalle\n\n<!-- guardian:agente full -->`, proposal: { plan: 'Valida el monto', reasoning: '', businessImpact: '', rulesAffected: [], securityRisks: [], changes: [{ file: 'src/a.ts', action: 'modify' }], tests: [], securityChecklist: [], requiresApproval: true }, approvalLevel: 'normal', uncoveredFiles: [], status: 'pending' };
  writeFileSync(pendingPath(p.root, '0b5c6a1e-1f2a-4b3c-9d4e-5f6a7b8c9d0e'), JSON.stringify(rec));
  assert.equal(announceAgentProposals(p), 1);
  assert.equal(announceAgentProposals(p), 0, 'no se repite');
  assert.equal(listChats(p).length, 1, 'todos hablan en una sola conversación');
  const last = getChat(p, chatId).messages.at(-1)!;
  assert.equal(last.agent?.id, 'full');
  assert.equal(last.task?.taskId, '0b5c6a1e-1f2a-4b3c-9d4e-5f6a7b8c9d0e');
  assert.equal(last.task?.status, 'propuesta');
  assert.equal(last.task?.title, 'Validar monto');
  // La rechazas: la tarjeta del agente lo refleja.
  const decidedAt = new Date().toISOString();
  writeFileSync(pendingPath(p.root, '0b5c6a1e-1f2a-4b3c-9d4e-5f6a7b8c9d0e'), JSON.stringify({ ...rec, status: 'rejected', decidedAt }));
  announceAgentProposals(p);
  assert.equal(getChat(p, chatId).messages.at(-1)!.task?.status, 'rechazada');
  // Su actividad recuerda la decisión reciente (su cara se pone triste); pasadas 2 horas, se olvida.
  const { agentActivity } = await import('../src/core/index.js');
  assert.deepEqual(agentActivity(p)['full']!.lastDecision, { taskId: '0b5c6a1e-1f2a-4b3c-9d4e-5f6a7b8c9d0e', status: 'rechazada', at: decidedAt });
  assert.equal(agentActivity(p, Date.now() + 3 * 3600_000)['full']?.lastDecision, undefined);
  // Aplicada: contento.
  writeFileSync(pendingPath(p.root, '0b5c6a1e-1f2a-4b3c-9d4e-5f6a7b8c9d0e'), JSON.stringify({ ...rec, status: 'approved', decidedAt, applied: { at: decidedAt, files: ['src/a.ts'] } }));
  assert.equal(agentActivity(p)['full']!.lastDecision?.status, 'aplicada');
});

test('agente: conversación aparte con su rol y actividad (propuestas y automatizaciones) sin IA', async () => {
  const { sendChat, agentDirectChat, agentActivity, createChain, withAgentMarker } = await import('../src/core/index.js');
  const p = project();
  saveAgent(p.root, { name: 'Full', role: 'fullstack', mode: 'propone', sides: [], paths: ['src/**'] });
  setAssigned(p.root, 'full', true);
  let system = '';
  const provider: LlmProvider = { complete: async (req) => ((system = req.system ?? ''), 'Hola, soy Full.') };
  const r = await sendChat(p, provider, { text: '¿qué harías?', agentId: 'full' });
  assert.equal(r.session.agent, 'full');
  assert.match(r.session.title, /Con Full/);
  assert.match(system, /Agente de Guardian: Full/);
  assert.equal(r.reply.agent?.id, 'full', 'la respuesta va firmada por el agente');
  assert.equal(agentDirectChat(p, 'full'), r.session.id);
  createChain(p, { title: 'Pasos', steps: [{ title: 'Uno', task: withAgentMarker('Haz uno', 'full') }] });
  const act = agentActivity(p)['full']!;
  assert.equal(act.chains.length, 1);
  assert.equal(act.chains[0]!.total, 1);
  assert.equal(act.direct, r.session.id);
});
