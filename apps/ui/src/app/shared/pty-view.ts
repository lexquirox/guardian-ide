import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { RouterLink } from '@angular/router';
import { GuardianClient } from '../core/guardian-client';
import { TerminalSession } from '../core/terminal-session';

/**
 * Una pestaña de terminal real (xterm + pty): tu shell, con colores, programas interactivos y sudo.
 * Pegar o arrastrar una imagen la guarda en una carpeta temporal y escribe su ruta en la línea,
 * para dársela a la IA de la terminal (p. ej. Claude Code) o a un comando.
 */
@Component({
  selector: 'app-pty-view',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="host" #host (paste)="onPaste($event)" (dragover)="$event.preventDefault()" (drop)="onDrop($event)"></div>
    @if (note()) { <p class="note" role="status">{{ note() }}</p> }
    @if (ai(); as a) {
      <p class="ai" [class.ai--bad]="a.findings" role="status">
        <span class="ai__dot" [class.ai__dot--live]="a.live" aria-hidden="true"></span>
        @if (a.live) {
          @if (a.paths?.length) {
            <span [title]="a.paths!.join('\n')">{{ a.tool }} lleva {{ a.files }} archivo(s) cambiado(s): {{ a.paths!.slice(0, 3).join(', ') }}@if (a.paths!.length > 3) { y {{ a.paths!.length - 3 }} más}</span>
          } @else {
            <span>Guardian registra esta sesión de {{ a.tool }}: lo que cambie quedará en el historial.</span>
          }
        } @else {
          <span>Sesión de {{ a.tool }} registrada: {{ a.files }} archivo(s) · {{ a.commits }} commit(s)@if (a.findings) { · {{ a.findings }} problema(s)}</span>
          <a routerLink="/historial">Ver en el historial</a>
          <button type="button" class="ai__close" aria-label="Cerrar" (click)="ai.set(undefined)">×</button>
        }
      </p>
    }
  `,
  styles: `
    :host { display: block; position: relative; height: 100%; min-height: 0; }
    .host { position: absolute; inset: 0; padding: var(--space-2) 0 0 var(--space-3); box-sizing: border-box; }
    .ai { position: absolute; top: var(--space-2); right: var(--space-3); z-index: 2; display: flex; align-items: center; gap: var(--space-2); max-width: min(560px, 90%); margin: 0; padding: var(--space-1) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-xs); color: var(--color-text-muted); }
    .ai--bad { border-color: var(--color-danger); }
    .ai a { color: var(--color-primary); white-space: nowrap; }
    .ai__dot { width: 8px; height: 8px; flex: none; border-radius: var(--radius-full); background: var(--color-success); }
    .ai__dot--live { animation: ai-pulse 1.6s ease-in-out infinite; }
    .ai--bad .ai__dot { background: var(--color-danger); }
    .ai__close { border: 0; background: none; color: inherit; font-size: var(--font-sm); cursor: pointer; padding: 0 var(--space-1); }
    @keyframes ai-pulse { 50% { opacity: 0.35; } }
    @media (prefers-reduced-motion: reduce) { .ai__dot--live { animation: none; } }
    .note { position: absolute; right: var(--space-3); bottom: var(--space-2); margin: 0; padding: var(--space-1) var(--space-2); border-radius: var(--radius-md); background: var(--color-surface); border: 1px solid var(--color-border); font-size: var(--font-xs); color: var(--color-text-muted); }
  `,
})
export class PtyView {
  private readonly client = inject(GuardianClient);
  private readonly session = inject(TerminalSession);
  readonly id = input.required<string>();
  /** La pestaña está a la vista (al mostrarse se ajusta al tamaño). */
  readonly visible = input(true);
  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
  protected readonly note = signal('');
  /** Sesión de IA (claude, codex…) que Guardian registra en esta pestaña. */
  protected readonly ai = signal<{ tool: string; live: boolean; files?: number; commits?: number; findings?: number; paths?: string[] } | undefined>(undefined);
  private term?: Terminal;
  private fit?: FitAddon;
  private started = false;

  constructor() {
    const destroy = inject(DestroyRef);
    afterNextRender(() => {
      const el = this.host().nativeElement;
      const css = getComputedStyle(document.documentElement);
      const v = (name: string) => css.getPropertyValue(name).trim() || undefined;
      const fit = new FitAddon();
      // La pantalla vive en el servicio: si ya existía (volviste de otra sección) se engancha tal cual.
      const { term } = this.session.attachPty(this.id(), el, () => {
        const t = new Terminal({
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, "JetBrains Mono", monospace',
          fontSize: 13,
          lineHeight: 1.25,
          cursorBlink: true,
          allowProposedApi: false,
          scrollback: 10000,
          macOptionIsMeta: true,
          theme: {
            background: v('--color-surface-alt'),
            foreground: v('--color-text'),
            cursor: v('--color-primary'),
            selectionBackground: v('--color-primary-soft'),
          },
        });
        t.loadAddon(new WebLinksAddon((_e, url) => window.open(url, '_blank', 'noopener')));
        return t;
      }) as { term: Terminal; fresh: boolean };
      term.loadAddon(fit);
      this.term = term;
      this.fit = fit;
      const ro = new ResizeObserver(() => this.refit());
      ro.observe(el);
      this.refit();
      if (this.session.ptyStarted.has(this.id())) {
        this.started = true;
        this.client.pty.resize(this.id(), term.cols, term.rows);
      } else {
        this.session.ptyStarted.add(this.id());
        void this.client.pty
          .create(this.id(), term.cols, term.rows)
          .then(() => (this.started = true))
          .catch((e: Error) => {
            this.session.ptyStarted.delete(this.id());
            term.write(`\x1b[31m${e.message}\x1b[0m\r\n`);
          });
      }
      if (this.visible()) term.focus();
      const offAi = window.guardian?.onAiSession?.((ev) => {
        if (ev.ptyId !== this.id()) return;
        this.ai.set(
          ev.phase === 'start'
            ? { tool: ev.tool, live: true }
            : ev.phase === 'progress'
              ? { tool: ev.tool, live: true, files: ev.files ?? 0, paths: ev.paths ?? [] }
              : { tool: ev.tool, live: false, files: ev.files ?? 0, commits: ev.commits ?? 0, findings: ev.findings ?? 0, paths: ev.paths ?? [] },
        );
      });
      void window.guardian?.aiSessions?.().then((list) => {
        const mine = list.find((x) => x.ptyId === this.id());
        if (mine && !this.ai()) this.ai.set({ tool: mine.tool, live: true });
      });
      destroy.onDestroy(() => {
        offAi?.();
        ro.disconnect();
        fit.dispose();
        // No se cierra: la pantalla y el proceso siguen vivos hasta que cierres la pestaña.
        this.session.detachPty(this.id());
      });
    });
    effect(() => {
      if (this.visible())
        untracked(() =>
          requestAnimationFrame(() => {
            this.refit();
            this.term?.focus();
          }),
        );
    });
  }

  private refit(): void {
    const el = this.host()?.nativeElement;
    if (!this.fit || !el || !el.offsetWidth || !el.offsetHeight) return;
    try {
      this.fit.fit();
    } catch {
      /* aún sin tamaño */
    }
  }

  private type(text: string): void {
    if (this.started) this.client.pty.write(this.id(), text);
    this.term?.focus();
  }

  private flash(msg: string): void {
    this.note.set(msg);
    setTimeout(() => this.note.set(''), 3500);
  }

  private static quote(p: string): string {
    return /^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`;
  }

  /** Pegar una captura: se guarda como archivo y se escribe su ruta (la IA de la terminal la puede leer). */
  protected onPaste(ev: ClipboardEvent): void {
    const item = [...(ev.clipboardData?.items ?? [])].find((i) => i.kind === 'file' && /^image\/(png|jpeg|gif|webp)$/.test(i.type));
    const file = item?.getAsFile();
    if (!file) return;
    ev.preventDefault();
    ev.stopPropagation();
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = String(reader.result).split(',')[1] ?? '';
      void this.client.pty
        .pasteImage(base64, file.type)
        .then((path) => {
          this.type(PtyView.quote(path) + ' ');
          this.flash('Imagen guardada: se escribió su ruta en la terminal.');
        })
        .catch((e: Error) => this.flash(e.message));
    };
    reader.readAsDataURL(file);
  }

  /** Arrastrar archivos o fotos: se escribe su ruta. */
  protected onDrop(ev: DragEvent): void {
    const files = [...(ev.dataTransfer?.files ?? [])];
    if (!files.length) return;
    ev.preventDefault();
    const paths = files.map((f) => this.client.pty.pathForFile(f)).filter(Boolean);
    if (paths.length) this.type(paths.map(PtyView.quote).join(' ') + ' ');
  }
}
