import { assessProject } from './assess.js';
import { listChains, sameStep, type Chain, type ChainStep } from './automation.js';
import { syncProgress, type ProgressItem, type ProgressReport } from './progress.js';
import type { GuardianProject } from './types.js';

/**
 * ¿En qué va la app y cuándo está lista? Une en una sola respuesta lo que antes estaba
 * repartido entre Progreso, Automatización, Propuestas y Producción, para que todas las
 * secciones digan lo mismo:
 *  - lo que ya está hecho y comprobado,
 *  - lo que se está trabajando (y en qué cadena / paso),
 *  - lo que espera una decisión tuya (propuestas, cadenas en pausa),
 *  - lo que falta y nadie está trabajando,
 * y una conclusión: lista, en proceso, esperándote o faltan cosas.
 */

export type ReadinessState = 'lista' | 'en-curso' | 'esperando-ti' | 'falta';
export type StageId = 'correcciones' | 'pruebas' | 'produccion';
export type StageStatus = 'hecho' | 'en-curso' | 'esperando' | 'pendiente' | 'sin-datos';

export interface ReadinessItem {
  id: string;
  title: string;
  detail?: string;
  /** Ruta de la UI donde se resuelve (Progreso, Automatización, Propuestas…). */
  where: string;
  whereLabel: string;
  stage?: StageId;
  /** Cadena que lo está trabajando (si hay). */
  chain?: { id: string; title: string; step: string; position: string };
}

export interface ReadinessStage {
  id: StageId;
  label: string;
  status: StageStatus;
  done: number;
  total: number;
  detail: string;
}

export interface Readiness {
  state: ReadinessState;
  headline: string;
  detail: string;
  percent: number;
  stages: ReadinessStage[];
  waitingYou: ReadinessItem[];
  inProgress: ReadinessItem[];
  missing: ReadinessItem[];
  recentDone: { title: string; at: string; how?: string }[];
  /** Último re-escaneo del código (diagnóstico). */
  checkedAt?: string;
  /** El re-escaneo es viejo: lo hecho puede no estar comprobado todavía. */
  stale: boolean;
}

const OPEN = ['pending', 'in-progress', 'blocked'];

