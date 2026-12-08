import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

/**
 * Scripts de build y despliegue que el proyecto YA tiene (package.json, deploy/*.sh…), para
 * correrlos en un clic desde Guardian. No inventa nada: solo encuentra lo que existe.
 */
export interface ProjectScript {
  id: string;
  kind: 'build' | 'deploy' | 'release' | 'test';
  label: string;
  /** Comando exacto (se muestra en el permiso). */
  command: string;
  /** Carpeta donde corre (absoluta). */
  cwd: string;
  /** Carpeta relativa al repositorio (para mostrar). */
  where: string;
  /** De dónde salió: «package.json» o la ruta del script. */
  source: string;
  /** Qué dice el propio script (primer comentario). */
  note?: string;
}

const KIND = (name: string): ProjectScript['kind'] | undefined =>
  /^(deploy|desplegar|publish|publicar)/i.test(name) ? 'deploy' : /^release/i.test(name) ? 'release' : /^build/i.test(name) ? 'build' : /^test(:e2e)?$/i.test(name) ? 'test' : undefined;
const FILE_KIND = (file: string): ProjectScript['kind'] | undefined =>
  /deploy|despleg|publicar|publish|subir/i.test(file) ? 'deploy' : /release|lanzar/i.test(file) ? 'release' : /build|compilar/i.test(file) ? 'build' : undefined;

function headerOf(file: string): string[] {
  try {
    return readFileSync(file, 'utf8').split('\n').slice(0, 40);
  } catch {
    return [];
  }
}

/** Primer comentario útil del script (qué hace). */
function noteOf(lines: string[]): string | undefined {
  const c = lines.filter((l) => /^#(?!!)/.test(l)).map((l) => l.replace(/^#\s?/, '').trim());
  const first = c.find((l) => l && !/^(uso|usage)\b/i.test(l));
  return first?.slice(0, 200);
}

/** Variantes documentadas en el propio script: «SOLO=app ./deploy.sh» → SOLO=app. */
function variantsOf(lines: string[], base: string): string[] {
  const out = new Set<string>();
  const re = new RegExp(`((?:\\b[A-Z][A-Z0-9_]*=[\\w.:/-]+\\s+)+)\\S*${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
  for (const l of lines) {
    if (!/^#/.test(l)) continue;
    for (const m of l.matchAll(re)) out.add(m[1]!.trim().replace(/\s+/g, ' '));
  }
  return [...out].slice(0, 6);
}

export function projectScripts(root: string, top = root): ProjectScript[] {
  const out: ProjectScript[] = [];
  const absRoot = resolve(root);
  const absTop = resolve(top);
  const rel = (p: string) => relative(absTop, p).split(sep).join('/') || '.';
  // 1. package.json del proyecto.
  try {
    const pkg = JSON.parse(readFileSync(join(absRoot, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    for (const [name, body] of Object.entries(pkg.scripts ?? {})) {
      const kind = KIND(name);
      if (!kind) continue;
      out.push({ id: `npm:${name}`, kind, label: `npm run ${name}`, command: `npm run ${name}`, cwd: absRoot, where: rel(absRoot), source: 'package.json', note: body.slice(0, 200) });
    }
  } catch {
    /* sin package.json */
  }
  // 2. Scripts de shell en el proyecto y en las carpetas que lo contienen (hasta la raíz del repo).
  const dirs: string[] = [];
  for (let d = absRoot; ; d = dirname(d)) {
    dirs.push(d);
    if (d === absTop || !d.startsWith(absTop) || dirname(d) === d) break;
  }
  const seen = new Set<string>();
  for (const d of dirs) {
    for (const sub of ['', 'deploy', 'scripts', 'scripts/deploy', 'ops']) {
      const folder = join(d, sub);
      let files: string[] = [];
      try {
        if (!statSync(folder).isDirectory()) continue;
        files = readdirSync(folder).filter((f) => /\.(sh|bash)$/.test(f));
      } catch {
        continue;
      }
      for (const f of files) {
        const abs = join(folder, f);
        if (seen.has(abs)) continue;
        const kind = FILE_KIND(sub === 'deploy' ? `deploy-${f}` : f);
        if (!kind) continue;
        seen.add(abs);
        const lines = headerOf(abs);
        const script = relative(d, abs).split(sep).join('/');
        const base = { kind, cwd: d, where: rel(d), source: rel(abs), note: noteOf(lines) } as const;
        out.push({ id: `sh:${rel(abs)}`, label: script, command: `bash ${script}`, ...base });
        for (const v of variantsOf(lines, f)) out.push({ id: `sh:${rel(abs)}:${v}`, label: `${script} (${v})`, command: `${v} bash ${script}`, ...base });
      }
    }
  }
  const order = { build: 0, test: 1, deploy: 2, release: 3 };
  return out.filter((s) => existsSync(s.cwd)).sort((a, b) => order[a.kind] - order[b.kind]);
}
