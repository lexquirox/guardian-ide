/** Ediciones de búsqueda y reemplazo: la IA cambia solo lo necesario de un archivo grande. */

/** Una edición de búsqueda y reemplazo sobre el archivo actual. */
export interface FileEdit {
  find: string;
  replace: string;
}

/**
 * Aplica ediciones de búsqueda/reemplazo. Cada `find` debe aparecer exactamente una vez
 * (en el archivo ya editado por las anteriores) para que no haya ambigüedad.
 */
export function applyEdits(current: string, edits: FileEdit[]): { content: string } | { error: string } {
  let out = current;
  for (const [i, e] of edits.entries()) {
    if (!e.find) return { error: `edits[${i}]: "find" está vacío.` };
    const first = out.indexOf(e.find);
    if (first === -1) return { error: `edits[${i}]: el texto de "find" no está en el archivo actual (cópialo exacto, con espacios y saltos de línea).` };
    if (out.indexOf(e.find, first + 1) !== -1) return { error: `edits[${i}]: el texto de "find" aparece más de una vez; incluye más líneas alrededor para que sea único.` };
    out = out.slice(0, first) + e.replace + out.slice(first + e.find.length);
  }
  return { content: out };
}
