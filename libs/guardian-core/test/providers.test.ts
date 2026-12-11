import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkClaudeCode, ClaudeCodeProvider } from '../src/adapters/claude-code.js';
import { OpenAICompatibleProvider } from '../src/adapters/openai-compatible.js';
import { assertSafeBaseUrl, createProvider, PROVIDER_PRESETS, regionBaseUrl, testProvider } from '../src/adapters/providers.js';

async function fakeOpenAI(reply: string) {
  const seen: { path?: string; auth?: string; body?: any } = {};
  const server = createServer(async (req: IncomingMessage, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    seen.path = req.url;
    seen.auth = req.headers.authorization;
    seen.body = JSON.parse(raw);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

test('OpenAI compatible: envía system, imágenes y la clave; lee la respuesta', async () => {
  const f = await fakeOpenAI('hola');
  const p = new OpenAICompatibleProvider({ baseUrl: f.url, model: 'm1', maxTokens: 100, getApiKey: async () => 'clave-x', tokensParam: 'max_completion_tokens' });
  const out = await p.complete({
    system: 'sys',
    messages: [{ role: 'user', content: 'tarea' }],
    attachments: [{ label: 'cards/a.png', mediaType: 'image/png', base64: 'AAAA' }],
  });
  f.server.close();
  assert.equal(out, 'hola');
  assert.equal(f.seen.path, '/v1/chat/completions');
  assert.equal(f.seen.auth, 'Bearer clave-x');
  assert.equal(f.seen.body.model, 'm1');
  assert.equal(f.seen.body.max_completion_tokens, 100);
  assert.deepEqual(f.seen.body.messages[0], { role: 'system', content: 'sys' });
  assert.equal(f.seen.body.messages[1].content[1].image_url.url, 'data:image/png;base64,AAAA');
});

test('local (Ollama) no envía clave y testProvider verifica la respuesta', async () => {
  const f = await fakeOpenAI('OK');
  const p = new OpenAICompatibleProvider({ baseUrl: f.url, model: 'llama3.1', maxTokens: 10 });
  const r = await testProvider(p);
  f.server.close();
  assert.equal(r.ok, true);
  assert.equal(f.seen.auth, undefined);
  assert.equal(f.seen.body.max_tokens, 10);
});

test('URL base: solo https o http a localhost, sin credenciales', () => {
  assert.equal(assertSafeBaseUrl('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1');
  assert.equal(assertSafeBaseUrl('http://localhost:1234/v1'), 'http://localhost:1234/v1');
  assert.throws(() => assertSafeBaseUrl('http://api.servicio.com/v1'), /https/);
  assert.throws(() => assertSafeBaseUrl('https://user:pass@api.x.com'), /credenciales/);
});

test('createProvider: modelos y presets', () => {
  const noKey = async () => 'k';
  assert.throws(() => createProvider({ id: 'openai' }, noKey), /modelo/);
  assert.ok(createProvider({ id: 'anthropic' }, noKey), 'usa el modelo por defecto');
  assert.ok(createProvider({ id: 'claude-code' }, noKey));
  assert.throws(() => createProvider({ id: 'openai-compatible', model: 'x', baseUrl: 'http://evil.com' }, noKey), /https/);
  assert.equal(new Set(PROVIDER_PRESETS.map((p) => p.id)).size, PROVIDER_PRESETS.length);
});

function fakeClaude(script: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'fake-claude-'));
  const bin = join(dir, 'claude');
  writeFileSync(bin, `#!/bin/sh\n${script}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

test('Claude Code: usa el CLI en modo -p, sin herramientas y sin API key heredada', async () => {
  const bin = fakeClaude(`
if [ "$1" = "--version" ]; then echo "2.9.0 (Claude Code)"; exit 0; fi
input=$(cat)
case "$*" in *"--disallowedTools"*Bash*) ;; *) echo '{"type":"result","subtype":"error","is_error":true,"result":"faltan restricciones"}'; exit 1;; esac
if [ -n "$ANTHROPIC_API_KEY" ]; then echo '{"type":"result","subtype":"error","is_error":true,"result":"usó API key"}'; exit 1; fi
case "$input" in *"<instrucciones>"*) echo '{"type":"result","subtype":"success","is_error":false,"result":"OK"}';; *) exit 1;; esac
`);
  process.env.ANTHROPIC_API_KEY = 'no-debe-usarse';
  try {
    const out = await new ClaudeCodeProvider({ binary: bin }).complete({ system: 's', messages: [{ role: 'user', content: 'ping' }] });
    assert.equal(out, 'OK');
    const st = await checkClaudeCode({ binary: bin });
    assert.deepEqual({ installed: st.installed, loggedIn: st.loggedIn }, { installed: true, loggedIn: true });
    assert.match(st.version ?? '', /2\.9\.0/);
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test('Claude Code: las referencias de diseño viajan como imágenes, no como nombres', async () => {
  const bin = fakeClaude(`
