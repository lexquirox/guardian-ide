import { BranchMenu } from './shared/branch-menu';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { SwUpdate } from '@angular/service-worker';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { GuardianClient } from './core/guardian-client';
import { TerminalSession } from './core/terminal-session';
import { UiPrefs } from './core/ui-prefs';
import { StudioDraft } from './core/studio-draft';
import { WorkContext } from './core/work-context';
import { TaskRunner } from './core/task-runner';
import { Attention } from './core/attention';
import { BottomNav } from './shared/bottom-nav';
import { Icon } from './shared/icon';
import { ProjectMenu } from './shared/project-menu';
import { ChatBubble } from './shared/chat-bubble';
import { WriteAccessBanner } from './shared/write-access-banner';
import { LangSwitch } from './shared/lang-switch';
import { UpdateNotice } from './shared/update-notice';
import { I18n } from './core/i18n';
import { WorkMode, type WorkModeId } from './core/work-mode';

/**
 * Mismo código en web, PWA, escritorio y móvil:
 * - Pantallas angostas: estructura de app con menú inferior centrado.
 * - Pantallas anchas: barra lateral con los mismos elementos del menú.
 */
function readFolded(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem('guardian.rail.folded') ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, BottomNav, Icon, ProjectMenu, BranchMenu, ChatBubble, WriteAccessBanner, LangSwitch, UpdateNotice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (bare()) {
      <router-outlet />
      @if (studio()) { @defer (on idle) { <app-chat-bubble /> } }
    } @else {
    <div class="shell" [class.is-collapsed]="prefs.railCollapsed()">
      <aside class="rail" aria-label="Navegación">
        <div class="rail__head">
          <span class="brand"><img class="brand__logo" src="icons/icon-192.png" width="28" height="28" alt="" /><strong class="rail__brand">Guardian</strong></span>
          <button
            type="button"
            class="rail__toggle"
            (click)="prefs.toggleRail()"
            [attr.aria-label]="prefs.railCollapsed() ? 'Expandir menú' : 'Contraer menú'"
            [attr.aria-expanded]="!prefs.railCollapsed()"
            [title]="prefs.railCollapsed() ? 'Expandir menú' : 'Contraer menú'"
          >
            <app-icon name="sidebar" [size]="18" />
          </button>
        </div>
        @if (!client.isRelay) {
          <div class="rail__modes" role="radiogroup" aria-label="Modo de trabajo">
            <button type="button" role="radio" class="rail__mode" [class.is-on]="workMode.mode() === 'desarrollo'" [attr.aria-checked]="workMode.mode() === 'desarrollo'" (click)="switchMode('desarrollo')" title="Desarrollo: conversar, construir y probar">
              <app-icon name="layers" [size]="14" /><span class="rail__label">Desarrollo</span>
            </button>
            <button type="button" role="radio" class="rail__mode" [class.is-on]="workMode.mode() === 'auditoria'" [attr.aria-checked]="workMode.mode() === 'auditoria'" (click)="switchMode('auditoria')" title="Auditoría: pen testing, calidad y publicación">
              <app-icon name="shield" [size]="14" /><span class="rail__label">Auditoría</span>
            </button>
          </div>
        }
        <nav class="rail__nav" aria-label="Secciones">
          @for (g of groups(); track g.id) {
            @if (g.title) {
              <button type="button" class="rail__group" (click)="toggleGroup(g.id)" [attr.aria-expanded]="!folded().has(g.id)" [title]="g.hint">
                <span class="rail__label">{{ g.title }}</span><app-icon name="chevron" [size]="12" class="rail__fold" [class.is-folded]="folded().has(g.id)" />
              </button>
            }
            @if (!folded().has(g.id) || prefs.railCollapsed()) {
              @for (item of g.items; track item.route) {
                <a class="rail__item" [routerLink]="item.route" routerLinkActive="is-active" [title]="item.label" [attr.aria-label]="item.label">
                  <app-icon [name]="item.icon" [size]="18" /><span class="rail__label">{{ item.label }}</span>
                  @if (item.route === '/ejecutar' && client.run().running) { <span class="rail__live" aria-label="Proyecto en ejecución"></span> }
                  @if (item.route === '/propuestas' && attention.count() > 0) { <span class="rail__count">{{ attention.count() }}</span> }
                </a>
              }
            }
          }
        </nav>
        <div class="rail__lang"><app-lang-switch [compact]="prefs.railCollapsed()" /></div>
        <button type="button" class="rail__item rail__theme" (click)="prefs.toggleDark()" [title]="prefs.isDark() ? 'Tema claro' : 'Tema oscuro'" [attr.aria-label]="prefs.isDark() ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'">
          <app-icon [name]="prefs.isDark() ? 'sun' : 'moon'" [size]="20" /><span class="rail__label">{{ prefs.isDark() ? 'Tema claro' : 'Tema oscuro' }}</span>
        </button>
        @if (runner.active().length) {
          <a class="rail__job" [routerLink]="['/nueva']" [queryParams]="{ trabajo: runner.active()[0]!.id }" [title]="'La IA trabaja: ' + runner.active()[0]!.title">
            <span class="rail__job-dot" aria-hidden="true"></span>
            <span class="rail__label rail__job-text"><strong>{{ runner.running().length ? 'La IA trabaja' : 'En cola' }}{{ runner.queued().length ? ' · ' + runner.queued().length + ' en cola' : '' }}</strong><span>{{ runner.active()[0]!.title }}</span></span>
          </a>
        }
        <app-update-notice class="rail__update" [compact]="prefs.railCollapsed()" />
        <app-branch-menu class="rail__branch" [compact]="prefs.railCollapsed()" [up]="true" />
        <app-project-menu class="rail__project-menu" [compact]="prefs.railCollapsed()" />
      </aside>

      <header class="topbar">
        <span class="brand"><img class="brand__logo" src="icons/icon-192.png" width="28" height="28" alt="" /><strong>Guardian</strong></span>
        <span class="topbar__end">
          @if (runner.active().length) {
            <a class="badge badge-info job-badge" [routerLink]="['/nueva']" [queryParams]="{ trabajo: runner.active()[0]!.id }"><span class="rail__job-dot" aria-hidden="true"></span> IA trabajando</a>
          } @else {
            <span class="badge" [class.badge-success]="client.connected()">{{ client.connected() ? 'Conectado' : 'Sin conexión' }}</span>
          }
          <button type="button" class="icon-btn" (click)="prefs.toggleDark()" [attr.aria-label]="prefs.isDark() ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'">
            <app-icon [name]="prefs.isDark() ? 'sun' : 'moon'" [size]="18" />
          </button>
        </span>
      </header>

      @if (termAiAway(); as a) {
        <button type="button" class="ai-away" (click)="backToTerminal(a.ptyId)" [attr.aria-label]="'Volver a la terminal: ' + a.tool + ' en curso'">
          <span class="ai-away__dot" aria-hidden="true"></span>Terminal: {{ a.tool }} en curso
        </button>
      }
      <main class="content" [class.content--flush]="flush()">
        @defer (on idle) { <app-write-access-banner /> }
        <router-outlet />
      </main>

      <app-bottom-nav class="bottom" />
    </div>
    @if (toast(); as t) {
      <div class="toast" [class.toast--bad]="t.bad" role="status">
        <app-icon [name]="t.bad ? 'alert' : 'check'" [size]="16" />
        <span><strong>{{ t.title }}</strong><span>{{ t.text }}</span></span>
        <a class="toast__go" [routerLink]="t.link" [queryParams]="t.query" (click)="toast.set(undefined)">{{ t.bad ? 'Ver detalles' : 'Revisar' }}</a>
        <button type="button" class="toast__x" aria-label="Cerrar aviso" (click)="toast.set(undefined)"><app-icon name="x" [size]="14" /></button>
      </div>
    }
    @if (!onConversation()) { @defer (on idle) { <app-chat-bubble /> } }
    }
  `,
  styles: `
    .ai-away { position: fixed; right: var(--space-4); bottom: var(--space-4); z-index: 40; display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); box-shadow: 0 8px 24px color-mix(in srgb, var(--color-text) 14%, transparent); cursor: pointer; }
    .ai-away__dot { width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--color-success); animation: ai-away 1.6s ease-in-out infinite; }
    @keyframes ai-away { 50% { opacity: 0.35; } }
    @media (prefers-reduced-motion: reduce) { .ai-away__dot { animation: none; } }
    .shell {
      display: grid;
      grid-template-rows: auto 1fr;
      height: 100dvh;
      padding-top: env(safe-area-inset-top);
    }
    .rail { display: none; }
    .brand { display: inline-flex; align-items: center; gap: var(--space-2); min-width: 0; }
    .brand__logo { flex: none; width: 28px; height: 28px; border-radius: var(--radius-sm); }
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: var(--space-3) var(--space-4);
      background: var(--color-surface);
      border-bottom: 1px solid var(--color-border);
    }
    /* Deja espacio para el menú flotante (60px + margen + área segura). */
    /* Resplandor azul de fondo en todas las secciones (tokens color-glow del tema). */
    .content {
      overflow-y: auto;
      padding: var(--space-4) var(--space-4) calc(96px + env(safe-area-inset-bottom));
      background:
        radial-gradient(70% 55% at 50% 110%, var(--color-glow), transparent 70%) fixed,
        radial-gradient(45% 35% at 50% 0%, var(--color-glow-soft), transparent 80%) fixed;
    }
    /* En pantallas estrechas se deja sitio al menú flotante de abajo. */
    .content--flush { display: flex; flex-direction: column; min-height: 0; overflow: hidden; padding: 0 0 calc(80px + env(safe-area-inset-bottom)); }
    .rail__job { display: flex; align-items: center; gap: var(--space-3); margin: var(--space-2) 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-info-soft); color: var(--color-text); text-decoration: none; }
    .rail__job-dot { flex: none; width: 10px; height: 10px; border-radius: var(--radius-full); background: var(--color-info); box-shadow: 0 0 0 4px var(--color-glow-soft); animation: jobpulse calc(var(--dur-slow) * 4) var(--ease-standard) infinite alternate; }
    .rail__job-text { display: grid; min-width: 0; font-size: var(--font-xs); }
    .rail__job-text span { overflow: hidden; color: var(--color-text-muted); text-overflow: ellipsis; white-space: nowrap; }
    .job-badge { display: inline-flex; align-items: center; gap: var(--space-2); text-decoration: none; }
    @keyframes jobpulse { from { opacity: 0.45; } to { opacity: 1; } }
    .toast { position: fixed; z-index: 60; left: 50%; bottom: calc(96px + env(safe-area-inset-bottom)); display: flex; align-items: center; gap: var(--space-3); width: min(520px, calc(100vw - 2 * var(--space-4))); padding: var(--space-3) var(--space-3) var(--space-3) var(--space-4); transform: translateX(-50%); border: 1px solid var(--color-success); border-radius: var(--radius-lg); background: var(--color-surface); box-shadow: 0 16px 40px var(--color-shadow-soft); color: var(--color-success); }
    .toast--bad { border-color: var(--color-warning); color: var(--color-warning); }
    .toast > span { display: grid; flex: 1; min-width: 0; color: var(--color-text); font-size: var(--font-sm); }
    .toast > span span { overflow: hidden; color: var(--color-text-muted); font-size: var(--font-xs); text-overflow: ellipsis; white-space: nowrap; }
    .toast__go { flex: none; color: var(--color-primary); font-size: var(--font-sm); font-weight: 600; text-decoration: none; }
    .toast__x { display: grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    @media (prefers-reduced-motion: reduce) { .rail__job-dot { animation: none; } }

    .topbar__end { display: inline-flex; align-items: center; gap: var(--space-2); }
    .icon-btn {
      display: inline-grid;
      place-items: center;
      width: 44px;
      height: 44px;
      border: 0;
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--color-text-muted);
      cursor: pointer;
    }
    .icon-btn:hover { background: var(--color-surface-alt); color: var(--color-text); }

    @media (min-width: 960px) {
      .shell {
        grid-template-columns: 240px 1fr;
        /* La fila no crece con el menú lateral: el menú y el contenido tienen su propio scroll. */
        grid-template-rows: minmax(0, 1fr);
        transition: grid-template-columns var(--dur-base) var(--ease-standard);
      }
      .shell.is-collapsed { grid-template-columns: 76px 1fr; }
      .topbar, .bottom { display: none; }
      .rail {
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
        min-width: 0;
        position: relative;
        z-index: 5;
        padding: var(--space-6) var(--space-3);
        overflow: visible;
        background: var(--color-surface);
        border-right: 1px solid var(--color-border);
      }
      .rail__head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); margin-bottom: var(--space-4); padding-left: var(--space-3); }
      .rail__brand { font-size: var(--font-lg); white-space: nowrap; }
      .rail__toggle {
        flex: none;
        display: inline-grid;
        place-items: center;
        width: 44px;
        height: 44px;
        border: 0;
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--color-text-muted);
        cursor: pointer;
      }
      .rail__toggle:hover { background: var(--color-surface-alt); color: var(--color-text); }
      .rail__item {
        display: flex;
        align-items: center;
        gap: var(--space-3);
        min-height: 44px;
        padding: 0 var(--space-3);
        border: 0;
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--color-text-muted);
        font: inherit;
        text-align: left;
        text-decoration: none;
        white-space: nowrap;
        cursor: pointer;
      }
      .rail__item:hover { color: var(--color-text); background: var(--color-surface-alt); }
      .rail__item.is-active { color: var(--color-primary); background: var(--color-primary-soft); }
      .rail__item { position: relative; }
      .rail__live { width: 8px; height: 8px; margin-left: auto; border-radius: var(--radius-full); background: var(--color-success); box-shadow: 0 0 0 3px var(--color-success-soft); }
      .is-collapsed .rail__live { position: absolute; top: 8px; right: 10px; }
      .rail__nav { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; margin-inline: calc(var(--space-1) * -1); padding-inline: var(--space-1); scrollbar-width: thin; }
      .rail__nav .rail__item { min-height: 36px; font-size: var(--font-sm); }
      .rail__group { display: flex; align-items: center; justify-content: space-between; margin-top: var(--space-3); padding: var(--space-1) var(--space-3); border: 0; background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; cursor: pointer; border-radius: var(--radius-sm); }
      .rail__group:hover { color: var(--color-text); }
      .rail__group .rail__label { text-align: left; }
      .rail__modes { display: grid; grid-template-columns: 1fr 1fr; gap: 2px; margin: 0 var(--space-2) var(--space-2); padding: 2px; border-radius: var(--radius-full); background: var(--color-surface-alt); }
      .rail__mode { display: inline-flex; align-items: center; justify-content: center; gap: var(--space-1); min-height: 30px; border: 0; border-radius: var(--radius-full); background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); cursor: pointer; }
      .rail__mode.is-on { background: var(--color-surface); color: var(--color-text); font-weight: 600; box-shadow: 0 1px 2px var(--color-shadow-soft); }
      .rail__mode:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 1px; }
      .is-collapsed .rail__modes { grid-template-columns: 1fr; border-radius: var(--radius-md); }
      .rail__group:focus-visible { outline: 2px solid var(--color-primary); outline-offset: -2px; }
      .rail__fold { transform: rotate(90deg); transition: transform var(--dur-fast) var(--ease-standard); }
      .rail__fold.is-folded { transform: rotate(0deg); }
      .rail__count { margin-left: auto; min-width: 20px; padding: 0 var(--space-1); border-radius: var(--radius-full); background: var(--color-primary); color: var(--color-primary-contrast); font-size: var(--font-xs); text-align: center; }
      .is-collapsed .rail__count { position: absolute; top: 2px; right: 6px; min-width: 16px; }
      .is-collapsed .rail__group { justify-content: center; margin-top: var(--space-2); padding: 0; height: 1px; background: var(--color-border); pointer-events: none; }
      .is-collapsed .rail__group .rail__fold { display: none; }
      .rail__theme { margin-top: var(--space-2); }
      .rail__lang { display: flex; justify-content: center; margin-top: var(--space-2); }
      .rail__lang app-lang-switch { width: 100%; }
      .rail__update { margin-top: var(--space-2); }
      .is-collapsed .rail__lang app-lang-switch { width: auto; }

      /* Contraído: solo iconos, centrados; el nombre queda en title y aria-label. */
      .is-collapsed .rail { padding-inline: var(--space-3); }
      .is-collapsed .rail__head { flex-direction: column; padding-left: 0; }
      .is-collapsed .rail__brand { display: none; }
      .is-collapsed .rail__item { justify-content: center; padding: 0; }
      .is-collapsed .rail__label { display: none; }
      .content { padding: var(--space-8); }
      .toast { bottom: var(--space-6); }
      .is-collapsed .rail__job { justify-content: center; padding: var(--space-2); }
      .content.content--flush { padding: 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      .shell { transition: none; }
    }
  `,
})
export class App {
  protected readonly client = inject(GuardianClient);
  /** Arranca el aviso de propuestas para revisar desde el inicio (aunque el chat esté cerrado). */
  protected readonly attention = inject(Attention);
  protected readonly prefs = inject(UiPrefs);
  /** Idioma de la interfaz (español por defecto, inglés opcional). */
  private readonly i18n = inject(I18n);
  private readonly draft = inject(StudioDraft);
  private readonly work = inject(WorkContext);
  protected readonly runner = inject(TaskRunner);
  /** Aviso cuando una tarea en segundo plano termina mientras estás en otra sección. */
  protected readonly toast = signal<{ title: string; text: string; bad: boolean; link: string[]; query?: Record<string, string> } | undefined>(undefined);
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly seenRunning = new Set<string>();
  /**
   * Menú lateral agrupado por lo que estás haciendo: el día a día arriba, luego construir,
   * probar, calidad antes de publicar y la configuración. En el teléfono solo lo remoto.
   */
  protected readonly workMode = inject(WorkMode);
  /**
   * Menú según lo que estás haciendo. Desarrollo: conversar, construir y probar.
   * Auditoría: auditoría, pen testing, calidad y publicación, con la app y sus archivos a mano.
   * En el teléfono solo lo que funciona a distancia.
   */
  protected readonly groups = computed(() => {
    const audit = this.workMode.mode() === 'auditoria';
    const common = { id: 'proyecto', title: 'Proyecto', hint: 'Historial, consumo, teléfono, equipo y ajustes', items: [
      { route: '/historial', label: 'Historial', icon: 'history' },
      { route: '/consumo', label: 'Consumo de IA', icon: 'chart' },
      { route: '/telefono', label: 'Teléfono', icon: 'phone' },
      { route: '/equipo', label: 'Equipo', icon: 'user' },
      { route: '/ajustes', label: 'Ajustes', icon: 'settings' },
    ] };
    const list: { id: string; title: string; hint: string; items: { route: string; label: string; icon: string }[] }[] = audit
      ? [
          { id: 'dia', title: '', hint: '', items: [
            { route: '/panel', label: 'Panel y despliegue', icon: 'rocket' },
            { route: '/auditoria', label: 'Resumen de auditoría', icon: 'shield' },
            { route: '/nueva', label: 'Conversación y tareas', icon: 'chat' },
            { route: '/propuestas', label: 'Propuestas', icon: 'inbox' },
          ] },
          { id: 'auditar', title: 'Auditoría, calidad y publicación', hint: 'Auditoría del código, pen testing, seguridad, rendimiento y pase a producción', items: [
            { route: '/adecuacion', label: 'Auditoría del código', icon: 'chart' },
            { route: '/pentest', label: 'Pen testing', icon: 'lock' },
            { route: '/seguridad', label: 'Seguridad', icon: 'shield' },
            { route: '/rendimiento', label: 'Rendimiento', icon: 'bolt' },
            { route: '/produccion', label: 'Pase a producción', icon: 'rocket' },
            { route: '/despliegue', label: 'Despliegue', icon: 'globe' },
          ] },
          { id: 'revisar', title: 'Revisar la app', hint: 'Correr la app, ver y corregir sus archivos', items: [
            { route: '/ejecutar', label: 'Ejecutar', icon: 'play' },
            { route: '/archivos', label: 'Archivos', icon: 'files' },
            { route: '/git', label: 'Git', icon: 'git' },
          ] },
          common,
        ]
      : [
          { id: 'dia', title: '', hint: '', items: [
            { route: '/panel', label: 'Panel y despliegue', icon: 'rocket' },
            { route: '/inicio', label: 'Inicio', icon: 'home' },
            { route: '/nueva', label: 'Conversación y tareas', icon: 'chat' },
            { route: '/propuestas', label: 'Propuestas', icon: 'inbox' },
            { route: '/progreso', label: 'Progreso', icon: 'flag' },
          ] },
          { id: 'construir', title: 'Construir', hint: 'Cómo se hace la app: plan, diseño, datos y skills', items: [
            { route: '/automatizacion', label: 'Automatización', icon: 'bolt' },
            { route: '/skills', label: 'Skills', icon: 'book' },
            { route: '/arquitectura', label: 'Arquitectura', icon: 'layers' },
            { route: '/diseno', label: 'Diseño', icon: 'spark' },
            { route: '/datos', label: 'Datos y API', icon: 'server' },
          ] },
          { id: 'probar', title: 'Probar', hint: 'Ver y tocar el código y la app en marcha', items: [
            { route: '/ejecutar', label: 'Ejecutar', icon: 'play' },
            { route: '/archivos', label: 'Archivos', icon: 'files' },
            { route: '/git', label: 'Git', icon: 'git' },
            { route: '/pentest', label: 'Pen testing', icon: 'lock' },
          ] },
          common,
        ];
    const remote = ['/panel', '/inicio', '/auditoria', '/nueva', '/propuestas', '/progreso', '/automatizacion', '/produccion', '/rendimiento', '/historial', '/consumo', '/ajustes'];
    return list
      .map((g) => ({ ...g, items: g.items.filter((t) => (this.client.isRelay ? remote.includes(t.route) : t.route !== '/panel')) }))
      .filter((g) => g.items.length);
  });

  /** Cambia de modo sin cerrar el proyecto y va a la pantalla de entrada del modo. */
  protected switchMode(m: WorkModeId): void {
    if (this.workMode.mode() === m) return;
    this.workMode.set(m);
    void this.router.navigateByUrl(this.workMode.home(m));
  }
  /** Grupos plegados (se recuerdan en este equipo). */
  protected readonly folded = signal<Set<string>>(readFolded());
  protected toggleGroup(id: string): void {
    const next = new Set(this.folded());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.folded.set(next);
    try {
      localStorage.setItem('guardian.rail.folded', JSON.stringify([...next]));
    } catch {
      /* sin almacenamiento */
    }
  }
  private readonly router = inject(Router);
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );
  private readonly termSession = inject(TerminalSession);
  /** Una IA trabaja en la terminal y estás en otra sección: aviso para volver. */
  protected readonly termAiAway = computed(() => (this.url().startsWith('/archivos') && this.termSession.open() ? undefined : this.termSession.aiLive()[0]));
  protected backToTerminal(ptyId: string): void {
    this.termSession.showTab(ptyId);
    void this.router.navigateByUrl('/archivos');
  }
  constructor() {
    // PWA (teléfono): busca versión nueva al abrir, al volver a la app y cada minuto; si la hay, recarga.
    const sw = inject(SwUpdate);
    if (sw.isEnabled) {
      sw.versionUpdates.pipe(filter((e) => e.type === 'VERSION_READY')).subscribe(() => {
        void sw.activateUpdate().then(() => location.reload());
      });
      const check = () => void sw.checkForUpdate().catch(() => undefined);
      check();
      setInterval(check, 60_000);
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
    }
    effect(() => {
      const jobs = this.runner.jobs();
      untracked(() => {
        for (const j of jobs) {
          if (j.status === 'running' || j.status === 'queued') this.seenRunning.add(j.id);
          else if (this.seenRunning.delete(j.id) && !(this.url().startsWith('/nueva') && this.runner.current() === j.id)) {
            const ok = j.result?.status === 'pending_approval';
            this.toast.set({
              title: ok ? 'Propuesta lista para revisar' : j.status === 'error' ? 'La tarea se detuvo' : 'Guardian rechazó la respuesta de la IA',
              text: j.title,
              bad: !ok,
              link: ok ? ['/propuestas', j.result!.taskId] : ['/nueva'],
              query: ok ? undefined : { trabajo: j.id },
            });
            clearTimeout(this.toastTimer);
            this.toastTimer = setTimeout(() => this.toast.set(undefined), 12_000);
          }
        }
      });
    });
    // Al cambiar de proyecto (desde la app o el menú Archivo), recarga la pantalla actual con los datos nuevos.
    let first = true;
    effect(() => {
      this.client.projectVersion();
      if (first) return void (first = false);
      untracked(() => {
        // Lo del proyecto anterior (adjuntos del Estudio, archivo en contexto) no viaja al nuevo.
        this.draft.reset();
        this.work.current.set({});
        const s = this.client.project();
        const url = this.router.url;
        const home = this.workMode.home();
        const target = url.startsWith('/nueva-app') ? '/arquitectura' : s.initialized ? (this.workMode.mode() === 'auditoria' ? '/auditoria' : '/adecuacion') : url.startsWith('/bienvenida') ? home : url;
        void this.router.navigateByUrl('/vista-previa', { skipLocationChange: true }).then(() => this.router.navigateByUrl(target));
      });
    });
  }

  /** Pantallas a pantalla completa (sin menú): bienvenida y ventanas de vista previa. */
  protected readonly bare = computed(() => {
    const u = this.url();
    return u.startsWith('/bienvenida') || u.startsWith('/nueva-app') || u.startsWith('/chat') || u.startsWith('/terminal-ia') || u.startsWith('/vincular') || u.startsWith('/estudio') || u.startsWith('/conversacion') || u.includes('ventana=1');
  });
  protected readonly studio = computed(() => this.url().startsWith('/estudio'));
  /** En «Conversación y tareas» el chat ya ocupa la página: sin burbuja flotante. */
  protected readonly onConversation = computed(() => this.url().startsWith('/nueva') && !this.url().startsWith('/nueva-app'));
  /** El editor de archivos ocupa todo el espacio, sin márgenes alrededor. */
  protected readonly flush = computed(() => this.url().startsWith('/archivos') || this.url().startsWith('/git'));
}
