import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { GuardianClient, type TermEventDto } from './guardian-client';

/** Lo que el servicio usa de una pantalla xterm (sin importar xterm aquí). */
export interface PtyTerminal {
  open(el: HTMLElement): void;
  write(data: string): void;
  dispose(): void;
  onData(cb: (d: string) => void): unknown;
  onResize(cb: (s: { cols: number; rows: number }) => void): unknown;
}

export type BlockStatus = 'running' | 'ok' | 'error' | 'blocked' | 'denied' | 'info';

export interface TermBlock {
  key: number;
  procId?: string;
  command: string;
  cwd: string;
  admin: boolean;
  status: BlockStatus;
  out: string;
  reasons?: string[];
  warnings?: string[];
  code?: number | null;
  durationMs?: number;
  note?: string;
  at: number;
}

const MAX_BLOCKS = 60;
const MAX_OUT = 300_000;
const MAX_HISTORY = 100;

function readHistory(key: string): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-MAX_HISTORY) : [];
  } catch {
    return [];
  }
}

/**
 * Estado de la terminal de Guardian (bloques, carpeta actual, historial).
 * Vive fuera del componente para no perder la salida al cambiar de pantalla.
 * Ningún comando se ejecuta sin el permiso nativo que muestra el escritorio.
 */
export interface AiTabInfo {
  sessionId: string;
  tool: string;
  live: boolean;
  files: number;
  paths: string[];
  commits?: number;
  findings?: number;
}

@Injectable({ providedIn: 'root' })
export class TerminalSession {
  private readonly client = inject(GuardianClient);
  readonly available = this.client.isDesktop;

  readonly open = signal(false);
  readonly maximized = signal(false);
  readonly blocks = signal<TermBlock[]>([]);
  readonly cwd = signal('');
  readonly adminNext = signal(false);
  /** Comando sugerido (Ejecutar, chat…) que espera en la línea: NO se ejecuta solo. */
  readonly prefill = signal<{ command: string; admin: boolean; at: number } | undefined>(undefined);
  readonly history = signal<string[]>([]);
  readonly running = computed(() => this.blocks().filter((b) => b.status === 'running').length);
  readonly waiting = signal(false);

  // ── Pestañas: «Local» son terminales reales (tu shell); «Guardian» revisa cada comando. ──
  readonly ptyReady = signal(false);
  readonly tabs = signal<{ id: string; kind: 'shell' | 'guardian'; title: string }[]>([{ id: 'guardian', kind: 'guardian', title: 'Guardian' }]);
  readonly active = signal('guardian');
  private readonly ptyHandlers = new Map<string, (ev: { type: 'data'; data: string } | { type: 'exit'; code: number }) => void>();
  /** Salida de cada terminal real: se repite al volver a la sección (el proceso sigue vivo). */
  private readonly ptyBuffers = new Map<string, string>();
  /** Terminales ya creadas en el escritorio: al volver no se crea otra. */
  readonly ptyStarted = new Set<string>();
  /**
   * Pantalla (xterm) de cada pestaña, VIVA aunque cambies de sección: al salir se desengancha del
   * DOM y al volver se engancha tal cual (historial, colores y el estado exacto de programas a
   * pantalla completa como Claude Code). Solo se destruye al cerrar la pestaña o cambiar de proyecto.
   */
  private readonly views = new Map<string, { term: PtyTerminal; el: HTMLDivElement }>();

  /** Engancha la pantalla de la pestaña en `host` (la crea la primera vez con `make`). */
  attachPty(id: string, host: HTMLElement, make: () => PtyTerminal): { term: PtyTerminal; fresh: boolean } {
    const v = this.views.get(id);
    if (v) {
      host.appendChild(v.el);
      return { term: v.term, fresh: false };
    }
    const el = document.createElement('div');
    el.className = 'pty-surface';
    el.style.cssText = 'position:relative;width:100%;height:100%';
    host.appendChild(el);
    const term = make();
    term.open(el);
    // Lo que salió antes de que existiera la pantalla (p. ej. al abrir la pestaña).
    const prev = this.ptyBuffers.get(id);
    if (prev) term.write(prev);
    this.ptyBuffers.delete(id);
    term.onData((d) => this.client.pty.write(id, d));
    term.onResize(({ cols, rows }) => this.client.pty.resize(id, cols, rows));
    this.views.set(id, { term, el });
    return { term, fresh: true };
  }

