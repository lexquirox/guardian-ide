import type { LlmProvider, LlmRequest } from '../core/pipeline.js';

export interface OpenAICompatibleOptions {
  /** URL base de la API (…/v1). La fija el preset; solo "compatible" permite una propia. */
  baseUrl: string;
  model: string;
  maxTokens: number;
  /** Sin clave para proveedores locales (Ollama, LM Studio). */
  getApiKey?: () => Promise<string>;
  /** OpenAI usa max_completion_tokens; el resto, max_tokens. */
  tokensParam?: 'max_tokens' | 'max_completion_tokens';
  label?: string;
  /** Id del proveedor para el registro de consumo (openai, gemini, ollama…). */
  providerId?: string;
  /** Qué revisar cuando la clave se rechaza (401/403), p. ej. la región en Qwen. */
  authHint?: string;
}

/**
 * Proveedor para cualquier API compatible con OpenAI Chat Completions:
 * OpenAI, Google Gemini (endpoint de compatibilidad), Qwen (Model Studio), Ollama, LM Studio, DeepSeek, Groq…
 */
export class OpenAICompatibleProvider implements LlmProvider {
  readonly info: LlmProvider['info'];
  constructor(private readonly o: OpenAICompatibleOptions) {
    this.info = { name: (this.o.providerId ?? 'openai-compatible') as NonNullable<LlmProvider['info']>['name'], model: o.model };
  }

  async complete(req: LlmRequest): Promise<string> {
    const messages: Array<{ role: string; content: unknown }> = [{ role: 'system', content: req.system }];
    req.messages.forEach((m, i) => {
      const refs = i === 0 && m.role === 'user' ? (req.attachments ?? []) : [];
      const all = [...refs.map((a) => ({ ...a, label: `Referencia de diseño: ${a.label}` })), ...(m.images ?? [])];
      if (all.length && m.role === 'user') {
        messages.push({
          role: 'user',
          content: [
            ...all.flatMap((a) => [
              { type: 'text', text: a.label },
              { type: 'image_url', image_url: { url: `data:${a.mediaType};base64,${a.base64}` } },
            ]),
            { type: 'text', text: m.content },
          ],
        });
      } else {
        messages.push({ role: m.role, content: m.content });
      }
    });

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.o.getApiKey) headers.authorization = `Bearer ${await this.o.getApiKey()}`;

    const body = { model: req.model || this.o.model, messages, [this.o.tokensParam ?? 'max_tokens']: this.o.maxTokens };
    const send = (extra: Record<string, unknown> = {}) =>
      fetch(`${this.o.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...body, ...extra }),
        signal: AbortSignal.timeout(180_000),
      });
    let res = await send();
    if (!res.ok) {
      let text = await res.text();
      // Los Qwen3 abiertos (y otros modelos «híbridos») piensan por defecto y sin streaming exigen
      // enable_thinking=false: se reintenta una vez así. Los demás modelos no reciben el parámetro.
      if (res.status === 400 && /enable_thinking/i.test(text)) {
        res = await send({ enable_thinking: false });
        if (!res.ok) text = await res.text();
      }
      if (!res.ok) {
        const hint = (res.status === 401 || res.status === 403) && this.o.authHint ? ` ${this.o.authHint}` : '';
        throw new Error(`${this.o.label ?? 'API'} ${res.status}: ${text.slice(0, 500)}${hint}`);
      }
    }
    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
    };
    if (data.usage) {
      // prompt_tokens incluye los leídos de caché: se separan para no cobrarlos dos veces.
      const cached = data.usage.prompt_tokens_details?.cached_tokens ?? 0;
      req.onUsage?.({
        provider: this.o.providerId ?? 'openai-compatible',
        model: data.model ?? this.o.model,
        inputTokens: Math.max(0, (data.usage.prompt_tokens ?? 0) - cached),
        outputTokens: data.usage.completion_tokens ?? 0,
        cacheReadTokens: cached,
      });
    }
    const content = data.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map((c) => c.text ?? '').join('');
    throw new Error(`${this.o.label ?? 'API'}: respuesta sin contenido.`);
  }
}
