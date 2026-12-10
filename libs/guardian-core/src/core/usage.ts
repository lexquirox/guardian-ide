import { AuditLog, type AuditEntry } from './audit.js';
import { auditFile } from './config.js';
import { redactSecrets } from './secrets.js';
import type { UsageConfig } from './types.js';

/**
 * Consumo de la IA: cuántos tokens usó cada llamada y cuánto costó.
 *
 * Cada llamada queda como evento `model.usage` en la auditoría (encadenada con hash), así los
 * montos no se pueden cambiar después sin que «Verificar auditoría» lo detecte. El costo se
 * calcula y se guarda en el momento: si mañana cambias la tarifa, lo ya gastado no se reescribe.
 */

/** Lo que informa el proveedor después de una llamada. */
export interface LlmCallUsage {
  provider: string;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  /** Tokens de entrada leídos de la caché del proveedor (más baratos). */
  cacheReadTokens?: number;
  /** Tokens de entrada escritos en la caché del proveedor. */
  cacheWriteTokens?: number;
  /** Costo que informa el propio proveedor (Claude Code lo da). */
  costUsd?: number;
  /**
   * Los números son de esta llamada sola. Claude Code, al reanudar una sesión (--resume), informa
   * el acumulado de toda la sesión; el adaptador lo convierte a la llamada y lo marca así.
   */
  perCall?: boolean;
}

