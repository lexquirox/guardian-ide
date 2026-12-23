import type { AuditEntry } from './audit.js';
import type { Proposal } from './proposal.js';
import type { BusinessRule, SecurityControl, Violation } from './types.js';
import { buildStrategicReport, type StrategicReport, type TaskHistory } from './history.js';
import { addToSummary, emptySummary, perCallItems, type UsageRecord, type UsageSummary } from './usage.js';

/**
 * Historial legible: por cada tarea separa QUIÉN hizo cada cosa
 * (tú, la IA o Guardian), sobre QUÉ archivos y con QUÉ contexto.
 * Se reconstruye solo desde la auditoría (fuente única de verdad).
 */
export type HistoryActor = 'tu' | 'ia' | 'guardian';
export type HistoryTone = 'ok' | 'warn' | 'bad' | 'info';

export interface HistoryStep {
  at: string;
  actor: HistoryActor;
  title: string;
  detail?: string;
  tone: HistoryTone;
  files?: string[];
}

export interface HistoryFile {
  file: string;
  action: 'create' | 'modify' | 'delete';
  explanation?: string;
  applied: boolean;
}

export interface HistoryTask {
  taskId: string;
  at: string;
  title: string;
  task: string;
  outcome: TaskHistory['outcome'];
  files: HistoryFile[];
  context: {
    attached: string[];
    autoAttached: string[];
    skipped: string[];
    hidden: { path: string; reason: string }[];
    designRefs: string[];
    redactions: number;
    promptKb?: number;
  };
  ai?: { plan: string; reasoning: string; businessImpact: string; risks: { risk: string; mitigation: string }[]; followUps: string[] };
  rules: { id: string; title: string; criticality: string }[];
  controls: { id: string; title: string; status?: string; evidence?: string }[];
  attempts: number;
  aiMs: number;
  /** Tokens y costo de la IA en esta tarea (todos los intentos). */
  usage?: UsageSummary;
  rejected: { attempt: number; violations: { code: string; message: string; file?: string }[] }[];
  outOfRules: string[];
  steps: HistoryStep[];
  /** Hecha por una IA en la terminal (claude, codex…) y no por el pipeline de propuestas. */
  source?: 'terminal';
  /** Revisión de Guardian sobre lo que cambió esa sesión de terminal. */
  findings?: { code: string; message: string; file?: string }[];
}

export interface HistoryManual {
  at: string;
  kind: 'archivo' | 'terminal';
  title: string;
  detail?: string;
  ok: boolean;
}

export interface HistoryTimeline {
  generatedAt: string;
  totals: StrategicReport['totals'];
  tasks: HistoryTask[];
  manual: HistoryManual[];
  controls: StrategicReport['byControl'];
  acceptedRisks: { control: string; taskId: string; task: string; evidence: string }[];
  topViolations: StrategicReport['topViolations'];
  uncoveredZones: StrategicReport['uncoveredZones'];
}

type D = Record<string, unknown>;
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Primera línea útil de la tarea, sin marcas de Markdown. */
export function taskTitle(task: string): string {
  const line = task
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').replace(/\*\*/g, '').trim())
    .find((l) => l.length > 0);
  const t = line ?? '(sin descripción)';
  return t.length > 120 ? `${t.slice(0, 117)}…` : t;
}

