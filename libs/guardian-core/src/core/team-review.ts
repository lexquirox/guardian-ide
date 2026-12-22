// Segunda capa del equipo: la IA de un miembro revisa lo que publicó otro.
// Recibe solo el diff de la rama (ya bajada a una copia aparte por el escritorio),
// nunca ejecuta su código, y devuelve una propuesta que la persona confirma antes de enviarla.

import type { TeamReviewResult } from '@guardian/contracts';
import { languagePromptBlock } from './language.js';
import type { LlmProvider } from './pipeline.js';
import { redactSecrets } from './secrets.js';
import type { GuardianProject } from './types.js';
import { recordUsage } from './usage.js';

/** Tamaño máximo del diff que se envía a la IA. */
export const TEAM_REVIEW_MAX_DIFF = 120_000;

export interface TeamReviewInput {
  taskId: string;
  title: string;
  detail?: string;
  /** Resumen que escribió quien publicó. */
  summary?: string;
  author: string;
  branch: string;
  headSha: string;
  files: string[];
  diff: string;
}

export interface TeamReviewDraft {
  result: TeamReviewResult;
  notes: string[];
  /** Diff unificado con la mejora propuesta (solo si result = 'improvement'). */
  patch: string | null;
  /** El diff se recortó por tamaño: la revisión no vio todo. */
  truncated: boolean;
  costUsd?: number;
}

export function teamReviewPrompt(input: TeamReviewInput): { system: string; user: string; truncated: boolean } {
  const { text: clean } = redactSecrets(input.diff);
  const truncated = clean.length > TEAM_REVIEW_MAX_DIFF;
  const diff = truncated ? `${clean.slice(0, TEAM_REVIEW_MAX_DIFF)}\n… (diff recortado por tamaño)` : clean;
  const system = [
    'Eres la segunda capa de revisión de un equipo de desarrollo que usa Guardian.',
    `Otro miembro (${input.author}) publicó una tarea. Revisa SOLO el diff: corrección, regresiones, seguridad, reglas de negocio evidentes, manejo de errores y pruebas que falten.`,
    'No pidas cambios de estilo menores. Si el trabajo es correcto, valídalo.',
    'Responde SOLO con un objeto JSON, sin texto alrededor:',
    '{"result":"validated"|"improvement"|"rejected","notes":["observación concreta, con archivo y motivo"],"patch":"diff unificado aplicable con git apply, o null"}',
    '- "validated": se puede integrar tal cual (notes puede quedar vacío).',
    '- "improvement": funciona pero conviene corregir algo; si es pequeño, incluye "patch" relativo a la raíz del repo sobre la versión publicada.',
    '- "rejected": rompe algo o es inseguro; explica por qué en notes. Sin patch.',
    'Máximo 10 notas, cada una de una o dos frases.',
    languagePromptBlock(),
  ]
    .filter(Boolean)
    .join('\n');
  const user = [
    `Tarea ${input.taskId}: ${input.title}`,
    input.detail ? `Detalle: ${input.detail}` : '',
    input.summary ? `Resumen del autor: ${input.summary}` : '',
    `Rama ${input.branch} @ ${input.headSha.slice(0, 12)} · ${input.files.length} archivo(s): ${input.files.slice(0, 60).join(', ')}`,
    '',
    '```diff',
    diff,
    '```',
  ]
    .filter((l) => l !== '')
    .join('\n');
  return { system, user, truncated };
}

/** Lee la respuesta de la IA. Si no es JSON válido, no inventa un veredicto: lo deja como mejora con la nota. */
export function parseTeamReview(reply: string): Omit<TeamReviewDraft, 'truncated' | 'costUsd'> {
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  let data: Record<string, unknown> | undefined;
  if (start >= 0 && end > start) {
    try {
      data = JSON.parse(reply.slice(start, end + 1)) as Record<string, unknown>;
    } catch {
      data = undefined;
    }
  }
  if (!data) return { result: 'improvement', notes: ['La IA no devolvió una revisión legible; revísalo a mano.'], patch: null };
  const result: TeamReviewResult = data.result === 'validated' || data.result === 'rejected' ? data.result : 'improvement';
  const notes = Array.isArray(data.notes) ? data.notes.map((n) => String(n).trim().slice(0, 500)).filter(Boolean).slice(0, 10) : [];
  const raw = typeof data.patch === 'string' ? data.patch.trim() : '';
  const patch = result === 'improvement' && /^(diff --git |--- )/m.test(raw) ? `${raw.replace(/^```(?:diff)?\n?|```$/g, '').trim()}\n` : null;
  return { result, notes, patch };
}

/** Llama a la IA del proyecto y registra el consumo como cualquier otra revisión. */
export async function runTeamReview(project: GuardianProject, provider: LlmProvider, input: TeamReviewInput): Promise<TeamReviewDraft> {
  if (!input.diff.trim()) return { result: 'validated', notes: ['La publicación no trae cambios de código.'], patch: null, truncated: false };
  const prompt = teamReviewPrompt(input);
  let cost = 0;
  const reply = await provider.complete({
    system: prompt.system,
    messages: [{ role: 'user', content: prompt.user }],
    onUsage: (u) => {
      const r = recordUsage(project.root, `equipo-${input.taskId}`, u, { kind: 'directa', title: `Revisión de equipo: ${input.title}` }, project.config.usage);
      cost += r.costUsd ?? 0;
    },
  });
  const draft = parseTeamReview(reply);
  if (prompt.truncated) draft.notes.unshift('El diff era muy grande: la IA revisó solo una parte.');
  return { ...draft, truncated: prompt.truncated, costUsd: Math.round(cost * 10000) / 10000 };
}
