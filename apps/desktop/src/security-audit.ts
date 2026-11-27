import { spawn, type ChildProcess } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  AuditLog,
  auditBaseDir,
  auditClaudeArgs,
  auditFile,
  auditPrompt,
  auditSummary,
  installAuditSkill,
  listAuditRuns,
  nextRunDir,
  readAuditRun,
  saveAuditSummary,
  type AuditProfile,
} from '@guardian/core';
import type { SecurityAuditStatusDto } from '@guardian/contracts';

/**
 * Ejecuta la auditoría de seguridad (skill de Cloudflare) con Claude Code en la computadora.
 * - Un proceso a la vez; se puede cancelar.
 * - Antes y después toma una huella del proyecto (tamaño y fecha de cada archivo): si algo
 *   cambió durante la auditoría, se avisa (la auditoría solo puede escribir en sus resultados).
 * - Al terminar guarda el resumen en .guardian/reports/ y un evento en la auditoría de Guardian.
 */

const MAX_MS = 4 * 60 * 60_000;
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.angular', 'coverage', '.next', 'release', '.turbo']);

let child: ChildProcess | undefined;
let state: SecurityAuditStatusDto = { running: false };
let onUpdate: (s: SecurityAuditStatusDto) => void = () => {};
let throttle: NodeJS.Timeout | undefined;

export function onAuditUpdate(cb: (s: SecurityAuditStatusDto) => void): void {
  onUpdate = cb;
}

function emit(now = false): void {
  if (now) {
    clearTimeout(throttle);
    throttle = undefined;
    onUpdate(state);
    return;
  }
  if (throttle) return;
  throttle = setTimeout(() => {
    throttle = undefined;
    onUpdate(state);
  }, 800);
}

export function auditStatus(): SecurityAuditStatusDto {
  return state;
}

/** Huella del proyecto: ruta → tamaño:fecha (sin dependencias ni compilados). */
function fingerprint(root: string, max = 20_000): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (out.size >= max || SKIP.has(n)) continue;
      const full = join(dir, n);
      try {
        const st = statSync(full);
        if (st.isDirectory()) walk(full);
        else out.set(relative(root, full), `${st.size}:${st.mtimeMs}`);
      } catch {
        /* archivo que desapareció */
      }
    }
  };
  walk(root);
  return out;
}

function changed(before: Map<string, string>, after: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [k, v] of after) if (before.get(k) !== v && !k.startsWith('.guardian/')) out.push(k);
  for (const k of before.keys()) if (!after.has(k) && !k.startsWith('.guardian/')) out.push(`${k} (eliminado)`);
  return out;
}

export function auditRuns(dataDir: string, root: string) {
  return listAuditRuns(auditBaseDir(dataDir, root)).map((r) => ({ ...r, dir: undefined, report: undefined }));
}

export function auditRun(dataDir: string, root: string, id: unknown) {
  if (typeof id !== 'string' || !/^run-\d+$/.test(id)) throw new Error('Ejecución inválida.');
  const r = readAuditRun(join(auditBaseDir(dataDir, root), id));
  return { ...r, dir: undefined };
}

