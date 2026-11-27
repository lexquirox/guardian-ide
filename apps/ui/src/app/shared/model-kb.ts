/** Tamaño de lo escrito por la IA: «3 KB». */
export function modelKb(chars?: number): string {
  return `${Math.max(1, Math.round((chars ?? 0) / 1024))} KB`;
}
