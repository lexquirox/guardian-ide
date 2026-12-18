import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AuditLog, auditFile, listPending, loadProject } from '../src/core/index.js';
import { listChats as listChatsOf } from '../src/core/chat.js';
import { handleMessage, TOOLS } from '../src/mcp/server.js';

function projectDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-mcp-'));
  cpSync(join(import.meta.dirname, '..', 'example-project'), dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

const good = (over: Record<string, unknown> = {}) => ({
  plan: 'Agregar validación del límite diario en el servicio de pagos',
  reasoning: 'El límite debe validarse en el servidor según BR-014',
  businessImpact: 'Evita que clientes superen su plan; reduce riesgo de fraude',
  rulesAffected: ['BR-014-LIMITES-TRANSACCION'],
  securityRisks: [{ risk: 'Condición de carrera en transacciones simultáneas', mitigation: 'Bloqueo por cliente en la transacción de BD' }],
  changes: [
    { file: 'src/payments/limits.service.ts', action: 'modify', content: 'export class LimitsService { canTransact(a: number, b: number, c: number) { return a + b <= c; } }', explanation: 'Validación en servidor' },
    { file: 'src/payments/limits.service.spec.ts', action: 'create', content: "import { LimitsService } from './limits.service';\nit('respeta el límite', () => { expect(new LimitsService().canTransact(1, 2, 3)).toBe(true); });", explanation: 'Prueba de la regla BR-014' },
  ],
  tests: [{ file: 'src/payments/limits.service.spec.ts', covers: ['BR-014-LIMITES-TRANSACCION'] }],
  securityChecklist: [
    { control: 'SEC-INPUT', status: 'cumple', evidence: 'Los montos llegan validados por el DTO con class-validator' },
    { control: 'SEC-ERRORS', status: 'cumple', evidence: 'No se devuelven errores internos al cliente' },
    { control: 'SEC-SECRETS', status: 'cumple', evidence: 'No se usan secretos en este archivo' },
  ],
  requiresApproval: true,
  ...over,
});

let seq = 0;
const call = (dir: string, state: { client: string; version: string }, method: string, params: Record<string, unknown> = {}) =>
  handleMessage(dir, { jsonrpc: '2.0', id: ++seq, method, params }, state) as { result?: any; error?: { code: number; message: string } };
const tool = (dir: string, state: { client: string; version: string }, name: string, args: Record<string, unknown>) => call(dir, state, 'tools/call', { name, arguments: args }).result;

test('MCP: initialize negocia versión y nunca expone aprobar/aplicar', () => {
  const dir = projectDir();
  const st = { client: 'x', version: '0.1.0' };
  const init = call(dir, st, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code' }, capabilities: {} }).result;
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.equal(st.client, 'claude-code');
  assert.equal(call(dir, st, 'initialize', { protocolVersion: '1999-01-01' }).result.protocolVersion, '2025-06-18');
  const names = call(dir, st, 'tools/list').result.tools.map((t: { name: string }) => t.name);
  assert.deepEqual(names.sort(), ['guardian_brief', 'guardian_check', 'guardian_conversation', 'guardian_note', 'guardian_pending', 'guardian_policy', 'guardian_propose', 'guardian_status']);
  assert.ok(!names.some((n: string) => /approve|apply|rollback|reject/.test(n)));
  assert.equal(handleMessage(dir, { jsonrpc: '2.0', method: 'notifications/initialized' }, st), undefined);
  assert.equal(call(dir, st, 'nada').error?.code, -32601);
  assert.ok(TOOLS.every((t) => t.inputSchema.type === 'object'));
});

test('MCP: brief trae los controles y el formato; check revisa contenido antes de escribirlo', () => {
  const dir = projectDir();
  const st = { client: 'claude-code', version: '0.1.0' };
  const b = JSON.parse(tool(dir, st, 'guardian_brief', { task: 'Validar el límite diario de pagos', files: ['src/payments/limits.service.ts'] }).content[0].text);
  assert.match(b.brief, /Formato de respuesta/);
  assert.ok(b.controls.includes('SEC-SECRETS'));
  const bad = tool(dir, st, 'guardian_check', { files: [{ path: 'src/x.ts', content: "const k = 'sk_" + "live_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';\n" }] });
  assert.equal(bad.structuredContent.ok, false);
  assert.ok(bad.structuredContent.files[0].violations.some((v: { code: string }) => v.code === 'secreto-detectado'));
  const env = tool(dir, st, 'guardian_check', { files: [{ path: '.env', content: 'A=1\n' }] });
  assert.equal(env.structuredContent.ok, false);
});

test('MCP: propose rechaza con violaciones y acepta queda pendiente del humano, con origen auditado', () => {
  const dir = projectDir();
  const st = { client: 'claude-code', version: '0.1.0' };
  const no = tool(dir, st, 'guardian_propose', { task: 'Límite diario', proposal: good({ securityChecklist: [] }) });
  assert.equal(no.isError, true);
  assert.equal(no.structuredContent.status, 'rejected_by_guardian');
  assert.ok(no.structuredContent.violations.length > 0);
  const ok = tool(dir, st, 'guardian_propose', { task: 'Límite diario', proposal: JSON.stringify(good()) });
  assert.equal(ok.isError, false, ok.content[0].text);
  const id = ok.structuredContent.taskId;
  assert.equal(ok.structuredContent.status, 'pending_approval');
  const pend = listPending(loadProject(dir).root);
  assert.equal(pend.length, 1);
  assert.equal(pend[0]!.source, 'mcp:claude-code');
  const s = tool(dir, st, 'guardian_status', { taskId: id });
  assert.equal(s.structuredContent.status, 'pending');
  assert.equal(tool(dir, st, 'guardian_status', { taskId: '../../etc' }).isError, true);
  const log = new AuditLog(auditFile(dir));
  const events = log.readAll().filter((e) => e.taskId === id).map((e) => e.type);
  assert.deepEqual(events, ['task.received', 'model.attempt', 'proposal.pending']);
  assert.ok(log.verify().ok);
});

test('MCP por stdio: la CLI responde initialize y tools/list en líneas JSON', async () => {
  const dir = projectDir();
  const cli = join(import.meta.dirname, '..', 'dist', 'cli', 'index.js');
  const child = spawn(process.execPath, [cli, 'mcp', '--project', dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines: any[] = [];
  child.stdout.setEncoding('utf8');
  let buf = '';
  child.stdout.on('data', (d: string) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 't' }, capabilities: {} } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
  child.stdin.end();
  await new Promise((r) => child.on('close', r));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].result.serverInfo.name, 'guardian');
  assert.equal(lines[1].result.tools.length, TOOLS.length);
});

test('MCP: la IA externa continúa la misma conversación que se ve en Guardian, y al revés', () => {
  const dir = projectDir();
  const st = { client: 'claude-code', version: '0.1.0' };
  const empty = JSON.parse(tool(dir, st, 'guardian_conversation', {}).content[0].text);
  assert.equal(empty.conversation, null);
  const n = JSON.parse(tool(dir, st, 'guardian_note', { text: 'Bloqueado: falta la URL del API de producción.' }).content[0].text);
  assert.equal(n.saved, true);
  const n2 = JSON.parse(tool(dir, st, 'guardian_note', { text: 'Sigo con las pruebas.' }).content[0].text);
  assert.equal(n2.conversationId, n.conversationId);
  const c = JSON.parse(tool(dir, st, 'guardian_conversation', {}).content[0].text);
  assert.equal(c.conversation.id, n.conversationId);
  assert.equal(c.messages.length, 2);
  assert.equal(c.messages[0].by, 'Claude Code');
  const p = loadProject(dir);
  assert.ok(listChatsOf(p).some((x) => x.id === n.conversationId));
});
