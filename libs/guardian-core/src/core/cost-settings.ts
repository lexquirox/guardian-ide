import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { AuditLog } from './audit.js';
import { auditFile, loadProject } from './config.js';
import { workModelFor } from './cost-strategy.js';
import type { LlmProvider } from './pipeline.js';
import { effectiveConfig } from './pipeline.js';
import type { GuardianProject } from './types.js';
import type { CostSettings, CostSettingsUpdate } from './usage.js';

/** Ajustes de costo del proyecto (estrategia, modelo de trabajo, razonamiento y topes). */
export function costSettings(project: GuardianProject, provider?: LlmProvider): CostSettings {
  const c = project.config;
  const eff = effectiveConfig(project, provider);
  return {
    strategy: c.pipeline.strategy ?? 'equilibrado',
    workModel: c.pipeline.workModel ?? '',
    effectiveWorkModel: workModelFor(eff),
    mainModel: eff.provider.model,
    provider: eff.provider.name,
    thinkingTokens: c.pipeline.thinkingTokens,
    maxRetries: c.pipeline.maxRetries,
    dailyBudgetUsd: c.usage?.dailyBudgetUsd,
    taskBudgetUsd: c.usage?.taskBudgetUsd,
    agentDailyBudgetUsd: c.usage?.agentDailyBudgetUsd,
    monthlyBudgetUsd: c.usage?.monthlyBudgetUsd,
  };
}

const MODEL_ID = /^[a-z0-9][a-z0-9.\-_[\]@]{0,79}$/i;

/** Escribe los ajustes en guardian.config.yaml (conservando comentarios), recarga y audita. */
export function updateCostSettings(project: GuardianProject, update: CostSettingsUpdate, provider?: LlmProvider): { project: GuardianProject; settings: CostSettings } {
  const file = join(project.root, '.guardian', 'guardian.config.yaml');
  const doc = parseDocument(readFileSync(file, 'utf8'));
  const money = (v: number | null | undefined, path: string[]) => {
    if (v === undefined) return;
    if (v === null || v === 0) doc.deleteIn(path);
    else if (!Number.isFinite(v) || v < 0 || v > 100_000) throw new Error('El monto no es válido.');
    else doc.setIn(path, Math.round(v * 100) / 100);
  };
  if (update.strategy !== undefined) {
    if (!['calidad', 'equilibrado', 'ahorro'].includes(update.strategy)) throw new Error('Estrategia desconocida.');
    doc.setIn(['pipeline', 'strategy'], update.strategy);
  }
  if (update.workModel !== undefined) {
    const m = update.workModel.trim();
    if (m && !MODEL_ID.test(m)) throw new Error('El nombre del modelo no es válido.');
    if (m) doc.setIn(['pipeline', 'workModel'], m);
    else doc.deleteIn(['pipeline', 'workModel']);
  }
  if (update.thinkingTokens !== undefined) {
    const t = update.thinkingTokens;
    if (t === null || t === 0) doc.deleteIn(['pipeline', 'thinkingTokens']);
    else if (!Number.isInteger(t) || t < 1024 || t > 64000) throw new Error('El razonamiento va de 1.024 a 64.000 tokens.');
    else doc.setIn(['pipeline', 'thinkingTokens'], t);
  }
  if (update.maxRetries !== undefined) {
    if (!Number.isInteger(update.maxRetries) || update.maxRetries < 0 || update.maxRetries > 5) throw new Error('Los reintentos van de 0 a 5.');
    doc.setIn(['pipeline', 'maxRetries'], update.maxRetries);
  }
  money(update.dailyBudgetUsd, ['usage', 'dailyBudgetUsd']);
  money(update.taskBudgetUsd, ['usage', 'taskBudgetUsd']);
  money(update.agentDailyBudgetUsd, ['usage', 'agentDailyBudgetUsd']);
  money(update.monthlyBudgetUsd, ['usage', 'monthlyBudgetUsd']);

  const before = readFileSync(file, 'utf8');
  writeFileSync(file, doc.toString());
  let next: GuardianProject;
  try {
    next = loadProject(project.root);
  } catch (e) {
    writeFileSync(file, before);
    throw new Error(`La configuración quedó inválida y no se guardó: ${(e as Error).message}`);
  }
  const settings = costSettings(next, provider);
  new AuditLog(auditFile(project.root)).append('config.cost', 'cost-settings', { update, settings });
  return { project: next, settings };
}
