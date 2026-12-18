import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { GuardianClient } from '../core/guardian-client';
import { TerminalSession } from '../core/terminal-session';

/**
 * Una pestaña de terminal real (xterm + pty): tu shell, con colores, programas interactivos y sudo.
 * Pegar o arrastrar una imagen la guarda en una carpeta temporal y escribe su ruta en la línea,
 * para dársela a la IA de la terminal (p. ej. Claude Code) o a un comando.
 */
@Component({
  selector: 'app-pty-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="host" #host (paste)="onPaste($event)" (dragover)="$event.preventDefault()" (drop)="onDrop($event)"></div>
    @if (note()) { <p class="note" role="status">{{ note() }}</p> }
  `,
  styles: `
    :host { display: block; position: relative; height: 100%; min-height: 0; }
    .host { position: absolute; inset: 0; padding: var(--space-2) 0 0 var(--space-3); }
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
  private term?: Terminal;
  private fit?: FitAddon;
  private started = false;

  constructor() {
    const destroy = inject(DestroyRef);
    afterNextRender(() => {
      const el = this.host().nativeElement;
      const css = getComputedStyle(document.documentElement);
      const v = (name: string) => css.getPropertyValue(name).trim() || undefined;
      const term = new Terminal({
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, "JetBrains Mono", monospace',
        fontSize: 13,
        lineHeight: 1.25,
        cursorBlink: true,
        allowProposedApi: false,
        scrollback: 5000,
        macOptionIsMeta: true,
        theme: {
          background: v('--color-surface-alt'),
          foreground: v('--color-text'),
          cursor: v('--color-primary'),
          selectionBackground: v('--color-primary-soft'),
        },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.loadAddon(new WebLinksAddon((_e, url) => window.open(url, '_blank', 'noopener')));
      term.open(el);
      this.term = term;
      this.fit = fit;
      // Al volver de otra sección: se repite lo que salió mientras tanto (el proceso siguió vivo).
      const prev = this.session.ptyBuffer(this.id());
      if (prev) term.write(prev);
      const off = this.session.onPty(this.id(), (ev) => {
        if (ev.type === 'data') term.write(ev.data);
        else term.write(`\r\n\x1b[2m[El proceso terminó (${ev.code}). Cierra la pestaña o abre una nueva con +]\x1b[0m\r\n`);
      });
      term.onData((d) => this.client.pty.write(this.id(), d));
      term.onResize(({ cols, rows }) => this.client.pty.resize(this.id(), cols, rows));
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
      destroy.onDestroy(() => {
        ro.disconnect();
        off();
        term.dispose();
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
