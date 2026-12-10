import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LlmProvider, LlmRequest } from '../core/pipeline.js';
import type { LlmCallUsage } from '../core/usage.js';

/**
 * Usa TU instalación de Claude Code (CLI oficial) en modo no interactivo (`claude -p`).
 *
 * - El inicio de sesión lo haces tú en la Terminal con el CLI oficial (`claude` → /login).
 *   Guardian nunca ve, guarda ni reenvía tus credenciales.
 * - Uso personal en tu propia máquina. Anthropic no permite que apps de terceros ofrezcan
 *   "iniciar sesión con Claude.ai" a otras personas: si distribuyes Guardian, cada usuario
 *   debe usar su propia API key (proveedor "anthropic").
 * - Se ejecuta en una carpeta temporal vacía y sin herramientas: solo genera texto;
 *   leer y escribir archivos sigue siendo trabajo de Guardian (con tus verificaciones).
 */
export interface ClaudeCodeOptions {
  /** Ruta del ejecutable (por defecto "claude" en el PATH). */
  binary?: string;
  model?: string;
  timeoutMs?: number;
}

const DISALLOWED_TOOLS = ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task'];

interface CliResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number; costUSD?: number }>;
}

/**
 * Tokens y costo del evento "result". Con suscripción (Pro/Max) el costo es el equivalente
 * en la API, no un cobro aparte; con API key sí es lo que se cobra.
 */
export function cliUsage(result: CliResult): LlmCallUsage | undefined {
  const models = Object.entries(result.modelUsage ?? {});
  if (models.length) {
    const sum = (k: 'inputTokens' | 'outputTokens' | 'cacheReadInputTokens' | 'cacheCreationInputTokens') => models.reduce((n, [, m]) => n + (m[k] ?? 0), 0);
    // El modelo principal es el que más tokens generó.
    const main = models.slice().sort((a, b) => (b[1].outputTokens ?? 0) - (a[1].outputTokens ?? 0))[0]![0];
    const cost = result.total_cost_usd ?? models.reduce((n, [, m]) => n + (m.costUSD ?? 0), 0);
    return { provider: 'claude-code', model: main, inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), cacheReadTokens: sum('cacheReadInputTokens'), cacheWriteTokens: sum('cacheCreationInputTokens'), costUsd: cost };
  }
  if (!result.usage) return undefined;
  return {
    provider: 'claude-code',
    inputTokens: result.usage.input_tokens ?? 0,
    outputTokens: result.usage.output_tokens ?? 0,
    cacheReadTokens: result.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: result.usage.cache_creation_input_tokens ?? 0,
    costUsd: result.total_cost_usd,
  };
}

type Counters = Required<Pick<LlmCallUsage, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>> & { costUsd: number; at: number };

/**
 * Claude Code, al reanudar una sesión (--resume), informa los tokens y el costo ACUMULADOS de toda
 * la sesión. Guardian guarda el último acumulado de cada sesión (en la carpeta de sesiones, junto a
 * las de Claude Code) y devuelve solo lo de esta llamada. Sin sesión (o sesión nueva) ya es por llamada.
 */