export function startAudit(o: { dataDir: string; root: string; profile: unknown; model?: string }): SecurityAuditStatusDto {
  if (child) throw new Error('Ya hay una auditoría en curso.');
  // Las reglas de permisos de Claude Code se escriben con la ruta: sin espacios ni comillas.
  if (/[\s"'()*]/.test(o.root)) throw new Error('La ruta del proyecto tiene espacios o caracteres especiales: muévelo a una carpeta sin espacios para auditarlo con permisos acotados.');
  const profile: AuditProfile = o.profile === 'standard' || o.profile === 'deep' ? o.profile : 'quick';
  const skillDir = installAuditSkill(o.dataDir);
  const base = auditBaseDir(o.dataDir, o.root);
  const prior = listAuditRuns(base).map((r) => r.dir);
  const run = nextRunDir(base);
  const before = fingerprint(o.root);
  const args = auditClaudeArgs({ target: o.root, outputDir: run.dir, skillDir, model: o.model });
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ANTHROPIC_BASE_URL;
  const p = spawn('claude', args, { cwd: run.dir, env, stdio: ['pipe', 'pipe', 'pipe'] });
  child = p;
  state = { running: true, runId: run.id, profile, startedAt: new Date().toISOString(), agents: 0, tools: 0, phases: readAuditRun(run.dir).phases, lastAction: 'Claude Code arranca la auditoría…' };
  emit(true);
  const log = new AuditLog(auditFile(o.root));
  log.append('security.audit', `auditoria:${run.id}`, { action: 'iniciada', profile, runId: run.id });

  let pending = '';
  let stderr = '';
  let resultText = '';
  const timer = setTimeout(() => p.kill('SIGTERM'), MAX_MS);
  const phaseTimer = setInterval(() => {
    state = { ...state, phases: readAuditRun(run.dir).phases };
    emit();
  }, 10_000);

  p.stdout!.on('data', (d: Buffer) => {
    pending += d.toString();
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      let ev: { type?: string; subtype?: string; result?: string; message?: { content?: { type?: string; name?: string; input?: Record<string, unknown> }[] }; parent_tool_use_id?: string | null };
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (ev.type === 'assistant') {
        for (const c of ev.message?.content ?? []) {
          if (c.type !== 'tool_use') continue;
          state.tools = (state.tools ?? 0) + 1;
          if (c.name === 'Task' || c.name === 'Agent') {
            state.agents = (state.agents ?? 0) + 1;
            state.lastAction = `Agente: ${String(c.input?.description ?? c.input?.subagent_type ?? 'tarea')}`.slice(0, 160);
          } else if (!ev.parent_tool_use_id) {
            const target = String(c.input?.file_path ?? c.input?.pattern ?? c.input?.command ?? c.input?.path ?? '').replace(o.root, '').replace(run.dir, '[resultados]');
            state.lastAction = `${c.name}${target ? ` ${target}` : ''}`.slice(0, 160);
          }
        }
        emit();
      }
      if (ev.type === 'result') resultText = String(ev.result ?? ev.subtype ?? '');
    }
  });
  p.stderr!.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
  const finish = (code: number | null, err?: Error) => {
    clearTimeout(timer);
    clearInterval(phaseTimer);
    child = undefined;
    const r = readAuditRun(run.dir);
    const touched = changed(before, fingerprint(o.root));
    const cancelled = state.cancelled;
    let error: string | undefined;
    if (err) error = (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'Claude Code no está instalado (no se encontró el comando «claude»).' : err.message;
    else if (cancelled) error = 'Cancelada por ti.';
    else if (code !== 0 && r.status !== 'complete') error = /login|auth|credit|limit/i.test(stderr + resultText) ? `Claude Code no pudo continuar: ${(stderr || resultText).slice(-300)}` : `La auditoría terminó sin completarse (código ${code}).`;
    if (r.findings.length || r.status !== 'unknown') saveAuditSummary(o.root, auditSummary(r, touched));
    log.append('security.audit', `auditoria:${run.id}`, { action: 'terminada', runId: run.id, status: r.status, counts: r.counts, error, targetChanged: touched.slice(0, 20) });
    state = { running: false, runId: run.id, profile, startedAt: state.startedAt, finishedAt: new Date().toISOString(), agents: state.agents, tools: state.tools, phases: r.phases, error, targetChanged: touched.length ? touched.slice(0, 20) : undefined, lastAction: error ?? `Terminada: ${r.counts.confirmed} confirmado(s), ${r.counts.needsValidation} por validar.` };
    emit(true);
  };
  p.on('error', (e) => finish(null, e));
  p.on('close', (code) => finish(code));
  p.stdin!.end(auditPrompt({ target: o.root, outputDir: run.dir, skillDir, profile, priorRuns: prior }));
  return state;
}

export function cancelAudit(): SecurityAuditStatusDto {
  if (!child) return state;
  state = { ...state, cancelled: true, lastAction: 'Cancelando…' };
  child.kill('SIGTERM');
  setTimeout(() => child?.kill('SIGKILL'), 5000).unref();
  emit(true);
  return state;
}
