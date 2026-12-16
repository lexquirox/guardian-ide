import { matchesAny, normalizePath } from './paths.js';
import type { SecurityControl, SecurityPolicy, Violation } from './types.js';

/** Solo se aplican controles a archivos de código o plantillas. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|html?|vue|svelte|php|py|rb|go|java|kt|cs)$/i;

/**
 * Código de terceros copiado al proyecto (librerías minificadas o empaquetadas): no es tuyo, no se
 * diagnostica ni se edita. Se actualiza cambiando la versión de la librería, no a mano.
 */
export function isThirdPartyFile(path: string, content?: string): boolean {
  const name = path.split('/').pop()!.toLowerCase();
  if (/[.-](min|bundle|umd|prod|production)\.(js|mjs|cjs|css)$/.test(name)) return true;
  if (/^(jquery|bootstrap|popper|swiper|slick|owl\.carousel|lodash|moment|chart|select2|fontawesome|all)(-[\d.]+)?(\.[a-z]+)*\.(js|css)$/.test(name) && /(^|\/)(assets|static|public|vendor|vendors|lib|plugins|third[-_]party)\//.test(path)) return true;
  if (/(^|\/)(vendor|vendors|third[-_]party|bower_components|plugins)\//.test(path) && /\.(js|css)$/.test(name)) return true;
  if (content && content.length > 20_000) {
    // Minificado: pocas líneas muy largas.
    const lines = content.split('\n').length;
    if (content.length / lines > 400) return true;
  }
  return false;
}

export function isCodeFile(path: string): boolean {
  return CODE_FILE.test(normalizePath(path));
}

export type ControlReason = 'siempre' | 'ruta' | 'detectado';

export interface ControlMatch {
  control: SecurityControl;
  reason: ControlReason;
}

function re(pattern: string, flags = ''): RegExp {
  return new RegExp(pattern, flags.includes('g') ? flags : `${flags}g`);
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function triggered(control: SecurityControl, content: string): boolean {
  return (control.triggers ?? []).some((t) => re(t, 'i').test(content));
}

/** Controles que aplican a un archivo y por qué. */
export function applicableControls(path: string, content: string | undefined, policy: SecurityPolicy): ControlMatch[] {
  if (!isCodeFile(path)) return [];
  const out: ControlMatch[] = [];
  for (const control of policy.securityControls) {
    if (content !== undefined && triggered(control, content)) out.push({ control, reason: 'detectado' });
    else if (control.appliesToPaths?.length && matchesAny(path, control.appliesToPaths)) out.push({ control, reason: 'ruta' });
    else if (control.always) out.push({ control, reason: 'siempre' });
  }
  return out;
}

/** Une los controles de varios archivos; "detectado" tiene prioridad. */
export function mergeControls(matches: ControlMatch[]): ControlMatch[] {
  const rank: Record<ControlReason, number> = { detectado: 3, ruta: 2, siempre: 1 };
  const byId = new Map<string, ControlMatch>();
  for (const m of matches) {
    const prev = byId.get(m.control.id);
    if (!prev || rank[m.reason] > rank[prev.reason]) byId.set(m.control.id, m);
  }
  return [...byId.values()].sort((a, b) => a.control.id.localeCompare(b.control.id));
}

/**
 * Verificaciones deterministas de los controles:
 * - `forbid`: patrones prohibidos en cualquier archivo de código.
 * - `requireWhenTriggered`: si el control se detecta en el archivo, el
 *   archivo debe contener estos patrones (p. ej. cookies → httpOnly).
 */
export function scanControls(path: string, content: string, policy: SecurityPolicy): Violation[] {
  if (!isCodeFile(path)) return [];
  const violations: Violation[] = [];
  for (const control of policy.securityControls) {
    for (const f of control.forbid ?? []) {
      const r = re(f.pattern, f.flags ?? 'i');
      let m: RegExpExecArray | null;
      while ((m = r.exec(content)) !== null) {
        violations.push({ code: `control:${control.id}`, message: `${control.title}: ${f.message}`, file: path, line: lineOf(content, m.index) });
        if (m[0].length === 0) r.lastIndex++;
      }
    }
    if (control.requireWhenTriggered?.length && triggered(control, content)) {
      for (const q of control.requireWhenTriggered) {
        if (!re(q.pattern, q.flags ?? 'i').test(content)) {
          violations.push({ code: `control:${control.id}`, message: `${control.title}: ${q.message}`, file: path });
        }
      }
    }
  }
  return violations;
}
