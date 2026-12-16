import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { projectCardSummary } from './project-card.js';
import { readProgress, type ProgressItem } from './progress.js';

/**
 * Informe de un proyecto para imprimir o guardar como PDF: en qué condición está (etapa, camino a
 * producción, auditoría, pen testing, progreso). Se genera también al quitar un proyecto de Guardian,
 * como registro final antes de borrar su configuración. Solo lee lo que Guardian ya guardó.
 */

const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function latestJson(dir: string, prefix: string): Record<string, unknown> | undefined {
  if (!existsSync(dir)) return undefined;
  const name = readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
    .sort()
    .at(-1);
  if (!name) return undefined;
  try {
    return JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

const date = (iso?: unknown) => {
  if (typeof iso !== 'string') return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('es-DO', { dateStyle: 'medium', timeStyle: 'short' });
};

const STATUS: Record<string, string> = {
  pending: 'Falta',
  'in-progress': 'En curso',
  blocked: 'Bloqueado',
  done: 'Hecho',
  'accepted-risk': 'Riesgo aceptado',
  discarded: 'Descartado',
  pass: 'Cumple',
  ok: 'Cumple',
  fail: 'Falla',
  warn: 'Aviso',
  na: 'No aplica',
};

export interface FinalReport {
  name: string;
  html: string;
  summary: { stage: string; pct: number; pending: number; productionScore?: number; auditScore?: number; pentestScore?: number };
}

export function projectFinalReport(root: string, opts: { reason?: 'quitar' | 'informe'; guardianVersion?: string; now?: Date } = {}): FinalReport {
  const name = basename(root);
  const g = join(root, '.guardian');
  const now = opts.now ?? new Date();
  const card = projectCardSummary(root);
  const prod = latestJson(join(g, 'reports'), 'produccion-');
  const audit = latestJson(join(g, 'reports'), 'adecuacion-');
  const pen = latestJson(join(g, 'pentest'), 'pentest-');
  let items: ProgressItem[] = [];
  let log: { at: string; text: string }[] = [];
  try {
    const p = readProgress(root);
    items = p.items;
    log = p.log ?? [];
  } catch {
    /* sin progreso */
  }
  const stage = card.stage === 'publicada' ? 'Publicada' : card.stage === 'lista' ? 'Lista para publicar' : 'En desarrollo';
  const hours = Math.floor(card.remainingMinutes / 60);
  const mins = card.remainingMinutes % 60;

  const checks = (Array.isArray(prod?.checks) ? prod!.checks : []) as { title?: string; status?: string; evidence?: string[] }[];
  const groups = (Array.isArray(audit?.groups) ? audit!.groups : []) as { label?: string; code?: string; count?: number; files?: string[] }[];
  const penFindings = (Array.isArray(pen?.findings) ? pen!.findings : []) as { title?: string; severity?: string; endpoint?: string; path?: string }[];
  const open = items.filter((i) => i.status === 'pending' || i.status === 'in-progress' || i.status === 'blocked');
  const done = items.filter((i) => i.status === 'done');

  const tag = (s?: string) => `<span class="t t-${esc(s)}">${esc(STATUS[s ?? ''] ?? s ?? '—')}</span>`;
  const kpi = (label: string, value: string, note = '') => `<div class="kpi"><b>${value}</b><span>${esc(label)}</span>${note ? `<small>${esc(note)}</small>` : ''}</div>`;

  const html = `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8" />
<title>Informe de ${esc(name)} · Guardian</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  * { box-sizing: border-box; }
  body { font: 11pt/1.45 -apple-system, "Segoe UI", Inter, Roboto, sans-serif; color: #111827; margin: 0; }
  header { border-bottom: 3px solid #4f46e5; padding-bottom: 10px; margin-bottom: 16px; }
  .brand { color: #4f46e5; font-weight: 700; letter-spacing: .06em; font-size: 9pt; text-transform: uppercase; }
  h1 { font-size: 20pt; margin: 4px 0 2px; }
  h2 { font-size: 13pt; margin: 22px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #e5e7eb; break-after: avoid; }
  .meta { color: #6b7280; font-size: 9.5pt; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 12px 0; }
  .kpi { border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px 10px; }
  .kpi b { display: block; font-size: 16pt; }
  .kpi span { font-size: 9pt; color: #374151; }
  .kpi small { display: block; color: #6b7280; font-size: 8.5pt; }
  .bar { height: 8px; background: #e5e7eb; border-radius: 99px; overflow: hidden; }
  .bar i { display: block; height: 100%; background: #f59e0b; }
  table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
  th, td { text-align: left; padding: 5px 6px; border-bottom: 1px solid #f3f4f6; vertical-align: top; }
  th { color: #6b7280; font-weight: 600; font-size: 8.5pt; text-transform: uppercase; }
  tr { break-inside: avoid; }
  .t { display: inline-block; padding: 1px 7px; border-radius: 99px; font-size: 8.5pt; font-weight: 600; background: #f3f4f6; white-space: nowrap; }
  .t-done, .t-pass, .t-ok { background: #dcfce7; color: #166534; }
  .t-fail, .t-blocked { background: #fee2e2; color: #991b1b; }
  .t-pending, .t-warn, .t-in-progress { background: #fef3c7; color: #92400e; }
  .muted { color: #6b7280; }
  .note { margin-top: 24px; padding: 10px 12px; border-radius: 8px; background: #f5f3ff; font-size: 9.5pt; }
  footer { margin-top: 24px; color: #9ca3af; font-size: 8.5pt; }
</style></head><body>
<header>
  <div class="brand">Guardian · ${opts.reason === 'quitar' ? 'Informe final del proyecto' : 'Informe del proyecto'}</div>
  <h1>${esc(name)}</h1>
  <div class="meta">${esc(root)} · generado el ${esc(date(now.toISOString()))}${opts.guardianVersion ? ` · Guardian ${esc(opts.guardianVersion)}` : ''}${card.lastActivity ? ` · última actividad ${esc(date(card.lastActivity))}` : ''}</div>
</header>

<h2>Condición del proyecto</h2>
<div class="kpis">
  ${kpi('Etapa', esc(stage))}
  ${kpi('Camino a producción', `${card.progress.pct}%`, `${card.progress.closed} de ${card.progress.total} cerrados`)}
  ${kpi('Pendientes', String(card.remainingItems), card.remainingMinutes ? `≈ ${hours ? `${hours} h ` : ''}${mins} min por revisar` : '')}
  ${kpi('Pase a producción', card.production ? `${card.production.score}/100` : '—', card.production ? (card.production.ready ? 'Listo' : `${card.production.failing} comprobación(es) fallan`) : 'Sin revisar')}
</div>
<div class="bar"><i style="width:${Math.max(0, Math.min(100, card.progress.pct))}%"></i></div>
<div class="kpis">
  ${kpi('Auditoría del código', card.audit ? `${card.audit.score}/100` : '—', card.audit ? `${card.audit.findings} hallazgo(s)` : 'Sin revisar')}
  ${kpi('Pen testing', card.pentest ? `${card.pentest.score}/100` : '—', card.pentest ? `${card.pentest.high} alto(s) · ${card.pentest.findings} en total` : 'Sin revisar')}
  ${kpi('Publicada', card.published ? esc(date(card.published.at)) : 'No', card.published ? card.published.target : '')}
  ${kpi('Trabajo hecho', String(done.length), `${open.length} abierto(s)`)}
</div>

${
  checks.length
    ? `<h2>Pase a producción${prod?.generatedAt ? ` <span class="muted">· ${esc(date(prod.generatedAt))}</span>` : ''}</h2>
<table><thead><tr><th>Comprobación</th><th>Estado</th><th>Detalle</th></tr></thead><tbody>
${checks
  .filter((c) => c.status !== 'na')
  .map((c) => `<tr><td>${esc(c.title)}</td><td>${tag(c.status)}</td><td class="muted">${esc((c.evidence ?? [])[0] ?? '')}</td></tr>`)
  .join('\n')}
</tbody></table>`
    : ''
}

${
  groups.length
    ? `<h2>Auditoría del código${audit?.createdAt ? ` <span class="muted">· ${esc(date(audit.createdAt))}</span>` : ''}</h2>
<p class="muted">${esc(audit?.filesScanned ?? '—')} archivos revisados · ${esc(audit?.findings ?? 0)} hallazgos · puntaje ${esc(audit?.score ?? '—')}/100</p>
<table><thead><tr><th>Tema</th><th>Casos</th><th>Archivos</th></tr></thead><tbody>
${groups
  .slice(0, 25)
  .map((x) => `<tr><td>${esc(x.label ?? x.code)}</td><td>${esc(x.count)}</td><td class="muted">${esc((x.files ?? []).slice(0, 3).join(', '))}${(x.files ?? []).length > 3 ? ` y ${(x.files ?? []).length - 3} más` : ''}</td></tr>`)
  .join('\n')}
</tbody></table>`
    : ''
}

${
  penFindings.length
    ? `<h2>Pen testing</h2>
<table><thead><tr><th>Hallazgo</th><th>Severidad</th><th>Dónde</th></tr></thead><tbody>
${penFindings
  .slice(0, 25)
  .map((x) => `<tr><td>${esc(x.title)}</td><td>${esc(x.severity)}</td><td class="muted">${esc(x.endpoint ?? x.path ?? '')}</td></tr>`)
  .join('\n')}
</tbody></table>`
    : ''
}

${
  open.length
    ? `<h2>Lo que faltaba (${open.length})</h2>
<table><thead><tr><th>Pendiente</th><th>Estado</th></tr></thead><tbody>
${open
  .slice(0, 60)
  .map((i) => `<tr><td>${esc(i.title)}</td><td>${tag(i.status)}</td></tr>`)
  .join('\n')}
</tbody></table>`
    : ''
}

${
  done.length
    ? `<h2>Lo hecho y comprobado (${done.length})</h2>
<table><tbody>
${done
  .slice(0, 60)
  .map((i) => `<tr><td>${esc(i.title)}</td><td>${esc(date(i.updatedAt))}</td></tr>`)
  .join('\n')}
</tbody></table>`
    : ''
}

${
  log.length
    ? `<h2>Últimos movimientos</h2>
<table><tbody>
${log
  .slice(-20)
  .reverse()
  .map((l) => `<tr><td class="muted" style="white-space:nowrap">${esc(date(l.at))}</td><td>${esc(l.text)}</td></tr>`)
  .join('\n')}
</tbody></table>`
    : ''
}

${opts.reason === 'quitar' ? `<div class="note">El proyecto se quitó de Guardian. Este informe es el registro de cómo estaba. Tu código no se tocó; solo se borró la configuración de Guardian (carpeta .guardian) si así lo elegiste.</div>` : ''}
<footer>Generado por Guardian · guardian.info-mat.com</footer>
</body></html>`;

  return {
    name,
    html,
    summary: { stage, pct: card.progress.pct, pending: card.remainingItems, productionScore: card.production?.score, auditScore: card.audit?.score, pentestScore: card.pentest?.score },
  };
}
