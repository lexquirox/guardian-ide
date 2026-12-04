import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { UiPrefs } from '../core/ui-prefs';
import { GuardianClient } from '../core/guardian-client';
import { LangSwitch } from '../shared/lang-switch';
import { Icon } from '../shared/icon';
import { OpenProjects } from '../shared/open-projects';
import { WorkMode, type WorkModeId } from '../core/work-mode';

type Choice = 'auditoria' | 'crear' | 'desarrollar';

interface Option {
  id: Choice;
  icon: string;
  title: string;
  text: string;
  tone: 'primary' | 'info' | 'accent';
  desktopOnly?: boolean;
}

/** Lo que vienes a hacer: el menú se adapta a cada modo. */
const OPTIONS: Option[] = [
  { id: 'auditoria', icon: 'shield', title: 'Auditoría', text: 'Audita una app existente: código, pen testing, seguridad, rendimiento y pase a producción.', tone: 'info', desktopOnly: true },
  { id: 'crear', icon: 'plus', title: 'Crear app', text: 'Un asistente paso a paso: tipo de app, partes, usuarios, funciones y diseño, con la seguridad incluida.', tone: 'primary', desktopOnly: true },
  { id: 'desarrollar', icon: 'code', title: 'Desarrollar', text: 'Trabaja con la IA en tu proyecto, corre la app, edita sus archivos y mírala en web y móvil.', tone: 'accent', desktopOnly: true },
];

/**
 * Bienvenida con tarjetas centrales de selección.
 * Referencias: .guardian/design/selection/seleccion-tarjetas-centrales.jpg,
 *              .guardian/design/selection/seleccion-uso-ilustrada.jpg, seleccion.md
 */
