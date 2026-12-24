import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

/**
 * Apps ejecutables de un proyecto: cada carpeta con package.json (la raíz y subcarpetas,
 * p. ej. `module-school-n_v2027/module-school-app`). Así «Ejecutar» funciona igual en un
 * monorepo con workspaces que en una carpeta con varias apps independientes, cada una
 * con su propio node_modules.
 */
export interface RunApp {
  /** Ruta relativa a la raíz del proyecto ('.' = la raíz). */
  path: string;
  /** Nombre del package.json o de la carpeta. */
  name: string;
  /** Scripts del package.json (sin pre/post). */
  scripts: string[];
  /** Tecnologías detectadas (angular, nestjs, electron, react…). */
  stack: string[];
  /** Hay node_modules en la carpeta o en una carpeta superior del proyecto (workspaces). */
  hasNodeModules: boolean;
  /** Tiene un script que levanta la app (dev, start, serve…). */
  canServe: boolean;
}

const SKIP = new Set(['node_modules', '.git', '.guardian', '.angular', '.idea', '.vscode', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', 'vendor', 'tmp', '.cache', 'android', 'ios', 'release']);
const SERVE = /^(dev|start|serve|preview)(:|$)/;

function readPkg(dir: string): { name?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as never;
  } catch {
    return undefined;
  }
}

function stackOf(dir: string, pkg: NonNullable<ReturnType<typeof readPkg>>): string[] {
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const s: string[] = [];
  if (existsSync(join(dir, 'angular.json')) || deps['@angular/core']) s.push('angular');
  if (existsSync(join(dir, 'nest-cli.json')) || deps['@nestjs/core']) s.push('nestjs');
  if (deps.electron) s.push('electron');
  if (deps['@capacitor/core']) s.push('capacitor');
  if (deps.next) s.push('nextjs');
  else if (deps.react) s.push('react');
  if (deps.vue) s.push('vue');
  if (deps.vite && !s.length) s.push('vite');
  return s;
}

/** Busca node_modules desde `dir` hacia arriba sin salir de `stop` (dependencias elevadas por workspaces). */
export function hasNodeModulesUp(dir: string, stop: string): boolean {
  const top = resolve(stop);
  let d = resolve(dir);
  for (;;) {
    if (existsSync(join(d, 'node_modules')) || existsSync(join(d, '.pnp.cjs'))) return true;
    if (d === top || !d.startsWith(top + sep)) return false;
    d = dirname(d);
  }
}

/** ¿Está instalado el paquete `name` para `dir` (en su node_modules o en uno superior del proyecto)? */
export function depInstalledUp(dir: string, stop: string, name: string): boolean {
  const top = resolve(stop);
  let d = resolve(dir);
  for (;;) {
    if (existsSync(join(d, 'node_modules', name)) || existsSync(join(d, '.pnp.cjs'))) return true;
    if (d === top || !d.startsWith(top + sep)) return false;
    d = dirname(d);
  }
}

/** Proyecto Flutter: pubspec.yaml que depende del SDK de Flutter. Devuelve su nombre. */
export function flutterApp(dir: string): { name: string } | undefined {
  let text: string;
  try {
    text = readFileSync(join(dir, 'pubspec.yaml'), 'utf8');
  } catch {
    return undefined;
  }
  if (!/^\s+sdk:\s*flutter\s*$/m.test(text) && !/^flutter:\s*$/m.test(text)) return undefined;
  const name = /^name:\s*([\w.-]+)/m.exec(text)?.[1];
  return { name: name ?? dir.split(sep).pop()! };
}

/** «Scripts» de una app Flutter: web para la vista previa de Guardian, Chrome y escritorio. */
export const FLUTTER_SCRIPTS = ['flutter:web', 'flutter:chrome', 'flutter:macos'] as const;

/** Apps del proyecto (raíz primero; luego por profundidad y nombre). */
export function findRunApps(root: string, maxDepth = 3): RunApp[] {
  const top = resolve(root);
  const out: RunApp[] = [];
  const visit = (dir: string, depth: number) => {
    const pkg = readPkg(dir);
    const flutter = pkg ? undefined : flutterApp(dir);
    if (flutter) {
      const rel = relative(top, dir).split(sep).join('/') || '.';
      out.push({ path: rel, name: flutter.name, scripts: [...FLUTTER_SCRIPTS], stack: ['flutter'], hasNodeModules: true, canServe: true });
    }
    if (pkg) {
      const scripts = Object.keys(pkg.scripts ?? {}).filter((n) => /^[\w:.-]{1,60}$/.test(n) && !/^(pre|post)/.test(n));
      const rel = relative(top, dir).split(sep).join('/') || '.';
      out.push({
        path: rel,
        name: pkg.name || (rel === '.' ? top.split(sep).pop()! : rel.split('/').pop()!),
        scripts,
        stack: stackOf(dir, pkg),
        hasNodeModules: hasNodeModulesUp(dir, top),
        canServe: scripts.some((s) => SERVE.test(s)),
      });
    }
    if (depth >= maxDepth) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries.sort()) {
      if (SKIP.has(e) || e.startsWith('.')) continue;
      const p = join(dir, e);
      try {
        if (!statSync(p).isDirectory()) continue;
      } catch {
        continue;
      }
      visit(p, depth + 1);
    }
  };
  visit(top, 0);
  return out.sort((a, b) => (a.path === '.' ? -1 : b.path === '.' ? 1 : a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path)));
}

/**
 * La app que conviene ejecutar por defecto: la raíz si puede levantar algo y tiene
 * sus dependencias (o declara workspaces); si no, la primera app web con dependencias
 * instaladas, luego cualquiera que pueda levantarse.
 */
export function defaultRunApp(apps: RunApp[], root: string): RunApp | undefined {
  const rootApp = apps.find((a) => a.path === '.');
  const rootPkg = readPkg(root) as { workspaces?: unknown } | undefined;
  if (rootApp?.canServe && (rootApp.hasNodeModules || rootPkg?.workspaces)) return rootApp;
  const web = (a: RunApp) => a.stack.some((s) => ['angular', 'react', 'nextjs', 'vue', 'vite', 'flutter'].includes(s));
  return (
    apps.find((a) => a.path !== '.' && a.canServe && a.hasNodeModules && web(a)) ??
    apps.find((a) => a.path !== '.' && a.canServe && a.hasNodeModules) ??
    apps.find((a) => a.canServe && web(a)) ??
    apps.find((a) => a.canServe) ??
    rootApp
  );
}

/** Resuelve una app por ruta relativa, solo si es una de las detectadas (nada de rutas arbitrarias). */
export function resolveRunApp(root: string, path: string | undefined): { app: RunApp; dir: string } | undefined {
  const apps = findRunApps(root);
  const app = path ? apps.find((a) => a.path === path) : defaultRunApp(apps, root);
  if (!app) return undefined;
  return { app, dir: app.path === '.' ? resolve(root) : join(resolve(root), ...app.path.split('/')) };
}
