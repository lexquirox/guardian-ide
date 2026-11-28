import assert from 'node:assert/strict';
import { mkdirSync, chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ClaudeCodeProvider } from '../src/adapters/claude-code.js';
import { AuditLog, auditFile, extractTask, getChat, listChats, loadProject, projectActivity, sendChat, type LlmProvider, type LlmRequest } from '../src/core/index.js';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-chat-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  return loadProject(dir);
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('chat: contexto, reglas, imágenes, historial y secretos redactados', async () => {
  const p = project();
  const calls: LlmRequest[] = [];
  const provider: LlmProvider = {
    complete: async (req) => {
      calls.push(req);
      return 'Hazlo con un DTO.\n\n## Encargo para Guardian\nAgregar validación a POST /orders con pruebas 401.';
    },
  };
  const key = 'sk-ant-api03-' + 'C'.repeat(40);
  const r1 = await sendChat(p, provider, {
    text: `¿Cómo valido esto? mi clave es ${key}`,
    images: [{ name: 'pantalla.png', mediaType: 'image/png', base64: PNG }],
    context: { route: '/archivos', file: 'src/payments/limits.service.ts', line: 3, snippet: 'export class X {}', endpoint: 'POST /orders' },
  });
  const sent = calls[0]!;
  assert.match(sent.system, /BR-014/);
  assert.match(sent.system, /SEC-INPUT/);
  const last = sent.messages.at(-1)!;
  assert.match(last.content, /<contexto>[\s\S]*src\/payments\/limits.service.ts:3[\s\S]*POST \/orders/);
  assert.ok(!last.content.includes(key), 'el secreto no sale hacia la IA');
  assert.equal(last.images?.[0]?.mediaType, 'image/png');
  assert.equal(extractTask(r1.reply.content), 'Agregar validación a POST /orders con pruebas 401.');

  await sendChat(p, provider, { sessionId: r1.session.id, text: 'Gracias', context: { file: '.env' } });
  assert.equal(calls[1]!.messages.length, 3, 'reenvía el historial');
  assert.ok(!calls[1]!.messages.at(-1)!.content.includes('.env\n'), 'no envía rutas prohibidas');
  const s = getChat(p, r1.session.id);
  assert.equal(s.messages.length, 4);
  assert.ok(existsSync(join(p.root, '.guardian/chat', s.id, s.messages[0]!.images![0]!.file)));
  assert.equal(listChats(p)[0]?.id, s.id);
  assert.ok(new AuditLog(auditFile(p.root)).readAll().some((e) => e.type === 'chat.message'));
  assert.equal(projectActivity(p).totals.chats, 2);

  await assert.rejects(sendChat(p, provider, { text: 'x', images: [{ name: 'a.svg', mediaType: 'image/svg+xml', base64: 'PHN2Zz4=' }] }), /no permitido/);
});

test('chat con Claude Code: crea la sesión y luego la reanuda con --resume', async () => {
  const p = project();
  const dir = mkdtempSync(join(tmpdir(), 'fake-claude-'));
  const bin = join(dir, 'claude');
  const log = join(dir, 'args.log');
  writeFileSync(
    bin,
    `#!/bin/sh
echo "$*" >> ${log}
cat > ${dir}/last-input.json
echo '{"type":"system","subtype":"init","session_id":"sess-123"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"Hola desde la sesión","session_id":"sess-123"}'
`,
  );
  chmodSync(bin, 0o755);
  const provider = new ClaudeCodeProvider({ binary: bin });
  const r1 = await sendChat(p, provider, { text: 'Hola', images: [{ name: 'x.png', mediaType: 'image/png', base64: PNG }] });
  assert.equal(r1.reply.content, 'Hola desde la sesión');
  assert.equal(r1.session.providerSession, 'sess-123');
  const firstInput = JSON.parse(readFileSync(join(dir, 'last-input.json'), 'utf8'));
  assert.equal(firstInput.message.content[1].type, 'image');
  assert.match(firstInput.message.content.at(-1).text, /<instrucciones>/);

  await sendChat(p, provider, { sessionId: r1.session.id, text: 'Sigue' });
  const args = readFileSync(log, 'utf8').trim().split('\n');
  assert.ok(!args[0]!.includes('--resume'));
  assert.match(args[1]!, /--resume sess-123/);
  assert.match(args[1]!, /--disallowedTools Bash/);
  const second = JSON.parse(readFileSync(join(dir, 'last-input.json'), 'utf8'));
  assert.ok(!second.message.content.at(-1).text.includes('<instrucciones>'), 'al reanudar no repite las instrucciones');
});

test('chat atado a Guardian: escanea el código sugerido y la IA corrige si no cumple', async () => {
  const p = project();
  const bad = 'Usa esto:\n```ts\n// archivo: src/ui/x.ts\nel.innerHTML = data;\nconst k = eval(input);\n```\nControles: SEC-XSS, SEC-INVENTADO';
  const good = 'Usa esto:\n```ts\n// archivo: src/ui/x.ts\nel.textContent = data;\n```\nControles: SEC-XSS';
  const seen: LlmRequest[] = [];
  const provider: LlmProvider = { complete: async (req) => (seen.push(req), seen.length === 1 ? bad : good) };
  const r = await sendChat(p, provider, { text: '¿Cómo muestro el dato?' });
  assert.equal(seen.length, 2, 'pidió una corrección');
  assert.match(seen[1]!.messages.at(-1)!.content, /NO cumple[\s\S]*eval[\s\S]*SEC-INVENTADO no existe/);
  assert.equal(r.reply.content, good);
  assert.equal(r.reply.review?.ok, true);
  assert.equal(r.reply.review?.corrected, true);
  assert.deepEqual(r.reply.review?.cited, ['SEC-XSS']);
  assert.equal(r.reply.review?.blocks[0]?.file, 'src/ui/x.ts');
});

