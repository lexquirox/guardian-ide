import type { AgentStatusDto } from '@guardian/contracts';
import type { AgentMood } from './agent-avatar';

export type AgentTone = 'activo' | 'trabajando' | 'espera' | 'alerta' | 'quieto';

/**
 * Estado visible de un agente: color del anillo, texto y cara. Lo que pasa AHORA manda: si está
 * usando la IA (te responde o hace una tarea), anillo verde y cara atenta aunque ayer llegara a su
 * tope; luego, un error o el tope (triste), propuestas que esperan tu decisión, una decisión
 * reciente (contento si la aplicaste, triste si la rechazaste) y, por último, en reposo.
 */
export function agentState(a: AgentStatusDto, busy = false): { tone: AgentTone; text: string; mood: AgentMood } {
  const au = a.auto;
  const pend = a.activity?.pending.length ?? 0;
  const last = a.activity?.lastDecision;
  if (busy) return { tone: 'trabajando', text: 'Pensando con la IA…', mood: 'alerta' };
  if (au?.state === 'revisando') return { tone: 'trabajando', text: 'Revisando los archivos que cambiaron…', mood: 'alerta' };
  if (au?.state === 'error' || au?.state === 'tope') return { tone: 'alerta', text: au.note ?? 'Detenido', mood: 'triste' };
  if (pend) return { tone: 'espera', text: `${pend} propuesta(s) esperan tu decisión`, mood: 'espera' };
  if (a.activity?.chains.some((c) => c.status === 'active')) return { tone: 'trabajando', text: 'Trabajando en una automatización', mood: 'alerta' };
  if (last?.status === 'aplicada') return { tone: au?.enabled ? 'activo' : 'quieto', text: 'Aplicaste su última propuesta', mood: 'feliz' };
  if (last?.status === 'rechazada') return { tone: au?.enabled ? 'activo' : 'quieto', text: 'Rechazaste su última propuesta', mood: 'triste' };
  if (au?.enabled) return { tone: 'activo', text: au.note ?? 'En automático: mira cada minuto si cambió algo', mood: au.state === 'al-dia' ? 'feliz' : 'espera' };
  return { tone: 'quieto', text: a.assigned ? 'Modo manual: trabaja cuando se lo pides' : 'Sin asignar', mood: 'espera' };
}
