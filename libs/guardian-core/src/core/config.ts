import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { loadDesign } from './design.js';
import { DEFAULT_ENDPOINT_TESTING } from './endpoints.js';
import type { GuardianProject } from './types.js';

const ConfigSchema = z.object({
  server: z.object({ host: z.string().default('127.0.0.1'), port: z.number().int().default(7777) }).default({}),
  provider: z.object({
    // anthropic | claude-code | openai | gemini | qwen | ollama | openai-compatible
    name: z.enum(['anthropic', 'claude-code', 'openai', 'gemini', 'qwen', 'ollama', 'openai-compatible']).default('anthropic'),
    model: z.string().default(''),
    /** "openai-compatible": URL base (https, o http a localhost). "qwen": la URL de la región. */
    baseUrl: z.string().optional(),
    maxTokens: z.number().int().positive().default(8000),
    keychainService: z.string().default('guardian'),
    keychainAccount: z.string().default('anthropic_api_key'),
  }),
  pipeline: z
    .object({
      maxRetries: z.number().int().min(0).max(5).default(2),
      /** calidad | equilibrado | ahorro (ver CostStrategy). */
      strategy: z.enum(['calidad', 'equilibrado', 'ahorro']).default('equilibrado'),
      workModel: z.string().default(''),
      thinkingTokens: z.number().int().min(0).max(64000).optional(),
    })
    .default({}),
  /** Automatización: cadenas de solicitudes que Guardian ejecuta cuando la anterior se completa. */
  automation: z
    .object({
      enabled: z.boolean().default(true),
      /** Crear la cadena sola cuando una propuesta trae followUps. */
      autoCreate: z.boolean().default(true),
      everyMinutes: z.number().int().min(1).max(1440).default(5),
      maxAiCallsPerHour: z.number().int().min(1).max(60).default(6),
      maxSteps: z.number().int().min(1).max(30).default(12),
      /** Cadenas que avanzan a la vez (por prioridad); las demás esperan su turno. */
      maxActiveChains: z.number().int().min(1).max(10).default(1),
    })
    .default({}),
  /** Verificación real: compilar (sin generar archivos) las partes que toca cada cambio. */
  verify: z
    .object({
      /** Al aplicar: si el cambio agrega errores de compilación, se deshace. */
      compileOnApply: z.boolean().default(true),
    })
    .default({}),
  /** Consumo de la IA: tarifas propias por modelo y presupuesto mensual (USD). */
  usage: z
    .object({
      monthlyBudgetUsd: z.number().nonnegative().optional(),
      dailyBudgetUsd: z.number().nonnegative().optional(),
      taskBudgetUsd: z.number().nonnegative().optional(),
      agentDailyBudgetUsd: z.number().nonnegative().optional(),
      prices: z
        .record(z.string(), z.object({ input: z.number().nonnegative(), output: z.number().nonnegative(), cacheRead: z.number().nonnegative().optional(), cacheWrite: z.number().nonnegative().optional() }))
        .default({}),
    })
    .default({}),
});

const PolicySchema = z.object({
  forbiddenPaths: z.array(z.string()).default([]),
  approvalRequiredPaths: z.array(z.string()).default([]),
  blockedCodePatterns: z
    .array(z.object({ id: z.string(), pattern: z.string(), flags: z.string().optional(), message: z.string() }))
    .default([]),
  directives: z.array(z.string()).default([]),
  securityControls: z
    .array(
      z.object({
        id: z.string().regex(/^SEC-[A-Z0-9-]+$/, 'El id debe empezar con SEC-'),
        title: z.string(),
        always: z.boolean().optional(),
        appliesToPaths: z.array(z.string()).optional(),
        triggers: z.array(z.string()).optional(),
        requirements: z.array(z.string()).min(1),
        forbid: z.array(z.object({ pattern: z.string(), flags: z.string().optional(), message: z.string() })).optional(),
        requireWhenTriggered: z
          .array(z.object({ pattern: z.string(), flags: z.string().optional(), message: z.string() }))
          .optional(),
      }),
    )
    .default([]),
  /** Controles del catálogo apagados para este proyecto (interruptores en Ajustes). */
  disabledControls: z.array(z.string()).default([]),
  /** Pruebas de endpoints obligatorias. */
  endpointTesting: z
    .object({
      enabled: z.boolean().default(true),
      requireAuthTests: z.boolean().default(true),
      testFiles: z.array(z.string()).default(DEFAULT_ENDPOINT_TESTING.testFiles),
      publicMarkers: z.array(z.string()).default(DEFAULT_ENDPOINT_TESTING.publicMarkers),
    })
    .default({}),
});

const RuleSchema = z.object({
  id: z.string().regex(/^BR-[A-Z0-9-]+$/, 'El id debe empezar con BR-'),
  title: z.string(),
  description: z.string(),
  criticality: z.enum(['low', 'medium', 'high', 'critical']),
  paths: z.array(z.string()).min(1),
  requirements: z.array(z.string()).default([]),
});

function readYaml(file: string): unknown {
  return parse(readFileSync(file, 'utf8'));
}

/** Carga .guardian/ del proyecto: configuración, política y reglas. */
export function loadProject(projectRoot: string): GuardianProject {
  const root = resolve(projectRoot);
  const dir = join(root, '.guardian');
  if (!existsSync(dir)) throw new Error(`No existe ${dir}. Crea la carpeta .guardian en el proyecto.`);

  const config = ConfigSchema.parse(readYaml(join(dir, 'guardian.config.yaml')));
  const parsedPolicy = PolicySchema.parse(readYaml(join(dir, 'policies', 'security.yaml')));
  const off = new Set(parsedPolicy.disabledControls);
  // Los controles apagados no se inyectan ni se verifican, pero quedan en el catálogo.
  const policy = { ...parsedPolicy, catalog: parsedPolicy.securityControls, securityControls: parsedPolicy.securityControls.filter((c) => !off.has(c.id)) };

  const rulesDir = join(dir, 'rules');
  const rules = existsSync(rulesDir)
    ? readdirSync(rulesDir)
        .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
        .sort()
        .map((f) => {
          try {
            return RuleSchema.parse(readYaml(join(rulesDir, f)));
          } catch (e) {
            throw new Error(`Regla inválida en ${f}: ${(e as Error).message}`);
          }
        })
    : [];

  const controlIds = new Set<string>();
  for (const c of policy.catalog) {
    if (controlIds.has(c.id)) throw new Error(`Control duplicado: ${c.id}`);
    controlIds.add(c.id);
    for (const p of [...(c.triggers ?? []), ...(c.forbid ?? []).map((f) => f.pattern), ...(c.requireWhenTriggered ?? []).map((f) => f.pattern)]) {
      try {
        new RegExp(p);
      } catch (e) {
        throw new Error(`Regex inválida en el control ${c.id}: ${p} (${(e as Error).message})`);
      }
    }
  }

  const ids = new Set<string>();
  for (const r of rules) {
    if (ids.has(r.id)) throw new Error(`Regla duplicada: ${r.id}`);
    ids.add(r.id);
  }

  if (!['127.0.0.1', '::1', 'localhost'].includes(config.server.host)) {
    throw new Error('El gateway solo puede escuchar en localhost (127.0.0.1 / ::1).');
  }

  return { root, config, policy, rules, design: loadDesign(root) };
}

export function auditFile(root: string): string {
  return join(root, '.guardian', 'audit', 'audit.jsonl');
}

export function pendingDir(root: string): string {
  return join(root, '.guardian', 'pending');
}
