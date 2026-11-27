#!/usr/bin/env node
// Genera las plantillas de negocio de la UI desde .guardian/templates/negocios.yaml.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = process.env.GUARDIAN_TEMPLATES ?? join(root, '.guardian', 'templates', 'negocios.yaml');
const d = parse(readFileSync(src, 'utf8'));
const ids = new Set();
for (const t of d.templates) {
  if (ids.has(t.id)) throw new Error(`Plantilla duplicada: ${t.id}`);
  ids.add(t.id);
  const shared = Object.keys(d.defaults?.secciones ?? {});
  for (const f of d.flow) if (t.sections?.[f.id] === undefined && !shared.includes(f.id)) throw new Error(`La plantilla ${t.id} no tiene la sección "${f.id}"`);
}
const out = `// GENERADO por scripts/business-templates.mjs desde .guardian/templates/negocios.yaml. No editar a mano.
export interface FlowStep { id: string; title: string }
export interface BusinessTemplate { id: string; icon: string; title: string; summary: string; recurso?: string; sections: Record<string, string | string[]> }

export const FLOW: readonly FlowStep[] = ${JSON.stringify(d.flow, null, 2)};

export const DEFAULTS = ${JSON.stringify(d.defaults, null, 2)} as const;

export const TEMPLATES: readonly BusinessTemplate[] = ${JSON.stringify(d.templates, null, 2)};
`;
const file = join(root, 'apps', 'ui', 'src', 'app', 'core', 'templates.generated.ts');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, out);
console.log(`Plantillas de negocio generadas (${d.templates.length}).`);