export function perCallUsage(dir: string | undefined, sessionId: string | undefined, cumulative: LlmCallUsage, resumed: boolean): LlmCallUsage {
  if (!dir || !sessionId) return { ...cumulative, perCall: true };
  const file = join(dir, '.guardian-uso-sesiones.json');
  let map: Record<string, Counters> = {};
  try {
    map = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Counters>;
  } catch {
    /* primera vez */
  }
  const now: Counters = {
    inputTokens: cumulative.inputTokens,
    outputTokens: cumulative.outputTokens,
    cacheReadTokens: cumulative.cacheReadTokens ?? 0,
    cacheWriteTokens: cumulative.cacheWriteTokens ?? 0,
    costUsd: cumulative.costUsd ?? 0,
    at: Date.now(),
  };
  const prev = resumed ? map[sessionId] : undefined;
  let out: LlmCallUsage = cumulative;
  if (prev && now.inputTokens >= prev.inputTokens && now.outputTokens >= prev.outputTokens && now.cacheReadTokens >= prev.cacheReadTokens && now.cacheWriteTokens >= prev.cacheWriteTokens && now.costUsd >= prev.costUsd && now.outputTokens > prev.outputTokens) {
    out = {
      ...cumulative,
      inputTokens: now.inputTokens - prev.inputTokens,
      outputTokens: now.outputTokens - prev.outputTokens,
      cacheReadTokens: now.cacheReadTokens - prev.cacheReadTokens,
      cacheWriteTokens: now.cacheWriteTokens - prev.cacheWriteTokens,
      ...(cumulative.costUsd !== undefined ? { costUsd: Math.round((now.costUsd - prev.costUsd) * 1e6) / 1e6 } : {}),
    };
  }
  map[sessionId] = now;
  // Solo las 300 sesiones más recientes.
  const kept = Object.fromEntries(Object.entries(map).sort((a, b) => b[1].at - a[1].at).slice(0, 300));
  try {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(kept), { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    /* si no se puede guardar, la próxima llamada se registra como acumulado y el informe la corrige */
  }
  return { ...out, perCall: true };
}

/** Progreso de la respuesta mientras la IA trabaja. */
export interface LlmProgress {
  /** esperando: Claude Code arranca; pensando: razona; escribiendo: ya genera la respuesta. */
  phase: 'esperando' | 'pensando' | 'escribiendo';
  /** Caracteres de la respuesta escritos hasta ahora. */
  chars: number;
}

/**
 * Arranque rápido y predecible: sin hooks, MCP, plugins ni comandos de tu configuración
 * personal de Claude Code (cada uno suma segundos y salida extra en cada llamada).
 * Tu sesión (/login) sigue siendo la que se usa.
 */
const FAST_ARGS = ['--settings', JSON.stringify({ disableAllHooks: true }), '--strict-mcp-config', '--disable-slash-commands'];

const DEFAULT_TIMEOUT_MS = 15 * 60_000;

function run(
  binary: string,
  args: string[],
  input: string,
  timeoutMs: number,
  fixedCwd?: string,
  onLine?: (line: string) => void,
  extraEnv?: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    // Sin sesión: carpeta temporal que se borra. Con sesión (chat): carpeta fija y vacía,
    // porque Claude Code guarda y reanuda las sesiones por carpeta de trabajo.
    const cwd = fixedCwd ?? mkdtempSync(join(tmpdir(), 'guardian-cc-'));
    const cleanup = () => {
      if (!fixedCwd) rmSync(cwd, { recursive: true, force: true });
    };
    // Se fuerza el uso de TU sesión: sin API keys heredadas del entorno.
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    delete env.ANTHROPIC_BASE_URL;
    Object.assign(env, extraEnv ?? {});
    const child = spawn(binary, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let pending = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      const chunk = d.toString();
      stdout += chunk;
      if (!onLine) return;
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const l of lines) if (l.trim()) onLine(l);
    });
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (e) => {
      clearTimeout(timer);
      cleanup();
      reject((e as NodeJS.ErrnoException).code === 'ENOENT' ? new Error('Claude Code no está instalado (no se encontró el comando "claude").') : e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      cleanup();
      resolve({ code: code ?? 1, stdout, stderr, timedOut });
    });
    // Si el CLI termina sin leer la entrada (p. ej. «--version» o un error de sesión), escribir
    // en su stdin da EPIPE. No es un fallo: el resultado lo decide el código de salida.
    child.stdin.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_DESTROYED') stderr += `\n${e.message}`;
    });
    child.stdin.end(input);
  });
}

/** Sigue la salida stream-json y avisa del avance (sin texto de la respuesta, solo tamaño). */
function progressTracker(onProgress?: (p: LlmProgress) => void): ((line: string) => void) | undefined {
  if (!onProgress) return undefined;
  let chars = 0;
  let phase: LlmProgress['phase'] = 'esperando';
  let last = 0;
  onProgress({ phase, chars });
  return (line) => {
    let ev: { type?: string; event?: { type?: string; delta?: { type?: string; text?: string; thinking?: string } } };
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev.type !== 'stream_event' || ev.event?.type !== 'content_block_delta') return;
    const d = ev.event.delta;
    if (d?.type === 'text_delta' && d.text) {
      chars += d.text.length;
      phase = 'escribiendo';
    } else if (d?.type === 'thinking_delta') {
      if (phase === 'esperando') phase = 'pensando';
    } else return;
    const t = Date.now();
    if (t - last < 2000) return;
    last = t;
    onProgress({ phase, chars });
  };
}

