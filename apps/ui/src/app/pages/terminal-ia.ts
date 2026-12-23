import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, OnDestroy, OnInit, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';

interface AiSession {
  ptyId: string;
  sessionId: string;
  tool: string;
  startedAt: string;
}

/**
 * Teléfono: seguir la IA que trabaja en la terminal de la computadora (claude, codex…) y darle
 * indicaciones. Se ve su pantalla tal cual (se actualiza cada 2 s) y se le puede escribir o
 * responder sus menús (flechas, Enter, Esc, 1/2/3). Solo funciona mientras la IA está corriendo:
 * nunca da acceso a una consola suelta. Cada mensaje queda en la auditoría del proyecto.
 */
@Component({
  selector: 'app-terminal-ia',
  imports: [FormsModule, Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="screen">
      <header class="bar">
        <a class="bar__back" routerLink="/chat" aria-label="Volver al chat"><app-icon name="back" [size]="20" /></a>
        <div class="bar__who">
          <strong>Terminal · {{ current()?.tool ?? 'IA' }}</strong>
          <span class="bar__state" [class.is-off]="!current()">
            <span class="dot" aria-hidden="true"></span>{{ current() ? 'Trabajando en tu computadora' : 'Sin sesión activa' }}
          </span>
        </div>
        @if (sessions().length > 1) {
          <select class="pick" [ngModel]="current()?.ptyId" (ngModelChange)="pick($event)" aria-label="Elegir sesión">
            @for (s of sessions(); track s.ptyId) { <option [value]="s.ptyId" data-no-i18n>{{ s.tool }} · {{ time(s.startedAt) }}</option> }
          </select>
        }
      </header>

      @if (!current()) {
        <div class="empty">
          <app-icon name="terminal" [size]="32" />
          <p>No hay ninguna IA trabajando ahora en la terminal de Guardian.</p>
          <p class="muted">Abre la terminal en Archivos y escribe <code>claude</code> (u otra IA). Aparecerá aquí para que la sigas y le des indicaciones.</p>
          <a class="btn" routerLink="/chat">Volver al chat</a>
        </div>
      } @else {
        <pre #out class="out" data-no-i18n aria-live="off" aria-label="Pantalla de la terminal">{{ screen() }}</pre>
        @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
        <div class="keys" role="group" aria-label="Teclas rápidas">
          @for (k of keys; track k.key) {
            <button type="button" class="key" [disabled]="sending()" (click)="press(k.key)" [attr.aria-label]="k.label" [title]="k.label">{{ k.text }}</button>
          }
        </div>
        <form class="send" (submit)="$event.preventDefault(); send()">
          <textarea
            [(ngModel)]="text"
            name="text"
            rows="2"
            maxlength="4000"
            placeholder="Escribe una indicación para la IA…"
            (keydown.enter)="onEnter($event)"
          ></textarea>
          <button type="submit" class="btn btn--primary" [disabled]="sending() || !text.trim()" aria-label="Enviar">
            <app-icon name="arrow" [size]="18" />
          </button>
        </form>
        <p class="note">Lo que envíes llega a la terminal de tu computadora y queda en la auditoría.</p>
      }
    </div>
  `,
  styles: `
    :host { display: block; height: 100dvh; background: var(--color-surface); }
    .screen { display: flex; flex-direction: column; height: 100%; }
    .bar {
      display: flex; align-items: center; gap: var(--space-2); flex: none;
      padding: calc(var(--space-2) + env(safe-area-inset-top)) var(--space-3) var(--space-2);
      border-bottom: 1px solid var(--color-border);
    }
    .bar__back { display: grid; place-items: center; width: 38px; height: 38px; border-radius: var(--radius-full); color: var(--color-text); }
    .bar__who { flex: 1; min-width: 0; display: grid; font-size: var(--font-sm); }
    .bar__state { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-text-muted); font-size: var(--font-xs); }
    .dot { width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--color-success); }
    .is-off .dot { background: var(--color-text-muted); }
    .pick { max-width: 40%; font: inherit; font-size: var(--font-xs); padding: var(--space-1); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); }
    .out {
      flex: 1; min-height: 0; margin: 0; overflow: auto; padding: var(--space-3);
      background: var(--color-surface-alt); color: var(--color-text);
      font-family: var(--font-mono, ui-monospace, monospace); font-size: 11px; line-height: 1.35;
      white-space: pre-wrap; word-break: break-word;
    }
    .keys { display: flex; gap: var(--space-1); overflow-x: auto; padding: var(--space-2) var(--space-3) 0; flex: none; }
    .key { flex: none; min-width: 40px; height: 34px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); }
    .key:active { background: var(--color-surface-alt); }
    .send { display: flex; gap: var(--space-2); align-items: flex-end; padding: var(--space-2) var(--space-3) 0; flex: none; }
    .send textarea { flex: 1; resize: none; font: inherit; font-size: var(--font-sm); padding: var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-text); }
    .btn { display: inline-grid; place-items: center; min-height: 40px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-text); text-decoration: none; font: inherit; }
    .btn--primary { background: var(--color-primary); border-color: var(--color-primary); color: var(--color-on-primary); }
    .btn:disabled { opacity: 0.5; }
    .note { margin: 0; padding: var(--space-1) var(--space-3) calc(var(--space-2) + env(safe-area-inset-bottom)); color: var(--color-text-muted); font-size: var(--font-xs); }
    .err { margin: 0; padding: var(--space-2) var(--space-3); background: var(--color-danger-soft); font-size: var(--font-sm); }
    .empty { flex: 1; display: grid; place-content: center; justify-items: center; gap: var(--space-2); padding: var(--space-5); text-align: center; color: var(--color-text); }
    .muted { color: var(--color-text-muted); font-size: var(--font-sm); }
  `,
})
export class TerminalIa implements OnInit, OnDestroy {
  private readonly client = inject(GuardianClient);
  private readonly route = inject(ActivatedRoute);
  private readonly out = viewChild<ElementRef<HTMLPreElement>>('out');

  protected readonly sessions = signal<AiSession[]>([]);
  private readonly chosen = signal<string | null>(null);
  protected readonly current = computed(() => this.sessions().find((s) => s.ptyId === this.chosen()) ?? this.sessions()[0] ?? null);
  protected readonly screen = signal('');
  protected readonly sending = signal(false);
  protected readonly error = signal('');
  protected text = '';

  protected readonly keys = [
    { key: 'enter', text: '⏎', label: 'Enter' },
    { key: 'esc', text: 'Esc', label: 'Escape (detener o cancelar)' },
    { key: 'up', text: '↑', label: 'Arriba' },
    { key: 'down', text: '↓', label: 'Abajo' },
    { key: '1', text: '1', label: 'Opción 1' },
    { key: '2', text: '2', label: 'Opción 2' },
    { key: '3', text: '3', label: 'Opción 3' },
    { key: 'shift-tab', text: '⇧⇥', label: 'Cambiar modo (Shift+Tab)' },
    { key: 'tab', text: '⇥', label: 'Tab' },
  ];

  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = false;

  ngOnInit(): void {
    this.chosen.set(this.route.snapshot.queryParamMap.get('pty'));
    void this.tick();
    this.timer = setInterval(() => void this.tick(), 2000);
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
  }

  protected pick(id: string): void {
    this.chosen.set(id);
    void this.tick();
  }

  protected time(iso: string): string {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  protected onEnter(e: Event): void {
    const k = e as KeyboardEvent;
    if (k.shiftKey) return;
    k.preventDefault();
    void this.send();
  }

  protected async send(): Promise<void> {
    const s = this.current();
    const text = this.text.trim();
    if (!s || !text) return;
    await this.run(() => this.client.terminalAiSend(s.ptyId, { text }));
    this.text = '';
  }

  protected async press(key: string): Promise<void> {
    const s = this.current();
    if (s) await this.run(() => this.client.terminalAiSend(s.ptyId, { key }));
  }

  private async run(fn: () => Promise<unknown>): Promise<void> {
    this.sending.set(true);
    this.error.set('');
    try {
      await fn();
      setTimeout(() => void this.tick(), 500);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.sending.set(false);
    }
  }

  private async tick(): Promise<void> {
    if (this.busy || document.hidden) return;
    this.busy = true;
    try {
      this.sessions.set(await this.client.terminalAiList());
      const s = this.current();
      if (!s) {
        this.screen.set('');
        return;
      }
      const el = this.out()?.nativeElement;
      const atBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      const r = await this.client.terminalAiScreen(s.ptyId, 160);
      this.screen.set(r.lines.join('\n'));
      this.error.set('');
      if (atBottom) requestAnimationFrame(() => { const o = this.out()?.nativeElement; if (o) o.scrollTop = o.scrollHeight; });
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy = false;
    }
  }
}
