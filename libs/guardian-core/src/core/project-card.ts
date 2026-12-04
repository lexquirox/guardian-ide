import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readProgress } from './progress.js';

/**
 * Resumen de un proyecto para su tarjeta en la bienvenida: en qué etapa está, cuánto le falta
 * para producción y un estimado del tiempo de revisión pendiente. Solo lee lo que Guardian ya
 * guardó (progreso e informes): no escanea el código, para que la bienvenida abra al instante.
 */
export interface ProjectCardSummary {
  stage: 'desarrollo' | 'lista' | 'publicada';
  progress: { closed: number; total: number; pct: number };
  production?: { ready: boolean; score: number; failing: number; at: string };
  audit?: { score: number; findings: number; at: string };
  pentest?: { score: number; high: number; findings: number; at: string };
  /** Estimado de lo que falta revisar/corregir antes de producción (minutos). */
  remainingMinutes: number;
  remainingItems: number;
  lastActivity?: string;
  published?: { at: string; target: string; url?: string };
}

/** Minutos estimados por tipo de pendiente (orientativo: se muestra como «≈»). */
const MINUTES = { item: 35, prodCheck: 45, auditGroup: 20, pentestHigh: 60, pentestMedium: 30 };

function latest(dir: string, prefix: string): { file: string; data: Record<string, unknown> } | undefined {
  if (!existsSync(dir)) return undefined;
  const name = readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
    .sort()
    .at(-1);
  if (!name) return undefined;
  try {
    return { file: join(dir, name), data: JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, unknown> };
  } catch {
    return undefined;
  }
}

function mtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

export function projectCardSummary(root: string, published?: ProjectCardSummary['published']): ProjectCardSummary {
  const g = join(root, '.guardian');
  const reports = join(g, 'reports');

  const items = readProgress(root).items.filter((i) => i.status !== 'discarded');
  const closed = items.filter((i) => i.status === 'done' || i.status === 'accepted-risk').length;
  const open = items.length - closed;

  const prod = latest(reports, 'produccion-');
  const production = prod
    ? {
        ready: prod.data['ready'] === true,
        score: Number(prod.data['score'] ?? 0),
        failing: Array.isArray(prod.data['checks']) ? (prod.data['checks'] as { status?: string }[]).filter((c) => c.status === 'fail').length : 0,
        at: String(prod.data['generatedAt'] ?? prod.data['createdAt'] ?? ''),
      }
    : undefined;

  const adec = latest(reports, 'adecuacion-');
  const audit = adec ? { score: Number(adec.data['score'] ?? 0), findings: Number(adec.data['findings'] ?? 0), at: String(adec.data['createdAt'] ?? '') } : undefined;
  const auditGroups = adec && Array.isArray(adec.data['groups']) ? (adec.data['groups'] as unknown[]).length : 0;

  const pen = latest(join(g, 'pentest'), 'pentest-');
  const penFindings = pen && Array.isArray(pen.data['findings']) ? (pen.data['findings'] as { severity?: string }[]) : [];
  const pentest = pen ? { score: Number(pen.data['score'] ?? 0), high: penFindings.filter((f) => f.severity === 'alta').length, findings: penFindings.length, at: String(pen.data['createdAt'] ?? '') } : undefined;
  const penMedium = penFindings.filter((f) => f.severity === 'media').length;

  // Los pendientes del Progreso ya incluyen las comprobaciones de producción (prod:…): no se cuentan dos veces.
  let minutes = open * MINUTES.item;
  if (!items.length) minutes += (production?.failing ?? 0) * MINUTES.prodCheck + Math.min(auditGroups, 12) * MINUTES.auditGroup;
  minutes += (pentest?.high ?? 0) * MINUTES.pentestHigh + penMedium * MINUTES.pentestMedium;
  const remainingItems = (items.length ? open : (production?.failing ?? 0) + Math.min(auditGroups, 12)) + (pentest?.high ?? 0) + penMedium;

  const total = items.length;
  const pct = total ? Math.round((closed / total) * 100) : production ? Math.round(production.score) : 0;

  const activity = Math.max(mtime(join(g, 'progress', 'progreso.json')), prod ? mtime(prod.file) : 0, adec ? mtime(adec.file) : 0, pen ? mtime(pen.file) : 0, mtime(join(g, 'chat')), mtime(join(g, 'pending')));

  return {
    stage: published ? 'publicada' : production?.ready ? 'lista' : 'desarrollo',
    progress: { closed, total, pct: Math.max(0, Math.min(100, pct)) },
    production,
    audit,
    pentest,
    remainingMinutes: Math.round(minutes / 15) * 15,
    remainingItems,
    lastActivity: activity ? new Date(activity).toISOString() : undefined,
    published,
  };
}