input=$(cat)
case "$*" in *"--input-format stream-json"*) ;; *) echo '{"type":"result","subtype":"error","is_error":true,"result":"sin stream-json"}'; exit 1;; esac
case "$input" in *'"type":"image"'*'"data":"QUJD"'*'<instrucciones>'*) echo '{"type":"system","session_id":"s1"}'; echo '{"type":"result","subtype":"success","is_error":false,"result":"VISTO"}';; *) echo '{"type":"result","subtype":"error","is_error":true,"result":"sin imagen"}'; exit 1;; esac
`);
  const out = await new ClaudeCodeProvider({ binary: bin }).complete({
    system: 's',
    messages: [{ role: 'user', content: 'diseña' }],
    attachments: [{ label: 'shared/ref.png', mediaType: 'image/png', base64: 'QUJD' }],
  });
  assert.equal(out, 'VISTO');
});

test('Claude Code: sin sesión da un mensaje claro', async () => {
  const bin = fakeClaude(`
if [ "$1" = "--version" ]; then echo "2.9.0"; exit 0; fi
cat >/dev/null
echo '{"type":"result","subtype":"error","is_error":true,"result":"Invalid API key · Please run /login"}'; exit 1
`);
  const st = await checkClaudeCode({ binary: bin });
  assert.equal(st.installed, true);
  assert.equal(st.loggedIn, false);
  assert.match(st.error ?? '', /\/login/);
});

test('Claude Code no instalado', async () => {
  const st = await checkClaudeCode({ binary: '/no/existe/claude' });
  assert.equal(st.installed, false);
  assert.match(st.error ?? '', /no está instalado/);
});

test('Claude Code: reintento con --resume manda solo el último mensaje; modelo y razonamiento por llamada', async () => {
  const bin = fakeClaude(`
input=$(cat)
case "$*" in *"--resume sesion-9"*)
  case "$input" in *"<instrucciones>"*) echo '{"type":"result","subtype":"error","is_error":true,"result":"reenvió todo"}'; exit 1;; esac
  case "$*" in *"--model sonnet"*) ;; *) echo '{"type":"result","subtype":"error","is_error":true,"result":"sin modelo"}'; exit 1;; esac
  echo '{"type":"result","subtype":"success","is_error":false,"result":"REANUDADO","session_id":"sesion-9"}'; exit 0;;
