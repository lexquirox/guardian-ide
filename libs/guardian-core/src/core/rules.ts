import { matchesAny } from './paths.js';
import type { BusinessRule } from './types.js';

/** Reglas de negocio implementadas por alguno de los archivos dados. */
export function rulesForPaths(rules: BusinessRule[], paths: string[]): BusinessRule[] {
  return rules.filter((r) => paths.some((p) => matchesAny(p, r.paths)));
}

export function isStrictRule(rule: BusinessRule): boolean {
  return rule.criticality === 'high' || rule.criticality === 'critical';
}
