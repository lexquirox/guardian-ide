import type { CostStrategy, GuardianConfig } from './types.js';
import type { UsageKind } from './usage.js';
import { extractJson } from './proposal.js';

/**
 * Estrategia de costo: qué modelo usa cada llamada, cuánto razona y cómo se reintenta
 * sin pagar dos veces lo mismo. Todo es determinista y se decide antes de llamar a la IA.
 */

/** Modelo de trabajo por defecto según el proveedor (más barato que el principal). */
const DEFAULT_WORK_MODEL: Partial<Record<GuardianConfig['provider']['name'], string>> = {
  'claude-code': 'sonnet',
  anthropic: 'claude-sonnet-5-5',
};

export interface ModelChoice {
  /** undefined: el modelo principal del proveedor. */
  model?: string;
  /** Por qué se eligió (queda en el progreso y en la auditoría). */
  reason: 'principal' | 'trabajo' | 'escalado';
}

export function workModelFor(config: Pick<GuardianConfig, 'provider' | 'pipeline'>): string | undefined {
  const own = config.pipeline.workModel?.trim();
  const work = own || DEFAULT_WORK_MODEL[config.provider.name];
  if (!work) return undefined;
  // Si el principal ya es el de trabajo, no hay nada que enrutar.
  const main = config.provider.model?.trim();
  if (main && main.toLowerCase() === work.toLowerCase()) return undefined;
  return work;
}

/**
 * Modelo para un intento. Las tareas que lanzas tú usan el principal (salvo en «ahorro");
 * las automatizaciones usan el de trabajo y suben al principal en el último intento.
 */
export function chooseModel(config: Pick<GuardianConfig, 'provider' | 'pipeline'>, kind: UsageKind, attempt: number, maxAttempts: number): ModelChoice {
  const strategy: CostStrategy = config.pipeline.strategy ?? 'equilibrado';
  const work = workModelFor(config);
  if (strategy === 'calidad' || !work) return { reason: 'principal' };
  const routed = strategy === 'ahorro' || kind === 'automatizacion';
  if (!routed) return { reason: 'principal' };
  if (maxAttempts > 1 && attempt === maxAttempts) return { reason: 'escalado' };
  return { model: work, reason: 'trabajo' };
}

/**
 * ¿Vale la pena volver a lanzar un paso que Guardian ya rechazó tras todos sus reintentos?
 * Solo si falló por la forma de la respuesta (cortada o JSON roto): con otra llamada suele salir.
 * Si falló por el contenido (reglas, controles, pruebas), repetir el mismo encargo da lo mismo
 * y cuesta lo mismo otra vez: mejor que lo revise una persona.
 */
const TRANSIENT = new Set(['respuesta-cortada', 'formato-invalido']);
export function worthRedispatch(violations: { code: string }[]): boolean {
  return violations.length > 0 && violations.some((v) => TRANSIENT.has(v.code));
}

/**
 * Reintento parcial: la IA puede responder `"partial": true` con SOLO los archivos que corrige.
 * Guardian completa el resto con la respuesta anterior, así no se paga de nuevo todo el JSON.
 * Devuelve el JSON combinado, o `raw` tal cual si no es una respuesta parcial.
 */
export function mergePartialRetry(previousRaw: string, raw: string): string {
  let next: Record<string, unknown>;
  try {
    next = extractJson(raw) as Record<string, unknown>;
  } catch {
    return raw;
  }
  if (!next || typeof next !== 'object' || next['partial'] !== true) return raw;
  let prev: Record<string, unknown>;
  try {
    prev = extractJson(previousRaw) as Record<string, unknown>;
  } catch {
    // Sin respuesta anterior válida no hay con qué completar: se valida tal cual (sin la marca).
    delete next['partial'];
    return JSON.stringify(next);
  }
  const merged: Record<string, unknown> = { ...prev };
  for (const [k, v] of Object.entries(next)) if (k !== 'partial' && k !== 'changes' && k !== 'removeFiles') merged[k] = v;
  type C = { file?: string };
  const prevChanges = Array.isArray(prev['changes']) ? (prev['changes'] as C[]) : [];
  const nextChanges = Array.isArray(next['changes']) ? (next['changes'] as C[]) : [];
  const drop = new Set(Array.isArray(next['removeFiles']) ? (next['removeFiles'] as string[]) : []);
  const byFile = new Map<string, C>();
  for (const c of prevChanges) if (c?.file && !drop.has(c.file)) byFile.set(c.file, c);
  for (const c of nextChanges) if (c?.file) byFile.set(c.file, c);
  merged['changes'] = [...byFile.values()];
  return JSON.stringify(merged);
}