esac
case "$*" in *"--no-session-persistence"*) echo '{"type":"result","subtype":"error","is_error":true,"result":"sin sesión guardada"}'; exit 1;; esac
[ "$MAX_THINKING_TOKENS" = "4096" ] || { echo '{"type":"result","subtype":"error","is_error":true,"result":"sin tope"}'; exit 1; }
echo '{"type":"result","subtype":"success","is_error":false,"result":"PRIMERO","session_id":"sesion-9"}'
`);
  const p = new ClaudeCodeProvider({ binary: bin });
  let id: string | undefined;
  const first = await p.complete({ system: 's', messages: [{ role: 'user', content: 'tarea' }], thinkingTokens: 4096, session: { onId: (x) => (id = x) } });
  assert.equal(first, 'PRIMERO');
  assert.equal(id, 'sesion-9');
  const msgs = [{ role: 'user' as const, content: 'tarea' }, { role: 'assistant' as const, content: '{}' }, { role: 'user' as const, content: 'motivo' }];
  assert.equal(await p.complete({ system: 's', messages: msgs, model: 'sonnet', session: { resume: id } }), 'REANUDADO');
});

test('Claude Code: si la sesión ya no existe, reintenta con la conversación completa', async () => {
  const bin = fakeClaude(`
input=$(cat)
case "$*" in *"--resume"*) echo '{"type":"result","subtype":"error","is_error":true,"result":"No conversation found"}'; exit 1;; esac
case "$input" in *"<instrucciones>"*"motivo"*) echo '{"type":"result","subtype":"success","is_error":false,"result":"COMPLETO"}';; *) exit 1;; esac
`);
  const msgs = [{ role: 'user' as const, content: 'tarea' }, { role: 'assistant' as const, content: '{}' }, { role: 'user' as const, content: 'motivo' }];
  assert.equal(await new ClaudeCodeProvider({ binary: bin }).complete({ system: 's', messages: msgs, session: { resume: 'vieja' } }), 'COMPLETO');
});

test('Qwen: región elegida (solo las suyas), modelo por defecto y clave propia', () => {
  const q = PROVIDER_PRESETS.find((p) => p.id === 'qwen')!;
  assert.equal(q.keyName, 'qwen_api_key');
  assert.ok(q.regions?.every((r) => r.baseUrl.startsWith('https://') && r.baseUrl.endsWith('/v1')));
  assert.equal(regionBaseUrl(q, 'https://dashscope-us.aliyuncs.com/compatible-mode/v1/'), 'https://dashscope-us.aliyuncs.com/compatible-mode/v1');
  assert.equal(regionBaseUrl(q, 'https://evil.example/v1'), q.regions![0]!.baseUrl, 'una URL ajena vuelve a la región por defecto');
  assert.equal(regionBaseUrl(q), q.regions![0]!.baseUrl);
  const p = createProvider({ id: 'qwen' }, async () => 'k');
  assert.deepEqual(p.info, { name: 'qwen', model: 'qwen-plus' });
});

test('Qwen: reintenta con enable_thinking=false cuando el modelo lo exige y explica el 401 de región', async () => {
  const bodies: any[] = [];
  let status = 400;
  const server = createServer(async (req: IncomingMessage, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const b = JSON.parse(raw);
    bodies.push(b);
    res.setHeader('content-type', 'application/json');
    if (status === 401) {
      res.statusCode = 401;
      return res.end(JSON.stringify({ error: { code: 'invalid_api_key' } }));
    }
    if (b.enable_thinking !== false) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: { message: 'parameter.enable_thinking must be set to false for non-streaming calls' } }));
    }
    res.end(JSON.stringify({ choices: [{ message: { content: 'hola' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const p = new OpenAICompatibleProvider({ baseUrl: url, model: 'qwen3-32b', maxTokens: 50, getApiKey: async () => 'k', providerId: 'qwen', label: 'Qwen', authHint: 'Revisa la región.' });
  assert.equal(await p.complete({ system: 's', messages: [{ role: 'user', content: 'x' }] }), 'hola');
  assert.equal(bodies.length, 2);
  assert.equal('enable_thinking' in bodies[0], false, 'la primera vez no se envía');
  status = 401;
  await assert.rejects(p.complete({ system: 's', messages: [{ role: 'user', content: 'x' }] }), /401.*Revisa la región/);
  server.close();
});
