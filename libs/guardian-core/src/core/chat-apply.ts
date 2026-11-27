import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { getChat } from './chat.js';
import { normalizePath } from './paths.js';
import { submitExternalProposal, type ExternalResult } from './pipeline.js';
import type { GuardianProject } from './types.js';

/**
 * «Aplicar con Guardian» desde el chat, TAL CUAL: el bloque de código se convierte en una
 * propuesta sin volver a llamar a la IA. Pasa por las mismas validaciones que cualquier
 * propuesta (controles, reglas, diseño, arquitectura, imports, huella de archivos) y espera
 * tu aprobación.
 *
 * Solo se aplican bloques que dicen exactamente qué hacer:
 *   // archivo: ruta (completo)    → el bloque es el archivo ENTERO (nuevo o reemplazado).
 *   // archivo: ruta (reemplazar)  → tramos  <<<<<<< ANTES … ======= … >>>>>>> DESPUÉS
 *                                    cuyo texto ANTES aparece una sola vez en el archivo.
 * Un fragmento sin modo (o «(ejemplo)») no se puede aplicar tal cual: escribirlo como archivo
 * borraría el resto. Para esos, la IA lo integra (flujo de tarea normal).
 */

export type ChatBlockMode = 'completo' | 'reemplazar' | 'ejemplo' | 'fragmento';

export class ChatApplyError extends Error {
  constructor(
    message: string,
    /** fragmento: no dice el modo · reemplazo: el texto ANTES no cuadra · riesgo: el chat dejó un ⚠ · mensaje: no se encontró. */
    readonly reason: 'fragmento' | 'reemplazo' | 'riesgo' | 'mensaje' | 'ruta',
  ) {
    super(message);
  }
}

