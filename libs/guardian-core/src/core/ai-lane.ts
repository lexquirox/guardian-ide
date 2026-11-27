import { randomUUID } from 'node:crypto';

/**
 * Carril único de la IA: toda ejecución que llama al modelo y revisa su
 * respuesta (tareas, adecuaciones, pasos de automatización) pasa por aquí y se
 * ejecuta de a una, en orden de llegada. Así cada paso se hace completo
 * —contexto → IA → revisión de Guardian— antes de empezar el siguiente, y dos
 * tareas no compiten por el mismo archivo ni por el límite del proveedor.
 */
export type LaneSource = 'tarea' | 'automatizacion' | 'directa';

export interface LaneItem {
  id: string;
  title: string;
  source: LaneSource;
  /** p. ej. el id de la cadena de automatización o del trabajo. */
  ref?: string;
  enqueuedAt: string;
  startedAt?: string;
  finishedAt?: string;
  outcome?: 'ok' | 'error';
  /** Etapa de la tarea que corre (context, controls, model, validated, done). */
  stage?: string;
  attempt?: number;
  of?: number;
  /** Mientras la IA responde: esperando / pensando / escribiendo, y cuánto lleva escrito. */
  phase?: 'esperando' | 'pensando' | 'escribiendo';
  chars?: number;
}

interface Entry {
  item: LaneItem;
  run: () => Promise<void>;
  cancel: (reason: Error) => void;
}

const waiting: Entry[] = [];
const recent: LaneItem[] = [];
let current: LaneItem | undefined;
let pumping = false;

/** Encola `fn` y la ejecuta cuando le toque. Devuelve su resultado. */
export function runInLane<T>(meta: { id?: string; title: string; source: LaneSource; ref?: string }, fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const item: LaneItem = { id: meta.id ?? randomUUID(), title: meta.title, source: meta.source, ref: meta.ref, enqueuedAt: new Date().toISOString() };
    waiting.push({
      item,
      run: async () => {
        try {
          const v = await fn();
          item.outcome = 'ok';
          resolve(v);
        } catch (e) {
          item.outcome = 'error';
          reject(e);
        }
      },
      cancel: (reason) => reject(reason),
    });
    void pump();
  });
}

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    while (!current && waiting.length) {
      const next = waiting.shift()!;
      current = next.item;
      current.startedAt = new Date().toISOString();
      try {
        await next.run();
      } finally {
        current.finishedAt = new Date().toISOString();
        recent.unshift(current);
        recent.length = Math.min(recent.length, 10);
        current = undefined;
      }
    }
  } finally {
    pumping = false;
  }
}

/** Anota en lo que corre ahora la etapa y el avance de la IA (para el estado en vivo). */
export function noteLane(p: Pick<LaneItem, 'stage' | 'attempt' | 'of' | 'phase' | 'chars'>): void {
  if (!current) return;
  if (p.stage !== 'model') {
    current.phase = undefined;
    current.chars = undefined;
  }
  Object.assign(current, Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)));
}

/** Lo que corre ahora en el carril (para saber de dónde viene una llamada a la IA). */
export function currentLane(): LaneItem | undefined {
  return current ? { ...current } : undefined;
}

/** Estado del carril: qué corre, qué espera (en orden) y lo último que terminó. */
export function laneStatus(): { current?: LaneItem; waiting: LaneItem[]; recent: LaneItem[] } {
  return { current: current ? { ...current } : undefined, waiting: waiting.map((w) => ({ ...w.item })), recent: recent.map((r) => ({ ...r })) };
}

/** 0 = ejecutándose; 1..n = puesto en la cola; -1 = no está en el carril. */
export function lanePosition(id: string): number {
  if (current?.id === id) return 0;
  const i = waiting.findIndex((w) => w.item.id === id);
  return i < 0 ? -1 : i + 1;
}

/** Saca de la cola algo que aún no empezó. */
export function cancelQueued(id: string): boolean {
  const i = waiting.findIndex((w) => w.item.id === id);
  if (i < 0) return false;
  const [e] = waiting.splice(i, 1);
  e!.item.outcome = 'error';
  e!.item.finishedAt = new Date().toISOString();
  e!.cancel(new LaneCancelled());
  return true;
}

export class LaneCancelled extends Error {
  constructor() {
    super('La quitaste de la cola antes de empezar.');
  }
}