  /** La sección se cerró: la pantalla sigue viva, solo sale del DOM. */
  detachPty(id: string): void {
    this.views.get(id)?.el.remove();
  }

  private disposePty(id: string): void {
    const v = this.views.get(id);
    if (!v) return;
    v.el.remove();
    try {
      v.term.dispose();
    } catch {
      /* ya cerrada */
    }
    this.views.delete(id);
  }

  ptyBuffer(id: string): string {
    return this.ptyBuffers.get(id) ?? '';
  }

  private bufferPty(id: string, ev: { type: 'data'; data: string } | { type: 'exit'; code: number }): void {
    const add = ev.type === 'data' ? ev.data : `\r\n\x1b[2m[El proceso terminó (${ev.code}). Cierra la pestaña o abre una nueva con +]\x1b[0m\r\n`;
    // Con pantalla viva, la salida va directo a ella (también mientras estás en otra sección).
    const view = this.views.get(id);
    if (view) {
      view.term.write(add);
      return;
    }
    const next = (this.ptyBuffers.get(id) ?? '') + add;
    this.ptyBuffers.set(id, next.length > 400_000 ? next.slice(-300_000) : next);
  }

  addShell(): void {
    const n = this.tabs().filter((t) => t.kind === 'shell').length;
    const id = `sh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.tabs.update((list) => [...list, { id, kind: 'shell', title: n ? `Local (${n + 1})` : 'Local' }]);
    this.active.set(id);
    this.open.set(true);
  }

  closeTab(id: string): void {
    const t = this.tabs().find((x) => x.id === id);
    if (!t || t.kind === 'guardian') return;
    void this.client.pty.kill(id);
    this.disposePty(id);
    this.ptyHandlers.delete(id);
    this.ptyBuffers.delete(id);
    this.ptyStarted.delete(id);
    const rest = this.tabs().filter((x) => x.id !== id);
    this.tabs.set(rest);
    if (this.active() === id) this.active.set(rest.filter((x) => x.kind === 'shell').at(-1)?.id ?? 'guardian');
  }

  /** La vista de cada pestaña se suscribe a su salida. */
  onPty(id: string, fn: (ev: { type: 'data'; data: string } | { type: 'exit'; code: number }) => void): () => void {
    this.ptyHandlers.set(id, fn);
    return () => this.ptyHandlers.delete(id);
  }

  private seq = 0;
  private historyKey = 'guardian.term.history';

  constructor() {
    if (!this.available) return;
    this.client.terminal.onEvent((ev) => this.onEvent(ev));
    void this.client.pty.available().then((ok) => {
      this.ptyReady.set(ok);
      if (ok) {
        window.guardian?.onAiSession?.((ev) => {
          this.aiLive.update((list) => (ev.phase === 'end' ? list.filter((x) => x.ptyId !== ev.ptyId) : [...list.filter((x) => x.ptyId !== ev.ptyId), { ptyId: ev.ptyId, tool: ev.tool }]));
          this.aiInfo.update((m) => ({
            ...m,
            [ev.ptyId]:
              ev.phase === 'start'
                ? { sessionId: ev.sessionId, tool: ev.tool, live: true, files: 0, paths: [] }
                : ev.phase === 'progress'
                  ? { sessionId: ev.sessionId, tool: ev.tool, live: true, files: ev.files ?? 0, paths: ev.paths ?? [] }
                  : { sessionId: ev.sessionId, tool: ev.tool, live: false, files: ev.files ?? 0, paths: ev.paths ?? [], commits: ev.commits ?? 0, findings: ev.findings ?? 0 },
          }));
        });
        void window.guardian?.aiSessions?.().then((list) => {
          this.aiLive.set(list.map((x) => ({ ptyId: x.ptyId, tool: x.tool })));
          this.aiInfo.update((m) => {
            const next = { ...m };
            for (const x of list) next[x.ptyId] ??= { sessionId: x.sessionId ?? '', tool: x.tool, live: true, files: 0, paths: [] };
            return next;
          });
        });
        this.client.pty.onEvent((ev) => {
          this.bufferPty(ev.id, ev);
          this.ptyHandlers.get(ev.id)?.(ev);
        });
        if (!this.tabs().some((t) => t.kind === 'shell')) {
          this.addShell();
          this.open.set(false);
        }
      }
    });
    // Al cambiar de proyecto: el escritorio detiene los procesos; aquí se limpia.
    effect(() => {
      this.client.projectVersion();
      const path = this.client.project().path ?? '';
      // Solo al cambiar DE VERDAD de proyecto. Releer el mismo proyecto (pasa al navegar entre
      // secciones) no debe cerrar las terminales ni dejar a Claude corriendo sin pestaña.
      // Se compara solo la carpeta: el aviso «proyecto actualizado» llega también al releer el mismo.
      const key = path;
      if (!key || key === this.projectKey) return;
      this.projectKey = key;
      untracked(() => {
        this.historyKey = `guardian.term.history.${path}`;
        this.history.set(readHistory(this.historyKey));
        this.blocks.set([]);
        // Las terminales reales se cerraron con el proyecto anterior: se empieza con una «Local» nueva.
        if (this.ptyReady()) {
          for (const id of [...this.views.keys()]) this.disposePty(id);
          this.ptyHandlers.clear();
          this.ptyBuffers.clear();
          this.ptyStarted.clear();
          this.tabs.set([{ id: 'guardian', kind: 'guardian', title: 'Guardian' }]);
          const wasOpen = this.open();
          this.addShell();
          this.open.set(wasOpen);
        }
        this.cwd.set('');
      });
    });
  }

  private projectKey: string | undefined;

  /** IAs que trabajan ahora en alguna pestaña (claude, codex…): se avisa aunque estés en otra sección. */
  readonly aiLive = signal<{ ptyId: string; tool: string }[]>([]);
  /** Estado de la sesión de IA de cada pestaña: archivos que lleva cambiados y, al terminar, el resumen. */
  readonly aiInfo = signal<Record<string, AiTabInfo>>({});
  /** Pide al chat de Guardian que se abra en la sesión de la terminal (se cuenta cada pedido). */
  readonly chatRequest = signal(0);

  /** Últimas líneas que se ven en la terminal (sin colores), leídas de su pantalla viva. */
  screenOf(ptyId: string, lines = 60): string[] {
    const v = this.views.get(ptyId) as { term: { buffer?: { active: { length: number; getLine(i: number): { translateToString(trim?: boolean): string } | undefined } } } } | undefined;
    const buf = v?.term.buffer?.active;
    if (!buf) return [];
    const out: string[] = [];
    for (let i = Math.max(0, buf.length - lines); i < buf.length; i++) out.push(buf.getLine(i)?.translateToString(true) ?? '');
    while (out.length && !out[out.length - 1]!.trim()) out.pop();
    return out;
  }

  /** Le escribe a la IA de la terminal (como si lo tecleara): el texto y Enter por separado. */
  sendToAi(ptyId: string, text: string): void {
    const clean = text.replace(/\r\n?|\n/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!clean) return;
    this.client.pty.write(ptyId, clean);
    setTimeout(() => this.client.pty.write(ptyId, '\r'), 60);
  }

  /** Muestra la pestaña (la terminal está en Archivos). */
  showTab(id: string): void {
    // Si la pestaña no está en pantalla pero su proceso sigue vivo (p. ej. Claude), se recupera:
    // la pantalla se vuelve a enganchar a esa terminal en lugar de abrir una nueva.
    if (!this.tabs().some((t) => t.id === id)) {
      const n = this.tabs().filter((t) => t.kind === 'shell').length;
      this.tabs.update((list) => [...list, { id, kind: 'shell', title: n ? `Local (${n + 1})` : 'Local' }]);
      this.ptyStarted.add(id);
    }
    this.active.set(id);
    this.open.set(true);
  }

  toggle(): void {
    this.open.update((v) => !v);
  }

  /** Abre la terminal con un comando listo para revisar. La persona decide ejecutarlo. */
  suggest(command: string, admin = false): void {
    this.open.set(true);
    this.prefill.set({ command, admin, at: Date.now() });
  }

  clear(): void {
    this.blocks.update((list) => list.filter((b) => b.status === 'running'));
  }

  async run(raw: string, admin = this.adminNext()): Promise<void> {
    const command = raw.trim();
    if (!command || !this.available || this.waiting()) return;
    this.remember(command);
    const cwd = this.cwd();
    this.waiting.set(true);
    try {
      const r = await this.client.terminal.run(command, cwd, admin);
      switch (r.kind) {
        case 'clear':
          this.clear();
          break;
        case 'cd':
          this.cwd.set(r.cwd);
          break;
        case 'started':
          this.push({ procId: r.id, command: r.command, cwd, admin: r.admin, status: 'running', out: '', warnings: r.warnings });
          this.adminNext.set(false);
          break;
        case 'blocked':
          this.push({ command, cwd, admin, status: 'blocked', out: '', reasons: r.reasons });
          break;
        case 'denied':
          this.push({ command, cwd, admin, status: 'denied', out: '', note: 'No diste permiso: no se ejecutó nada.' });
          break;
        case 'error':
          this.push({ command, cwd, admin, status: 'error', out: '', note: r.message });
          break;
      }
    } catch (e) {
      this.push({ command, cwd, admin, status: 'error', out: '', note: e instanceof Error ? e.message : String(e) });
    } finally {
      this.waiting.set(false);
    }
  }

  /** Sigue un proceso que se arrancó desde otra pantalla (p. ej. un script de despliegue). */
  track(procId: string, command: string, where: string): void {
    this.push({ procId, command, cwd: where === '.' ? '' : where, admin: false, status: 'running', out: '' });
  }

  async input(block: TermBlock, text: string): Promise<void> {
    if (!block.procId) return;
    this.append(block.procId, `${text}\n`);
    const ok = await this.client.terminal.input(block.procId, text);
    if (!ok) this.append(block.procId, '(el proceso ya no acepta entrada)\n');
  }

  async kill(block: TermBlock): Promise<void> {
    if (block.procId) await this.client.terminal.kill(block.procId);
  }

  private push(b: Omit<TermBlock, 'key' | 'at'>): void {
    this.blocks.update((list) => [...list, { ...b, key: ++this.seq, at: Date.now() }].slice(-MAX_BLOCKS));
  }

  private append(procId: string, text: string): void {
    this.blocks.update((list) =>
      list.map((b) => {
        if (b.procId !== procId) return b;
        const out = b.out + text;
        return { ...b, out: out.length > MAX_OUT ? `… (salida anterior recortada)\n${out.slice(-MAX_OUT)}` : out };
      }),
    );
  }

  private onEvent(ev: TermEventDto): void {
    if (ev.type === 'data') {
      this.append(ev.id, ev.text);
      return;
    }
    this.blocks.update((list) =>
      list.map((b) => (b.procId === ev.id ? { ...b, status: ev.code === 0 ? 'ok' : 'error', code: ev.code, durationMs: ev.durationMs, note: ev.code === 0 ? undefined : ev.note } : b)),
    );
  }

  private remember(command: string): void {
    this.history.update((h) => [...h.filter((c) => c !== command), command].slice(-MAX_HISTORY));
    try {
      globalThis.localStorage?.setItem(this.historyKey, JSON.stringify(this.history()));
    } catch {
      /* sin almacenamiento: el historial dura la sesión */
    }
  }
}
