import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { GuardianProject } from '@guardian/core';
import { detectAiCli, diffSnapshots, finishAiSession, isGitRepo, recordAiSessionStart, shortCommand, snapshotTree, type AiTerminalSession } from '@guardian/core';

/**
 * Sesiones de IA dentro de la terminal de Guardian (claude, codex, gemini…).
 *
 * Cada 2 s mira qué procesos corren dentro de cada pestaña de la terminal. Cuando aparece una IA
 * de terminal, toma una foto del proyecto (sin tocar tu índice ni tus archivos) y lo registra;
 * cuando esa IA termina, compara, pasa la revisión de Guardian por lo que cambió y lo deja en la
 * auditoría y el historial. Si Guardian se cierra con una sesión abierta, la cierra igual.
 */

export interface AiSessionEvent {
  phase: 'start' | 'progress' | 'end';
  ptyId: string;
  sessionId: string;
  tool: string;
  files?: number;
  commits?: number;
  findings?: number;
  durationMs?: number;
  /** Archivos cambiados hasta ahora (en vivo y al terminar), para mostrarlos sin abrir el historial. */
  paths?: string[];
}

interface Deps {
  /** Pestañas abiertas de la terminal: id, proceso de su shell y carpeta del proyecto. */
  listPtys(): { id: string; pid: number; cwd: string }[];
  loadProject(root: string): GuardianProject | null;
  notify(ev: AiSessionEvent): void;
  /** Para pruebas: lista de procesos (pid, ppid, comando); `null` = no se pudo leer. */
  processes?(): Promise<{ pid: number; ppid: number; command: string }[] | null>;
  /** Cada cuánto se calcula el avance en vivo (por defecto 30 s). */
  progressMs?: number;
  /** Veces seguidas que la IA debe faltar para dar la sesión por terminada (por defecto 3, ~6 s). */
  missesToEnd?: number;
  intervalMs?: number;
}

interface Active extends AiTerminalSession {
  ptyId: string;
  pid: number;
  /** Revisiones seguidas en que la IA no apareció. */
  misses: number;
  /** Última vez que se calculó el avance en vivo. */
  progressAt: number;
  /** Firma del último avance enviado (para no repetir el mismo). */
  progressSig: string;
}

/** Lista de procesos, o `null` si `ps` falló o tardó: eso NO significa que la IA terminara. */
function psList(): Promise<{ pid: number; ppid: number; command: string }[] | null> {
  return new Promise((resolve) =>
    execFile('ps', ['-A', '-o', 'pid=,ppid=,command='], { maxBuffer: 32 * 1024 * 1024, timeout: 15_000 }, (err, out) => {
      if (err) return resolve(null);
      resolve(
        String(out)
          .split('\n')
          .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
          .filter((m): m is RegExpExecArray => !!m)
          .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] ?? '' })),
      );
    }),
  );
}

export class AiSessionWatcher {
  private readonly active = new Map<string, Active>();
  private timer: NodeJS.Timeout | undefined;
  private busy = false;

  constructor(private readonly deps: Deps) {}