test('el chat recibe la radiografía real del proyecto y los archivos que se mencionan', async () => {
  const p = project();
  writeFileSync(join(p.root, 'src', 'orders.controller.ts'), "@Controller('orders')\nexport class O {\n  @Get()\n  list() { return []; }\n}\n");
  const seen: LlmRequest[] = [];
  const provider: LlmProvider = { complete: async (req) => (seen.push(req), 'Revisé.\n\nControles: ninguno') };
  await sendChat(p, provider, { text: '¿Qué endpoints no tienen pruebas? Mira src/orders.controller.ts', context: { route: '/seguridad' } });
  const req = seen[0]!;
  assert.match(req.system, /Proyecto abierto \(datos reales/);
  assert.match(req.system, /GET \/orders \| src\/orders.controller.ts:3 \| no \| NO/);
  assert.match(req.messages.at(-1)!.content, /<archivo ruta="src\/orders.controller.ts">/);
  const stored = getChat(p, listChats(p)[0]!.id).messages[0]!.content;
  assert.ok(!stored.includes('<archivo ruta='), 'el contenido adjunto no se guarda en el historial');
});

test('chat: un muro de texto se devuelve a la IA una vez; una respuesta natural pasa', async () => {
  const p = project();
  const wall = 'Esto es un muro de texto '.repeat(60);
  const good = ['Lo más efectivo es poner **Turnstile en el login** y verificarlo en el servidor.', '', '1. Agrega el widget en el formulario.', '2. Verifica el token en el endpoint antes de validar la contraseña.', '', 'Así frenas bots sin molestar a las personas.'].join('\n');
  const calls: LlmRequest[] = [];
  const provider: LlmProvider = { complete: async (req) => (calls.push(req), calls.length === 1 ? wall : good) };
  const r = await sendChat(p, provider, { text: '¿Cómo protejo el login?' });
  assert.equal(calls.length, 2, 'la respuesta sin estructura se devuelve a la IA');
  assert.match(calls[1]!.messages.at(-1)!.content, /Forma: 1 párrafo\(s\) demasiado largo/);
  assert.equal(r.reply.content, good);
  assert.equal(r.reply.review?.ok, true);
  assert.ok(r.reply.review?.checks?.some((c) => c.id === 'estructura' && c.ok));
  assert.match(calls[0]!.system, /CÓMO RESPONDES/);
  assert.match(calls[0]!.system, /NUNCA le pidas a la persona que te pase/);
});

test('chat: la IA lee y busca en el proyecto sola (@leer, @buscar) y nunca muestra esas líneas', async () => {
  const p = project();
  mkdirSync(join(p.root, 'apps', 'web', 'src', 'app', 'student'), { recursive: true });
  writeFileSync(join(p.root, 'apps', 'web', 'src', 'app', 'student', 'student-exams.ts'), 'export interface Exam { result?: number }\nexport const x: Exam = { result: 1 };\n');
  const calls: LlmRequest[] = [];
  const answers = [
    '@leer src/app/student/student-exams.ts\n@buscar interface Exam',
    'El campo `result` es opcional en `Exam`, así que puede faltar: usa `x.result ?? 0`.',
  ];
  const provider: LlmProvider = { complete: async (req) => (calls.push(req), answers[calls.length - 1] ?? 'ok') };
  const r = await sendChat(p, provider, { text: '¿Puede faltar result en el examen?' });
  assert.equal(calls.length, 2);
  const tool = calls[1]!.messages.at(-1)!.content;
  assert.match(tool, /<archivo ruta="apps\/web\/src\/app\/student\/student-exams.ts">/, 'ruta parcial resuelta dentro del monorepo');
  assert.match(tool, /apps\/web\/src\/app\/student\/student-exams.ts:1: export interface Exam/);
  assert.doesNotMatch(r.reply.content, /@leer|@buscar/);
  assert.match(r.reply.content, /result \?\? 0/);
});

test('chat: si la IA le pide a la persona un archivo que existe, Guardian lo lee por ella', async () => {
  const p = project();
  writeFileSync(join(p.root, 'src', 'orders.service.ts'), 'export class OrdersService {}\n');
  const calls: LlmRequest[] = [];
  const answers = ['Pásame src/orders.service.ts y te preparo el cambio.', 'Listo: la clase está vacía; agrega el método `list()`.'];
  const provider: LlmProvider = { complete: async (req) => (calls.push(req), answers[calls.length - 1] ?? 'ok') };
  const r = await sendChat(p, provider, { text: 'Agrega un listado de órdenes' });
  assert.equal(calls.length, 2);
  assert.match(calls[1]!.messages.at(-1)!.content, /<archivo ruta="src\/orders.service.ts">/);
  assert.match(r.reply.content, /agrega el método/);
});
