import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';

/**
 * ¿Lo que existe está CONECTADO? Un módulo de NestJS que nadie importa desde AppModule
 * no expone ninguna ruta, y una pantalla que no está en las rutas de Angular no se ve.
 * Guardian solo cuenta como avance lo que está conectado.
 */

interface Src {
  path: string;
  text: string;
}

function read(root: string, dir: string, re: RegExp, max = 1500): Src[] {
  const out: Src[] = [];
  const walk = (abs: string, rel: string, depth: number) => {
    if (depth > 10 || out.length >= max) return;
    let names: string[];
    try {
      names = readdirSync(abs);
    } catch {
      return;
    }
    for (const n of names) {
      if (n === 'node_modules' || n === 'dist' || n.startsWith('.')) continue;
      const full = join(abs, n);
      const r = `${rel}/${n}`;
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full, r, depth + 1);
      else if (re.test(n) && !/\.spec\.ts$|\.d\.ts$/.test(n) && st.size < 400_000) out.push({ path: r, text: readFileSync(full, 'utf8') });
    }
  };
  walk(join(root, dir), dir, 0);
  return out;
}

const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

/** Contenido de `clave: [ ... ]` dentro del decorador @Module (con corchetes anidados). */
function arrayProp(text: string, key: string): string {
  const m = new RegExp(`\\b${key}\\s*:\\s*\\[`).exec(text);
  if (!m) return '';
  let depth = 1;
  let i = m.index + m[0].length;
  const start = i;
  for (; i < text.length && depth > 0; i++) {
    if (text[i] === '[') depth++;
    else if (text[i] === ']') depth--;
  }
  return text.slice(start, i - 1);
}

export interface NestWiring {
  appModule?: string;
  modules: { name: string; file: string; reachable: boolean }[];
  controllers: { name: string; file: string; reachable: boolean }[];
  globalPrefix?: string;
}

/** Cada @Module({...}) del archivo con su clase (un archivo puede declarar varios). */
function moduleDecls(s: Src): { name: string; body: string }[] {
  const text = strip(s.text);
  const out: { name: string; body: string }[] = [];
  for (const m of text.matchAll(/@Module\s*\(/g)) {
    let depth = 1;
    let i = (m.index ?? 0) + m[0].length;
    const start = i;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')') depth--;
    }
    const name = /^\s*(?:@\w+\([^)]*\)\s*)*export\s+(?:default\s+)?class\s+(\w+)/.exec(text.slice(i))?.[1];
    if (name) out.push({ name, body: text.slice(start, i - 1) });
  }
  return out;
}

export function nestWiring(root: string, apiPath: string): NestWiring {
  const src = read(root, `${apiPath}/src`, /\.ts$/);
  const decls = new Map<string, { file: string; body: string }>();
  for (const s of src) for (const d of moduleDecls(s)) decls.set(d.name, { file: s.path, body: d.body });
  const BOOT = /NestFactory\.create\w*\s*(?:<[^>]*>)?\s*\(\s*(\w+)/;
  const main = [...src].sort((a, b) => Number(/\/main\.ts$/.test(b.path)) - Number(/\/main\.ts$/.test(a.path))).find((s) => BOOT.test(strip(s.text)));
  const rootName = main ? BOOT.exec(strip(main.text))![1] : decls.has('AppModule') ? 'AppModule' : undefined;
  const reachable = new Set<string>();
  const queue = rootName && decls.has(rootName) ? [rootName] : [];
  while (queue.length) {
    const n = queue.shift()!;
    if (reachable.has(n)) continue;
    reachable.add(n);
    const body = decls.get(n)!.body;
    // imports (incluye forRoot/forRootAsync con imports anidados) y RouterModule.register.
    const refs = [arrayProp(body, 'imports'), ...[...body.matchAll(/RouterModule\.register\s*\(([\s\S]*?)\)\s*[,\]]/g)].map((m) => m[1]!)].join(' ');
    for (const id of refs.matchAll(/\b([A-Z]\w*)\b/g)) if (decls.has(id[1]!) && !reachable.has(id[1]!)) queue.push(id[1]!);
  }
  const owner = new Map<string, string>();
  for (const [name, d] of decls) for (const c of arrayProp(d.body, 'controllers').matchAll(/\b([A-Z]\w*)\b/g)) owner.set(c[1]!, name);
  const controllers: NestWiring['controllers'] = src
    .filter((x) => /@Controller\s*\(/.test(x.text))
    .map((s) => {
      const name = /export\s+class\s+(\w+)/.exec(s.text)?.[1] ?? s.path;
      const o = owner.get(name);
      return { name, file: s.path, reachable: !!o && reachable.has(o) };
    });
  const prefix = main ? /setGlobalPrefix\s*\(\s*['"]([^'"]+)['"]/.exec(main.text)?.[1] : undefined;
  return {
    appModule: rootName,
    modules: [...decls].map(([name, d]) => ({ name, file: d.file, reachable: reachable.has(name) })),
    controllers,
    globalPrefix: prefix,
  };
}

export interface AngularWiring {
  routesFile?: string;
  /** Rutas declaradas (entradas con path o redirect). */
  routeCount: number;
  /** Archivos de componentes alcanzables desde las rutas (carga diferida o import directo). */
  routed: Set<string>;
}

export function angularWiring(root: string, webPath: string): AngularWiring {
  const src = read(root, `${webPath}/src`, /\.ts$/);
  const byPath = new Map(src.map((s) => [s.path, s]));
  const routesFile = src.find((s) => /\/app\.routes\.ts$/.test(s.path)) ?? src.find((s) => /\bRoutes\b/.test(s.text) && /provideRouter/.test(s.text));
  const routed = new Set<string>();
  let routeCount = 0;
  const resolveImport = (from: string, spec: string): string | undefined => {
    if (!spec.startsWith('.')) return undefined;
    const base = posix.normalize(posix.join(posix.dirname(from), spec)).replace(/\.js$/, '');
    return [`${base}.ts`, `${base}/index.ts`, `${base}.component.ts`].find((c) => byPath.has(c));
  };
  const visitRoutes = (file: Src, depth: number) => {
    if (depth > 4) return;
    const text = strip(file.text);
    routeCount += (text.match(/\bpath\s*:\s*['"`]/g) ?? []).length;
    for (const m of text.matchAll(/load(?:Component|Children)\s*:\s*\(\)\s*=>\s*import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const target = resolveImport(file.path, m[1]!);
      if (!target || routed.has(target)) continue;
      routed.add(target);
      const t = byPath.get(target)!;
      if (/\bRoutes\b|\bpath\s*:/.test(t.text)) visitRoutes(t, depth + 1);
    }
    for (const m of text.matchAll(/\bcomponent\s*:\s*(\w+)/g)) {
      const imp = new RegExp(`import\\s*\\{[^}]*\\b${m[1]}\\b[^}]*\\}\\s*from\\s*['"]([^'"]+)['"]`).exec(file.text)?.[1];
      const target = imp ? resolveImport(file.path, imp) : undefined;
      if (target) routed.add(target);
    }
  };
  if (routesFile) visitRoutes(routesFile, 0);
  // Lo que importan los componentes con ruta (un nivel: sus subcomponentes).
  for (const f of [...routed]) {
    const s = byPath.get(f);
    if (!s) continue;
    for (const m of s.text.matchAll(/from\s*['"](\.[^'"]+)['"]/g)) {
      const t = resolveImport(f, m[1]!);
      if (t) routed.add(t);
    }
  }
  // Layout/shell usado en app.html o app.ts.
  return { routesFile: routesFile?.path, routeCount, routed };
}
