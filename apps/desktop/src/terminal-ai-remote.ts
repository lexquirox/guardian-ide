/**
 * Seguir y dirigir desde el teléfono la sesión de IA que corre en la terminal de la computadora
 * (claude, codex…): ver su pantalla y mandarle indicaciones.
 *
 * Regla de seguridad: solo se puede leer y escribir en una pestaña donde Guardian detecta una IA
 * corriendo AHORA. Nunca en un shell suelto (eso sería una consola remota de tu computadora).
 * Cada mensaje del teléfono queda en la auditoría.
 */

export interface AiTerminalInfo {
  ptyId: string;
  sessionId: string;
  tool: string;
  startedAt: string;
  root: string;
}

/** Teclas que el teléfono puede enviar (para responder menús y permisos de la IA). */
export const AI_KEYS: Readonly<Record<string, string>> = {
  enter: '\r',
  esc: '\x1b',
  up: '\x1b[A',
  down: '\x1b[B',
  tab: '\t',
  'shift-tab': '\x1b[Z',
  '1': '1',
  '2': '2',
  '3': '3',
};

/** Texto escrito en el teléfono: sin caracteres de control (los saltos de línea pasan a espacios). */
export function sanitizeAiText(text: unknown): string {
  if (typeof text !== 'string') return '';
  return text
    .replace(/\r\n?|\n/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .trim()
    .slice(0, 4000);
}

interface Deps {
  sessions(): AiTerminalInfo[];
  screen(ptyId: string, lines: number): string[] | null;
  write(ptyId: string, data: string): void;
  /** Deja constancia en la auditoría del proyecto. */
  audit(info: AiTerminalInfo, entry: { text?: string; key?: string; phone: string }): void;
}

export type TerminalAiMethod = 'terminalAiList' | 'terminalAiScreen' | 'terminalAiSend';
export const TERMINAL_AI_METHODS: readonly TerminalAiMethod[] = ['terminalAiList', 'terminalAiScreen', 'terminalAiSend'];

export function isTerminalAiMethod(m: unknown): m is TerminalAiMethod {
  return typeof m === 'string' && (TERMINAL_AI_METHODS as readonly string[]).includes(m);
}

export function terminalAiRemote(deps: Deps) {
  const find = (ptyId: unknown) => {
    const s = deps.sessions().find((x) => x.ptyId === ptyId);
    if (!s) throw new Error('No hay una IA trabajando en esa terminal ahora.');
    return s;
  };
  return async (method: TerminalAiMethod, args: unknown[], phone: string): Promise<unknown> => {
    switch (method) {
      case 'terminalAiList':
        return deps.sessions().map(({ ptyId, sessionId, tool, startedAt }) => ({ ptyId, sessionId, tool, startedAt }));
      case 'terminalAiScreen': {
        const s = find(args[0]);
        const lines = Math.min(Math.max(Number(args[1]) || 80, 10), 300);
        return { ptyId: s.ptyId, tool: s.tool, startedAt: s.startedAt, lines: deps.screen(s.ptyId, lines) ?? [] };
      }
      case 'terminalAiSend': {
        const s = find(args[0]);
        const input = (args[1] ?? {}) as { text?: unknown; key?: unknown };
        if (typeof input.key === 'string') {
          const seq = AI_KEYS[input.key];
          if (!seq) throw new Error('Tecla no permitida.');
          deps.write(s.ptyId, seq);
          deps.audit(s, { key: input.key, phone });
          return { ok: true };
        }
        const text = sanitizeAiText(input.text);
        if (!text) throw new Error('Escribe una indicación.');
        // El texto y, aparte, Enter: así la IA lo recibe como un mensaje completo.
        deps.write(s.ptyId, text);
        setTimeout(() => deps.write(s.ptyId, '\r'), 60);
        deps.audit(s, { text, phone });
        return { ok: true };
      }
    }
  };
}
