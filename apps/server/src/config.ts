import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';

const ConfigSchema = z.object({
  app: z.object({ name: z.string(), version: z.string() }),
  server: z.object({
    port: z.number().int().default(3000),
    guardianProject: z.string(),
    bodyLimit: z.string().default('1mb'),
    trustProxy: z.string().default('loopback'),
  }),
  database: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('local'), dataDir: z.string().optional() }),
    z.object({
      mode: z.literal('server'),
      host: z.string(),
      port: z.number().int().default(5432),
      database: z.string(),
      user: z.string(),
      ssl: z.boolean().default(true),
    }),
  ]),
  security: z.object({
    allowedOrigins: z.array(z.string().url()).default([]),
    appOrigins: z.array(z.string()).default([]),
    allowedHosts: z.array(z.string()).min(1),
    requireEdgeHeader: z.boolean().default(false),
    rateLimit: z
      .object({
        windowSeconds: z.number().int().positive().default(60),
        maxRequests: z.number().int().positive().default(120),
        sensitiveMaxRequests: z.number().int().positive().default(10),
      })
      .default({}),
  }),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

export function loadConfig(file: string): AppConfig {
  const cfg = ConfigSchema.parse(parse(readFileSync(file, 'utf8')));
  for (const o of cfg.security.allowedOrigins) {
    if (!o.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) {
      throw new Error(`Origen no seguro en allowedOrigins: ${o} (usa https)`);
    }
  }
  return cfg;
}

/**
 * Secretos: Docker secrets (/run/secrets/<nombre>) en el servidor.
 * En desarrollo, el proceso que arranca la app los inyecta desde el Keychain
 * (guardian run). Nunca se leen de archivos .env.
 */
export function readSecret(name: string, dir = process.env.GUARDIAN_SECRETS_DIR ?? '/run/secrets'): string {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Nombre de secreto inválido: ${name}`);
  const file = `${dir}/${name}`;
  if (existsSync(file)) {
    const v = readFileSync(file, 'utf8').trim();
    if (v) return v;
  }
  const fromRun = process.env[`GUARDIAN_SECRET_${name.toUpperCase()}`];
  if (fromRun) return fromRun;
  throw new Error(`Falta el secreto "${name}" (Docker secret en ${dir} o inyectado por "guardian run").`);
}
