import type { AuditEntry } from './audit.js';
import type { ControlResult, Proposal } from './proposal.js';
import type { BusinessRule, SecurityControl, Violation } from './types.js';

export interface TaskHistory {
  taskId: string;
  startedAt: string;
  task: string;
  attempts: number;
  /** Verificaciones que fallaron en algún intento (y luego se corrigieron o no). */
  violationsByAttempt: { attempt: number; violations: Violation[] }[];
  outcome: 'pending' | 'approved' | 'applied' | 'rolled_back' | 'rejected_by_human' | 'rejected_by_guardian';
  approvalLevel?: string;
  proposal?: Proposal;
  rulesAffected: { id: string; title: string; criticality: string }[];
  uncoveredFiles: string[];
  controls: ControlResult[];
  design: { file: string; component: string; reference?: string }[];
  removedFiles: { path: string; reason: string }[];
  redactions: { where: string; id: string; count: number }[];
  decision?: { at: string; note?: string };
  applied?: { at: string; commit?: string; files: string[] };
  rolledBackAt?: string;
  applyBlocked: { at: string; reason: string }[];
}

export interface StrategicReport {
  generatedAt: string;
  tasks: TaskHistory[];
  totals: {
    tasks: number;
    approved: number;
    applied: number;
    rolledBack: number;
    rejectedByHuman: number;
    rejectedByGuardian: number;
    pending: number;
  };
  byRule: { id: string; title: string; criticality: string; tasks: number; approved: number; rejected: number }[];
  topViolations: { code: string; count: number }[];
  /** Cómo se comporta cada control de seguridad a lo largo del tiempo. */
  byControl: { id: string; title: string; tasks: number; cumple: number; riesgoAceptado: number; bloqueos: number }[];
  /** Carpetas cambiadas que no están cubiertas por ninguna regla de negocio. */
  uncoveredZones: { folder: string; files: string[]; tasks: number }[];
}

type D = Record<string, unknown>;

/** Reconstruye la historia de cada tarea a partir de la auditoría. */
export function buildHistory(entries: AuditEntry[], rules: BusinessRule[]): TaskHistory[] {
  const ruleById = new Map(rules.map((r) => [r.id, r]));
  const byTask = new Map<string, TaskHistory>();

  for (const e of entries) {
    const d = (e.data ?? {}) as D;
    let h = byTask.get(e.taskId);
    if (!h) {
      h = {
        taskId: e.taskId,
        startedAt: e.ts,
        task: '',
        attempts: 0,
        violationsByAttempt: [],
        outcome: 'pending',
        rulesAffected: [],
        uncoveredFiles: [],
        controls: [],
        design: [],
        removedFiles: [],
        redactions: [],
        applyBlocked: [],
      };
      byTask.set(e.taskId, h);
    }
    switch (e.type) {
      case 'task.received':
        h.task = String(d.task ?? '');
        break;
      case 'context.filtered':
        h.removedFiles = (d.removedFiles as TaskHistory['removedFiles']) ?? [];
        h.redactions = (d.redactions as TaskHistory['redactions']) ?? [];
        break;
      case 'model.attempt': {
        const attempt = Number(d.attempt ?? h.attempts + 1);
        h.attempts = Math.max(h.attempts, attempt);
        const v = (d.violations as Violation[]) ?? [];
        if (v.length) h.violationsByAttempt.push({ attempt, violations: v });
        break;
      }
      case 'proposal.pending': {
        h.proposal = d.proposal as Proposal;
        h.approvalLevel = String(d.approvalLevel ?? '');
        h.uncoveredFiles = (d.uncoveredFiles as string[]) ?? [];
        h.controls = (d.controls as ControlResult[]) ?? [];
        h.design = (d.design as TaskHistory['design']) ?? [];
        h.rulesAffected = (h.proposal?.rulesAffected ?? []).map((id) => {
          const r = ruleById.get(id);
          return { id, title: r?.title ?? '(regla eliminada)', criticality: r?.criticality ?? '?' };
        });
        break;
      }
      case 'proposal.rejected_by_guardian':
        h.outcome = 'rejected_by_guardian';
        break;
      case 'proposal.approved':
        h.outcome = 'approved';
        h.decision = { at: e.ts, note: d.note as string | undefined };
        break;
      case 'proposal.rejected_by_human':
        h.outcome = 'rejected_by_human';
        h.decision = { at: e.ts, note: d.note as string | undefined };
        break;
      case 'proposal.applied':
        h.outcome = 'applied';
        h.applied = { at: e.ts, commit: d.commit as string | undefined, files: (d.files as string[]) ?? [] };
        break;
      case 'proposal.rolled_back':
        h.outcome = 'rolled_back';
        h.rolledBackAt = e.ts;
        break;
      case 'proposal.apply_blocked':
        h.applyBlocked.push({ at: e.ts, reason: String(d.reason ?? '') });
        break;
      default:
        break;
    }
  }
  return [...byTask.values()].filter((h) => h.task !== '');
}

