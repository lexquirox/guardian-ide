import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { taskFingerprint } from './agents.js';
import { pendingDir } from './config.js';
import { normalizePath } from './paths.js';

/**
 * Registro único del trabajo encargado a la IA, sin importar desde qué sección salió
 * (Adecuación, Pase a producción, Datos y API, Seguridad, Pen testing, chat, cadenas…).
 *
 * Cada sección sigue mostrando lo suyo a su manera, pero todas consultan aquí antes de
 * sugerir una tarea: si otra sección ya lanzó la misma corrección (o una que cubre los mismos
 * archivos y el mismo tipo de trabajo), se muestra su estado en vez de volver a sugerirla, y al
 * lanzarla Guardian no la repite. Así se evitan los «pasos repetidos» que más gastan.
 */

export type WorkState = 'en-curso' | 'por-aprobar' | 'aplicada' | 'ya-cumplida';

export interface WorkItem {
  /** Propuesta (taskId) o trabajo en marcha (id del job). */
  id: string;
  /** Propuesta para abrir (si existe). */
  taskId?: string;
  task: string;
  title: string;
  state: WorkState;
  at: string;
  /** Archivos que menciona el encargo y los que cambió la propuesta. */
  files: string[];
  kind: WorkKind;
}

export type WorkKind = 'pruebas' | 'seguridad' | 'base-de-datos' | 'diseno' | 'rendimiento' | 'produccion' | 'general';

