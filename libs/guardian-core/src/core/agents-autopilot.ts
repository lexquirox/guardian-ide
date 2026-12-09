import type { AgentDto, AgentFindingDto, AgentReviewDto } from '@guardian/contracts';
import {
  agentChat,
  agentReviewPrompt,
  agentSpentSince,
  assignedAgents,
  findingKey,
  getAgent,
  lastAgentReview,
  loadAgents,
  parseAgentMarker,
  parseReviewFindings,
  planAgentReview,
  readAutoState,
  saveAgentReview,
  setAgentChat,
  withAgentMarker,
  writeAutoState,
} from './agents.js';
import { createChain, listChains } from './automation.js';
import { addChatAgentNotice, agentDirectChat, chatHasTask, getChat, setChatTaskStatus, type ChatTaskInfo } from './chat.js';
import { chooseModel } from './cost-strategy.js';
import { effectiveConfig, listPending, proposalState, recentDecisions, type LlmProvider } from './pipeline.js';
import { sourceStamp } from './tree-cache.js';
import type { GuardianProject } from './types.js';
import { recordUsage } from './usage.js';

/**
 * Piloto de agentes: lo que hace un agente asignado al proyecto por su cuenta, sin saltarse nada.
 *
 * - Cada vuelta mira, SIN IA, si cambió el código (huella de nombres, tamaños y fechas). Si no
 *   cambió nada desde su última revisión, no hace nada.
 * - Si cambió, revisa SOLO los archivos de su alcance que cambiaron (lo demás se reutiliza) y en
 *   tandas pequeñas, lo más reciente primero. Es de solo lectura: no pasa por el carril de la IA.
 * - Avisa en la conversación del proyecto lo que encontró (solo hallazgos nuevos).
 * - Los hallazgos importantes se vuelven pasos de una cadena de Automatización para el agente que
 *   propone cambios (él mismo o a quien entrega el trabajo). Esos pasos van por la IA de a uno,
 *   Guardian los revisa con todos sus controles y esperan tu aprobación: nada se aplica solo.
 * - Respeta un tope diario: el del agente, el de Ajustes o, si no hay ninguno, uno prudente.
 */

/** Tope diario en automático cuando no configuraste ninguno (USD por agente). */
export const AUTO_DEFAULT_DAILY_USD = 1;
/** Cada cuánto vuelve a mirar un agente que ya está al día. */
export const AUTO_EVERY_MINUTES = 10;
/** Si quedaron archivos por revisar, la siguiente tanda va pronto. */
const AUTO_NEXT_BATCH_MINUTES = 2;
/** Archivos por tanda en automático. */
const AUTO_BATCH_FILES = 20;
/** Hallazgos que se vuelven tareas por vuelta (el resto espera a la siguiente). */
const AUTO_TASKS_PER_RUN = 5;

const running = new Set<string>();

