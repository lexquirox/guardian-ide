import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { GuardianClient } from '../core/guardian-client';
import { TerminalSession, type TermBlock } from '../core/terminal-session';
import { Router } from '@angular/router';
import { WorkContext } from '../core/work-context';
import { ansiToSegments, stripAnsi, type AnsiSegment } from './ansi';
import { Icon } from './icon';
import { PtyView } from './pty-view';

/**
 * Terminal moderna de Guardian (bloques: cada comando con su estado, salida y acciones).
 *
 * - Cada comando pasa por Guardian: bloquea secretos, scripts descargados a ciegas,
 *   borrados masivos y saltarse el hook; advierte de los riesgos.
 * - SIEMPRE pide tu permiso con un diálogo nativo antes de ejecutar (no hay "recordar").
 * - Con `sudo` (o el interruptor Admin) el sistema operativo pide la contraseña de
 *   administrador; Guardian no la ve ni la guarda.
 * - Todo queda en la auditoría. La salida llega con los secretos ya redactados.
 */
@Component({
  selector: 'app-terminal',
  imports: [Icon, PtyView],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="term" aria-label="Terminal de Guardian">
      <header class="term__bar">
        <span class="term__title"><app-icon name="terminal" [size]="16" /> Terminal</span>
        <nav class="tabs" role="tablist" aria-label="Pestañas de la terminal">
          @for (t of s.tabs(); track t.id) {
            <span class="tab" [class.tab--on]="s.active() === t.id">
              <button type="button" role="tab" [attr.aria-selected]="s.active() === t.id" (click)="s.active.set(t.id)" [title]="t.kind === 'guardian' ? 'Guardian revisa cada comando y te pide permiso' : 'Tu shell real: comandos interactivos y sudo'">
                @if (t.kind === 'guardian') { <app-icon name="shield" [size]="12" /> } {{ t.title }}
              </button>
              @if (t.kind === 'shell') { <button type="button" class="tab__x" (click)="s.closeTab(t.id)" [attr.aria-label]="'Cerrar ' + t.title">×</button> }
            </span>
          }
          @if (s.ptyReady()) { <button type="button" class="tab__add" (click)="s.addShell()" title="Nueva terminal (⌘T)" aria-label="Nueva terminal">+</button> }
        </nav>
        @if (s.active() === 'guardian') { <span class="term__cwd" title="Carpeta actual">{{ projectName() }}{{ s.cwd() ? '/' + s.cwd() : '' }}</span> }
        <span class="spacer"></span>
        @if (aiTab(); as a) {
          <span class="ai-wrap">
            <button type="button" class="ai-chip" [class.ai-chip--bad]="a.findings" [attr.aria-expanded]="aiOpen()" (click)="aiOpen.set(!aiOpen())"
              [title]="a.live ? 'Guardian registra esta sesión: clic para ver los archivos' : 'Sesión registrada: clic para ver el resumen'">
              <span class="ai-chip__dot" [class.ai-chip__dot--live]="a.live" aria-hidden="true"></span>
              {{ a.tool }} · {{ a.files }} archivo(s)@if (a.findings) { · {{ a.findings }} problema(s)}
            </button>
            @if (aiOpen()) {
              <div class="ai-pop" role="dialog" aria-label="Archivos de la sesión">
                <p class="ai-pop__head">
                  <strong>{{ a.live ? a.tool + ' trabajando' : 'Sesión de ' + a.tool + ' terminada' }}</strong>
                  <span class="muted">{{ a.files }} archivo(s)@if (!a.live) { · {{ a.commits ?? 0 }} commit(s)}</span>
                </p>
                @if (a.paths.length) {
                  <ul class="ai-pop__list">
                    @for (p of a.paths; track p) { <li><button type="button" (click)="openFile(p)" [title]="'Abrir ' + p">{{ p }}</button></li> }
                  </ul>
                  @if (a.files > a.paths.length) { <p class="muted ai-pop__more">y {{ a.files - a.paths.length }} más (todos quedan en el historial)</p> }
                } @else {
                  <p class="muted">Aún no cambió archivos. Lo que cambie quedará en el historial.</p>
                }
                <div class="ai-pop__actions">
                  <button type="button" class="ai-pop__btn" (click)="toChat()">Seguir en el chat</button>
                  <button type="button" class="ai-pop__btn" (click)="toHistory()">Historial</button>
                </div>
              </div>
            }
          </span>
        }
        @if (s.running()) { <span class="pill pill--run"><span class="dot"></span>{{ s.running() }} en marcha</span> }
        <button type="button" class="icon-btn" (click)="s.clear()" title="Limpiar (Ctrl+L)" aria-label="Limpiar la terminal"><app-icon name="trash" [size]="15" /></button>
        <button type="button" class="icon-btn" (click)="s.maximized.set(!s.maximized())" [title]="s.maximized() ? 'Restaurar' : 'Maximizar'" [attr.aria-label]="s.maximized() ? 'Restaurar' : 'Maximizar'"><app-icon name="expand" [size]="15" /></button>
        <button type="button" class="icon-btn" (click)="s.open.set(false)" title="Cerrar (Ctrl+\`)" aria-label="Cerrar la terminal"><app-icon name="x" [size]="15" /></button>
      </header>

      @if (!s.available) {
        <p class="term__empty">La terminal está disponible en la app de escritorio de Guardian.</p>
      } @else {
        @for (t of s.tabs(); track t.id) {
          @if (t.kind === 'shell') {
            <app-pty-view class="pty" [class.pty--hidden]="s.active() !== t.id" [id]="t.id" [visible]="s.open() && s.active() === t.id" />
          }
        }
      }
      @if (s.available && s.active() === 'guardian') {
        <div class="term__body" #scroller (click)="focusInput($event)">
          @if (!s.blocks().length) {
            <div class="term__hello">
              <p><strong>Terminal protegida por Guardian.</strong> Cada comando se revisa contra tu política y se ejecuta solo si lo permites en el diálogo del sistema.</p>
              <p class="muted">Para acciones de administrador escribe <code>sudo …</code> o activa <b>Admin</b>: tu sistema pedirá la contraseña (Guardian no la ve). Los secretos (.env, llaves, ~/.ssh) y la carpeta de Guardian están protegidos.</p>
            </div>
          }
          @for (b of s.blocks(); track b.key) {
            <article class="blk" [class]="'blk blk--' + b.status">
              <header class="blk__head">
                <span class="blk__state" [attr.aria-label]="stateLabel(b)" [title]="stateLabel(b)">
                  @switch (b.status) {
                    @case ('running') { <span class="spin" aria-hidden="true"></span> }
                    @case ('ok') { <app-icon name="check" [size]="14" /> }
                    @case ('blocked') { <app-icon name="shield" [size]="14" /> }
                    @case ('denied') { <app-icon name="lock" [size]="14" /> }
                    @default { <app-icon name="x" [size]="14" /> }
                  }
                </span>
                <code class="blk__cmd"><span class="blk__path">{{ b.cwd || '~' }} ❯</span> {{ b.command }}</code>
                @if (b.admin) { <span class="pill pill--admin"><app-icon name="lock" [size]="11" /> admin</span> }
                <span class="blk__meta">{{ meta(b) }}</span>
                <span class="blk__actions">
                  @if (b.status === 'running') {
                    <button type="button" class="mini" (click)="s.kill(b)" title="Detener (Ctrl+C)"><app-icon name="stop" [size]="12" /> Detener</button>
                  } @else {
                    @if (b.out) { <button type="button" class="mini" (click)="copy(b)" title="Copiar salida"><app-icon name="copy" [size]="12" /></button> }
                    @if (b.status !== 'blocked') { <button type="button" class="mini" (click)="rerun(b)" title="Volver a ejecutar (pedirá permiso)"><app-icon name="refresh" [size]="12" /></button> }
                    @if (b.status === 'error' || b.status === 'blocked') { <button type="button" class="mini mini--ai" (click)="askChat(b)" title="Preguntar al chat"><app-icon name="chat" [size]="12" /> Preguntar</button> }
                  }
                </span>
              </header>
              @if (b.warnings?.length) {
                <ul class="blk__warn">@for (w of b.warnings; track w) { <li>{{ w }}</li> }</ul>
              }
              @if (b.reasons?.length) {
                <div class="blk__reason"><strong>Guardian no lo ejecutó:</strong>@for (r of b.reasons; track r) { <span>{{ r }}</span> }</div>
              }
              @if (b.out) {
                <pre class="blk__out">@for (seg of segs(b); track $index) {<span [class]="seg.cls">{{ seg.text }}</span>}</pre>
              }
              @if (b.note) { <p class="blk__note">{{ b.note }}</p> }
              @if (b.status === 'running' && !b.admin) {
                <form class="blk__stdin" (submit)="$event.preventDefault(); sendStdin(b, stdin)">
                  <span aria-hidden="true">↳</span>
                  <input #stdin type="text" placeholder="Responder al proceso (Enter)…" aria-label="Entrada para el proceso" autocomplete="off" spellcheck="false" />
                </form>
              }
            </article>
          }
        </div>

        <form class="term__input" [class.is-admin]="s.adminNext()" (submit)="$event.preventDefault(); submit()">
          <span class="prompt" aria-hidden="true">{{ s.cwd() || '~' }} ❯</span>
          <input
            #cmd
            type="text"
            [value]="draft()"
            (input)="draft.set(cmd.value); histIndex = -1"
            (keydown)="onKey($event)"
            placeholder="Escribe un comando…  (↑ historial · Tab completar · Ctrl+L limpiar)"
            aria-label="Comando"
            autocomplete="off"
            spellcheck="false"
            [disabled]="s.waiting()"
          />
          <label class="admin" title="Ejecutar el siguiente comando como administrador (el sistema pedirá tu contraseña)">
            <input type="checkbox" role="switch" [checked]="s.adminNext()" (change)="s.adminNext.set(!s.adminNext())" />
            <app-icon name="lock" [size]="13" /> Admin
          </label>
          <button type="submit" class="run" [disabled]="s.waiting() || !draft().trim()" aria-label="Revisar y ejecutar">
            @if (s.waiting()) { Esperando permiso… } @else { <app-icon name="play" [size]="13" /> Ejecutar }
          </button>
        </form>
        @if (chips().length) {
          <div class="term__chips">
            @for (c of chips(); track c) { <button type="button" (click)="useChip(c)">{{ c }}</button> }
          </div>
        }
      }
    </section>
  `,
  styles: `
    :host { display: block; min-height: 0; height: 100%; container-type: inline-size; }
    .term {
      display: flex; flex-direction: column; height: 100%; min-height: 0;
      border-top: 1px solid var(--color-border);
      background: var(--color-surface-alt);
      color: var(--color-text);
    }
    .term__bar { display: flex; align-items: center; gap: var(--space-3); flex: none; min-height: 40px; padding: 0 var(--space-2) 0 var(--space-4); border-bottom: 1px solid var(--color-border); background: var(--color-surface); }
    .term__title { flex: none; display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--font-sm); font-weight: 600; }
    .term__cwd { min-width: 0; flex: 0 1 auto; overflow: hidden; color: var(--color-text-muted); font: var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; text-overflow: ellipsis; white-space: nowrap; }
    .term__guard { min-width: 0; overflow: hidden; text-overflow: ellipsis; display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-success); font-size: var(--font-xs); white-space: nowrap; }
    .spacer { flex: 1; }
    .ai-wrap { position: relative; flex: none; }
    .ai-chip { display: inline-flex; align-items: center; gap: var(--space-1); max-width: 280px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); line-height: 22px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
    .ai-chip:hover, .ai-chip[aria-expanded='true'] { color: var(--color-text); border-color: var(--color-primary); }
    .ai-chip--bad { border-color: var(--color-danger); }
    .ai-chip__dot { width: 7px; height: 7px; flex: none; border-radius: var(--radius-full); background: var(--color-success); }
    .ai-chip__dot--live { animation: ai-pulse 1.6s ease-in-out infinite; }
    .ai-chip--bad .ai-chip__dot { background: var(--color-danger); }
    @keyframes ai-pulse { 50% { opacity: 0.35; } }
    @media (prefers-reduced-motion: reduce) { .ai-chip__dot--live { animation: none; } }
    .ai-pop { position: absolute; top: calc(100% + var(--space-1)); right: 0; z-index: 20; width: min(440px, 80vw); max-height: 320px; display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); box-shadow: var(--shadow-lg, 0 8px 24px color-mix(in srgb, var(--color-text) 18%, transparent)); font-size: var(--font-xs); }
    .ai-pop p { margin: 0; }
    .ai-pop__head { display: flex; justify-content: space-between; gap: var(--space-2); font-size: var(--font-sm); }
    .ai-pop__list { margin: 0; padding: 0; list-style: none; overflow: auto; min-height: 0; }
    .ai-pop__list button { display: block; width: 100%; padding: 2px var(--space-1); border: 0; border-radius: var(--radius-sm); background: none; color: var(--color-text); font-family: var(--font-mono, ui-monospace, monospace); font-size: var(--font-xs); text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
    .ai-pop__list button:hover { background: var(--color-surface-alt); }
    .ai-pop__actions { display: flex; gap: var(--space-2); justify-content: flex-end; }
    .ai-pop__btn { padding: var(--space-1) var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font: inherit; cursor: pointer; }
    .ai-pop__btn:first-child { background: var(--color-primary); border-color: var(--color-primary); color: var(--color-on-primary); }
    .icon-btn { flex: none; display: inline-grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .icon-btn:hover { background: var(--color-surface-alt); color: var(--color-text); }
    .pill { flex: none; display: inline-flex; align-items: center; gap: var(--space-1); padding: 0 var(--space-2); border-radius: var(--radius-full); font-size: var(--font-xs); line-height: 20px; white-space: nowrap; }
    .pill--run { background: var(--color-success-soft); color: var(--color-success); }
    .pill--admin { background: var(--color-warning-soft); color: var(--color-warning); }
    .dot { width: 6px; height: 6px; border-radius: var(--radius-full); background: currentColor; }

    .tabs { display: flex; align-items: stretch; gap: 2px; min-width: 0; overflow-x: auto; scrollbar-width: none; align-self: stretch; }
    .tab { display: inline-flex; align-items: center; border-bottom: 2px solid transparent; }
    .tab--on { border-bottom-color: var(--color-primary); }
    .tab button { font: inherit; font-size: var(--font-xs); border: 0; background: transparent; color: var(--color-text-muted); cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; gap: var(--space-1); padding: 0 var(--space-2); height: 100%; }
    .tab--on button { color: var(--color-text); }
    .tab__x { padding: 0 var(--space-1) !important; opacity: 0.6; }
    .tab__x:hover { opacity: 1; color: var(--color-danger) !important; }
    .tab__add { font: inherit; font-size: var(--font-md); border: 0; background: transparent; color: var(--color-text-muted); cursor: pointer; padding: 0 var(--space-2); }
    .tab__add:hover { color: var(--color-text); }
    .pty { flex: 1; min-height: 0; }
    .pty--hidden { display: none; }
    .term__empty { padding: var(--space-4); color: var(--color-text-muted); font-size: var(--font-sm); }
    .term__body { flex: 1; min-height: 0; display: grid; align-content: start; gap: var(--space-2); padding: var(--space-3); overflow: auto; }
    .term__hello { display: grid; gap: var(--space-1); padding: var(--space-2) var(--space-1); font-size: var(--font-sm); }
    .term__hello p { margin: 0; }
    .muted { color: var(--color-text-muted); }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }

    .blk { display: grid; gap: var(--space-2); padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-left: 3px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); }
    .blk--running { border-left-color: var(--color-info); }
    .blk--ok { border-left-color: var(--color-success); }
    .blk--error { border-left-color: var(--color-danger); }
    .blk--blocked { border-left-color: var(--color-warning); background: var(--color-warning-soft); }
    .blk--denied { border-left-color: var(--color-text-muted); }
    .blk__head { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
    .blk__state { display: inline-grid; place-items: center; flex: none; width: 18px; color: var(--color-text-muted); }
    .blk--ok .blk__state { color: var(--color-success); }
    .blk--error .blk__state { color: var(--color-danger); }
    .blk--blocked .blk__state { color: var(--color-warning); }
    .blk__cmd { flex: 1; min-width: 0; overflow: hidden; font-size: var(--font-sm); text-overflow: ellipsis; white-space: nowrap; }
    .blk__path { color: var(--color-accent); }
    .blk__meta { flex: none; color: var(--color-text-muted); font-size: var(--font-xs); white-space: nowrap; }
    .blk__actions { display: inline-flex; flex: none; gap: var(--space-1); }
    .mini { display: inline-flex; align-items: center; gap: var(--space-1); height: 26px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .mini:hover { background: var(--color-surface-alt); }
    .mini--ai { border-color: var(--color-primary); color: var(--color-primary); }
    .blk__warn { margin: 0; padding-left: var(--space-6); color: var(--color-warning); font-size: var(--font-xs); }
    .blk__reason { display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .blk__note { margin: 0; color: var(--color-text-muted); font-size: var(--font-xs); }
    .blk__out {
      max-height: 360px; margin: 0; padding: var(--space-2) var(--space-3);
      overflow: auto; border-radius: var(--radius-sm);
      background: var(--color-surface-alt);
      font: var(--font-xs) / 1.55 ui-monospace, SFMono-Regular, Menlo, monospace;
      white-space: pre-wrap; word-break: break-word;
    }
    .s-max .blk__out { max-height: none; }
    .blk__stdin { display: flex; align-items: center; gap: var(--space-2); color: var(--color-text-muted); }
    .blk__stdin input { flex: 1; height: 30px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface-alt); color: var(--color-text); font: var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; }

    .term__input { display: flex; align-items: center; gap: var(--space-2); flex: none; margin: 0 var(--space-3); padding: var(--space-1) var(--space-1) var(--space-1) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); transition: border-color var(--dur-fast) var(--ease-standard); }
    .term__input:focus-within { border-color: var(--color-primary); }
    .term__input.is-admin { border-color: var(--color-warning); }
    .prompt { flex: none; color: var(--color-accent); font: var(--font-sm) ui-monospace, SFMono-Regular, Menlo, monospace; }
    .term__input input[type='text'] { flex: 1; min-width: 0; height: 36px; border: 0; background: transparent; color: var(--color-text); font: var(--font-sm) ui-monospace, SFMono-Regular, Menlo, monospace; outline: none; }
    .admin { display: inline-flex; align-items: center; gap: var(--space-1); flex: none; min-height: 32px; padding: 0 var(--space-2); border-radius: var(--radius-sm); color: var(--color-text-muted); font-size: var(--font-xs); cursor: pointer; }
    .is-admin .admin { background: var(--color-warning-soft); color: var(--color-warning); }
    .admin input { accent-color: var(--color-warning); }
    .run { display: inline-flex; align-items: center; gap: var(--space-1); flex: none; height: 32px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-sm); background: var(--color-primary); color: var(--color-primary-contrast); font: inherit; font-size: var(--font-xs); font-weight: 600; cursor: pointer; }
    .run:disabled { opacity: 0.5; cursor: default; }
    .term__chips { display: flex; flex: none; gap: var(--space-2); padding: var(--space-2) var(--space-3) var(--space-3); overflow-x: auto; }
    .term__chips button { flex: none; height: 26px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text-muted); font: var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; cursor: pointer; }
    .term__chips button:hover { color: var(--color-text); border-color: var(--color-primary); }

    .spin { width: 12px; height: 12px; border: 2px solid var(--color-info-soft); border-top-color: var(--color-info); border-radius: var(--radius-full); animation: tspin calc(var(--dur-slow) * 2) var(--ease-standard) infinite; }
    @keyframes tspin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
    @container (max-width: 720px) {
      .term__guard { display: none; }
      .blk__meta { display: none; }
      .term__input .admin { padding: 0 var(--space-1); }
    }

    .term-b { font-weight: 700; }
    .term-d { opacity: 0.7; }
    .term-c-k { color: var(--color-text-muted); }
    .term-c-r { color: var(--color-danger); }
    .term-c-g { color: var(--color-success); }
    .term-c-y { color: var(--color-warning); }
    .term-c-b { color: var(--color-info); }
    .term-c-m { color: var(--color-accent); }
    .term-c-c { color: var(--color-info); }
    .term-c-w { color: var(--color-text); }
  `,
})
export class Terminal {
  protected readonly s = inject(TerminalSession);
  private readonly client = inject(GuardianClient);
  private readonly work = inject(WorkContext);
  private readonly router = inject(Router);
  private readonly scroller = viewChild<ElementRef<HTMLDivElement>>('scroller');
  private readonly cmd = viewChild<ElementRef<HTMLInputElement>>('cmd');

  protected readonly draft = signal('');
  protected readonly scripts = signal<string[]>([]);
  protected histIndex = -1;
  private readonly segCache = new Map<number, { out: string; segs: AnsiSegment[] }>();

  protected readonly projectName = computed(() => this.client.project().name ?? 'proyecto');
  /** Sesión de IA (claude, codex…) de la pestaña activa, si la hay. */
  protected readonly aiTab = computed(() => this.s.aiInfo()[this.s.active()]);
  protected readonly aiOpen = signal(false);

  protected openFile(path: string): void {
    this.aiOpen.set(false);
    void this.router.navigate(['/archivos'], { queryParams: { ruta: path } });
  }
  protected toChat(): void {
    this.aiOpen.set(false);
    this.s.chatRequest.update((n) => n + 1);
  }
  protected toHistory(): void {
    this.aiOpen.set(false);
    void this.router.navigateByUrl('/historial');
  }
  protected readonly chips = computed(() => {
    const base = this.scripts().slice(0, 4).map((n) => `npm run ${n}`);
    return [...base, 'git status', 'npm install', 'npm test'].filter((c, i, a) => a.indexOf(c) === i).slice(0, 7);
  });

  constructor() {
    if (this.s.available) {
      void this.client.runner.scripts().then((list) => this.scripts.set(list.map((x) => x.name))).catch(() => undefined);
    }
    // Comando sugerido por Ejecutar o por el chat: queda en la línea, sin ejecutarse.
    effect(() => {
      const p = this.s.prefill();
      if (!p) return;
      untracked(() => {
        this.draft.set(p.command);
        this.s.adminNext.set(p.admin);
        this.s.prefill.set(undefined);
        setTimeout(() => this.cmd()?.nativeElement.focus(), 30);
      });
    });
    // Desplaza al final cuando llega salida nueva.
    effect(() => {
      this.s.blocks();
      const el = untracked(() => this.scroller()?.nativeElement);
      if (!el) return;
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      if (nearBottom) requestAnimationFrame(() => (el.scrollTop = el.scrollHeight));
    });
    setTimeout(() => this.cmd()?.nativeElement.focus(), 50);
  }

  protected segs(b: TermBlock): AnsiSegment[] {
    const hit = this.segCache.get(b.key);
    if (hit && hit.out === b.out) return hit.segs;
    const segs = ansiToSegments(b.out);
    this.segCache.set(b.key, { out: b.out, segs });
    if (this.segCache.size > 80) this.segCache.delete(this.segCache.keys().next().value as number);
    return segs;
  }

  protected stateLabel(b: TermBlock): string {
    return { running: 'En marcha', ok: 'Terminó bien', error: 'Falló', blocked: 'Bloqueado por Guardian', denied: 'Permiso denegado', info: '' }[b.status];
  }

  protected meta(b: TermBlock): string {
    if (b.status === 'running') return 'en marcha';
    if (b.status === 'blocked') return 'bloqueado';
    if (b.status === 'denied') return 'sin permiso';
    const t = b.durationMs === undefined ? '' : b.durationMs < 1000 ? `${b.durationMs} ms` : `${(b.durationMs / 1000).toFixed(1)} s`;
    return [t, b.code !== undefined && b.code !== null ? `código ${b.code}` : ''].filter(Boolean).join(' · ');
  }

  protected async submit(): Promise<void> {
    const text = this.draft().trim();
    if (!text) return;
    this.draft.set('');
    this.histIndex = -1;
    await this.s.run(text);
    setTimeout(() => this.cmd()?.nativeElement.focus(), 30);
  }

  protected useChip(c: string): void {
    this.draft.set(c);
    this.cmd()?.nativeElement.focus();
  }

  protected rerun(b: TermBlock): void {
    void this.s.run(b.command, b.admin);
  }

  protected async copy(b: TermBlock): Promise<void> {
    try {
      await navigator.clipboard.writeText(stripAnsi(b.out));
    } catch {
      /* sin portapapeles */
    }
  }

  protected askChat(b: TermBlock): void {
    const tail = stripAnsi(b.out).split('\n').slice(-40).join('\n').trim();
    const why = b.reasons?.length ? `Guardian lo bloqueó: ${b.reasons.join(' ')}` : `Terminó con código ${b.code ?? '?'}.${b.note ? ` ${b.note}` : ''}`;
    this.work.askChat(
      `Ejecuté en la terminal (${b.cwd || 'raíz del proyecto'}): \`${b.command}\`. ${why}${tail ? `\n\nSalida:\n\`\`\`\n${tail}\n\`\`\`` : ''}\n\n¿Qué pasa y cómo lo resuelvo respetando los controles de Guardian?`,
    );
  }

  protected sendStdin(b: TermBlock, input: HTMLInputElement): void {
    const text = input.value;
    input.value = '';
    void this.s.input(b, text);
  }

  protected focusInput(ev: MouseEvent): void {
    const target = ev.target as HTMLElement;
    if (target.closest('button, input, a, pre') || getSelection()?.toString()) return;
    this.cmd()?.nativeElement.focus();
  }

  protected onKey(ev: KeyboardEvent): void {
    const hist = this.s.history();
    if (ev.key === 'ArrowUp' && hist.length) {
      ev.preventDefault();
      this.histIndex = this.histIndex < 0 ? hist.length - 1 : Math.max(0, this.histIndex - 1);
      this.draft.set(hist[this.histIndex] ?? '');
    } else if (ev.key === 'ArrowDown' && this.histIndex >= 0) {
      ev.preventDefault();
      this.histIndex = this.histIndex + 1 >= hist.length ? -1 : this.histIndex + 1;
      this.draft.set(this.histIndex < 0 ? '' : (hist[this.histIndex] ?? ''));
    } else if (ev.key === 'Tab') {
      const cur = this.draft();
      if (!cur) return;
      const options = [...this.scripts().map((n) => `npm run ${n}`), ...[...hist].reverse()].filter((c) => c.startsWith(cur) && c !== cur);
      if (options[0]) {
        ev.preventDefault();
        this.draft.set(options[0]);
      }
    } else if (ev.key === 'l' && ev.ctrlKey) {
      ev.preventDefault();
      this.s.clear();
    } else if (ev.key === 'c' && ev.ctrlKey && !this.draft()) {
      const running = [...this.s.blocks()].reverse().find((b) => b.status === 'running');
      if (running) {
        ev.preventDefault();
        void this.s.kill(running);
      }
    }
  }
}