export function buildStrategicReport(entries: AuditEntry[], rules: BusinessRule[], controls: SecurityControl[] = []): StrategicReport {
  const tasks = buildHistory(entries, rules);

  const totals = {
    tasks: tasks.length,
    approved: tasks.filter((t) => ['approved', 'applied', 'rolled_back'].includes(t.outcome)).length,
    applied: tasks.filter((t) => t.outcome === 'applied').length,
    rolledBack: tasks.filter((t) => t.outcome === 'rolled_back').length,
    rejectedByHuman: tasks.filter((t) => t.outcome === 'rejected_by_human').length,
    rejectedByGuardian: tasks.filter((t) => t.outcome === 'rejected_by_guardian').length,
    pending: tasks.filter((t) => t.outcome === 'pending').length,
  };

  const byRule = rules
    .map((r) => {
      const ts = tasks.filter((t) => t.rulesAffected.some((x) => x.id === r.id));
      return {
        id: r.id,
        title: r.title,
        criticality: r.criticality,
        tasks: ts.length,
        approved: ts.filter((t) => ['approved', 'applied', 'rolled_back'].includes(t.outcome)).length,
        rejected: ts.filter((t) => t.outcome === 'rejected_by_human').length,
      };
    })
    .sort((a, b) => b.tasks - a.tasks);

  const vc = new Map<string, number>();
  for (const t of tasks) for (const a of t.violationsByAttempt) for (const v of a.violations) {
    const code = v.code.startsWith('control:') ? v.code : (v.code.split(':')[0] as string);
    vc.set(code, (vc.get(code) ?? 0) + 1);
  }
  const topViolations = [...vc.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count);

  const byControl = controls.map((c) => {
    const ts = tasks.filter((t) => t.controls.some((x) => x.id === c.id));
    let bloqueos = 0;
    for (const t of tasks) for (const a of t.violationsByAttempt) for (const v of a.violations) if (v.code === `control:${c.id}`) bloqueos++;
    return {
      id: c.id,
      title: c.title,
      tasks: ts.length,
      cumple: ts.filter((t) => t.controls.some((x) => x.id === c.id && x.status === 'cumple')).length,
      riesgoAceptado: ts.filter((t) => t.controls.some((x) => x.id === c.id && x.status === 'riesgo-aceptado')).length,
      bloqueos,
    };
  });

  const zones = new Map<string, { files: Set<string>; tasks: Set<string> }>();
  for (const t of tasks) for (const f of t.uncoveredFiles) {
    const folder = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '.';
    const z = zones.get(folder) ?? { files: new Set(), tasks: new Set() };
    z.files.add(f);
    z.tasks.add(t.taskId);
    zones.set(folder, z);
  }
  const uncoveredZones = [...zones.entries()]
    .map(([folder, z]) => ({ folder, files: [...z.files].sort(), tasks: z.tasks.size }))
    .sort((a, b) => b.tasks - a.tasks);

  return { generatedAt: new Date().toISOString(), tasks, totals, byRule, topViolations, byControl, uncoveredZones };
}

const OUTCOME_LABEL: Record<TaskHistory['outcome'], string> = {
  pending: 'Pendiente de tu aprobación',
  approved: 'Aprobado (sin aplicar)',
  applied: 'Aplicado',
  rolled_back: 'Aplicado y luego revertido',
  rejected_by_human: 'Rechazado por ti',
  rejected_by_guardian: 'Rechazado por Guardian',
};