function todayIso(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

const later = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

export interface AgentRunResult extends AgentReviewDto {
  /** Hallazgos que no estaban en la revisión anterior. */
  fresh: AgentFindingDto[];
}

/** Tope diario que aplica a un agente; en automático, si no hay ninguno, uno prudente. */
export function agentCap(project: GuardianProject, agent: AgentDto, automatic: boolean): number | undefined {
  return agent.dailyBudgetUsd ?? project.config.usage?.agentDailyBudgetUsd ?? (automatic ? AUTO_DEFAULT_DAILY_USD : undefined);
}

/**
 * Una revisión del agente (a mano o en automático): solo lo que cambió va a la IA.
 * Devuelve también los hallazgos nuevos respecto de la revisión anterior.
 */
export async function runAgentReview(project: GuardianProject, provider: LlmProvider, agentId: string, opts: { automatic?: boolean; maxFiles?: number } = {}): Promise<AgentRunResult> {
  const plan = planAgentReview(project, agentId, { maxFiles: opts.maxFiles });
  const before = lastAgentReview(project.root, agentId);
  const seen = new Set((before?.findings ?? []).map(findingKey));
  if (!plan.toReview.length) {
    const r = saveAgentReview(project.root, plan, [], { note: plan.files.length ? 'Sin cambios desde la última revisión: no hizo falta llamar a la IA.' : 'No hay archivos dentro del alcance de este agente.' });
    return { ...r, fresh: [] };
  }
  const cap = agentCap(project, plan.agent, !!opts.automatic);
  const spent = agentSpentSince(project.root, plan.agent.id, todayIso());
  if (cap !== undefined && spent >= cap) throw new Error(`${plan.agent.name} ya gastó hoy $${spent.toFixed(2)} de su tope de $${cap.toFixed(2)}.`);
  const prompt = agentReviewPrompt(project, plan);
  // En automático, el modelo de trabajo (más barato) según la estrategia de costo; «calidad» usa el principal.
  const model = plan.agent.model === 'calidad' ? undefined : chooseModel(effectiveConfig(project, provider), plan.agent.model === 'ahorro' || opts.automatic ? 'automatizacion' : 'directa', 1, 2).model;
  let cost = 0;
  const reply = await provider.complete({
    system: prompt.system,
    messages: [{ role: 'user', content: prompt.user }],
    ...(model ? { model } : {}),
    onUsage: (u) => {
      const r = recordUsage(project.root, `revision-${plan.agent.id}`, u, { kind: opts.automatic ? 'automatizacion' : 'directa', title: `Revisión de ${plan.agent.name}`, agent: plan.agent.id }, project.config.usage);
      cost += r.costUsd ?? 0;
    },
  });
  const findings = parseReviewFindings(reply, plan.toReview.map((f) => f.path));
  const note = plan.deferred.length ? `${plan.deferred.length} archivo(s) quedan para la próxima revisión (límite de tamaño por revisión).` : undefined;
  const r = saveAgentReview(project.root, plan, findings, { costUsd: Math.round(cost * 10000) / 10000, ...(note ? { note } : {}) });
  return { ...r, fresh: findings.filter((f) => !seen.has(findingKey(f))) };
}

const SEV_ORDER: Record<AgentFindingDto['severity'], number> = { alta: 0, media: 1, baja: 2 };
const SEV_LABEL: Record<AgentFindingDto['severity'], string> = { alta: 'Alta', media: 'Media', baja: 'Baja' };

/** Quién corrige: el propio agente si propone cambios, si no el primero de «entrega a» que lo haga. */
export function fixerFor(root: string, agent: AgentDto): AgentDto | undefined {
  if (agent.mode === 'propone') return agent;
  const agents = loadAgents(root);
  const assigned = new Set(assignedAgents(root));
  const candidates = agent.handoffTo
    .flatMap((h) => agents.filter((a) => (a.id === h || a.role === h) && a.mode === 'propone'))
    .sort((a, b) => Number(assigned.has(b.id)) - Number(assigned.has(a.id)));
  return candidates[0];
}

function chatExists(project: GuardianProject, id?: string): id is string {
  if (!id) return false;
  try {
    getChat(project, id);
    return true;
  } catch {
    return false;
  }
}

/**
 * La conversación del equipo: todos los agentes del proyecto hablan en la misma, para que se lea
 * como una sola historia (quién encontró qué, a quién se lo pasó y qué propuesta dejó).
 */
export function teamChatId(project: GuardianProject, prefer?: string): string | undefined {
  const ids = [...(prefer ? [prefer] : []), ...assignedAgents(project.root)];
  for (const id of ids) {
    const c = agentChat(project.root, id);
    if (chatExists(project, c)) return c;
  }
  return undefined;
}

/** El agente escribe en la conversación del equipo (y queda unido a ella). */
export function agentSays(project: GuardianProject, agent: AgentDto, text: string, task?: ChatTaskInfo): string | undefined {
  try {
    const chatId = teamChatId(project, agent.id);
    const s = addChatAgentNotice(project, { chatId, agent, text, task, title: 'Equipo del proyecto' });
    for (const id of new Set([agent.id, ...assignedAgents(project.root)])) if (agentChat(project.root, id) !== s.id) setAgentChat(project.root, id, s.id);
    return s.id;
  } catch {
    return undefined; /* el aviso es informativo */
  }
}

const notify = (project: GuardianProject, agent: AgentDto, text: string): void => void agentSays(project, agent, text);

const STATE_TO_TASK: Record<string, ChatTaskInfo['status']> = { applied: 'aplicada', rejected: 'rechazada', 'rolled-back': 'rechazada' };
const STATE_TEXT: Record<string, string> = { applied: 'La aplicaste.', rejected: 'La rechazaste.', 'rolled-back': 'Se revirtió.' };

const cleanTitle = (task: string): string =>
  (task.replace(/<!--[\s\S]*?-->/g, '').split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) ?? 'Propuesta').slice(0, 140);

