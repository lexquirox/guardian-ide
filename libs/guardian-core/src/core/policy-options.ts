import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { AuditLog } from './audit.js';
import { auditFile, loadProject } from './config.js';
import { DEFAULT_ENDPOINT_TESTING } from './endpoints.js';
import type { GuardianProject } from './types.js';
import { snapshotGuardian } from './versions.js';

/**
 * Opciones de seguridad por proyecto (pantalla Ajustes → Seguridad):
 * encender/apagar controles del catálogo y las pruebas obligatorias de endpoints.
 * Cada cambio se escribe en .guardian/policies/security.yaml (conservando
 * comentarios), queda en la auditoría y crea una nueva versión de Guardian.
 */

export interface SecurityOptions {
  controls: { id: string; title: string; enabled: boolean; requirements: string[]; mode: 'siempre' | 'ruta' | 'detectado' }[];
  endpointTesting: { enabled: boolean; requireAuthTests: boolean };
}

/** Controles que no se pueden apagar: son la base de todo lo demás. */
export const LOCKED_CONTROLS = new Set(['SEC-SECRETS', 'SEC-INPUT']);

export function securityOptions(project: GuardianProject): SecurityOptions {
  const off = new Set(project.policy.disabledControls ?? []);
  const catalog = project.policy.catalog ?? project.policy.securityControls;
  const ep = project.policy.endpointTesting ?? DEFAULT_ENDPOINT_TESTING;
  return {
    controls: catalog.map((c) => ({
      id: c.id,
      title: c.title,
      enabled: !off.has(c.id),
      requirements: c.requirements,
      mode: c.always ? 'siempre' : c.appliesToPaths?.length ? 'ruta' : 'detectado',
    })),
    endpointTesting: { enabled: ep.enabled, requireAuthTests: ep.requireAuthTests },
  };
}

export interface SecurityOptionsUpdate {
  disabledControls?: string[];
  endpointTesting?: { enabled?: boolean; requireAuthTests?: boolean };
  /** Motivo del cambio (queda en la auditoría y en la versión). */
  reason: string;
}

export function updateSecurityOptions(project: GuardianProject, update: SecurityOptionsUpdate): { project: GuardianProject; version: string } {
  const reason = (update.reason ?? '').trim();
  if (reason.length < 10) throw new Error('Explica el motivo del cambio (mínimo 10 caracteres).');

  const file = join(project.root, '.guardian', 'policies', 'security.yaml');
  const doc = parseDocument(readFileSync(file, 'utf8'));
  const catalogIds = new Set((project.policy.catalog ?? project.policy.securityControls).map((c) => c.id));
  const before = securityOptions(project);

  if (update.disabledControls) {
    const list = [...new Set(update.disabledControls)].sort();
    for (const id of list) {
      if (!catalogIds.has(id)) throw new Error(`El control ${id} no existe en la política.`);
      if (LOCKED_CONTROLS.has(id)) throw new Error(`${id} es obligatorio y no se puede apagar.`);
    }
    doc.set('disabledControls', list);
  }
  if (update.endpointTesting) {
    for (const [k, v] of Object.entries(update.endpointTesting)) {
      if (typeof v === 'boolean') doc.setIn(['endpointTesting', k], v);
    }
  }
  writeFileSync(file, doc.toString());

  // Recarga y valida: si el YAML quedó inválido, loadProject lanza antes de versionar.
  const next = loadProject(project.root);
  const after = securityOptions(next);
  const changed = {
    disabled: after.controls.filter((c) => !c.enabled).map((c) => c.id),
    enabled: after.controls.filter((c) => c.enabled && !before.controls.find((b) => b.id === c.id)?.enabled).map((c) => c.id),
    endpointTesting: after.endpointTesting,
  };
  new AuditLog(auditFile(project.root)).append('policy.updated', 'security-options', { reason, ...changed });
  const { version } = snapshotGuardian(project.root, { note: `Seguridad: ${reason}`, bump: 'minor' });
  return { project: next, version };
}
