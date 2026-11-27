/** Título corto de una tarea: su primera línea sin "#" (las tareas son markdown). */
export function taskTitle(task: string): string {
  const first = task.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? 'Tarea';
  return first.replace(/^#+\s*/, '').replace(/^Adecuación:\s*/i, 'Adecuación · ').slice(0, 140);
}

/** Resumen de la tarea sin el título, para mostrar debajo. */
export function taskSummary(task: string): string {
  const lines = task.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.slice(1).find((l) => !l.startsWith('#') && !l.startsWith('-')) ?? '';
}
