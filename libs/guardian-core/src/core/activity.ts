import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import type { GuardianProject } from './types.js';

/**
 * Actividad acumulada del proyecto para el dashboard: qué se hizo, cuándo y con
 * qué resultado (tareas, propuestas, aplicaciones, guardados, versiones, chat…).
 */
export interface ActivityItem {
  at: string;
  kind: 'tarea' | 'propuesta' | 'aprobada' | 'rechazada' | 'aplicada' | 'revertida' | 'bloqueada' | 'archivo' | 'version' | 'politica' | 'diagnostico' | 'chat' | 'ejecucion';
  title: string;
  detail?: string;
  taskId?: string;
  file?: string;
}

export interface ActivitySummary {
  items: ActivityItem[];
  /** Eventos por día (últimos 14 días), para el gráfico de actividad. */
  perDay: { day: string; count: number }[];
  totals: { tasks: number; applied: number; files: number; chats: number; versions: number };
}

export function projectActivity(project: GuardianProject, limit = 40): ActivitySummary {
  const entries = new AuditLog(auditFile(project.root)).readAll();
  const tasks = new Map<string, string>();
  const items: ActivityItem[] = [];
  const totals = { tasks: 0, applied: 0, files: 0, chats: 0, versions: 0 };
  const chatSeen = new Set<string>();

  for (const e of entries) {
    const d = (e.data ?? {}) as Record<string, any>;
    const task = () => tasks.get(e.taskId) ?? 'Tarea';
    switch (e.type) {
      case 'task.received':
        tasks.set(e.taskId, String(d['task'] ?? '').split('\n')[0]!.replace(/^#\s*/, '').slice(0, 120));
        totals.tasks++;
        items.push({ at: e.ts, kind: 'tarea', title: task(), detail: `${(d['files'] ?? []).length} archivo(s) de contexto`, taskId: e.taskId });
        break;
      case 'proposal.pending':
        items.push({ at: e.ts, kind: 'propuesta', title: String(d['proposal']?.['plan'] ?? task()).slice(0, 140), detail: `Aprobación ${d['approvalLevel'] === 'elevated' ? 'reforzada' : 'estándar'} · ${(d['proposal']?.['changes'] ?? []).length} cambio(s)`, taskId: e.taskId });
        break;
      case 'proposal.rejected_by_guardian':
        items.push({ at: e.ts, kind: 'bloqueada', title: task(), detail: `Guardian rechazó la respuesta: ${(d['violations'] ?? []).length} problema(s)`, taskId: e.taskId });
        break;
      case 'proposal.approved':
        items.push({ at: e.ts, kind: 'aprobada', title: task(), detail: d['note'] ? String(d['note']).slice(0, 140) : undefined, taskId: e.taskId });
        break;
      case 'proposal.rejected_by_human':
        items.push({ at: e.ts, kind: 'rechazada', title: task(), detail: d['note'] ? String(d['note']).slice(0, 140) : undefined, taskId: e.taskId });
        break;
      case 'proposal.applied':
        totals.applied++;
        items.push({ at: e.ts, kind: 'aplicada', title: task(), detail: `${(d['files'] ?? []).length} archivo(s)${d['commit'] ? ` · commit ${String(d['commit']).slice(0, 7)}` : ''}`, taskId: e.taskId });
        break;
      case 'proposal.rolled_back':
        items.push({ at: e.ts, kind: 'revertida', title: task(), taskId: e.taskId });
        break;
      case 'file.saved':
        totals.files++;
        items.push({ at: e.ts, kind: 'archivo', title: e.taskId, detail: d['saved'] ? (d['created'] ? 'Creado en el editor' : 'Guardado en el editor') : 'Guardado bloqueado por Guardian', file: e.taskId });
        break;
      case 'guardian.version':
        totals.versions++;
        items.push({ at: e.ts, kind: 'version', title: `Guardian v${d['version'] ?? ''}`, detail: d['note'] ? String(d['note']).slice(0, 140) : undefined });
        break;
      case 'policy.updated':
        items.push({ at: e.ts, kind: 'politica', title: 'Opciones de seguridad', detail: String(d['reason'] ?? '').slice(0, 140) });
        break;
      case 'design.updated':
        items.push({ at: e.ts, kind: 'politica', title: 'Diseño del proyecto', detail: `Colores, forma y pantallas${Array.isArray(d['screens']) && d['screens'].length ? `: ${(d['screens'] as string[]).join(', ')}` : ''}` });
        break;
      case 'project.assessed':
        items.push({ at: e.ts, kind: 'diagnostico', title: `Diagnóstico: ${d['score'] ?? '?'}/100`, detail: `${d['findings'] ?? 0} hallazgo(s) en ${d['filesScanned'] ?? 0} archivo(s)` });
        break;
      case 'chat.message':
        totals.chats++;
        if (!chatSeen.has(e.taskId)) {
          chatSeen.add(e.taskId);
          items.push({ at: e.ts, kind: 'chat', title: 'Conversación con la IA', detail: d['context']?.['file'] ?? d['context']?.['route'] });
        }
        break;
      case 'project.run':
        items.push({ at: e.ts, kind: 'ejecucion', title: `npm run ${d['script'] ?? ''}`, detail: d['url'] ? String(d['url']) : undefined });
        break;
      default:
        break;
    }
  }

  const days: { day: string; count: number }[] = [];
  const today = new Date();
  for (let i = 13; i >= 0; i--) {
    const day = new Date(today.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    days.push({ day, count: entries.filter((e) => e.ts.startsWith(day)).length });
  }
  return { items: items.reverse().slice(0, limit), perDay: days, totals };
}
