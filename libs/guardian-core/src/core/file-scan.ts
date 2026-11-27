import { scanControls } from './controls.js';
import { scanDesign, type DesignSystem } from './design.js';
import { isSafeRelativePath, matchesAny } from './paths.js';
import { scanSecrets } from './secrets.js';
import type { SecurityPolicy, Violation } from './types.js';

/**
 * Excepción justificada escrita por una persona, en la línea anterior o en la misma:
 *   // guardian-ignore SEC-TLS — el verificador prueba TLS antiguo a propósito
 * El motivo es obligatorio (10+ caracteres). La IA nunca puede añadir excepciones.
 */
const IGNORE_RE = /guardian-ignore\s+([A-Za-z0-9:_-]+)\s*(?:—|--|-|:)\s*(.{10,})/;

function suppressed(v: Violation, lines: string[]): boolean {
  if (!v.line) return false;
  for (const l of [lines[v.line - 1], lines[v.line - 2]]) {
    const m = l ? IGNORE_RE.exec(l) : null;
    if (!m?.[1]) continue;
    const id = m[1];
    if (v.code === id || v.code.endsWith(`:${id}`)) return true;
  }
  return false;
}

export function hasIgnoreMarker(content: string): boolean {
  return /guardian-ignore/.test(content);
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/**
 * Verificaciones deterministas de un archivo. La usan el gateway (cada cambio
 * propuesto por la IA) y el pre-commit (cada archivo staged), así que las
 * mismas reglas aplican si el código lo escribió la IA o tú.
 */
export function scanFile(path: string, content: string | undefined, policy: SecurityPolicy, design?: DesignSystem): Violation[] {
  const violations: Violation[] = [];

  if (!isSafeRelativePath(path)) {
    violations.push({ code: 'ruta-invalida', message: 'Ruta absoluta o con ".." no permitida.', file: path });
    return violations;
  }
  if (matchesAny(path, policy.forbiddenPaths)) {
    violations.push({
      code: 'ruta-prohibida',
      message: 'Archivo prohibido por la política (p. ej. .env o llaves). Usa referencias vault:// en .guardian/secrets.map.',
      file: path,
    });
  }
  if (content === undefined) return violations;

  for (const s of scanSecrets(content)) {
    violations.push({
      code: 'secreto-detectado',
      message: `Posible secreto (${s.id}). No se permiten valores secretos en el código.`,
      file: path,
      line: s.line,
    });
  }

  for (const bp of policy.blockedCodePatterns) {
    const flags = (bp.flags ?? '').includes('g') ? bp.flags ?? 'g' : `${bp.flags ?? ''}g`;
    const re = new RegExp(bp.pattern, flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      violations.push({ code: `patron-bloqueado:${bp.id}`, message: bp.message, file: path, line: lineOf(content, m.index) });
      if (m[0].length === 0) re.lastIndex++;
    }
  }

  violations.push(...scanControls(path, content, policy));
  if (design) violations.push(...scanDesign(path, content, design));

  if (content.includes('guardian-ignore')) {
    const lines = content.split('\n');
    return violations.filter((v) => !suppressed(v, lines));
  }
  return violations;
}
