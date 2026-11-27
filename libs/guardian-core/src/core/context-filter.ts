import { isSafeRelativePath, matchesAny, normalizePath } from './paths.js';
import { redactSecrets } from './secrets.js';
import type { InputFile, SecurityPolicy } from './types.js';

export interface RemovedFile {
  path: string;
  reason: string;
}

export interface Redaction {
  where: string;
  id: string;
  count: number;
}

export interface FilteredContext {
  task: string;
  files: InputFile[];
  removedFiles: RemovedFile[];
  redactions: Redaction[];
}

/**
 * Punto de control 1: decide qué puede ver el modelo.
 * - Quita archivos prohibidos o con rutas inválidas.
 * - Reemplaza secretos por [REDACTED:tipo] en la tarea y en los archivos.
 */
export function filterContext(task: string, files: InputFile[], policy: SecurityPolicy): FilteredContext {
  const removedFiles: RemovedFile[] = [];
  const redactions: Redaction[] = [];
  const kept: InputFile[] = [];

  const t = redactSecrets(task);
  for (const [id, count] of Object.entries(t.redactions)) redactions.push({ where: 'task', id, count });

  for (const f of files) {
    const p = normalizePath(f.path);
    if (!isSafeRelativePath(p)) {
      removedFiles.push({ path: f.path, reason: 'ruta inválida (absoluta o con "..")' });
      continue;
    }
    if (matchesAny(p, policy.forbiddenPaths)) {
      removedFiles.push({ path: p, reason: 'ruta prohibida por la política de seguridad' });
      continue;
    }
    const r = redactSecrets(f.content);
    for (const [id, count] of Object.entries(r.redactions)) redactions.push({ where: p, id, count });
    kept.push({ path: p, content: r.text });
  }

  return { task: t.text, files: kept, removedFiles, redactions };
}