const FILE_RE = /(?:^|[\s(`'"\-:])((?:[\w@.-]+\/)*[\w@.-]+\.(?:[cm]?[jt]sx?|html?|s?css|json|ya?ml|sql|py|php|prisma))\b/g;

/** Tipo de trabajo por sus palabras (dos encargos de secciones distintas sobre lo mismo coinciden). */
export function workKind(task: string): WorkKind {
  // Primero el título (las plantillas repiten palabras como «pruebas» en los criterios).
  const head = kindOf(task.split('\n').map((l) => l.trim()).find(Boolean) ?? '');
  return head !== 'general' ? head : kindOf(task);
}

function kindOf(text: string): WorkKind {
  const t = text.toLowerCase();
  if (/migraci|tabla|índice|indice|columna|esquema|\brls\b|\bsql\b|base de datos|drizzle|prisma/.test(t)) return 'base-de-datos';
  if (/prueba|test|e2e|401|403|cobertura|supertest/.test(t)) return 'pruebas';
  if (/permis|autoriz|autentic|guard|csrf|xss|inyecci|secreto|vulnerab|seguridad|turnstile|captcha|cors|rate.?limit/.test(t)) return 'seguridad';
  if (/diseñ|token|color|tipograf|pantalla|componente visual|estilo/.test(t)) return 'diseno';
  if (/rendimiento|benchmark|p95|latenc|carga|cach/.test(t)) return 'rendimiento';
  if (/producci|despliegue|manifest|ícono|icono|pwa|cloudflare/.test(t)) return 'produccion';
  return 'general';
}

/** Archivos que nombra un encargo. */
export function workFiles(task: string): string[] {
  return [...new Set([...task.matchAll(FILE_RE)].map((m) => normalizePath(m[1]!).replace(/^\.\//, '')))];
}

function titleOf(task: string): string {
  const l = task.split('\n').map((x) => x.replace(/^#+\s*/, '').replace(/\[(progreso|cadena):[^\]]*\]/g, '').trim()).find(Boolean) ?? 'Tarea';
  return l.length > 100 ? `${l.slice(0, 97)}…` : l;
}

/** Todo el trabajo vivo o hecho: tareas en cola/en marcha y propuestas por aprobar o aplicadas. */
export function workLedger(root: string): WorkItem[] {
  const out: WorkItem[] = [];
  const pdir = pendingDir(root);
  if (existsSync(pdir)) {
    for (const name of readdirSync(pdir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const r = JSON.parse(readFileSync(join(pdir, name), 'utf8')) as {
          taskId: string;
          task: string;
          createdAt: string;
          status: string;
          applied?: { at: string; files?: string[] };
          rolledBackAt?: string;
          cancelledAt?: string;
          proposal?: { changes?: { file: string }[]; alreadyDone?: { evidence: string } };
        };
        if (r.rolledBackAt || r.cancelledAt || r.status === 'rejected') continue;
        const state: WorkState | undefined = r.applied ? (r.proposal?.alreadyDone && !(r.proposal.changes ?? []).length ? 'ya-cumplida' : 'aplicada') : r.status === 'pending' ? 'por-aprobar' : undefined;
        if (!state) continue;
        const files = [...new Set([...workFiles(r.task), ...(r.proposal?.changes ?? []).map((c) => normalizePath(c.file))])];
        out.push({ id: r.taskId, taskId: r.taskId, task: r.task, title: titleOf(r.task), state, at: r.applied?.at ?? r.createdAt, files, kind: workKind(r.task) });
      } catch {
        /* registro dañado */
      }
    }
  }
  const jdir = join(root, '.guardian', 'runs', 'jobs');
  if (existsSync(jdir)) {
    for (const name of readdirSync(jdir)) {
      if (!name.endsWith('.json') || name.startsWith('.')) continue;
      try {
        const j = JSON.parse(readFileSync(join(jdir, name), 'utf8')) as { id: string; title: string; status: string; startedAt: string; task?: string };
        if (j.status !== 'queued' && j.status !== 'running') continue;
        // Una tarea que lleva más de 3 horas «en marcha» quedó huérfana (la app se cerró).
        if (Date.now() - Date.parse(j.startedAt) > 3 * 3_600_000) continue;
        const task = j.task ?? j.title;
        out.push({ id: j.id, task, title: j.title, state: 'en-curso', at: j.startedAt, files: workFiles(task), kind: workKind(task) });
      } catch {
        /* registro dañado */
      }
    }
  }
  return out;
}

const RANK: Record<WorkState, number> = { 'en-curso': 0, 'por-aprobar': 1, 'ya-cumplida': 2, aplicada: 3 };

/**
 * Trabajo ya encargado que corresponde a este encargo: el mismo texto, o el mismo tipo de
 * trabajo sobre los mismos archivos (p. ej. «pruebas de users.controller.ts» desde Adecuación y
 * desde Pase a producción). Prioriza lo que está en marcha o por aprobar.
 */
export function relatedWork(ledger: WorkItem[], task: string, opts: { since?: string } = {}): WorkItem | undefined {
  const fp = taskFingerprint(task);
  const kind = workKind(task);
  const files = workFiles(task);
  const hits = ledger.filter((w) => {
    if (opts.since && (w.state === 'aplicada' || w.state === 'ya-cumplida') && w.at < opts.since) return false;
    if (taskFingerprint(w.task) === fp) return true;
    if (!files.length || w.kind !== kind || kind === 'general') return false;
    const theirs = new Set(w.files);
    return files.every((f) => theirs.has(f) || [...theirs].some((t) => t.endsWith(`/${f}`) || f.endsWith(`/${t}`)));
  });
  return hits.sort((a, b) => RANK[a.state] - RANK[b.state] || b.at.localeCompare(a.at))[0];
}

export interface WorkStatus {
  state: WorkState;
  id: string;
  taskId?: string;
  title: string;
  at: string;
  /** El encargo relacionado es otro (vino de otra sección), no este mismo texto. */
  related: boolean;
}

/** Estado de varios encargos a la vez (lo que muestran las secciones junto a cada sugerencia). */
export function workStatus(root: string, tasks: string[]): Record<string, WorkStatus | null> {
  const ledger = workLedger(root);
  const out: Record<string, WorkStatus | null> = {};
  // Lo aplicado cuenta solo si es reciente (7 días): lo viejo que la sección aún muestra ya es otro problema.
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  for (const t of tasks) {
    const w = relatedWork(ledger, t, { since });
    out[t] = w ? { state: w.state, id: w.id, taskId: w.taskId, title: w.title, at: w.at, related: taskFingerprint(w.task) !== taskFingerprint(t) } : null;
  }
  return out;
}