/** «12.345 tokens (10.000 de entrada, 2.345 de salida) · US$ 0,0420». */
function usageText(u: UsageRecord): string {
  const n = (x: number) => x.toLocaleString('es');
  const input = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
  const cost = u.costUsd === null ? 'sin tarifa' : `US$ ${u.costUsd.toLocaleString('es', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`;
  return `${n(input + u.outputTokens)} tokens (${n(input)} de entrada, ${n(u.outputTokens)} de salida) · ${cost}`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function buildHistoryTimeline(entries: AuditEntry[], rules: BusinessRule[], controls: SecurityControl[] = []): HistoryTimeline {
  const report = buildStrategicReport(entries, rules, controls);
  const titleById = new Map(controls.map((c) => [c.id, c.title]));
  const tasks = new Map<string, HistoryTask>();
  const manual: HistoryManual[] = [];

  const get = (e: AuditEntry): HistoryTask | undefined => tasks.get(e.taskId);
  const lastUsage = new Map<string, UsageRecord>();

  // Costo por llamada (los registros viejos de Claude Code reanudado traían el acumulado de la sesión).
  const perCall = new Map(perCallItems(entries).map((u) => [u.hash, u]));
  for (const e of entries) {
    const d = (e.data ?? {}) as D;
    switch (e.type) {
      case 'task.received': {
        const task = String(d['task'] ?? '');
        if (!task) break;
        const attached = arr<string>(d['files']);
        tasks.set(e.taskId, {
          taskId: e.taskId,
          at: e.ts,
          title: taskTitle(task),
          task,
          outcome: 'pending',
          files: [],
          context: { attached, autoAttached: [], skipped: [], hidden: [], designRefs: [], redactions: 0 },
          rules: [],
          controls: [],
          attempts: 0,
          aiMs: 0,
          rejected: [],
          outOfRules: [],
          steps: [
            {
              at: e.ts,
              actor: 'tu',
              title: 'Pediste la tarea',
              detail: attached.length ? `Adjuntaste ${plural(attached.length, 'archivo', 'archivos')}` : undefined,
              files: attached,
              tone: 'info',
            },
          ],
        });
        break;
      }
      case 'context.filtered': {
        const h = get(e);
        if (!h) break;
        h.context.autoAttached = arr<string>(d['autoAttached']);
        h.context.skipped = arr<string>(d['skipped']);
        h.context.hidden = arr<{ path: string; reason: string }>(d['removedFiles']);
        h.context.designRefs = arr<string>(d['designReferencesSent']);
        h.context.redactions = arr<{ count: number }>(d['redactions']).reduce((s, r) => s + (Number(r.count) || 0), 0);
        h.context.promptKb = typeof d['promptKb'] === 'number' ? (d['promptKb'] as number) : undefined;
        const parts = [
          h.context.autoAttached.length ? `${plural(h.context.autoAttached.length, 'archivo relacionado', 'archivos relacionados')} añadidos` : '',
          h.context.hidden.length ? `${h.context.hidden.length} ocultos a la IA` : '',
          h.context.redactions ? `${plural(h.context.redactions, 'secreto tapado', 'secretos tapados')}` : '',
          h.context.skipped.length ? `${h.context.skipped.length} fuera de esta entrega` : '',
          h.context.promptKb ? `${h.context.promptKb} KB enviados` : '',
        ].filter(Boolean);
        h.steps.push({ at: e.ts, actor: 'guardian', title: 'Preparó el contexto para la IA', detail: parts.join(' · ') || undefined, files: h.context.autoAttached, tone: 'info' });
        break;
      }
      case 'model.usage': {
        const h = get(e);
        if (!h) break;
        const u: UsageRecord = perCall.get(e.hash) ?? (e.data as UsageRecord);
        h.usage = addToSummary(h.usage ?? emptySummary(), u);
        lastUsage.set(e.taskId, u);
        break;
      }
      case 'model.attempt': {
        const h = get(e);
        if (!h) break;
        const attempt = Number(d['attempt'] ?? h.attempts + 1);
        h.attempts = Math.max(h.attempts, attempt);
        const ms = Number(d['ms'] ?? 0);
        if (ms > 0) h.aiMs += ms;
        const v = arr<Violation>(d['violations']);
        const secs = ms > 0 ? ` en ${Math.round(ms / 1000)} s` : '';
        const u = lastUsage.get(e.taskId);
        lastUsage.delete(e.taskId);
        const spent = u && (u.attempt ?? attempt) === attempt ? usageText(u) : undefined;
        h.steps.push({ at: e.ts, actor: 'ia', title: `Respondió (intento ${attempt})${secs}`, detail: spent, tone: 'info' });
        if (v.length) {
          h.rejected.push({ attempt, violations: v.map((x) => ({ code: x.code, message: x.message, file: x.file })) });
          h.steps.push({
            at: e.ts,
            actor: 'guardian',
            title: `Rechazó el intento ${attempt}`,
            detail: v.slice(0, 3).map((x) => `${x.code}${x.file ? ` en ${x.file}` : ''}`).join(' · ') + (v.length > 3 ? ` · +${v.length - 3}` : ''),
            tone: 'bad',
          });
        }
        break;
      }
      case 'proposal.pending': {
        const h = get(e);
        if (!h) break;
        const p = d['proposal'] as Proposal | undefined;
        if (p) {
          h.files = p.changes.map((c) => ({ file: c.file, action: c.action, explanation: c.explanation, applied: false }));
          h.ai = {
            plan: p.plan,
            reasoning: p.reasoning,
            businessImpact: p.businessImpact,
            risks: p.securityRisks ?? [],
            followUps: (p.followUps ?? []).map((f) => f.title),
          };
        }
        h.outOfRules = arr<string>(d['uncoveredFiles']);
        h.controls = arr<{ id: string; title?: string; status?: string; evidence?: string }>(d['controls']).map((c) => ({
          id: c.id,
          title: c.title ?? titleById.get(c.id) ?? c.id,
          status: c.status,
          evidence: c.evidence,
        }));
        const ok = h.controls.filter((c) => c.status === 'cumple').length;
        const risk = h.controls.filter((c) => c.status === 'riesgo-aceptado').length;
        h.steps.push({
          at: e.ts,
          actor: 'guardian',
          title: 'Validó la propuesta y la dejó para tu decisión',
          detail: [`${ok}/${h.controls.length} controles cumplen`, risk ? `${risk} con riesgo aceptado` : '', h.outOfRules.length ? `${h.outOfRules.length} archivo(s) fuera de reglas` : '']
            .filter(Boolean)
            .join(' · '),
          files: h.files.map((f) => f.file),
          tone: risk ? 'warn' : 'ok',
        });
        break;
      }
      case 'proposal.rejected_by_guardian': {
        const h = get(e);
        if (!h) break;
        h.outcome = 'rejected_by_guardian';
        h.steps.push({ at: e.ts, actor: 'guardian', title: 'Descartó la tarea: la IA no cumplió las reglas tras los reintentos', tone: 'bad' });
        break;
      }
      case 'proposal.approved':
      case 'proposal.rejected_by_human': {
        const h = get(e);
        if (!h) break;
        const yes = e.type === 'proposal.approved';
        h.outcome = yes ? 'approved' : 'rejected_by_human';
        h.steps.push({ at: e.ts, actor: 'tu', title: yes ? 'Aprobaste la propuesta' : 'Rechazaste la propuesta', detail: d['note'] ? `“${String(d['note'])}”` : undefined, tone: yes ? 'ok' : 'bad' });
        break;
      }
      case 'proposal.applied': {
        const h = get(e);
        if (!h) break;
        h.outcome = 'applied';
        const files = arr<string>(d['files']);
        for (const f of h.files) if (files.includes(f.file)) f.applied = true;
        const commit = d['commit'] ? ` · commit ${String(d['commit']).slice(0, 7)}` : '';
        h.steps.push({ at: e.ts, actor: 'tu', title: 'Aplicaste los cambios', detail: `${plural(files.length, 'archivo escrito', 'archivos escritos')}${commit}`, files, tone: 'ok' });
        break;
      }
      case 'proposal.rolled_back': {
        const h = get(e);
        if (!h) break;
        h.outcome = 'rolled_back';
        for (const f of h.files) f.applied = false;
        h.steps.push({ at: e.ts, actor: 'tu', title: 'Revertiste los cambios', tone: 'warn' });
        break;
      }
      case 'proposal.apply_blocked': {
        const h = get(e);
        if (!h) break;
        h.steps.push({ at: e.ts, actor: 'guardian', title: 'Bloqueó la aplicación', detail: String(d['reason'] ?? ''), tone: 'bad' });
        break;
      }
      case 'file.saved': {
        const saved = !!d['saved'];
        const source = String(d['source'] ?? 'editor');
        const blocked = arr<string>(d['blocked']);
        manual.push({
          at: e.ts,
          kind: 'archivo',
          title: e.taskId,
          detail: saved
            ? `${d['created'] ? 'Creado' : 'Guardado'} ${source === 'icons' ? 'desde el estudio de íconos' : 'en el editor'}`
            : `Guardian bloqueó el guardado${blocked.length ? `: ${blocked.join(', ')}` : ''}`,
          ok: saved,
        });
        break;
      }
      case 'terminal.ai-session': {
        const tool = String(d['toolName'] ?? d['tool'] ?? 'IA');
        let t = get(e);
        if (!t) {
          t = {
            taskId: e.taskId,
            at: e.ts,
            title: `${tool} en la terminal`,
            task: `Sesión de ${tool} en la terminal de Guardian${d['command'] ? ` (${String(d['command'])})` : ''}`,
            outcome: 'pending',
            files: [],
            context: { attached: [], autoAttached: [], skipped: [], hidden: [], designRefs: [], redactions: 0 },
            rules: [],
            controls: [],
            attempts: 0,
            aiMs: 0,
            rejected: [],
            outOfRules: [],
            steps: [{ at: e.ts, actor: 'tu', title: `Abriste ${tool} en la terminal`, tone: 'info' }],
            source: 'terminal',
          };
          tasks.set(e.taskId, t);
        }
        if (d['phase'] !== 'end') break;
        const prompts = arr<string>(d['prompts']);
        const files = arr<{ path: string; action: string; from?: string; added?: number; removed?: number }>(d['files']);
        const commits = arr<{ sha: string; subject: string }>(d['commits']);
        const findings = arr<{ code: string; message: string; file?: string }>(d['findings'] ?? d['violations']);
        if (prompts[0]) t.title = `${tool}: ${taskTitle(prompts[0])}`;
        for (const p of prompts) t.steps.push({ at: e.ts, actor: 'tu', title: 'Le pediste', detail: p, tone: 'info' });
        t.files = files.map((f) => ({
          file: f.path,
          action: f.action === 'create' ? 'create' : f.action === 'delete' ? 'delete' : 'modify',
          explanation: [f.from ? `renombrado desde ${f.from}` : '', `+${f.added ?? 0} −${f.removed ?? 0}`].filter(Boolean).join(' · '),
          applied: true,
        }));
        if (files.length)
          t.steps.push({ at: e.ts, actor: 'ia', title: `Cambió ${plural(files.length, 'archivo', 'archivos')} desde la terminal`, files: files.map((f) => f.path).slice(0, 50), tone: 'info' });
        else if (d['git'] !== false) t.steps.push({ at: e.ts, actor: 'ia', title: 'No cambió archivos', tone: 'info' });
        if (commits.length)
          t.steps.push({ at: e.ts, actor: 'ia', title: `Hizo ${plural(commits.length, 'commit', 'commits')}`, detail: commits.map((c) => `${c.sha.slice(0, 7)} ${c.subject}`).join('\n'), tone: 'info' });
        if (d['git'] === false) t.steps.push({ at: e.ts, actor: 'guardian', title: 'Sin Git: no se pudieron comparar los cambios', tone: 'warn' });
        else if (findings.length) {
          t.findings = findings;
          t.steps.push({ at: e.ts, actor: 'guardian', title: `Guardian encontró ${plural(findings.length, 'problema', 'problemas')} en lo que cambió`, detail: findings.slice(0, 10).map((v) => `${v.file ? `${v.file}: ` : ''}${v.message}`).join('\n'), tone: 'bad' });
        } else if (files.length) t.steps.push({ at: e.ts, actor: 'guardian', title: 'Guardian revisó los cambios: sin problemas', tone: 'ok' });
        t.outcome = 'applied';
        t.aiMs = Number(d['durationMs'] ?? 0);
        break;
      }
      case 'terminal.ai-input': {
        const t = get(e);
        if (!t) break;
        t.steps.push({ at: e.ts, actor: 'tu', title: `Desde ${String(d['phone'] ?? 'el teléfono')}`, detail: d['text'] ? String(d['text']) : `Tecla: ${String(d['key'] ?? '')}`, tone: 'info' });
        break;
      }
      case 'terminal.command': {
        if (d['phase'] !== 'exit') break;
        const code = d['code'];
        const ok = code === 0;
        const ms = Number(d['durationMs'] ?? 0);
        manual.push({
          at: e.ts,
          kind: 'terminal',
          title: String(d['command'] ?? ''),
          detail: [d['admin'] ? 'como administrador' : '', ok ? 'terminó bien' : `salió con código ${String(code ?? d['signal'] ?? '?')}`, ms ? `${(ms / 1000).toFixed(1)} s` : '']
            .filter(Boolean)
            .join(' · '),
          ok,
        });
        break;
      }
      default:
        break;
    }
  }

  // Reglas afectadas: ya resueltas (con título y criticidad) en el reporte estratégico.
  for (const t of report.tasks) {
    const h = tasks.get(t.taskId);
    if (h) h.rules = t.rulesAffected;
  }

  const acceptedRisks = [...tasks.values()].flatMap((t) =>
    t.controls.filter((c) => c.status === 'riesgo-aceptado').map((c) => ({ control: c.id, taskId: t.taskId, task: t.title, evidence: c.evidence ?? '' })),
  );

  return {
    generatedAt: report.generatedAt,
    totals: report.totals,
    tasks: [...tasks.values()].reverse(),
    manual: manual.reverse().slice(0, 100),
    controls: report.byControl.filter((c) => c.tasks > 0 || c.bloqueos > 0),
    acceptedRisks,
    topViolations: report.topViolations,
    uncoveredZones: report.uncoveredZones,
  };
}