/** Explica por qué Claude Code no devolvió respuesta, sin volcar la salida técnica. */
function failure(r: { code: number; stdout: string; stderr: string; timedOut: boolean }, timeoutMs: number, result?: CliResult): Error {
  if (r.timedOut) {
    const min = Math.max(1, Math.round(timeoutMs / 60_000));
    return new Error(`La IA no terminó en ${min} min y Guardian la detuvo. Suele pasar con encargos muy grandes (muchas pantallas o imágenes): divídelo en partes más pequeñas (por ejemplo, una pantalla por tarea) y vuelve a intentarlo.`);
  }
  if (result?.result) return new Error(friendly(result.result));
  if (result?.subtype === 'error_max_turns') return new Error('La IA intentó usar herramientas en lugar de responder. Vuelve a intentarlo.');
  // Mensajes de error dentro del stream (p. ej. «API Error: …» o límites de uso).
  for (const line of r.stdout.split('\n').reverse()) {
    try {
      const ev = JSON.parse(line) as { type?: string; message?: { content?: { type?: string; text?: string }[] }; error?: string };
      const text = ev.type === 'assistant' ? ev.message?.content?.find((c) => c.type === 'text')?.text : ev.error;
      if (text) return new Error(friendly(text));
    } catch {
      /* línea no JSON */
    }
  }
  const err = r.stderr.trim();
  if (err) return new Error(friendly(err));
  return new Error(`Claude Code terminó sin respuesta (código ${r.code}). Prueba la conexión en Ajustes → IA.`);
}

/** Último evento "result" de una salida stream-json. */
function lastResult(stdout: string): (CliResult & { session_id?: string }) | undefined {
  let result: (CliResult & { session_id?: string }) | undefined;
  for (const line of stdout.split('\n')) {
    try {
      const ev = JSON.parse(line) as CliResult & { session_id?: string };
      if (ev.type === 'result') result = ev;
    } catch {
      /* líneas no JSON */
    }
  }
  return result;
}

function friendly(text: string): string {
  if (/log ?in|logged|authenticat|credential|unauthori|\/login|oauth/i.test(text)) {
    return 'Claude Code no tiene una sesión activa. Abre la Terminal, ejecuta "claude" y usa /login.';
  }
  return text.slice(0, 500);
}

/** Carpeta fija y vacía para las sesiones de las tareas (reintentos con --resume). */
function taskSessionDir(): string {
  const d = join(tmpdir(), 'guardian-cc-tareas');
  mkdirSync(d, { recursive: true });
  return d;
}

export class ClaudeCodeProvider implements LlmProvider {
  readonly info: LlmProvider['info'];
  constructor(private readonly o: ClaudeCodeOptions = {}) {
    this.info = { name: 'claude-code', model: o.model };
  }

  async complete(req: LlmRequest & { onProgress?: (p: LlmProgress) => void }): Promise<string> {
    const resume = req.session?.resume;
    if (resume) {
      try {
        return await this.once(req, resume);
      } catch (e) {
        // La sesión ya no está (o se cortó): se reintenta con la conversación completa.
        if ((e as Error).message.startsWith('La IA no terminó')) throw e;
      }
    }
    return this.once(req);
  }