const HEADER = /^[ \t]*(?:\/\/|#|<!--|\/\*)[ \t]*archivo:[ \t]*([^\s>*]+)(?:[ \t]*\((completo|reemplazar|ejemplo)\))?[^\n]*\n?/i;
const HUNK = /<<<<<<< ?ANTES[^\n]*\n([\s\S]*?)\n?=======[^\n]*\n([\s\S]*?)\n?>>>>>>> ?DESPU[EÉ]S[^\n]*/g;

/** Bloques de código de una respuesta, numerados igual que la revisión del chat y la pantalla. */
export function chatCodeBlocks(reply: string): { index: number; lang: string; code: string }[] {
  return [...reply.matchAll(/```([\w-]*)\n?([\s\S]*?)```/g)].map((m, index) => ({ index, lang: (m[1] ?? '').toLowerCase(), code: (m[2] ?? '').replace(/\n$/, '') }));
}

/** Destino y modo que declara la primera línea del bloque. */
export function blockTarget(code: string): { file?: string; mode: ChatBlockMode; body: string } {
  const m = HEADER.exec(code);
  if (!m) return { mode: 'fragmento', body: code };
  const mode = (m[2]?.toLowerCase() as ChatBlockMode | undefined) ?? 'fragmento';
  return { file: normalizePath(m[1]!), mode, body: code.slice(m[0].length) };
}

/** Aplica los tramos ANTES→DESPUÉS sobre el contenido actual. Cada ANTES debe aparecer una sola vez. */
export function applyReplacements(current: string, body: string): string {
  const hunks = [...body.matchAll(HUNK)];
  if (!hunks.length) throw new ChatApplyError('El bloque (reemplazar) no trae tramos «<<<<<<< ANTES … ======= … >>>>>>> DESPUÉS».', 'reemplazo');
  let out = current;
  hunks.forEach((h, i) => {
    const before = h[1]!;
    const after = h[2]!;
    if (!before.trim()) throw new ChatApplyError(`El tramo ${i + 1} no tiene texto ANTES.`, 'reemplazo');
    const count = out.split(before).length - 1;
    if (count !== 1) {
      throw new ChatApplyError(
        count === 0
          ? `El texto ANTES del tramo ${i + 1} no está en el archivo actual (¿cambió o la IA no lo copió exacto?).`
          : `El texto ANTES del tramo ${i + 1} aparece ${count} veces; debe ser único para saber dónde va.`,
        'reemplazo',
      );
    }
    out = out.replace(before, () => after);
  });
  return out;
}

function readInside(root: string, file: string): string | undefined {
  const base = resolve(root);
  const target = resolve(base, file);
  if (target !== base && !target.startsWith(base + sep)) throw new ChatApplyError(`Ruta fuera del proyecto: ${file}`, 'ruta');
  return existsSync(target) ? readFileSync(target, 'utf8') : undefined;
}

/** Sección «## Título» de la respuesta (hasta la siguiente ## o el final). */
function section(reply: string, title: RegExp): string {
  const m = new RegExp(`^#{2,3}\\s*${title.source}[^\\n]*\\n([\\s\\S]*?)(?=^#{2,3}\\s|^Controles:|$(?![\\s\\S]))`, 'im').exec(reply);
  return m?.[1] ?? '';
}

/**
 * Lo que el chat declaró sobre controles y riesgos, convertido al formato de una propuesta.
 * «- SEC-X: cómo se cumple» → cumple. «- ⚠ SEC-X: qué falta» → no se aplica tal cual.
 * Lo que el chat NO evaluó queda sin evaluar y la validación de Guardian lo marca.
 */
export function chatDeclarations(reply: string): { checklist: { control: string; status: 'cumple'; evidence: string }[]; rules: string[]; risks: { risk: string; mitigation: string }[]; warned: string[] } {
  const checklist: { control: string; status: 'cumple'; evidence: string }[] = [];
  const rules: string[] = [];
  const warned: string[] = [];
  for (const line of section(reply, /Controles y reglas/).split('\n')) {
    const m = /^\s*[-*]\s*(⚠️?\s*)?\**((?:SEC|BR)-[A-Z0-9-]*[A-Z0-9])\**\s*[:—–-]\s*(.+)$/i.exec(line);
    if (!m) continue;
    const id = m[2]!.toUpperCase();
    if (m[1]) warned.push(id);
    else if (id.startsWith('BR-')) rules.push(id);
    else if (m[3]!.trim().length >= 10) checklist.push({ control: id, status: 'cumple', evidence: `Declarado en el chat: ${m[3]!.trim()}`.slice(0, 500) });
  }
  const risks = section(reply, /Riesgos/)
    .split('\n')
    .map((l) => /^\s*[-*]\s*(.+?)\s*(?:→|->)\s*(.+)$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m && m[1]!.length >= 3 && m[2]!.length >= 3)
    .map((m) => ({ risk: m[1]!.trim(), mitigation: m[2]!.trim() }));
  return { checklist, rules: [...new Set(rules)], risks, warned };
}

/** Contenido final del archivo a partir del bloque (sin tocar el disco). */
export function contentFromBlock(root: string, code: string): { file: string; mode: 'completo' | 'reemplazar'; content: string; existed: boolean } {
  const t = blockTarget(code);
  if (!t.file || t.mode === 'fragmento' || t.mode === 'ejemplo') {
    throw new ChatApplyError(
      t.mode === 'ejemplo'
        ? 'Este bloque es un ejemplo: no se aplica tal cual.'
        : 'Este bloque es un fragmento (no dice si es el archivo completo o qué reemplazar): aplicarlo tal cual borraría el resto del archivo. Pide a la IA que lo integre.',
      'fragmento',
    );
  }
  const current = readInside(root, t.file);
  if (t.mode === 'completo') return { file: t.file, mode: 'completo', content: t.body.endsWith('\n') ? t.body : `${t.body}\n`, existed: current !== undefined };
  if (current === undefined) throw new ChatApplyError(`${t.file} no existe: para crearlo, el bloque debe ser (completo).`, 'reemplazo');
  return { file: t.file, mode: 'reemplazar', content: applyReplacements(current, t.body), existed: true };
}

export type ChatApplyResult = ExternalResult & { file: string; mode: 'completo' | 'reemplazar' };

/**
 * Convierte el bloque `block` de la respuesta `at` del chat `chatId` en una propuesta, sin IA.
 * El bloque se lee del chat guardado (no de lo que envía la pantalla).
 */
export function applyChatBlock(project: GuardianProject, input: { chatId: string; at: string; block: number }): ChatApplyResult {
  const session = getChat(project, input.chatId);
  const msg = session.messages.find((m) => m.role === 'assistant' && m.at === input.at);
  if (!msg) throw new ChatApplyError('No encuentro esa respuesta del chat.', 'mensaje');
  const blk = chatCodeBlocks(msg.content)[input.block];
  if (!blk) throw new ChatApplyError('No encuentro ese bloque de código en la respuesta.', 'mensaje');

  const target = contentFromBlock(project.root, blk.code);
  const decl = chatDeclarations(msg.content);
  if (decl.warned.length) {
    throw new ChatApplyError(`El chat marcó con ⚠ ${decl.warned.join(', ')}: falta algo para cumplir. Pide a la IA que lo integre y lo resuelva.`, 'riesgo');
  }
  const summary = msg.content.replace(/```[\s\S]*?```/g, '').replace(/^#+\s*/gm, '').replace(/\s+/g, ' ').trim().slice(0, 600);
  const task = `Aplicar tal cual el código acordado en el chat en ${target.file} (${target.mode === 'completo' ? 'archivo completo' : 'reemplazos exactos'}).\n\nContexto del chat: ${summary || '(sin texto)'}`;
  const proposal = {
    plan: `Aplicar el código acordado en el chat en ${target.file}`,
    reasoning: `Bloque ${target.mode === 'completo' ? 'con el archivo completo' : 'de reemplazos exactos'} escrito en el chat de desarrollo; Guardian lo aplica sin reescribirlo con la IA.`,
    businessImpact: summary.length >= 10 ? summary.slice(0, 300) : 'Cambio acordado en el chat de desarrollo.',
    rulesAffected: decl.rules,
    securityRisks: decl.risks,
    changes: [{ file: target.file, action: target.existed ? 'modify' : 'create', content: target.content, explanation: `Código del chat (${target.mode}), sin cambios.` }],
    tests: [],
    securityChecklist: decl.checklist,
    designReferences: [],
    requiresApproval: true,
  };
  const r = submitExternalProposal(project, task, JSON.stringify(proposal), 'chat');
  return { ...r, file: target.file, mode: target.mode };
}