/** Precio en dólares por millón de tokens. */
export interface ModelRate {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export type UsageKind = 'tarea' | 'automatizacion' | 'directa' | 'chat' | 'externa';

export type CostSource = 'proveedor' | 'tarifa' | 'tarifa-propia' | 'sin-tarifa';

/** Evento guardado en la auditoría. */
export interface UsageRecord extends Required<Omit<LlmCallUsage, 'model' | 'costUsd' | 'perCall'>> {
  perCall?: boolean;
  model: string;
  kind: UsageKind;
  /** Título legible: la tarea, el paso de la cadena o la conversación. */
  title?: string;
  /** Cadena de automatización o conversación a la que pertenece. */
  ref?: string;
  /** Agente que hizo la llamada (para su tope diario). */
  agent?: string;
  attempt?: number;
  ms?: number;
  /** null = no hay tarifa conocida para ese modelo (ej. un modelo local o uno sin precio configurado). */
  costUsd: number | null;
  costSource: CostSource;
  /** La tarifa con la que se calculó (para auditar el cálculo). */
  rate?: ModelRate;
}

/**
 * Tarifas públicas de la API de Claude (USD por millón de tokens). Son una estimación:
 * revísalas en la página de precios del proveedor y cámbialas en guardian.config.yaml → usage.prices.
 */
export const DEFAULT_RATES: Record<string, ModelRate> = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-fable-5-1': { input: 10, output: 50 },
  'claude-fable-5': { input: 10, output: 50 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-opus-4-7': { input: 5, output: 25 },
  'claude-opus-4-6': { input: 5, output: 25 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-haiku-4-5': { input: 1, output: 5 },
};

/** Haiku 5.5 cuesta más cuando el mensaje pasa de 100 mil tokens. */
const LONG_PROMPT: Record<string, { over: number; rate: ModelRate }> = {
  'claude-haiku-5-5': { over: 100_000, rate: { input: 0.5, output: 2.5 } },
};

/** Tarifa del modelo: primero la tuya (config), luego la tabla; el id más largo que coincida gana. */
export function rateFor(model: string, prices: Record<string, ModelRate> = {}): { rate: ModelRate; own: boolean; key: string } | undefined {
  const id = model.trim().toLowerCase();
  if (!id) return undefined;
  const pick = (table: Record<string, ModelRate>) =>
    Object.keys(table)
      .filter((k) => id === k.toLowerCase() || id.startsWith(`${k.toLowerCase()}-`) || id.startsWith(`${k.toLowerCase()}[`) || id.startsWith(`${k.toLowerCase()}@`))
      .sort((a, b) => b.length - a.length)[0];
  const own = pick(prices);
  if (own) return { rate: prices[own]!, own: true, key: own };
  const std = pick(DEFAULT_RATES);
  return std ? { rate: DEFAULT_RATES[std]!, own: false, key: std } : undefined;
}

/** Costo en USD de una llamada con una tarifa dada. */
export function costOf(u: Pick<LlmCallUsage, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>, rate: ModelRate): number {
  const read = u.cacheReadTokens ?? 0;
  const write = u.cacheWriteTokens ?? 0;
  const usd = (u.inputTokens * rate.input + u.outputTokens * rate.output + read * (rate.cacheRead ?? rate.input * 0.1) + write * (rate.cacheWrite ?? rate.input * 1.25)) / 1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}

/** Calcula el costo de una llamada: el del proveedor si lo da; si no, con la tarifa. */
export function priceCall(u: LlmCallUsage, cfg?: UsageConfig): Pick<UsageRecord, 'costUsd' | 'costSource' | 'rate'> {
  if (typeof u.costUsd === 'number' && Number.isFinite(u.costUsd)) return { costUsd: Math.round(u.costUsd * 1e6) / 1e6, costSource: 'proveedor' };
  const found = u.model ? rateFor(u.model, cfg?.prices) : undefined;
  if (!found) return { costUsd: null, costSource: 'sin-tarifa' };
  const prompt = u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
  const long = !found.own ? LONG_PROMPT[found.key] : undefined;
  const rate = long && prompt > long.over ? long.rate : found.rate;
  return { costUsd: costOf(u, rate), costSource: found.own ? 'tarifa-propia' : 'tarifa', rate };
}

/** Guarda una llamada en la auditoría. `taskId` agrupa: id de la tarea o de la conversación. */
export function recordUsage(root: string, taskId: string, u: LlmCallUsage, meta: { kind: UsageKind; title?: string; ref?: string; agent?: string; attempt?: number; ms?: number }, cfg?: UsageConfig): UsageRecord {
  const rec: UsageRecord = {
    kind: meta.kind,
    // El título es texto del usuario o de la IA: sin secretos, como el resto de la auditoría.
    ...(meta.title ? { title: redactSecrets(meta.title).text.slice(0, 160) } : {}),
    ...(meta.ref ? { ref: meta.ref } : {}),
    ...(meta.agent ? { agent: meta.agent } : {}),
    ...(meta.attempt ? { attempt: meta.attempt } : {}),
    ...(meta.ms !== undefined ? { ms: meta.ms } : {}),
    provider: u.provider,
    model: u.model ?? '',
    inputTokens: Math.max(0, Math.round(u.inputTokens || 0)),
    outputTokens: Math.max(0, Math.round(u.outputTokens || 0)),
    cacheReadTokens: Math.max(0, Math.round(u.cacheReadTokens ?? 0)),
    cacheWriteTokens: Math.max(0, Math.round(u.cacheWriteTokens ?? 0)),
    ...(u.perCall ? { perCall: true } : {}),
    ...priceCall(u, cfg),
  };
  new AuditLog(auditFile(root)).append('model.usage', taskId, rec);
  return rec;
}

/** Resumen corto que se guarda con la propuesta (lo que costó generarla). */
export interface UsageSummary {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Suma de lo que tiene precio. */
  costUsd: number;
  /** Llamadas sin tarifa conocida (su costo no está en costUsd). */
  unpriced: number;
}

export function emptySummary(): UsageSummary {
  return { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, unpriced: 0 };
}

export function addToSummary(s: UsageSummary, r: Pick<UsageRecord, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'costUsd'>): UsageSummary {
  s.calls++;
  s.inputTokens += r.inputTokens;
  s.outputTokens += r.outputTokens;
  s.cacheReadTokens += r.cacheReadTokens;
  s.cacheWriteTokens += r.cacheWriteTokens;
  if (r.costUsd === null) s.unpriced++;
  else s.costUsd = Math.round((s.costUsd + r.costUsd) * 1e6) / 1e6;
  return s;
}

// ── Informe ──

export interface UsageItem extends UsageRecord {
  at: string;
  taskId: string;
  /**
   * Registro viejo de Claude Code que venía con el ACUMULADO de la sesión (reanudada): el informe
   * muestra solo lo de esta llamada. El evento guardado no se toca (la auditoría sigue íntegra).
   */
  corrected?: { costUsd: number | null; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
  /** Hash del evento en la auditoría (prueba de que el monto no se cambió). */
  hash: string;
}

export interface UsageGroup extends UsageSummary {
  key: string;
  label: string;
}

export interface UsageReport {
  from?: string;
  to?: string;
  totals: UsageSummary;
  byDay: UsageGroup[];
  byKind: UsageGroup[];
  byModel: UsageGroup[];
  /** Por tarea o conversación, de la más cara a la más barata. */
  byTask: (UsageGroup & { kind: UsageKind; lastAt: string })[];
  /** Llamadas, de la más reciente a la más antigua (hasta `limit`). */
  items: UsageItem[];
  budget?: { monthlyUsd: number; month: string; spentUsd: number; pct: number };
  /** La auditoría está íntegra: ningún monto se alteró. */
  integrity: { ok: boolean; brokenAt?: number; reason?: string };
  /** Hay llamadas de Claude Code: su costo es el equivalente en la API, no un cobro aparte si usas suscripción. */
  hasSubscriptionCosts: boolean;
  /** Dónde se va el dinero y qué hacer (siempre calculado sobre el período). */
  insights: UsageInsights;
  /** Ajustes de costo actuales (si se pasaron). */
  settings?: CostSettings;
}

const KIND_LABEL: Record<UsageKind, string> = {
  tarea: 'Tareas',
  automatizacion: 'Automatizaciones',
  directa: 'Tareas directas (API)',
  chat: 'Chat',
  externa: 'Gateway externo',
};

/**
 * Claude Code informa, al reanudar una sesión (--resume), los tokens y el costo ACUMULADOS de toda
 * la sesión, no los de la llamada. Antes de la 0.2.29 Guardian los guardaba tal cual y los sumaba:
 * una conversación larga contaba su costo una vez por mensaje (p. ej. US$ 84 en vez de US$ 9). Los
 * registros nuevos ya vienen por llamada (`perCall`); a los viejos se les resta el anterior de la
 * misma conversación o tarea cuando todos sus contadores crecieron (es el acumulado).
 */
export function perCallItems(entries: AuditEntry[]): UsageItem[] {
  const out: UsageItem[] = [];
  const prev = new Map<string, UsageRecord>();
  for (const e of entries) {
    if (e.type !== 'model.usage') continue;
    const raw = e.data as UsageRecord;
    const item: UsageItem = { ...raw, at: e.ts, taskId: e.taskId, hash: e.hash };
    const resumable = raw.provider === 'claude-code' && !raw.perCall && (raw.kind === 'chat' || (raw.attempt ?? 1) > 1);
    const p = prev.get(e.taskId);
    if (resumable && p && p.provider === 'claude-code') {
      const grew =
        raw.inputTokens >= p.inputTokens && raw.outputTokens >= p.outputTokens && raw.cacheReadTokens >= p.cacheReadTokens && raw.cacheWriteTokens >= p.cacheWriteTokens && (raw.costUsd ?? 0) >= (p.costUsd ?? 0) &&
        // El acumulado siempre suma salida; dos llamadas idénticas no son acumulado.
        raw.outputTokens > p.outputTokens && raw.inputTokens > p.inputTokens;
      if (grew) {
        const d = {
          inputTokens: raw.inputTokens - p.inputTokens,
          outputTokens: raw.outputTokens - p.outputTokens,
          cacheReadTokens: raw.cacheReadTokens - p.cacheReadTokens,
          cacheWriteTokens: raw.cacheWriteTokens - p.cacheWriteTokens,
          costUsd: raw.costUsd === null ? null : Math.round(((raw.costUsd ?? 0) - (p.costUsd ?? 0)) * 1e6) / 1e6,
        };
        Object.assign(item, d, { corrected: { costUsd: raw.costUsd, inputTokens: raw.inputTokens, outputTokens: raw.outputTokens, cacheReadTokens: raw.cacheReadTokens, cacheWriteTokens: raw.cacheWriteTokens } });
      }
    }
    if (raw.provider === 'claude-code' && !raw.perCall) prev.set(e.taskId, raw);
    else prev.delete(e.taskId);
    out.push(item);
  }
  return out;
}

function usageEntries(entries: AuditEntry[], from?: string, to?: string): UsageItem[] {
  return perCallItems(entries).filter((i) => (!from || i.at >= from) && (!to || i.at <= to));
}

function grouped(items: UsageItem[], keyOf: (i: UsageItem) => string, labelOf: (i: UsageItem) => string): UsageGroup[] {
  const map = new Map<string, UsageGroup>();
  for (const i of items) {
    const key = keyOf(i);
    const g = map.get(key) ?? { key, label: labelOf(i), ...emptySummary() };
    addToSummary(g, i);
    map.set(key, g);
  }
  return [...map.values()];
}

/** Informe de consumo del período (fechas ISO; `to` incluido). */
export function usageReport(root: string, opts: { from?: string; to?: string; limit?: number; budget?: UsageConfig['monthlyBudgetUsd']; settings?: CostSettings; prices?: UsageConfig['prices'] } = {}): UsageReport {
  const log = new AuditLog(auditFile(root));
  const all = log.readAll();
  const items = usageEntries(all, opts.from, opts.to);
  const totals = items.reduce(addToSummary, emptySummary());
  const byDay = grouped(items, (i) => i.at.slice(0, 10), (i) => i.at.slice(0, 10)).sort((a, b) => a.key.localeCompare(b.key));
  const byKind = grouped(items, (i) => i.kind, (i) => KIND_LABEL[i.kind] ?? i.kind).sort((a, b) => b.costUsd - a.costUsd);
  const byModel = grouped(items, (i) => `${i.provider}/${i.model || '?'}`, (i) => `${i.model || 'modelo sin nombre'} (${i.provider})`).sort((a, b) => b.costUsd - a.costUsd);
  const lastAt = new Map<string, { at: string; kind: UsageKind }>();
  for (const i of items) lastAt.set(i.taskId, { at: i.at, kind: i.kind });
  const titles = new Map<string, string>();
  for (const i of items) if (i.title) titles.set(i.taskId, i.title);
  const byTask = grouped(items, (i) => i.taskId, (i) => titles.get(i.taskId) ?? i.title ?? i.taskId)
    .map((g) => ({ ...g, label: titles.get(g.key) ?? g.label, kind: lastAt.get(g.key)!.kind, lastAt: lastAt.get(g.key)!.at }))
    .sort((a, b) => b.costUsd - a.costUsd || b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));

  let budget: UsageReport['budget'];
  if (opts.budget && opts.budget > 0) {
    const month = new Date().toISOString().slice(0, 7);
    const spentUsd = usageEntries(all).filter((i) => i.at.startsWith(month)).reduce(addToSummary, emptySummary()).costUsd;
    budget = { monthlyUsd: opts.budget, month, spentUsd, pct: Math.round((spentUsd / opts.budget) * 1000) / 10 };
  }
  const v = log.verify();
  return {
    from: opts.from,
    to: opts.to,
    totals,
    byDay,
    byKind,
    byModel,
    byTask,
    items: items.slice().reverse().slice(0, opts.limit ?? 500),
    budget,
    integrity: { ok: v.ok, ...(v.ok ? {} : { brokenAt: v.brokenAt, reason: v.reason }) },
    hasSubscriptionCosts: items.some((i) => i.provider === 'claude-code'),
    insights: usageInsights(
      items,
      all.filter((e) => e.type === 'model.attempt' && (e.data as { violations?: unknown[] }).violations?.length && (!opts.from || e.ts >= opts.from) && (!opts.to || e.ts <= opts.to)),
      { settings: opts.settings, prices: opts.prices },
    ),
    ...(opts.settings ? { settings: opts.settings } : {}),
  };
}

/** Gasto (USD, solo lo que tiene precio) desde una fecha ISO. */
export function spentSince(root: string, fromIso: string): number {
  return usageEntries(new AuditLog(auditFile(root)).readAll(), fromIso).reduce(addToSummary, emptySummary()).costUsd;
}

/** Lo que costó generar una tarea (todas sus llamadas e intentos). */
export function usageForTask(root: string, taskId: string): UsageSummary {
  return usageEntries(new AuditLog(auditFile(root)).readAll())
    .filter((i) => i.taskId === taskId)
    .reduce(addToSummary, emptySummary());
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Evita que una hoja de cálculo interprete el texto como fórmula: solo los números de verdad pasan tal cual.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Todas las llamadas del período en CSV (para hojas de cálculo o contabilidad). */
export function usageCsv(root: string, opts: { from?: string; to?: string } = {}): string {
  const items = usageEntries(new AuditLog(auditFile(root)).readAll(), opts.from, opts.to);
  const head = ['fecha', 'tipo', 'titulo', 'id', 'intento', 'proveedor', 'modelo', 'tokens_entrada', 'tokens_salida', 'tokens_cache_lectura', 'tokens_cache_escritura', 'costo_usd', 'origen_costo', 'tarifa_entrada', 'tarifa_salida', 'duracion_ms', 'hash_auditoria'];
  const rows = items.map((i) => [i.at, i.kind, i.title, i.taskId, i.attempt, i.provider, i.model, i.inputTokens, i.outputTokens, i.cacheReadTokens, i.cacheWriteTokens, i.costUsd ?? '', i.costSource, i.rate?.input, i.rate?.output, i.ms, i.hash].map(csvCell).join(','));
  return [head.join(','), ...rows].join('\n') + '\n';
}

// ── Análisis: dónde se va el dinero y qué hacer ──

export interface UsageTip {
  id: 'reintentos' | 'duplicados' | 'salida' | 'modelo' | 'tope-diario' | 'tope-tarea' | 'cache' | 'rechazos';
  level: 'alta' | 'media' | 'info';
  title: string;
  detail: string;
  /** Ahorro estimado en el período si se aplica (USD). */
  savingUsd?: number;
  /** Ajuste que lo resuelve (la página ofrece aplicarlo). */
  apply?: CostSettingsUpdate;
}

/** Ajustes de costo que se pueden cambiar desde la página de Consumo. */
export interface CostSettingsUpdate {
  strategy?: 'calidad' | 'equilibrado' | 'ahorro';
  workModel?: string;
  thinkingTokens?: number | null;
  dailyBudgetUsd?: number | null;
  taskBudgetUsd?: number | null;
  agentDailyBudgetUsd?: number | null;
  monthlyBudgetUsd?: number | null;
  maxRetries?: number;
}

export interface CostSettings {
  strategy: 'calidad' | 'equilibrado' | 'ahorro';
  /** El configurado (vacío = el que elige Guardian). */
  workModel: string;
  /** El que se usa de verdad (undefined: no hay modelo de trabajo para este proveedor). */
  effectiveWorkModel?: string;
  mainModel: string;
  provider: string;
  thinkingTokens?: number;
  maxRetries: number;
  dailyBudgetUsd?: number;
  taskBudgetUsd?: number;
  agentDailyBudgetUsd?: number;
  monthlyBudgetUsd?: number;
}

export interface UsageInsights {
  /** Intentos 2 en adelante: lo que costó corregir respuestas rechazadas. */
  retries: { calls: number; costUsd: number; pct: number };
  /** Mismo paso ejecutado en varias tareas distintas. */
  duplicates: { title: string; runs: number; costUsd: number; extraUsd: number }[];
  /** Parte del costo que es salida (lo que la IA escribe). */
  outputPct: number;
  avgOutputTokens: number;
  /** Lectura de caché sobre toda la entrada; escritura de caché sobre toda la entrada. */
  cache: { readPct: number; writePct: number };
  automation: { calls: number; costUsd: number; onMainModel: number };
  /** Motivos de rechazo más frecuentes de Guardian en el período. */
  rejections: { code: string; count: number }[];
  /** Pasos más caros del período (con sus intentos). */
  top: { title: string; kind: UsageKind; calls: number; costUsd: number; attempts: number }[];
  tips: UsageTip[];
}

/** Formato en español para los textos: 2,50 · 53,2. */
const es = (n: number, d = 2) => n.toFixed(d).replace('.', ',');
const pct = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 1000) / 10 : 0);
const round2 = (n: number) => Math.round(n * 100) / 100;
/** Título de paso: en automatizaciones es «Cadena · Paso»; el paso es lo que se repite. */
const stepTitle = (t?: string) => (t ?? '').split(' · ').at(-1)!.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function usageInsights(items: UsageItem[], attempts: AuditEntry[], cfg: { settings?: CostSettings; prices?: UsageConfig['prices'] } = {}): UsageInsights {
  const priced = items.filter((i) => i.costUsd !== null);
  const total = priced.reduce((n, i) => n + (i.costUsd ?? 0), 0);

  const retry = priced.filter((i) => (i.attempt ?? 1) > 1);
  const retryCost = retry.reduce((n, i) => n + (i.costUsd ?? 0), 0);

  // Salida: con la tarifa del modelo (Claude Code informa solo el total).
  let outputCost = 0;
  for (const i of priced) {
    const rate = i.rate ?? rateFor(i.model, cfg.prices)?.rate;
    if (rate) outputCost += (i.outputTokens * rate.output) / 1_000_000;
  }
  const inputAll = items.reduce((n, i) => n + i.inputTokens + i.cacheReadTokens + i.cacheWriteTokens, 0);

  // Duplicados: el mismo título en tareas distintas.
  const byTitle = new Map<string, { title: string; tasks: Map<string, number> }>();
  for (const i of priced) {
    const key = stepTitle(i.title);
    if (!key) continue;
    const g = byTitle.get(key) ?? { title: (i.title ?? '').split(' · ').at(-1)!, tasks: new Map() };
    g.tasks.set(i.taskId, (g.tasks.get(i.taskId) ?? 0) + (i.costUsd ?? 0));
    byTitle.set(key, g);
  }
  const duplicates = [...byTitle.values()]
    .filter((g) => g.tasks.size > 1)
    .map((g) => {
      const costs = [...g.tasks.values()].sort((a, b) => a - b);
      const sum = costs.reduce((n, c) => n + c, 0);
      return { title: g.title, runs: costs.length, costUsd: round2(sum), extraUsd: round2(sum - costs[0]!) };
    })
    .sort((a, b) => b.extraUsd - a.extraUsd)
    .slice(0, 10);
  const dupExtra = duplicates.reduce((n, d) => n + d.extraUsd, 0);

  const auto = items.filter((i) => i.kind === 'automatizacion');
  const autoCost = auto.reduce((n, i) => n + (i.costUsd ?? 0), 0);
  const isMain = (m: string) => /opus|fable|mythos/i.test(m);
  const onMain = auto.filter((i) => isMain(i.model)).length;

  const codes = new Map<string, number>();
  for (const e of attempts) {
    const vs = (e.data as { violations?: { code: string }[] }).violations ?? [];
    for (const c of new Set(vs.map((v) => v.code))) codes.set(c, (codes.get(c) ?? 0) + 1);
  }
  const rejections = [...codes.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count).slice(0, 8);

  const tasks = new Map<string, { title: string; kind: UsageKind; calls: number; costUsd: number; attempts: number }>();
  for (const i of items) {
    const t = tasks.get(i.taskId) ?? { title: i.title ?? i.taskId, kind: i.kind, calls: 0, costUsd: 0, attempts: 0 };
    t.calls++;
    t.costUsd = round2(t.costUsd + (i.costUsd ?? 0));
    t.attempts = Math.max(t.attempts, i.attempt ?? 1);
    tasks.set(i.taskId, t);
  }
  const top = [...tasks.values()].sort((a, b) => b.costUsd - a.costUsd).slice(0, 5);

  const avgOutputTokens = items.length ? Math.round(items.reduce((n, i) => n + i.outputTokens, 0) / items.length) : 0;
  const s = cfg.settings;
  const tips: UsageTip[] = [];
  const retryPct = pct(retryCost, total);
  if (retryPct >= 20) {
    tips.push({
      id: 'reintentos',
      level: retryPct >= 40 ? 'alta' : 'media',
      title: `Los reintentos son el ${es(retryPct, 1)} % del gasto`,
      detail: `Corregir respuestas rechazadas costó US$ ${es(retryCost)}. Guardian ahora reintenta reanudando la misma sesión (lo anterior se lee de la caché) y pide solo los archivos corregidos. Si un motivo de rechazo se repite, ajusta la regla o el encargo.`,
      savingUsd: round2(retryCost * 0.5),
      ...(s && s.maxRetries > 1 ? { apply: { maxRetries: 1 } } : {}),
    });
  }
  if (dupExtra > 0) {
    tips.push({
      id: 'duplicados',
      level: dupExtra >= total * 0.1 ? 'alta' : 'media',
      title: `${duplicates.length} paso(s) se ejecutaron más de una vez`,
      detail: `Repetir pasos con el mismo título en tareas distintas costó US$ ${es(dupExtra)} de más. Guardian ya salta un paso si otra cadena hace (o hizo esta semana) lo mismo, y pausa la cadena en lugar de relanzar un paso rechazado por su contenido.`,
      savingUsd: round2(dupExtra),
    });
  }
  const outPct = pct(outputCost, total);
  if (outPct >= 60 && avgOutputTokens >= 6000) {
    tips.push({
      id: 'salida',
      level: 'alta',
      title: `La salida es el ${es(outPct, 1)} % del costo (${avgOutputTokens.toLocaleString('es')} tokens por llamada)`,
      detail: 'La IA reescribía archivos completos. Ahora puede modificar con "edits" (buscar y reemplazar) y Guardian arma el archivo final. Encargos más pequeños (un archivo o una pantalla por paso) también bajan la salida.',
      savingUsd: round2(outputCost * 0.4),
      ...(s && !s.thinkingTokens && s.provider === 'claude-code' ? { apply: { thinkingTokens: 8000 } } : {}),
    });
  }
  if (onMain > 0 && s && s.strategy === 'calidad' && s.effectiveWorkModel) {
    tips.push({
      id: 'modelo',
      level: 'alta',
      title: `${onMain} llamada(s) de automatización usaron el modelo principal`,
      detail: `Las automatizaciones pueden usar ${s.effectiveWorkModel} y subir al principal solo en el último intento (estrategia «equilibrado»).`,
      savingUsd: round2(autoCost * 0.5),
      apply: { strategy: 'equilibrado' },
    });
  } else if (onMain > 0 && s && s.strategy !== 'calidad' && s.effectiveWorkModel) {
    tips.push({
      id: 'modelo',
      level: 'info',
      title: `${onMain} llamada(s) de automatización en el modelo principal`,
      detail: `Desde esta versión, con la estrategia «${s.strategy}», las automatizaciones usan ${s.effectiveWorkModel} y suben al principal solo en el último intento.`,
    });
  }
  if (s && !s.dailyBudgetUsd && autoCost > 0) {
    const perDay = new Map<string, number>();
    for (const i of auto) perDay.set(i.at.slice(0, 10), (perDay.get(i.at.slice(0, 10)) ?? 0) + (i.costUsd ?? 0));
    const max = Math.max(...perDay.values());
    tips.push({
      id: 'tope-diario',
      level: 'media',
      title: 'Las automatizaciones no tienen tope diario',
      detail: `El día más caro gastaron US$ ${es(max)}. Con un tope diario las cadenas esperan al día siguiente en lugar de seguir gastando.`,
      apply: { dailyBudgetUsd: Math.max(1, Math.ceil(max * 0.6)) },
    });
  }
  if (s && !s.taskBudgetUsd && top[0] && top[0].costUsd >= 2) {
    tips.push({
      id: 'tope-tarea',
      level: 'media',
      title: `La tarea más cara costó US$ ${es(top[0].costUsd)}`,
      detail: 'Con un tope por tarea Guardian deja de reintentar cuando una tarea ya gastó ese monto y te muestra los motivos.',
      apply: { taskBudgetUsd: Math.max(0.5, round2(top[0].costUsd / 2)) },
    });
  }
  if (rejections[0] && rejections[0].count >= 3) {
    tips.push({
      id: 'rechazos',
      level: 'media',
      title: `Motivo de rechazo más frecuente: ${rejections[0].code} (${rejections[0].count} veces)`,
      detail: 'Cada rechazo es un reintento pagado. Si siempre falla lo mismo, revisa la regla, el control o el encargo que lo provoca.',
    });
  }
  const readPct = pct(items.reduce((n, i) => n + i.cacheReadTokens, 0), inputAll);
  const writePct = pct(items.reduce((n, i) => n + i.cacheWriteTokens, 0), inputAll);
  if (writePct >= 40 && readPct < 40) {
    tips.push({
      id: 'cache',
      level: 'info',
      title: `Caché poco aprovechada (${es(readPct, 1)} % leído, ${es(writePct, 1)} % escrito)`,
      detail: 'Se escribía en caché el contexto de cada llamada sin volver a leerlo. Los reintentos ahora reanudan la sesión, así el contexto se lee de la caché (mucho más barato).',
    });
  }
  const rank = { alta: 0, media: 1, info: 2 } as const;
  tips.sort((a, b) => rank[a.level] - rank[b.level] || (b.savingUsd ?? 0) - (a.savingUsd ?? 0));

  return {
    retries: { calls: retry.length, costUsd: round2(retryCost), pct: retryPct },
    duplicates,
    outputPct: outPct,
    avgOutputTokens,
    cache: { readPct, writePct },
    automation: { calls: auto.length, costUsd: round2(autoCost), onMainModel: onMain },
    rejections,
    top,
    tips,
  };
}
