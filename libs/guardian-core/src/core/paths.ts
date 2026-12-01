/** Convierte un glob simple (*, **, ?) en expresión regular. */
const GLOB_RE = new Map<string, RegExp>();

export function globToRegExp(glob: string): RegExp {
  let r = GLOB_RE.get(glob);
  if (!r) {
    r = buildGlob(glob);
    if (GLOB_RE.size > 2000) GLOB_RE.clear();
    GLOB_RE.set(glob, r);
  }
  return r;
}

function buildGlob(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
}

/** Rechaza rutas absolutas, con unidad de Windows o con segmentos "..". */
export function isSafeRelativePath(p: string): boolean {
  const n = normalizePath(p);
  if (n.length === 0) return false;
  if (n.startsWith('/') || /^[a-zA-Z]:/.test(n)) return false;
  return !n.split('/').some((seg) => seg === '..');
}

/**
 * Un glob sin "/" se compara contra el nombre del archivo en cualquier carpeta
 * (como .gitignore): ".env" bloquea también "apps/api/.env".
 */
export function matchesAny(path: string, globs: string[]): boolean {
  const p = normalizePath(path);
  const base = p.split('/').pop() ?? p;
  return globs.some((g) => {
    const r = globToRegExp(g);
    return r.test(p) || (!g.includes('/') && r.test(base));
  });
}
