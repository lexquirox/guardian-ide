/**
 * Servidor MCP de Guardian (stdio, JSON-RPC 2.0, un mensaje por línea).
 *
 * Da a un agente externo (Claude Code, VS Code, Cursor…) los MISMOS controles que la IA de
 * Guardian: instrucciones de la tarea, revisión de archivos y entrada de propuestas. Nunca
 * expone aprobar, aplicar ni revertir: esas decisiones son del humano (IDE, CLI o extensión).
 *
 * Sin dependencias: el protocolo que se usa aquí es pequeño y así la CLI se empaqueta en un archivo.
 * stdout es solo para el protocolo; todo lo demás va a stderr.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { loadProject } from '../core/config.js';
import { scanFile } from '../core/file-scan.js';
import { listPending, pendingPath, submitExternalProposal, taskBrief, type PendingRecord } from '../core/pipeline.js';
import type { GuardianProject, InputFile, Violation } from '../core/types.js';
import { addChatAgentNotice, findingsBlock, getChat, listChats } from '../core/chat.js';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_FILE = 400_000;

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, boolean>;
  run: (project: GuardianProject, args: Record<string, unknown>, client: string) => unknown;
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new ToolError(`Falta «${name}».`);
  return v;
};
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

class ToolError extends Error {}

function readProjectFile(project: GuardianProject, rel: string): string | undefined {
  const abs = resolve(project.root, rel);
  if (!abs.startsWith(resolve(project.root) + '/') || !existsSync(abs)) return undefined;
  const buf = readFileSync(abs);
  return buf.length > MAX_FILE ? undefined : buf.toString('utf8');
}

const violation = (v: Violation) => ({ code: v.code, message: v.message, ...(v.file ? { file: v.file } : {}), ...(v.line ? { line: v.line } : {}) });

const pendingSummary = (r: PendingRecord) => ({
  taskId: r.taskId,
  task: r.task.slice(0, 300),
  status: r.applied && !r.rolledBackAt ? 'applied' : r.status,
  approvalLevel: r.approvalLevel,
  files: r.proposal.changes.map((c) => `${c.action} ${c.file}`),
  createdAt: r.createdAt,
  ...(r.source ? { source: r.source } : {}),
});

export const TOOLS: Tool[] = [
  {
    name: 'guardian_brief',
    title: 'Instrucciones de Guardian para una tarea',
    description:
      'Llámala ANTES de escribir código. Devuelve las mismas instrucciones que recibe la IA de Guardian: controles de seguridad que aplican, reglas de negocio afectadas, arquitectura, diseño y el formato JSON obligatorio de la propuesta.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Lo que vas a hacer, en una o dos frases.' },
        files: { type: 'array', items: { type: 'string' }, description: 'Rutas relativas de los archivos que vas a tocar (opcional).' },
      },
      required: ['task'],
    },
    annotations: { readOnlyHint: true },
    run: (project, args) => {
      const files: InputFile[] = list(args.files)
        .slice(0, 12)
        .flatMap((path) => {
          const content = readProjectFile(project, path);
          return content === undefined ? [] : [{ path, content }];
        });
      return taskBrief(project, str(args.task, 'task'), files);
    },
  },
  {
    name: 'guardian_check',
    title: 'Revisar archivos con Guardian',
    description:
      'Revisa archivos con los controles de Guardian (secretos, rutas prohibidas, patrones inseguros, diseño). Pasa «content» para revisar un contenido antes de escribirlo; sin él se lee el archivo del proyecto.',
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path'] },
        },
      },
      required: ['files'],
    },
    annotations: { readOnlyHint: true },
    run: (project, args) => {
      const files = Array.isArray(args.files) ? (args.files as { path?: unknown; content?: unknown }[]) : [];
      if (!files.length) throw new ToolError('Indica al menos un archivo.');
      const results = files.slice(0, 50).map((f) => {
        const path = str(f.path, 'path');
        const content = typeof f.content === 'string' ? f.content : readProjectFile(project, path);
        const found = scanFile(path, content, project.policy, project.design);
        // Los archivos de Guardian (políticas, reglas) son del humano: solo se revisan por secretos.
        const vs = path.startsWith('.guardian/') ? found.filter((v) => v.code === 'secreto-detectado') : found;
        return { path, ok: vs.length === 0, violations: vs.map(violation) };
      });
      return { ok: results.every((r) => r.ok), files: results };
    },
  },
  {
    name: 'guardian_propose',
    title: 'Entregar una propuesta a Guardian',
    description:
      'Entrega tu cambio como propuesta (el JSON del formato de guardian_brief). Guardian la revisa con todos sus controles: si falla devuelve las violaciones para que corrijas y vuelvas a entregar; si pasa queda pendiente de la aprobación del humano. Tú no la aplicas.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'La tarea que resuelve la propuesta.' },
        proposal: { type: 'object', description: 'La propuesta: objeto JSON con plan, reasoning, businessImpact, rulesAffected, securityRisks, changes, tests, securityChecklist, requiresApproval.' },
      },
      required: ['task', 'proposal'],
    },
    run: (project, args, client) => {
      const raw = typeof args.proposal === 'string' ? args.proposal : JSON.stringify(args.proposal ?? null);
      const r = submitExternalProposal(project, str(args.task, 'task'), raw, `mcp:${client}`);
      if (r.status === 'rejected_by_guardian') {
        return { ...r, violations: r.violations.map(violation), next: 'Corrige cada violación y vuelve a llamar a guardian_propose con la propuesta completa.' };
      }
      return { ...r, next: 'Quedó pendiente de la aprobación del humano en Guardian. No escribas estos archivos tú: Guardian los aplica al aprobarse. Consulta el estado con guardian_status.' };
    },
  },
  {
    name: 'guardian_status',
    title: 'Estado de una propuesta',
    description: 'Estado de una propuesta entregada: pending (esperando al humano), approved, applied o rejected.',
    inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] },
    annotations: { readOnlyHint: true },
    run: (project, args) => {
      const id = str(args.taskId, 'taskId');
      let file: string;
      try {
        file = pendingPath(project.root, id);
      } catch {
        throw new ToolError('taskId inválido.');
      }
      if (!existsSync(file)) throw new ToolError('No existe una propuesta con ese id.');
      const r = JSON.parse(readFileSync(file, 'utf8')) as PendingRecord;
      return { ...pendingSummary(r), decidedAt: r.decidedAt, applied: r.applied ? { at: r.applied.at, files: r.applied.files } : undefined, rolledBackAt: r.rolledBackAt };
    },
  },
  {
    name: 'guardian_pending',
    title: 'Propuestas pendientes',
    description: 'Propuestas que esperan la decisión del humano o que están aprobadas sin aplicar.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: (project) => ({ pending: listPending(project.root).map(pendingSummary) }),
  },
  {
    name: 'guardian_conversation',
    title: 'Conversación del proyecto',
    description: 'La conversación actual del proyecto en Guardian (la misma que ve el humano en la app): últimos mensajes, tareas abiertas y hallazgos de la auditoría. Llámala al empezar para continuar donde se quedó.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', description: 'Mensajes a devolver (máx. 40).' } } },
    annotations: { readOnlyHint: true },
    run: (project, args) => {
      const last = listChats(project).find((c) => !c.title.startsWith('Equipo:')) ?? listChats(project)[0];
      const audit = findingsBlock(project.root).trim() || undefined;
      if (!last) return { conversation: null, audit, note: 'Aún no hay conversación en este proyecto: guardian_note crea una.' };
      const s = getChat(project, last.id);
      const n = Math.min(40, Math.max(1, Number(args.limit) || 15));
      const openTasks = s.messages.filter((m) => m.task && !['aplicada', 'rechazada'].includes(m.task.status)).map((m) => ({ title: m.task!.title, status: m.task!.status }));
      return {
        conversation: { id: s.id, title: s.title, updatedAt: s.updatedAt },
        messages: s.messages.slice(-n).map((m) => ({ role: m.role, by: m.agent?.name ?? (m.role === 'user' ? 'humano' : 'Guardian'), at: m.at, text: m.content.slice(0, 2000) })),
        openTasks,
        audit,
      };
    },
  },
  {
    name: 'guardian_note',
    title: 'Escribir en la conversación',
    description: 'Deja un mensaje en la conversación del proyecto en Guardian (avance, decisión, bloqueo con su motivo). El humano lo ve en la app y Guardian lo tiene en cuenta en la siguiente respuesta.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, conversationId: { type: 'string' } }, required: ['text'] },
    run: (project, args, client) => {
      const text = str(args.text, 'text');
      const chatId = typeof args.conversationId === 'string' ? args.conversationId : listChats(project).find((c) => !c.title.startsWith('Equipo:'))?.id;
      const name = /claude/i.test(client) ? 'Claude Code' : client || 'IA externa';
      const s = addChatAgentNotice(project, { chatId, agent: { id: `externo-${client}`, name, avatar: { breed: 'beagle', coat: 2, accessory: 'chip' } }, text, title: 'Conversación del proyecto' });
      return { conversationId: s.id, saved: true };
    },
  },
  {
    name: 'guardian_policy',
    title: 'Política del proyecto',
    description: 'Controles de seguridad activos, rutas prohibidas para la IA, rutas con aprobación reforzada y reglas de negocio del proyecto.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: (project) => ({
      controls: project.policy.securityControls.map((c) => ({ id: c.id, title: c.title, always: !!c.always, requirements: c.requirements })),
      forbiddenPaths: project.policy.forbiddenPaths,
      approvalRequiredPaths: project.policy.approvalRequiredPaths,
      rules: project.rules.map((r) => ({ id: r.id, title: r.title, criticality: r.criticality, paths: r.paths })),
    }),
  },
];

interface Rpc {
  jsonrpc: '2.0';
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

/** Atiende un mensaje JSON-RPC; devuelve la respuesta (o undefined si era una notificación). */
export function handleMessage(projectDir: string, msg: Rpc, state: { client: string; version: string }): Record<string, unknown> | undefined {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (msg.id === undefined || msg.id === null) return undefined; // notificaciones (initialized, cancelled…)
  switch (msg.method) {
    case 'initialize': {
      const asked = String(msg.params?.protocolVersion ?? '');
      const info = msg.params?.clientInfo as { name?: string } | undefined;
      state.client = (info?.name ?? 'cliente').replace(/[^\w.-]/g, '').slice(0, 40) || 'cliente';
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'guardian', title: 'Guardian', version: state.version },
        instructions:
          'Guardian controla lo que propone la IA. Antes de escribir código llama a guardian_brief; entrega los cambios con guardian_propose y corrige las violaciones que devuelva. El humano aprueba y aplica: no escribas tú los archivos de una propuesta.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS.map(({ run: _run, ...t }) => t) });
    case 'tools/call': {
      const name = String(msg.params?.name ?? '');
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return fail(-32602, `Herramienta desconocida: ${name}`);
      try {
        // Se recarga en cada llamada: las reglas y la política pueden cambiar mientras corre.
        const project = loadProject(projectDir);
        const out = tool.run(project, (msg.params?.arguments as Record<string, unknown>) ?? {}, state.client);
        const rejected = !!out && typeof out === 'object' && (out as { status?: string }).status === 'rejected_by_guardian';
        return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: rejected });
      } catch (e) {
        const text = e instanceof ToolError ? e.message : `Guardian no pudo completar ${name}: ${(e as Error).message}`;
        return reply({ content: [{ type: 'text', text }], isError: true });
      }
    }
    default:
      return fail(-32601, `Método no soportado: ${msg.method}`);
  }
}

export function serveMcp(projectDir: string, version: string): Promise<void> {
  loadProject(projectDir); // falla pronto si no hay proyecto con Guardian
  const state = { client: 'cliente', version };
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: Rpc;
    try {
      msg = JSON.parse(line) as Rpc;
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } })}\n`);
      return;
    }
    const out = handleMessage(projectDir, msg, state);
    if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
  });
  return new Promise((done) => rl.on('close', () => done()));
}