/**
 * Cada propuesta que hizo un agente aparece en la conversación del equipo, firmada por él y con su
 * tarjeta («Revisar propuesta»). Cuando la decides, la tarjeta cambia a aplicada o rechazada.
 * Sin IA: solo lee las propuestas guardadas.
 */
export function announceAgentProposals(project: GuardianProject): number {
  const root = project.root;
  let posted = 0;
  const state = readAutoState(root);
  // Nuevas propuestas de agentes.
  for (const p of listPending(root)) {
    const id = parseAgentMarker(p.task);
    if (!id || state[id]?.announced?.[p.taskId]) continue;
    let agent: AgentDto;
    try {
      agent = getAgent(root, id);
    } catch {
      continue;
    }
    const chatId = teamChatId(project, id);
    const announced = { ...(readAutoState(root)[id]?.announced ?? {}), [p.taskId]: 'pending' };
    // Si ya la muestra la conversación (la pediste tú desde el chat), no se repite.
    if (!(chatId && chatHasTask(project, chatId, p.taskId))) {
      const files = p.proposal.changes.length;
      const title = cleanTitle(p.task);
      const text = `Preparé esta propuesta: «${title}». ${files} archivo(s)${p.proposal.followUps?.length ? ` y ${p.proposal.followUps.length} paso(s) siguiente(s)` : ''}. Guardian ya la revisó con todos sus controles; ahora decides tú.\n\n${p.proposal.plan.slice(0, 400)}`;
      if (agentSays(project, agent, text, { taskId: p.taskId, title, status: 'propuesta' })) posted++;
    }
    writeAutoState(root, id, { announced: Object.fromEntries(Object.entries(announced).slice(-200)) });
  }
  // Las que ya decidiste: la tarjeta del agente refleja cómo terminó.
  for (const [id, st] of Object.entries(readAutoState(root))) {
    const announced = st.announced;
    if (!announced) continue;
    let changed = false;
    for (const [taskId, prev] of Object.entries(announced)) {
      if (prev !== 'pending' && prev !== 'approved') continue;
      const now = proposalState(root, taskId);
      if (!now || now === prev) continue;
      announced[taskId] = now;
      changed = true;
      const status = STATE_TO_TASK[now];
      const chatId = teamChatId(project, id);
      if (status && chatId) setChatTaskStatus(project, chatId, taskId, status, STATE_TEXT[now]);
    }
    if (changed) writeAutoState(root, id, { announced });
  }
  return posted;
}

