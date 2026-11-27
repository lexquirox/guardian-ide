import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Carpeta de plantillas de Guardian. En el repo y en la app está en libs/guardian-core/templates;
 * en la CLI empaquetada (un solo archivo) viaja junto al archivo. GUARDIAN_TEMPLATES la fuerza.
 */
export function templatesDir(): string {
  const candidates = [process.env['GUARDIAN_TEMPLATES'], join(here, '..', '..', 'templates'), join(here, 'templates')].filter((d): d is string => !!d);
  return candidates.find((d) => existsSync(join(d, 'project', '.guardian'))) ?? (candidates[0] as string);
}