@Component({
  selector: 'app-bienvenida',
  imports: [FormsModule, Icon, LangSwitch, OpenProjects, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="welcome">
      <header class="welcome__head">
        <img class="logo" [src]="prefsDark() ? 'brand/logo-horizontal-dark.png' : 'brand/logo-horizontal.png'" alt="Guardian IDE" width="260" height="78" />
        <h1 class="title">{{ step() === 'choose' ? 'Bienvenido a Guardian' : 'Conecta tu servidor' }}</h1>
        <span class="title__bar" aria-hidden="true"></span>
        <app-lang-switch />
      </header>

      @if (step() === 'choose' && client.isDesktop) {
        <app-open-projects (opened)="afterOpen($event.initialized, $event.mode)" />
      }
      @if (step() === 'choose') {
        <header class="pick">
          <h2>¿Vamos a crear o a auditar?</h2>
          <p class="muted">Elige qué vienes a hacer: el menú se adapta a cada modo.</p>
        </header>
        <div class="choices">
          @for (o of options; track o.id) {
            <button
              type="button"
              class="choice"
              [class.is-busy]="busy() && selected() === o.id"
              [disabled]="busy() || (o.desktopOnly && !client.isDesktop)"
              (click)="choose(o.id)"
            >
              <span class="choice__bubble" [class]="'tone-' + o.tone"><app-icon [name]="o.icon" [size]="30" /></span>
              <strong class="choice__title">{{ o.title }}</strong>
              <span class="choice__text">{{ o.desktopOnly && !client.isDesktop ? 'Disponible en la app de escritorio.' : o.text }}</span>
            </button>
          }
        </div>
        <nav class="alt" aria-label="Otras formas de usar Guardian">
          <button type="button" class="alt__link" (click)="step.set('connect')"><app-icon name="server" [size]="14" /> Conectar a mi servidor</button>
          <a class="alt__link" routerLink="/vista-previa"><app-icon name="eye" [size]="14" /> Solo vista previa</a>
        </nav>
      } @else {
        <form class="connect card" (submit)="$event.preventDefault(); connect()">
          <label class="field">URL de la API
            <input [(ngModel)]="url" name="url" placeholder="https://api.tudominio.com" required autocomplete="url" />
          </label>
          <label class="field">Token
            <input [(ngModel)]="token" name="token" type="password" autocomplete="off" required />
          </label>
          <p class="muted">El token se guarda solo en memoria (nunca en localStorage).</p>
          <button class="hidden-submit" type="submit" tabindex="-1" aria-hidden="true"></button>
        </form>
      }

      <aside class="info">
        <span class="info__icon"><app-icon name="shield" [size]="22" /></span>
        <div>
          <strong>Tú tienes el control</strong>
          <p class="muted">Guardian revisa seguridad, reglas de negocio y diseño de todo lo que propone la IA antes de que toque tu código.</p>
        </div>
      </aside>

      @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }

      @if (step() === 'connect') {
        <footer class="actions">
          <button type="button" class="btn btn-ghost" (click)="step.set('choose'); error.set('')">Atrás</button>
          <button type="button" class="btn-round" [attr.aria-label]="busy() ? 'Procesando' : 'Conectar'" [disabled]="busy() || !canContinue()" (click)="connect()">
            <app-icon name="arrow" [size]="24" />
          </button>
        </footer>
      }
    </section>
  `,
  styles: `
    .logo { width: 260px; height: auto; }
    :host { display: block; min-height: 100dvh; background: var(--color-surface-alt); }
    .welcome {
      max-width: 960px;
      margin: 0 auto;
      min-height: 100dvh;
      padding: var(--space-6) var(--space-4);
      display: grid;
      align-content: center;
      gap: var(--space-4);
    }
    .brand { display: inline-flex; align-items: center; gap: var(--space-2); color: var(--color-primary); font-weight: 600; margin-bottom: var(--space-4); }
    .title { font-size: var(--font-2xl); margin: 0; }
    .title__bar { display: block; width: 40px; height: 6px; margin-top: var(--space-2); border-radius: var(--radius-full); background: var(--color-primary); }

    .choices { display: grid; gap: var(--space-4); grid-template-columns: 1fr; }
    /* Móvil: tarjeta horizontal (icono a la izquierda). Escritorio: tarjeta vertical centrada. */
    .choice {
      display: grid;
      grid-template-columns: auto 1fr;
      grid-template-rows: auto auto;
      column-gap: var(--space-4);
      row-gap: var(--space-1);
      align-items: center;
      padding: var(--space-4);
      border: 0;
      border-radius: var(--radius-xl);
      background: var(--color-surface);
      color: var(--color-text);
      font: inherit;
      text-align: left;
      cursor: pointer;
      box-shadow: 0 8px 24px var(--color-shadow-soft);
      transition: transform var(--dur-base) var(--ease-standard), box-shadow var(--dur-base) var(--ease-standard), background var(--dur-base) var(--ease-standard);
    }
    .choice:hover:not([disabled]) { transform: translateY(-4px); }
    .choice:active:not([disabled]) { transform: scale(0.98); transition-duration: var(--dur-fast); }
    .choice:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 4px; }
    .choice[disabled] { cursor: not-allowed; opacity: 0.55; }
    .choice__bubble { grid-row: 1 / span 2; display: grid; place-items: center; width: 56px; height: 56px; border-radius: var(--radius-full); }
    .tone-primary { background: var(--color-primary-soft); color: var(--color-primary); }
    .tone-info { background: var(--color-info-soft); color: var(--color-info); }
    .tone-accent { background: var(--color-accent-soft); color: var(--color-accent); }
    .choice__title { font-size: var(--font-lg); }
    .choice__text { font-size: var(--font-sm); color: var(--color-text-muted); }

    .choice.is-selected { background: var(--color-primary); color: var(--color-primary-contrast); box-shadow: 0 16px 32px var(--color-shadow-primary); }
    .choice.is-selected .choice__text { color: var(--color-primary-contrast); }
    .choice.is-selected .choice__bubble { background: var(--color-primary-strong); color: var(--color-primary-contrast); }

    .create {
      display: flex; align-items: center; gap: var(--space-4);
      padding: var(--space-4) var(--space-6); border: 1px dashed var(--color-primary); border-radius: var(--radius-lg);
      background: var(--color-surface); color: var(--color-text); text-decoration: none;
      transition: transform var(--dur-base) var(--ease-standard);
    }
    .create > span:nth-child(2) { flex: 1; display: grid; gap: var(--space-1); }
    .create .muted { font-size: var(--font-sm); }
    .create:hover { transform: translateY(-2px); }
    .create:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 4px; }
    .create__icon { display: grid; place-items: center; flex: none; width: 48px; height: 48px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .pick { margin-top: var(--space-4); }
    .pick h2 { margin: 0 0 var(--space-1); font-size: var(--font-lg); }
    .pick .muted { margin: 0; font-size: var(--font-sm); }
    .choice.is-busy { opacity: 0.7; }
    .alt { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-4); }
    .alt__link { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 40px; padding: 0 var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); text-decoration: none; cursor: pointer; transition: border-color var(--dur-base) var(--ease-standard); }
    .alt__link:hover { border-color: var(--color-primary); color: var(--color-primary); }
    .alt__link:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .connect { display: grid; gap: var(--space-4); max-width: 560px; width: 100%; justify-self: center; border-radius: var(--radius-lg); }
    .hidden-submit { display: none; }

    .info {
      display: flex;
      align-items: center;
      gap: var(--space-4);
      padding: var(--space-4) var(--space-6);
      border: 1px solid var(--color-border);
      border-radius: var(--radius-lg);
      background: var(--color-surface);
    }
    .info p { margin: var(--space-1) 0 0; }
    .info__icon { display: grid; place-items: center; flex: none; width: 48px; height: 48px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }

    .actions { display: flex; justify-content: center; align-items: center; gap: var(--space-4); }
    .btn-ghost { background: var(--color-surface); border-color: transparent; color: var(--color-text-muted); min-width: 120px; }
    .btn-round {
      display: grid;
      place-items: center;
      width: 56px;
      height: 56px;
      border: 0;
      border-radius: var(--radius-full);
      background: var(--color-primary);
      color: var(--color-primary-contrast);
      cursor: pointer;
      box-shadow: 0 8px 20px var(--color-shadow-primary);
      transition: transform var(--dur-fast) var(--ease-standard);
    }
    .btn-round:hover:not([disabled]) { transform: translateX(4px); }
    .btn-round:active:not([disabled]) { transform: scale(0.94); }
    .btn-round:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 4px; }
    .btn-round[disabled] { opacity: 0.5; cursor: not-allowed; }

    @media (min-width: 720px) {
      .welcome { padding: var(--space-8); gap: var(--space-6); }
      .title { font-size: var(--font-3xl); }
      .choices { grid-template-columns: repeat(3, 1fr); }
      .choice {
        grid-template-columns: 1fr;
        grid-template-rows: auto;
        justify-items: center;
        align-content: center;
        gap: var(--space-3);
        min-height: 240px;
        padding: var(--space-6) var(--space-4);
        text-align: center;
      }
      .choice__bubble { grid-row: auto; width: 64px; height: 64px; }
      .choice__text { max-width: 240px; }
    }
    @media (prefers-reduced-motion: reduce) {
      .choice:hover:not([disabled]), .btn-round:hover:not([disabled]) { transform: none; }
    }
  `,
})
export class Bienvenida {
  private readonly uiPrefs = inject(UiPrefs);
  protected prefsDark(): boolean {
    return this.uiPrefs.isDark();
  }
  protected readonly client = inject(GuardianClient);
  protected readonly router = inject(Router);
  protected readonly options = OPTIONS;
  protected readonly selected = signal<Choice | undefined>(undefined);
  private readonly workMode = inject(WorkMode);
  protected readonly step = signal<'choose' | 'connect'>('choose');
  protected readonly url = signal(this.client.apiUrl());
  protected readonly token = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly canContinue = computed(() =>
    this.step() === 'choose' ? true : this.url().trim() !== '' && this.token().trim() !== '',
  );

  /** Proyecto reciente abierto: entra en el modo que usaste la última vez con él. */
  protected afterOpen(initialized: boolean | undefined, mode: WorkModeId): void {
    void this.router.navigate([initialized && mode === 'desarrollo' ? '/adecuacion' : this.workMode.home(mode)]);
  }

  /** Auditoría y Desarrollar abren un proyecto en ese modo; Crear app abre el asistente. */
  async choose(choice: Choice): Promise<void> {
    this.error.set('');
    this.selected.set(choice);
    if (choice === 'crear') {
      this.workMode.prepare('desarrollo');
      await this.router.navigate(['/nueva-app']);
      return;
    }
    const mode = choice === 'auditoria' ? 'auditoria' : 'desarrollo';
    this.busy.set(true);
    try {
      this.workMode.prepare(mode);
      const s = await this.client.openProject();
      if (s.ready) await this.router.navigate([s.initialized && mode === 'desarrollo' ? '/adecuacion' : this.workMode.home(mode)]);
      else if (s.error) this.error.set(`No se pudo abrir el proyecto: ${s.error}`);
      if (!s.ready) this.workMode.clearPending();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  async connect(): Promise<void> {
    if (!this.canContinue()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      this.client.configureRemote(this.url().trim(), this.token().trim());
      const h = await this.client.health();
      if (!h.ok) throw new Error('El servidor respondió con error.');
      await this.client.refreshProject();
      await this.router.navigate(['/inicio']);
    } catch (e) {
      this.client.disconnect();
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