/** Lo que el agente hace en una vuelta. Devuelve si llamó a la IA. */
export async function runAgentTurn(project: GuardianProject, provider: LlmProvider, agentId: string, opts: { force?: boolean; stamp?: string } = {}): Promise<{ called: boolean; state: string }> {
  const root = project.root;
  if (running.has(`${root}\0${agentId}`)) return { called: false, state: 'revisando' };
  let agent: AgentDto;
  try {
    agent = getAgent(root, agentId);
  } catch {
    return { called: false, state: 'error' };
  }
  if (agent.autonomy === 'manual') return { called: false, state: 'manual' };
  const st = readAutoState(root)[agentId];
  const stamp = opts.stamp ?? sourceStamp(root);
  // Nada cambió desde su última vuelta y ya está al día: no hace nada (ni siquiera leer archivos).
  if (!opts.force && st?.stamp === stamp && (st.state === 'al-dia' || st.state === 'sin-cambios' || st.state === 'tope')) {
    writeAutoState(root, agentId, { nextAt: later(AUTO_EVERY_MINUTES) });
    return { called: false, state: st.state };
  }
  const first = !lastAgentReview(root, agentId);
  running.add(`${root}\0${agentId}`);
  writeAutoState(root, agentId, { state: 'revisando', at: new Date().toISOString(), note: 'Revisando los archivos que cambiaron…' });
  try {
    const r = await runAgentReview(project, provider, agentId, { automatic: true, maxFiles: AUTO_BATCH_FILES });
    const covered = r.files - r.deferred;
    if (!r.reviewed) {
      writeAutoState(root, agentId, { state: r.files ? 'al-dia' : 'sin-cambios', at: r.at, nextAt: later(AUTO_EVERY_MINUTES), stamp, covered, note: r.files ? `Al día: ${r.files} archivo(s) revisados y sin cambios.` : 'No hay archivos dentro de su alcance.' });
      return { called: false, state: 'al-dia' };
    }
    // Hallazgos importantes y nuevos → pasos de una cadena para quien corrige.
    const state = readAutoState(root)[agentId];
    const tasked = new Set(state?.tasked ?? []);
    const important = r.fresh
      .filter((f) => f.task && f.severity !== 'baja' && !tasked.has(findingKey(f)))
      .sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);
    const fixer = fixerFor(root, agent);
    let chainTitle: string | undefined;
    if (fixer && important.length) {
      const batch = important.slice(0, AUTO_TASKS_PER_RUN);
      chainTitle = `Hallazgos de ${agent.name}`;
      try {
        createChain(project, {
          title: chainTitle,
          steps: batch.map((f) => ({
            title: f.title.slice(0, 140),
            task: withAgentMarker(`${f.task}${f.file ? `\n\nArchivo: ${f.file}${f.line ? `:${f.line}` : ''}` : ''}\n\nHallazgo de ${agent.name} (${SEV_LABEL[f.severity]}): ${f.detail}`.slice(0, 3900), fixer.id),
          })),
        });
        for (const f of batch) tasked.add(findingKey(f));
        if (fixer.id !== agent.id) {
          agentSays(
            project,
            fixer,
            `Recibí ${batch.length} tarea(s) de ${agent.name}:\n${batch.map((f, i) => `${i + 1}. ${f.title}`).join('\n')}\n\nLas preparo de a una en Automatización. Cada propuesta aparecerá aquí firmada por mí para que la apruebes o la rechaces.`,
          );
        }
      } catch {
        chainTitle = undefined;
      }
    }
    const more = r.deferred ? ` Quedan ${r.deferred} archivo(s) de mi alcance para las próximas vueltas.` : '';
    const lines = [...r.fresh]
      .sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity])
      .slice(0, 6)
      .map((f) => `- [${SEV_LABEL[f.severity]}] ${f.title}${f.file ? ` — ${f.file}${f.line ? `:${f.line}` : ''}` : ''}`);
    if (r.fresh.length || first) {
      const head = `Revisé ${r.reviewed} archivo(s) que cambiaron${r.reused ? ` (y reutilicé ${r.reused} sin cambios)` : ''}.${more}`;
      const body = r.fresh.length ? `\n\n${r.fresh.length} hallazgo(s) nuevo(s):\n${lines.join('\n')}${r.fresh.length > lines.length ? `\n- y ${r.fresh.length - lines.length} más en Skills → Agentes.` : ''}` : '\n\nSin hallazgos nuevos.';
      const next = chainTitle
        ? `\n\nDejé ${Math.min(important.length, AUTO_TASKS_PER_RUN)} como tareas para ${fixer!.name} en Automatización («${chainTitle}»): van por la IA de a una, Guardian las revisa y esperan tu aprobación.`
        : important.length
          ? `\n\nPara corregirlos, créalos como tarea desde Skills → Agentes${agent.handoffTo.length ? ` o asigna un agente que proponga cambios (${agent.handoffTo.join(', ')})` : ''}.`
          : '';
      notify(project, agent, `${head}${body}${next}`);
    }
    writeAutoState(root, agentId, {
      state: r.deferred ? 'esperando' : 'al-dia',
      at: r.at,
      nextAt: later(r.deferred ? AUTO_NEXT_BATCH_MINUTES : AUTO_EVERY_MINUTES),
      stamp: r.deferred ? undefined : stamp,
      covered,
      tasked: [...tasked].slice(-300),
      note: `Revisó ${r.reviewed} archivo(s): ${r.fresh.length} hallazgo(s) nuevo(s).${more}`,
    });
    return { called: true, state: 'revisado' };
  } catch (e) {
    const msg = (e as Error).message;
    const tope = /tope/.test(msg);
    const prev = readAutoState(root)[agentId]?.state;
    writeAutoState(root, agentId, { state: tope ? 'tope' : 'error', at: new Date().toISOString(), nextAt: later(tope ? 60 : AUTO_EVERY_MINUTES), stamp: tope ? stamp : undefined, note: tope ? `${msg} Sigue mañana o súbele el tope en Skills → Agentes o en Ajustes → Consumo de IA.` : `No pudo revisar: ${msg}` });
    if (tope && prev !== 'tope') notify(project, agent, `${msg} Me detengo hasta mañana; si quieres que siga hoy, súbeme el tope en Skills → Agentes o en Ajustes → Consumo de IA.`);
    return { called: false, state: tope ? 'tope' : 'error' };
  } finally {
    running.delete(`${root}\0${agentId}`);
  }
}