/** «1 cosa» / «3 cosas». */
function n(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
const STALE_MS = 24 * 3_600_000;

function stageOf(i: ProgressItem): StageId {
  if (i.source === 'endpoint') return 'pruebas';
  if (i.source === 'production') return 'produccion';
  return 'correcciones';
}

const STAGE_LABEL: Record<StageId, string> = { correcciones: 'Correcciones', pruebas: 'Pruebas de la API', produccion: 'Listo para producción' };

function whereOf(i: ProgressItem): { where: string; whereLabel: string } {
  if (i.source === 'production') return { where: '/produccion', whereLabel: 'Producción' };
  if (i.source === 'endpoint') return { where: '/datos?seccion=backend', whereLabel: 'Datos y API' };
  if (i.source === 'task' && i.taskId) return { where: `/propuestas/${i.taskId}`, whereLabel: 'Propuesta' };
  return { where: '/progreso', whereLabel: 'Progreso' };
}

function current(c: Chain): ChainStep | undefined {
  return c.steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
}

/** Paso de una cadena abierta que trabaja este pendiente (por vínculo o por título equivalente). */
function chainFor(chains: Chain[], i: ProgressItem): { chain: Chain; step: ChainStep; index: number } | undefined {
  for (const c of chains) {
    if (c.status === 'done' || c.status === 'cancelled') continue;
    const index = c.steps.findIndex((s) => s.status !== 'done' && s.status !== 'skipped' && (s.progressId === i.id || s.checks.some((k) => k.kind === 'progress-done' && k.id === i.id) || sameStep(s.title, i.title)));
    if (index >= 0) return { chain: c, step: c.steps[index]!, index };
  }
  return undefined;
}

export function projectReadiness(project: GuardianProject, opts: { progress?: ProgressReport; chains?: Chain[] } = {}): Readiness {
  const progress = opts.progress ?? syncProgress(project);
  const chains = opts.chains ?? listChains(project.root);
  const open = progress.items.filter((i) => OPEN.includes(i.status));
  const waitingYou: ReadinessItem[] = [];
  const inProgress: ReadinessItem[] = [];
  const missing: ReadinessItem[] = [];
  const covered = new Set<string>();

  // Cadenas: lo que se trabaja ahora y lo que te espera.
  for (const c of chains) {
    if (c.status === 'done' || c.status === 'cancelled') continue;
    const s = current(c);
    if (!s) continue;
    const idx = c.steps.indexOf(s);
    const chain = { id: c.id, title: c.title, step: s.title, position: `paso ${idx + 1} de ${c.steps.length}` };
    if (c.status === 'paused') {
      waitingYou.push({ id: `chain:${c.id}`, title: `Cadena en pausa: «${c.title}»`, detail: c.reason, where: '/automatizacion', whereLabel: 'Automatización', chain });
    } else if (s.status === 'proposed' && !c.autoApprove && s.taskId) {
      waitingYou.push({ id: `proposal:${s.taskId}`, title: `Aprobar: «${s.title}»`, detail: `La IA preparó este paso de «${c.title}»; revísalo y apruébalo para que la cadena siga.`, where: `/propuestas/${s.taskId}`, whereLabel: 'Propuesta', chain });
    } else if (s.status === 'approved' && s.taskId) {
      waitingYou.push({ id: `proposal:${s.taskId}`, title: `Aplicar: «${s.title}»`, detail: 'Está aprobada pero falta aplicarla.', where: `/propuestas/${s.taskId}`, whereLabel: 'Propuesta', chain });
    } else {
      inProgress.push({ id: `chain:${c.id}`, title: s.title, detail: s.note, where: '/automatizacion', whereLabel: 'Automatización', chain });
    }
  }

  for (const i of open) {
    const w = whereOf(i);
    const link = chainFor(chains, i);
    if (link) {
      covered.add(i.id);
      continue; // ya aparece por su cadena
    }
    if (i.source === 'task') {
      // Propuesta suelta (fuera de una cadena).
      if (i.status === 'in-progress') waitingYou.push({ id: i.id, title: /Aprobada/.test(i.detail ?? '') ? `Aplicar: «${i.title}»` : `Aprobar: «${i.title}»`, detail: i.detail, ...w, stage: stageOf(i) });
      else if (i.status === 'blocked') missing.push({ id: i.id, title: i.title, detail: i.detail, ...w, stage: stageOf(i) });
      continue;
    }
    if (i.status === 'blocked') waitingYou.push({ id: i.id, title: i.title, detail: i.detail, ...w, stage: stageOf(i) });
    else missing.push({ id: i.id, title: i.title, detail: i.detail, ...w, stage: stageOf(i) });
  }

  // Etapas (sin contar tareas sueltas: son medios, no resultados).
  const relevant = progress.items.filter((i) => i.source !== 'task' && i.status !== 'discarded');
  const stages: ReadinessStage[] = (['correcciones', 'pruebas', 'produccion'] as StageId[]).map((id) => {
    const items = relevant.filter((i) => stageOf(i) === id);
    const openItems = items.filter((i) => OPEN.includes(i.status));
    const done = items.length - openItems.length;
    let status: StageStatus = items.length ? 'hecho' : 'sin-datos';
    if (openItems.length) {
      if (openItems.some((i) => waitingYou.some((w) => w.id === i.id) || chainFor(chains.filter((c) => c.status === 'paused'), i))) status = 'esperando';
      else if (openItems.some((i) => covered.has(i.id))) status = 'en-curso';
      else status = 'pendiente';
    }
    const detail = !items.length
      ? id === 'pruebas'
        ? 'Aún no hay endpoints propios que probar.'
        : 'Nada que revisar todavía.'
      : !openItems.length
        ? `Todo comprobado (${done}).`
        : `Faltan ${openItems.length} de ${items.length}${openItems.some((i) => covered.has(i.id)) ? `; ${n(openItems.filter((i) => covered.has(i.id)).length, 'en una cadena', 'en cadenas')}` : ''}.`;
    return { id, label: STAGE_LABEL[id], status, done, total: items.length, detail };
  });

  const total = relevant.length;
  const doneCount = relevant.filter((i) => !OPEN.includes(i.status)).length;
  const percent = total ? Math.round((doneCount / total) * 100) : 0;
  const checkedAt = progress.lastAssessmentAt;
  const stale = !checkedAt || Date.now() - Date.parse(checkedAt) > STALE_MS;
  const openCount = relevant.filter((i) => OPEN.includes(i.status)).length;

  let state: ReadinessState;
  let headline: string;
  let detail: string;
  if (!openCount && !waitingYou.length && !inProgress.length && total) {
    state = 'lista';
    headline = 'La app está lista: no falta nada por corregir ni comprobar.';
    detail = stale ? 'Vuelve a comprobar el código para confirmarlo con el estado de hoy.' : 'Cada pendiente se cerró al re-escanear el código; puedes ir a Despliegue.';
  } else if (waitingYou.length) {
    state = 'esperando-ti';
    headline = waitingYou.length === 1 ? 'Te espera una decisión para seguir.' : `Te esperan ${n(waitingYou.length, 'decisión', 'decisiones')} para seguir.`;
    detail = `${waitingYou[0]!.title}. ${openCount ? `Después ${openCount === 1 ? 'falta 1 cosa' : `faltan ${openCount} cosas`}.` : ''}`.trim();
  } else if (inProgress.length) {
    state = 'en-curso';
    const c = inProgress[0]!.chain!;
    headline = `En proceso: la automatización trabaja en «${c.step}» (${c.position} de «${c.title}»).`;
    detail = missing.length ? `Además ${missing.length === 1 ? 'falta 1 cosa que ninguna cadena está trabajando' : `faltan ${missing.length} cosas que ninguna cadena está trabajando`}.` : 'No tienes que hacer nada por ahora: Guardian avisará si necesita tu aprobación.';
  } else {
    state = 'falta';
    headline = total ? `${openCount === 1 ? 'Falta 1 cosa y no' : `Faltan ${openCount} cosas y ninguna`} se está trabajando.` : 'Todavía no hay diagnóstico del proyecto.';
    detail = total ? 'Ábrelas en Progreso y pulsa «Continuar», o crea una cadena para que avance sola.' : 'Pulsa «Comprobar ahora» para revisar el código.';
  }

  const recentDone = progress.items
    .filter((i) => i.status === 'done' && i.source !== 'task')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6)
    .map((i) => ({ title: i.title, at: i.updatedAt, how: i.evidence.at(-1)?.note }));

  return { state, headline, detail, percent, stages, waitingYou: waitingYou.slice(0, 12), inProgress, missing: missing.slice(0, 20), recentDone, checkedAt, stale };
}

/** «Comprobar ahora»: re-escanea el código (sin IA), actualiza el Progreso y responde. */
export function recheckReadiness(project: GuardianProject): Readiness {
  const progress = syncProgress(project, { assessment: assessProject(project) });
  return projectReadiness(project, { progress });
}
