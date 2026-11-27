import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { UiPrefs } from '../core/ui-prefs';
import { GuardianClient } from '../core/guardian-client';
import { LangSwitch } from '../shared/lang-switch';
import { Icon } from '../shared/icon';
import { OpenProjects } from '../shared/open-projects';

type Choice = 'local' | 'server' | 'preview';

interface Option {
  id: Choice;
  icon: string;
  title: string;
  text: string;
  tone: 'primary' | 'info' | 'accent';
  desktopOnly?: boolean;
}

const OPTIONS: Option[] = [
  { id: 'local', icon: 'folder', title: 'En este equipo', text: 'Abre un proyecto con su carpeta .guardian. Todo corre local, sin red.', tone: 'primary', desktopOnly: true },
  { id: 'server', icon: 'server', title: 'Conectar a mi servidor', text: 'Usa tu API de Guardian con token. Para la PWA, el móvil y equipos.', tone: 'info' },
  { id: 'preview', icon: 'eye', title: 'Solo vista previa', text: 'Mira tu app en web y móvil mientras la desarrollas.', tone: 'accent' },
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
        <app-open-projects (opened)="router.navigate([$event.initialized ? '/adecuacion' : '/inicio'])" />
        <a class="create" routerLink="/nueva-app">
          <span class="create__icon"><app-icon name="plus" [size]="22" /></span>
          <span><strong>Crear una app nueva</strong><span class="muted">Empieza por la arquitectura (Angular, NestJS, PostgreSQL) con la seguridad incluida.</span></span>
          <app-icon name="arrow" [size]="20" />
        </a>
      }
      @if (step() === 'choose') {
        <div class="choices" role="radiogroup" aria-label="Modo de uso">
          @for (o of options; track o.id) {
            <button
              type="button"
              class="choice"
              role="radio"
              [attr.aria-checked]="selected() === o.id"
              [class.is-selected]="selected() === o.id"
              [disabled]="o.desktopOnly && !client.isDesktop"
              (click)="selected.set(o.id)"
              (dblclick)="selected.set(o.id); next()"
            >
              <span class="choice__bubble" [class]="'tone-' + o.tone"><app-icon [name]="o.icon" [size]="30" /></span>
              <strong class="choice__title">{{ o.title }}</strong>
              <span class="choice__text">{{ o.desktopOnly && !client.isDesktop ? 'Disponible en la app de escritorio.' : o.text }}</span>
            </button>
          }
        </div>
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

      <footer class="actions">
        @if (step() === 'connect') {
          <button type="button" class="btn btn-ghost" (click)="step.set('choose'); error.set('')">Atrás</button>
        }
        <button
          type="button"
          class="btn-round"
          [attr.aria-label]="busy() ? 'Procesando' : 'Continuar'"
          [disabled]="busy() || !canContinue()"
          (click)="step() === 'choose' ? next() : connect()"
        >
          <app-icon name="arrow" [size]="24" />
        </button>
      </footer>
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
  protected readonly selected = signal<Choice>(this.client.isDesktop ? 'local' : 'server');
  protected readonly step = signal<'choose' | 'connect'>('choose');
  protected readonly url = signal(this.client.apiUrl());
  protected readonly token = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly canContinue = computed(() =>
    this.step() === 'choose' ? true : this.url().trim() !== '' && this.token().trim() !== '',
  );

  async next(): Promise<void> {
    this.error.set('');
    const choice = this.selected();
    if (choice === 'preview') {
      await this.router.navigate(['/vista-previa']);
      return;
    }
    if (choice === 'server') {
      this.step.set('connect');
      return;
    }
    this.busy.set(true);
    try {
      const s = await this.client.openProject();
      if (s.ready) await this.router.navigate([s.initialized ? '/adecuacion' : '/inicio']);
      else if (s.error) this.error.set(`No se pudo abrir el proyecto: ${s.error}`);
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