/** Una vuelta para todos los agentes asignados en automático cuya hora llegó (o los pedidos). */
export async function tickAgents(project: GuardianProject, provider: LlmProvider, opts: { force?: string[] } = {}): Promise<number> {
  try {
    announceAgentProposals(project);
  } catch {
    /* informativo */
  }
  const ids = assignedAgents(project.root);
  if (!ids.length) return 0;
  const state = readAutoState(project.root);
  const stamp = sourceStamp(project.root);
  const now = Date.now();
  let calls = 0;
  for (const id of ids) {
    const forced = opts.force?.includes(id) ?? false;
    const st = state[id];
    if (!forced && st?.nextAt && Date.parse(st.nextAt) > now) continue;
    const r = await runAgentTurn(project, provider, id, { force: forced, stamp });
    if (r.called) calls++;
  }
  return calls;
}

/** ¿Hay una cadena abierta con hallazgos de este agente? (para la vista) */
export function openFindingChains(root: string, agentName: string): number {
  return listChains(root).filter((c) => c.title === `Hallazgos de ${agentName}` && (c.status === 'active' || c.status === 'paused')).length;
}

/** Arranca el piloto: una vuelta por minuto (sin IA si nada cambió) y `kick` para empezar ya. */
export function startAgentAutopilot(getProject: () => GuardianProject, provider: () => LlmProvider, tickMs = 60_000): { kick: (ids?: string[]) => void; stop: () => void } {
  let busy = false;
  let pending: string[] | undefined;
  const run = async (force?: string[]) => {
    if (busy) {
      pending = [...(pending ?? []), ...(force ?? [])];
      return;
    }
    busy = true;
    try {
      await tickAgents(getProject(), provider(), { force });
    } catch {
      /* se reintenta en la siguiente vuelta */
    } finally {
      busy = false;
      if (pending) {
        const next = pending;
        pending = undefined;
        void run(next);
      }
    }
  };
  const timer = setInterval(() => void run(), tickMs);
  timer.unref?.();
  return { kick: (ids) => void run(ids), stop: () => clearInterval(timer) };
}

/**
 * Lo que hace cada agente ahora, para verlo de un vistazo: sus propuestas esperando tu decisión,
 * sus automatizaciones (cadenas con pasos suyos o con sus hallazgos) y su conversación aparte.
 * Sin IA: solo lee lo que Guardian ya guardó.
 */
export function agentActivity(project: GuardianProject, now = Date.now()): Record<string, { pending: { taskId: string; title: string; createdAt: string }[]; chains: { id: string; title: string; status: string; done: number; total: number; current?: string }[]; direct?: string; team?: string; lastDecision?: { taskId: string; status: 'aplicada' | 'rechazada'; at: string } }> {
  const root = project.root;
  const out: ReturnType<typeof agentActivity> = {};
  const agents = loadAgents(root);
  const slot = (id: string) => (out[id] ??= { pending: [], chains: [] });
  for (const p of listPending(root)) {
    if (p.status !== 'pending') continue;
    const id = parseAgentMarker(p.task);
    if (id) slot(id).pending.push({ taskId: p.taskId, title: cleanTitle(p.task), createdAt: p.createdAt });
  }
  for (const c of listChains(root)) {
    if (c.status === 'done' || c.status === 'cancelled') continue;
    const ids = new Set(c.steps.map((s) => parseAgentMarker(s.task)).filter((x): x is string => !!x));
    for (const a of agents) if (c.title === `Hallazgos de ${a.name}`) ids.add(a.id);
    const done = c.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
    const current = c.steps.find((s) => s.status !== 'done' && s.status !== 'skipped')?.title;
    for (const id of ids) slot(id).chains.push({ id: c.id, title: c.title, status: c.status, done, total: c.steps.length, ...(current ? { current } : {}) });
  }
  // La última decisión de las últimas 2 horas: un sí lo pone contento; un no, triste.
  for (const r of recentDecisions(root, now - 2 * 3600_000)) {
    const id = parseAgentMarker(r.task);
    if (id) slot(id).lastDecision = { taskId: r.taskId, status: r.status, at: r.at };
  }
  for (const a of agents) {
    const d = agentDirectChat(project, a.id);
    if (d) slot(a.id).direct = d;
    const t = agentChat(root, a.id);
    if (t) slot(a.id).team = t;
  }
  return out;
}