  private async once(req: LlmRequest & { onProgress?: (p: LlmProgress) => void }, resume?: string): Promise<string> {
    const keep = !!req.session;
    let text: string;
    let images: { type: string; text?: string; source?: unknown }[] = [];
    if (resume) {
      // Reanudar: Claude Code ya tiene las instrucciones, el contexto y la respuesta anterior
      // (se leen de la caché). Solo viaja el último mensaje: el motivo del rechazo.
      text = req.messages.at(-1)?.content ?? '';
    } else {
      // Instrucciones + conversación en un solo texto por stdin (no queda en la lista de procesos).
      const convo = req.messages.map((m) => `<${m.role === 'user' ? 'usuario' : 'asistente'}>\n${m.content}\n</${m.role === 'user' ? 'usuario' : 'asistente'}>`).join('\n\n');
      text = `<instrucciones>\n${req.system}\n</instrucciones>\n\n${convo}\n\nResponde al último mensaje del usuario siguiendo las instrucciones.`;
      // Las imágenes de referencia viajan como bloques de imagen para que la IA VEA el diseño.
      images = (req.attachments ?? []).flatMap((a) => [
        { type: 'text', text: `Referencia de diseño: ${a.label}` },
        { type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.base64 } },
      ]);
    }
    // Sigue sin acceso a archivos. Con stream-json Guardian ve el avance mientras escribe.
    const content = [...images, { type: 'text', text }];
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--max-turns', '1', '--disallowedTools', DISALLOWED_TOOLS.join(','), ...FAST_ARGS];
    if (!keep) args.push('--no-session-persistence');
    if (resume) args.push('--resume', resume);
    const model = req.model || this.o.model;
    if (model) args.push('--model', model);
    const timeoutMs = this.o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    // Con sesión, carpeta fija y vacía: Claude Code guarda y reanuda las sesiones por carpeta.
    const cwd = keep ? taskSessionDir() : undefined;
    const env = req.thinkingTokens && req.thinkingTokens > 0 ? { MAX_THINKING_TOKENS: String(req.thinkingTokens) } : undefined;
    const r = await run(this.o.binary ?? 'claude', args, `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`, timeoutMs, cwd, progressTracker(req.onProgress), env);
    const result = lastResult(r.stdout);
    if (r.timedOut || !result || r.code !== 0 || result.is_error || (result.subtype && result.subtype !== 'success')) throw failure(r, timeoutMs, result);
    if (keep && result.session_id) req.session?.onId?.(result.session_id);
    const used = cliUsage(result);
    if (used) req.onUsage?.({ ...perCallUsage(cwd, keep ? result.session_id : undefined, used, !!resume), model: used.model ?? model });
    return result.result ?? '';
  }

  /**
   * Chat con la MISMA sesión de Claude Code (como en la terminal): el primer mensaje
   * crea la sesión y los siguientes la reanudan con --resume. Las imágenes viajan
   * como bloques de contenido (stream-json), sin dar acceso a archivos.
   */
  async converse(req: LlmRequest & { sessionId?: string; sessionDir: string; onProgress?: (p: LlmProgress) => void }): Promise<{ text: string; sessionId?: string }> {
    const last = req.messages.at(-1);
    if (!last || last.role !== 'user') throw new Error('Falta el mensaje del usuario.');
    const text = req.sessionId ? last.content : `<instrucciones>\n${req.system}\n</instrucciones>\n\n${last.content}`;
    const content = [
      ...(last.images ?? []).flatMap((a) => [
        { type: 'text', text: a.label },
        { type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.base64 } },
      ]),
      { type: 'text', text },
    ];
    const input = `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--max-turns', '1', '--disallowedTools', DISALLOWED_TOOLS.join(','), ...FAST_ARGS];
    if (req.sessionId) args.push('--resume', req.sessionId);
    if (this.o.model) args.push('--model', this.o.model);

    const timeoutMs = this.o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const r = await run(this.o.binary ?? 'claude', args, input, timeoutMs, req.sessionDir, progressTracker(req.onProgress));
    let result: (CliResult & { session_id?: string }) | undefined;
    let sessionId: string | undefined;
    for (const line of r.stdout.split('\n')) {
      try {
        const ev = JSON.parse(line) as CliResult & { session_id?: string };
        if (ev.session_id) sessionId = ev.session_id;
        if (ev.type === 'result') result = ev;
      } catch {
        /* líneas no JSON */
      }
    }
    if (r.timedOut || !result || r.code !== 0 || result.is_error || (result.subtype && result.subtype !== 'success')) throw failure(r, timeoutMs, result);
    const used = cliUsage(result);
    if (used) req.onUsage?.({ ...perCallUsage(req.sessionDir, sessionId, used, !!req.sessionId), model: used.model ?? this.o.model });
    return { text: result.result ?? '', sessionId };
  }
}

export interface ClaudeCodeStatus {
  installed: boolean;
  version?: string;
  loggedIn: boolean;
  error?: string;
}

/** Verifica que Claude Code está instalado y que tu sesión responde. */
export async function checkClaudeCode(o: ClaudeCodeOptions = {}): Promise<ClaudeCodeStatus> {
  let version: string | undefined;
  try {
    const v = await run(o.binary ?? 'claude', ['--version'], '', 20_000);
    if (v.code !== 0) return { installed: false, loggedIn: false, error: friendly(v.stderr || v.stdout) };
    version = v.stdout.trim().split('\n')[0];
  } catch (e) {
    return { installed: false, loggedIn: false, error: (e as Error).message };
  }
  try {
    const out = await new ClaudeCodeProvider({ ...o, timeoutMs: 90_000 }).complete({
      system: 'Responde únicamente con la palabra OK.',
      messages: [{ role: 'user', content: 'ping' }],
    });
    return { installed: true, version, loggedIn: /ok/i.test(out) };
  } catch (e) {
    return { installed: true, version, loggedIn: false, error: (e as Error).message };
  }
}
