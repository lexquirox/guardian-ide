import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { GuardianProject } from '@guardian/core';
import { detectAiCli, finishAiSession, isGitRepo, recordAiSessionStart, shortCommand, snapshotTree, type AiTerminalSession } from '@guardian/core';

/**
 * Sesiones de IA dentro de la terminal de Guardian (claude, codex, gemini…).
 *
 * Cada 2 s mira qué procesos corren dentro de cada pestaña de la terminal. Cuando aparece una IA
 * de terminal, toma una foto del proyecto (sin tocar tu índice ni tus archivos) y lo registra;
 * cuando esa IA termina, compara, pasa la revisión de Guardian por lo que cambió y lo deja en la
 * auditoría y el historial. Si Guardian se cierra con una sesión abierta, la cierra igual.
 */

export interface AiSessionEvent {
  phase: 'start' | 'end';
  ptyId: string;
  sessionId: string;
  tool: string;
  files?: number;
  commits?: number;
  findings?: number;
  durationMs?: number;
}

interface Deps {
  /** Pestañas abiertas de la terminal: id, proceso de su shell y carpeta del proyecto. */
  listPtys(): { id: string; pid: number; cwd: string }[];
  loadProject(root: string): GuardianProject | null;
  notify(ev: AiSessionEvent): void;
  /** Para pruebas: lista de procesos (pid, ppid, comando). */
  processes?(): Promise<{ pid: number; ppid: number; command: string }[]>;
  intervalMs?: number;
}

interface Active extends AiTerminalSession {
  ptyId: string;
  pid: number;
}

function psList(): Promise<{ pid: number; ppid: number; command: string }[]> {
  return new Promise((resolve) =>
    execFile('ps', ['-A', '-o', 'pid=,ppid=,command='], { maxBuffer: 16 * 1024 * 1024, timeout: 5000 }, (err, out) => {
      if (err) return resolve([]);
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

  sessions(): { ptyId: string; tool: string; startedAt: string }[] {
    return [...this.active.values()].map((a) => ({ ptyId: a.ptyId, tool: a.tool.name, startedAt: a.startedAt }));
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    const ptys = this.deps.listPtys();
    if (!ptys.length && !this.active.size) return;
    this.busy = true;
    try {
      const procs = await (this.deps.processes ?? psList)();
      const children = new Map<number, { pid: number; command: string }[]>();
      for (const p of procs) {
        const list = children.get(p.ppid) ?? [];
        list.push({ pid: p.pid, command: p.command });
        children.set(p.ppid, list);
      }
      // La primera IA que corre dentro de cada pestaña (búsqueda en anchura desde su shell).
      const found = new Map<string, { pid: number; command: string; tool: { id: string; name: string } }>();
      for (const t of ptys) {
        const queue = [...(children.get(t.pid) ?? [])];
        for (let i = 0; i < queue.length && i < 500; i++) {
          const p = queue[i]!;
          const tool = detectAiCli(p.command);
          if (tool) {
            found.set(t.id, { ...p, tool });
            break;
          }
          queue.push(...(children.get(p.pid) ?? []));
        }
      }
      // Terminaron (o se cerró la pestaña, o cambió de IA).
      for (const [ptyId, a] of [...this.active]) {
        const now = found.get(ptyId);
        if (!now || now.pid !== a.pid) this.finish(ptyId);
      }
      // Empezaron.
      for (const t of ptys) {
        const f = found.get(t.id);
        if (f && !this.active.has(t.id) && t.cwd) this.begin(t.id, t.cwd, f);
      }
    } finally {
      this.busy = false;
    }
  }

  private begin(ptyId: string, root: string, f: { pid: number; command: string; tool: { id: string; name: string } }): void {
    let before = null;
    try {
      before = isGitRepo(root) ? snapshotTree(root) : null;
    } catch {
      before = null;
    }
    const s: Active = { id: `terminal-${f.tool.id}-${randomBytes(6).toString('hex')}`, tool: f.tool, root, command: shortCommand(f.command), startedAt: new Date().toISOString(), before, ptyId, pid: f.pid };
    this.active.set(ptyId, s);
    try {
      recordAiSessionStart(s);
    } catch {
      /* la auditoría no debe impedir trabajar */
    }
    this.deps.notify({ phase: 'start', ptyId, sessionId: s.id, tool: f.tool.name });
  }

  private finish(ptyId: string): void {
    const s = this.active.get(ptyId);
    if (!s) return;
    this.active.delete(ptyId);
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
    });
  }

  /** Al cerrar Guardian: cierra y registra las sesiones abiertas. */
  finishAll(): void {
    for (const id of [...this.active.keys()]) this.finish(id);
  }
}
