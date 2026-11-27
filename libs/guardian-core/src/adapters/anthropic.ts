import type { LlmProvider, LlmRequest } from '../core/pipeline.js';

// URL fija en el código a propósito: ningún archivo del proyecto puede
// redirigir la API key a otro servidor.
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

type Msg = { role: string; content: string | Record<string, unknown>[] };

/** Marca el final del primer mensaje (instrucciones + contexto) como punto de caché para los reintentos. */
function withCacheBreakpoint(messages: Msg[]): Msg[] {
  if (!messages.length) return messages;
  const [first, ...rest] = messages;
  const blocks = typeof first!.content === 'string' ? [{ type: 'text', text: first!.content }] : first!.content.slice();
  const last = blocks.length - 1;
  blocks[last] = { ...blocks[last]!, cache_control: { type: 'ephemeral' } };
  return [{ role: first!.role, content: blocks }, ...rest];
}

export class AnthropicProvider implements LlmProvider {
  readonly info: LlmProvider['info'];
  constructor(
    private readonly getApiKey: () => Promise<string>,
    private readonly model: string,
    private readonly maxTokens: number,
  ) {
    this.info = { name: 'anthropic', model };
  }

  async complete(req: LlmRequest): Promise<string> {
    const messages = req.messages.map((m, i) => {
      // Las imágenes de referencia van en el primer mensaje; las del chat, en su propio mensaje.
      const refs = i === 0 && m.role === 'user' ? (req.attachments ?? []) : [];
      const all = [...refs.map((a) => ({ ...a, label: `Referencia de diseño: ${a.label}` })), ...(m.images ?? [])];
      if (!all.length) return { role: m.role, content: m.content };
      const blocks = all.flatMap((a) => [
        { type: 'text', text: a.label },
        { type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.base64 } },
      ]);
      return { role: m.role, content: [...blocks, { type: 'text', text: m.content }] };
    });
    const res = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': await this.getApiKey(),
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: req.model || this.model,
        max_tokens: this.maxTokens,
        // Caché de prompts: las instrucciones y el contexto (primer mensaje) se escriben una vez y los
        // reintentos los leen de la caché (~10 % del precio) en lugar de pagarlos completos.
        system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
        messages: withCacheBreakpoint(messages),
      }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Anthropic API ${res.status}: ${body.slice(0, 500)}`);
    }
    const data = (await res.json()) as {
      model?: string;
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
    };
    if (data.usage) {
      req.onUsage?.({
        provider: 'anthropic',
        model: data.model ?? (req.model || this.model),
        inputTokens: data.usage.input_tokens ?? 0,
        outputTokens: data.usage.output_tokens ?? 0,
        cacheReadTokens: data.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: data.usage.cache_creation_input_tokens ?? 0,
      });
    }
    return (data.content ?? [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('');
  }
}