  /** Arranca la vigilancia (no hace nada en Windows: allí no hay `ps`). */
  start(): void {
    if (this.timer || process.platform === 'win32') return;
    this.timer = setInterval(() => void this.tick(), this.deps.intervalMs ?? 2000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  sessions(): { ptyId: string; sessionId: string; tool: string; startedAt: string; root: string }[] {
    return [...this.active.values()].map((a) => ({ ptyId: a.ptyId, sessionId: a.id, tool: a.tool.name, startedAt: a.startedAt, root: a.root }));
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    const ptys = this.deps.listPtys();
    if (!ptys.length && !this.active.size) return;
    this.busy = true;
    try {
      const procs = await (this.deps.processes ?? psList)();
      // Sin lista de procesos no se decide nada: un `ps` lento no cierra sesiones.
      if (!procs || (!procs.length && this.active.size)) return;
      const children = new Map<number, { pid: number; command: string }[]>();
      for (const p of procs) {
        const list = children.get(p.ppid) ?? [];
        list.push({ pid: p.pid, command: p.command });
        children.set(p.ppid, list);
      }
      // La IA más cercana al shell de cada pestaña (búsqueda en anchura). Una misma IA (mismo pid)
      // cuenta una sola vez aunque varias pestañas la vean.
      const found = new Map<string, { pid: number; command: string; tool: { id: string; name: string }; ptyId: string; cwd: string }>();
      for (const t of ptys) {
        const queue = [...(children.get(t.pid) ?? [])];
        for (let i = 0; i < queue.length && i < 500; i++) {
          const p = queue[i]!;
          const tool = detectAiCli(p.command);
          if (tool) {
            const key = String(p.pid);
            if (!found.has(key)) found.set(key, { ...p, tool, ptyId: t.id, cwd: t.cwd });
            break;
          }
          queue.push(...(children.get(p.pid) ?? []));
        }
      }
      const alivePids = new Set(procs.map((p) => p.pid));
      // Terminaron: la IA ya no corre (se confirma varias veces seguidas antes de cerrar).
      for (const [key, a] of [...this.active]) {
        if (found.has(key) || alivePids.has(a.pid)) {
          a.misses = 0;
          continue;
        }
        if (++a.misses >= (this.deps.missesToEnd ?? 3)) this.finish(key);
      }
      // Empezaron (una sesión por proceso de IA).
      for (const [key, f] of found) if (!this.active.has(key) && f.cwd) this.begin(key, f);
      // Avance en vivo: qué archivos lleva cambiados cada IA (cada ~30 s, solo si cambió algo).
      const every = this.deps.progressMs ?? 30_000;
      for (const a of this.active.values()) {
        if (!a.before || Date.now() - a.progressAt < every) continue;
        a.progressAt = Date.now();
        try {
          const files = diffSnapshots(a.root, a.before, snapshotTree(a.root)).files;
          const sig = files.map((f) => `${f.action}:${f.path}:${f.added}:${f.removed}`).join('|');
          if (sig === a.progressSig) continue;
          a.progressSig = sig;
          this.deps.notify({ phase: 'progress', ptyId: a.ptyId, sessionId: a.id, tool: a.tool.name, files: files.length, paths: files.slice(0, 20).map((f) => f.path) });
        } catch {
          /* git ocupado: se intenta en la próxima vuelta */
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private begin(key: string, f: { pid: number; command: string; tool: { id: string; name: string }; ptyId: string; cwd: string }): void {
    const { ptyId, cwd: root } = f;
    let before = null;
    try {
      before = isGitRepo(root) ? snapshotTree(root) : null;
    } catch {
      before = null;
    }
    const s: Active = { id: `terminal-${f.tool.id}-${randomBytes(6).toString('hex')}`, tool: f.tool, root, command: shortCommand(f.command), startedAt: new Date().toISOString(), before, ptyId, pid: f.pid, misses: 0, progressAt: Date.now(), progressSig: '' };
    this.active.set(key, s);
    try {
      recordAiSessionStart(s);
    } catch {
      /* la auditoría no debe impedir trabajar */
    }
    this.deps.notify({ phase: 'start', ptyId, sessionId: s.id, tool: f.tool.name });
  }

  private finish(key: string): void {
    const s = this.active.get(key);
    if (!s) return;
    const ptyId = s.ptyId;
    this.active.delete(key);
    let project: GuardianProject | null = null;
    try {
      project = this.deps.loadProject(s.root);
    } catch {
      project = null;
    }
    const r = finishAiSession(s, project);
    this.deps.notify({
      phase: 'end',
      ptyId,
      sessionId: s.id,
      tool: s.tool.name,
      files: r.changes?.files.length ?? 0,
      commits: r.changes?.commits.length ?? 0,
      findings: r.violations.length,
      durationMs: r.durationMs,
      paths: (r.changes?.files ?? []).slice(0, 20).map((f) => f.path),
    });
  }

  /** Al cerrar Guardian: cierra y registra las sesiones abiertas. */
  finishAll(): void {
    for (const id of [...this.active.keys()]) this.finish(id);
  }
}
