import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Hallazgos de la base que la persona descartó (no aplican o no se pueden corregir así). */
export interface IgnoredFinding {
  id: string;
  title: string;
  reason?: string;
  at: string;
}

const file = (root: string) => join(root, '.guardian', 'db-descartados.json');

export function readIgnoredFindings(root: string): IgnoredFinding[] {
  try {
    const list = JSON.parse(readFileSync(file(root), 'utf8')) as IgnoredFinding[];
    return Array.isArray(list) ? list.filter((x) => typeof x?.id === 'string') : [];
  } catch {
    return [];
  }
}

function save(root: string, list: IgnoredFinding[]): void {
  const f = file(root);
  if (!existsSync(dirname(f))) mkdirSync(dirname(f), { recursive: true });
  writeFileSync(`${f}.tmp`, JSON.stringify(list, null, 2));
  renameSync(`${f}.tmp`, f);
}

export function ignoreFinding(root: string, id: string, title: string, reason?: string): IgnoredFinding[] {
  if (!/^[\w:./-]{1,300}$/.test(id)) throw new Error('Hallazgo inválido.');
  const list = readIgnoredFindings(root).filter((x) => x.id !== id);
  list.push({ id, title: String(title).slice(0, 300), ...(reason?.trim() ? { reason: reason.trim().slice(0, 500) } : {}), at: new Date().toISOString() });
  save(root, list);
  return list;
}

export function restoreFinding(root: string, id: string): IgnoredFinding[] {
  const list = readIgnoredFindings(root).filter((x) => x.id !== id);
  save(root, list);
  return list;
}
