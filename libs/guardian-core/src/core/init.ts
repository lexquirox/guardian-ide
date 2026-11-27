import { appendFileSync, cpSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { snapshotGuardian } from './versions.js';
import { templatesDir } from './templates-dir.js';

export interface InitResult {
  root: string;
  /** Pila detectada (angular, nestjs, nextjs, react, vue, node…). */
  stack: string[];
  created: boolean;
  /** Versión de Guardian creada para este proyecto (1.0.0 al inicializar). */
  guardianVersion?: string;
  gitignoreUpdated: boolean;
}

const TEMPLATE = join(templatesDir(), 'project', '.guardian');

const GITIGNORE_LINES = ['.guardian/audit/', '.guardian/pending/', '.guardian/backups/', '.guardian/chat/', '.guardian/reports/', '.guardian/runs/'];

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** Detecta la pila del proyecto para ajustar mensajes y reglas. */
export function detectStack(root: string): string[] {
  const stack = new Set<string>();
  const pkg = readJson(join(root, 'package.json'));
  const deps = { ...((pkg?.dependencies as Record<string, string>) ?? {}), ...((pkg?.devDependencies as Record<string, string>) ?? {}) };
  if (existsSync(join(root, 'angular.json')) || deps['@angular/core']) stack.add('angular');
  if (existsSync(join(root, 'nest-cli.json')) || deps['@nestjs/core']) stack.add('nestjs');
  if (deps.next) stack.add('nextjs');
  if (deps.react && !deps.next) stack.add('react');
  if (deps.vue) stack.add('vue');
  if (deps['@capacitor/core']) stack.add('capacitor');
  if (deps.electron) stack.add('electron');
  if (existsSync(join(root, 'composer.json'))) stack.add('php');
  if (pkg && stack.size === 0) stack.add('node');
  return [...stack];
}

/**
 * Prepara un proyecto existente para Guardian. Solo crea la carpeta .guardian/
 * (política de seguridad, configuración, plantillas, guías de reglas y diseño)
 * y añade las carpetas de registros al .gitignore. NO modifica el código.
 * Si .guardian ya existe, no toca nada.
 */
export function initProject(projectRoot: string): InitResult {
  const root = resolve(projectRoot);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`No existe la carpeta ${root}.`);
  const stack = detectStack(root);
  const target = join(root, '.guardian');
  if (existsSync(target)) return { root, stack, created: false, gitignoreUpdated: false };

  cpSync(TEMPLATE, target, { recursive: true, errorOnExist: true });

  const gi = join(root, '.gitignore');
  const current = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
  const missing = GITIGNORE_LINES.filter((l) => !current.split(/\r?\n/).includes(l));
  if (missing.length) {
    const prefix = current && !current.endsWith('\n') ? '\n' : '';
    if (existsSync(gi)) appendFileSync(gi, `${prefix}\n# Guardian (registros locales)\n${missing.join('\n')}\n`);
    else writeFileSync(gi, `# Guardian (registros locales)\n${missing.join('\n')}\n`);
  }
  const v = snapshotGuardian(root, { note: `Versión inicial (${stack.join(', ') || 'sin pila detectada'})` });
  return { root, stack, created: true, gitignoreUpdated: missing.length > 0, guardianVersion: v.version };
}
