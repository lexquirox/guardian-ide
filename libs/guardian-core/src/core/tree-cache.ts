import { createHash } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Huella barata del código del proyecto: solo nombres, tamaños y fechas (sin leer contenidos).
 * Sirve para no repetir análisis pesados (endpoints, pruebas, comprobaciones de producción)
 * cuando nada cambió: antes cada pantalla volvía a leer y escanear todo el proyecto.
 */
const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.angular', '.next', '.nuxt', '.guardian', 'vendor', 'tmp', '.cache', '.turbo', 'dist-test']);

export function sourceStamp(root: string, maxEntries = 20_000): string {
  const h = createHash('sha1');
  let n = 0;
  const walk = (dir: string, rel: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (n++ > maxEntries) return;
      if (SKIP.has(name)) continue;
      if (name.startsWith('.') && !/^\.(github|env.*|npmrc)$/.test(name)) continue;
      const full = join(dir, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${name}` : name;
      if (st.isDirectory()) walk(full, r);
      else if (st.isFile()) h.update(`${r}\0${st.size}\0${st.mtimeMs}\n`);
    }
  };
  walk(root, '');
  return h.digest('hex');
}

const MEMO = new Map<string, { key: string; value: unknown }>();

/** Guarda el resultado de `fn` mientras la clave (huella + opciones) no cambie. */
export function memoByStamp<T>(slot: string, key: string, fn: () => T): T {
  const hit = MEMO.get(slot);
  if (hit && hit.key === key) return hit.value as T;
  const value = fn();
  if (MEMO.size > 200) MEMO.clear();
  MEMO.set(slot, { key, value });
  return value;
}