/** Reporte legible del historial estratégico. */
export function renderReportMarkdown(r: StrategicReport): string {
  const out: string[] = [];
  out.push('# Historial estratégico — Guardian', '', `Generado: ${r.generatedAt}`, '');
  out.push('## Resumen', '');
  out.push(
    `- Tareas: **${r.totals.tasks}** · Aprobadas: **${r.totals.approved}** (aplicadas: **${r.totals.applied}**, revertidas: **${r.totals.rolledBack}**) · Rechazadas por ti: **${r.totals.rejectedByHuman}** · Rechazadas por Guardian: **${r.totals.rejectedByGuardian}** · Pendientes: **${r.totals.pending}**`,
    '',
  );

  out.push('## Impacto por regla de negocio', '', '| Regla | Criticidad | Tareas | Aprobadas | Rechazadas |', '|---|---|---|---|---|');
  for (const b of r.byRule) out.push(`| ${b.id} — ${b.title} | ${b.criticality} | ${b.tasks} | ${b.approved} | ${b.rejected} |`);
  out.push('');

  out.push(
    '## Controles de seguridad',
    '',
    '| Control | Tareas donde aplicó | Cumple | Riesgo aceptado | Bloqueos automáticos |',
    '|---|---|---|---|---|',
  );
  for (const c of r.byControl) out.push(`| ${c.id} — ${c.title} | ${c.tasks} | ${c.cumple} | ${c.riesgoAceptado} | ${c.bloqueos} |`);
  const pendientes = r.tasks.flatMap((t) =>
    t.controls.filter((c) => c.status === 'riesgo-aceptado').map((c) => `- ${c.id} en "${t.task.slice(0, 60)}": ${c.evidence ?? ''}`),
  );
  out.push('', '**Riesgos aceptados pendientes de resolver:**', ...(pendientes.length ? pendientes : ['- Ninguno.']), '');

  out.push('## Verificaciones que más fallan', '');
  if (r.topViolations.length === 0) out.push('- Ninguna todavía.');
  for (const v of r.topViolations) out.push(`- \`${v.code}\`: ${v.count}`);
  out.push('');

  out.push('## Zonas fuera de las reglas de negocio', '');
  if (r.uncoveredZones.length === 0) out.push('- Todo lo cambiado está cubierto por alguna regla.');
  for (const z of r.uncoveredZones) {
    out.push(`- **${z.folder}/** — ${z.tasks} tarea(s), ${z.files.length} archivo(s). Sugerencia: evaluar una regla BR nueva para esta zona.`);
    for (const f of z.files) out.push(`  - ${f}`);
  }
  out.push('');

  out.push('## Detalle por tarea', '');
  for (const t of [...r.tasks].reverse()) {
    out.push(`### ${t.startedAt.slice(0, 16).replace('T', ' ')} — ${OUTCOME_LABEL[t.outcome]}`, '');
    out.push(`**Tarea:** ${t.task}`, '');
    if (t.proposal) {
      out.push(`**Plan sugerido:** ${t.proposal.plan}`, '');
      out.push(`**Razonamiento:** ${t.proposal.reasoning}`, '');
      out.push(`**Impacto en el negocio:** ${t.proposal.businessImpact}`, '');
      out.push(
        `**Reglas afectadas:** ${t.rulesAffected.map((x) => `${x.id} (${x.criticality})`).join(', ') || 'ninguna'}`,
        '',
      );
      if (t.proposal.securityRisks.length) {
        out.push('**Riesgos y mitigaciones:**');
        for (const s of t.proposal.securityRisks) out.push(`- ${s.risk} → ${s.mitigation}`);
        out.push('');
      }
      out.push(`**Archivos:** ${t.proposal.changes.map((c) => `${c.action} ${c.file}`).join(', ') || 'ninguno'}`, '');
    }
    if (t.controls.length) {
      out.push('**Controles de seguridad:**');
      for (const c of t.controls) out.push(`- ${c.id} (${c.reason}) → ${c.status ?? 'sin evaluar'}${c.evidence ? `: ${c.evidence}` : ''}`);
      out.push('');
    }
    if (t.design.length) {
      out.push('**Diseño (referencias seguidas):**');
      for (const d of t.design) out.push(`- ${d.component} en ${d.file} → ${d.reference ?? 'sin referencia'}`);
      out.push('');
    }
    if (t.uncoveredFiles.length) out.push(`**Fuera de reglas:** ${t.uncoveredFiles.join(', ')}`, '');
    out.push(`**Verificación:** ${t.attempts} intento(s).`);
    for (const a of t.violationsByAttempt) {
      out.push(`- Intento ${a.attempt} rechazado: ${a.violations.map((v) => `\`${v.code}\`${v.file ? ` (${v.file})` : ''}`).join(', ')}`);
    }
    if (t.removedFiles.length) out.push(`- Archivos ocultados a la IA: ${t.removedFiles.map((f) => f.path).join(', ')}`);
    if (t.redactions.length) out.push(`- Secretos ocultados: ${t.redactions.map((x) => `${x.id}×${x.count} en ${x.where}`).join(', ')}`);
    if (t.decision) out.push(`- Decisión: ${t.decision.at}${t.decision.note ? ` — "${t.decision.note}"` : ''}`);
    for (const b of t.applyBlocked) out.push(`- Aplicación bloqueada (${b.at}): ${b.reason}`);
    if (t.applied) out.push(`- Aplicado: ${t.applied.at}${t.applied.commit ? ` · commit ${t.applied.commit.slice(0, 10)}` : ''}`);
    if (t.rolledBackAt) out.push(`- Revertido: ${t.rolledBackAt}`);
    out.push('');
  }
  return out.join('\n');
}
