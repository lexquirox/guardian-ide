import type { LlmProvider } from '../core/pipeline.js';
import { AnthropicProvider } from './anthropic.js';
import { ClaudeCodeProvider } from './claude-code.js';
import { OpenAICompatibleProvider } from './openai-compatible.js';

export type ProviderId = 'anthropic' | 'claude-code' | 'openai' | 'gemini' | 'ollama' | 'openai-compatible';

export interface ProviderPreset {
  id: ProviderId;
  label: string;
  description: string;
  /** Cómo se autentica: clave de API, tu sesión de Claude Code o nada (local). */
  auth: 'api-key' | 'session' | 'none';
  /** Nombre del secreto (Keychain / safeStorage) donde va la clave. */
  keyName?: string;
  /** URL fija; solo "openai-compatible" acepta una propia. */
  baseUrl?: string;
  customBaseUrl?: boolean;
  defaultModel?: string;
  modelHint: string;
  docsUrl: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'anthropic',
    label: 'Claude (API key)',
    description: 'Claude con tu clave de Claude Console. Recomendado y el único válido si distribuyes la app.',
    auth: 'api-key',
    keyName: 'anthropic_api_key',
    defaultModel: 'claude-sonnet-5-5',
    modelHint: 'claude-sonnet-5-5, claude-opus-5-5, claude-haiku-5-5',
    docsUrl: 'https://docs.claude.com/en/api/overview',
  },
  {
    id: 'claude-code',
    label: 'Claude Code (tu sesión)',
    description: 'Usa tu Claude Code instalado. Inicias sesión tú en la Terminal; Guardian nunca ve tus credenciales. Uso personal.',
    auth: 'session',
    modelHint: 'Opcional: deja vacío para usar el de tu sesión',
    docsUrl: 'https://code.claude.com/docs/en/headless',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    description: 'Modelos de OpenAI con tu API key.',
    auth: 'api-key',
    keyName: 'openai_api_key',
    baseUrl: 'https://api.openai.com/v1',
    modelHint: 'Nombre del modelo de tu cuenta de OpenAI',
    docsUrl: 'https://platform.openai.com/docs',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    description: 'Gemini por su endpoint compatible con OpenAI, con tu API key de Google AI Studio.',
    auth: 'api-key',
    keyName: 'gemini_api_key',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    modelHint: 'Nombre del modelo Gemini de tu cuenta',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/openai',
  },
  {
    id: 'ollama',
    label: 'Ollama (local)',
    description: 'Modelos en tu propia máquina, sin internet ni claves. El código no sale de tu equipo.',
    auth: 'none',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.1',
    modelHint: 'Un modelo descargado con "ollama pull"',
    docsUrl: 'https://github.com/ollama/ollama/blob/main/docs/openai.md',
  },
  {
    id: 'openai-compatible',
    label: 'Compatible con OpenAI',
    description: 'DeepSeek, Groq, LM Studio, OpenRouter u otro servicio con API tipo OpenAI.',
    auth: 'api-key',
    keyName: 'compatible_api_key',
    customBaseUrl: true,
    modelHint: 'Modelo del servicio',
    docsUrl: 'https://platform.openai.com/docs/api-reference/chat',
  },
];

export interface ProviderSelection {
  id: ProviderId;
  model?: string;
  baseUrl?: string;
  maxTokens?: number;
}

export function presetOf(id: string): ProviderPreset {
  const p = PROVIDER_PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`Proveedor desconocido: ${id}`);
  return p;
}

/** Solo https, o http hacia la propia máquina (modelos locales). */
export function assertSafeBaseUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('URL base inválida.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new Error('La URL del proveedor debe usar https (http solo para localhost).');
  }
  if (u.username || u.password) throw new Error('La URL no puede incluir credenciales.');
  return u.toString().replace(/\/+$/, '');
}

/**
 * Crea el proveedor elegido. getKey se llama solo cuando hace falta y nunca se
 * guarda la clave fuera de memoria.
 */
export function createProvider(sel: ProviderSelection, getKey: (keyName: string) => Promise<string>): LlmProvider {
  const preset = presetOf(sel.id);
  const maxTokens = sel.maxTokens ?? 8000;
  const model = sel.model?.trim() || preset.defaultModel;

  if (preset.id === 'claude-code') return new ClaudeCodeProvider({ model: sel.model?.trim() || undefined });
  if (!model) throw new Error(`Indica el modelo para ${preset.label}.`);
  if (preset.id === 'anthropic') return new AnthropicProvider(() => getKey(preset.keyName!), model, maxTokens);

  const baseUrl = preset.customBaseUrl ? assertSafeBaseUrl(sel.baseUrl ?? '') : preset.baseUrl!;
  return new OpenAICompatibleProvider({
    baseUrl,
    model,
    maxTokens,
    label: preset.label,
    providerId: preset.id,
    tokensParam: preset.id === 'openai' ? 'max_completion_tokens' : 'max_tokens',
    getApiKey: preset.auth === 'api-key' ? () => getKey(preset.keyName!) : undefined,
  });
}

/** Prueba real y barata: pide al modelo que responda "OK". */
export async function testProvider(p: LlmProvider): Promise<{ ok: boolean; reply?: string; error?: string; ms: number }> {
  const t0 = Date.now();
  try {
    const reply = (await p.complete({ system: 'Responde únicamente con la palabra OK.', messages: [{ role: 'user', content: 'ping' }] })).trim();
    return { ok: /\bok\b/i.test(reply), reply: reply.slice(0, 80), ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, error: (e as Error).message, ms: Date.now() - t0 };
  }
}
