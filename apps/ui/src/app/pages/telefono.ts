import { ChangeDetectionStrategy, Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { GuardianClient } from '../core/guardian-client';
import { ChatBubble } from '../shared/chat-bubble';
import { Icon } from '../shared/icon';

/**
 * Pantalla principal del teléfono: el chat con la IA a pantalla completa. Lo que pides
 * se ejecuta en Guardian abierto en tu computadora (a través del relay).
 * Diseño: chat de .guardian/design (mismo panel que el escritorio) con barra superior compacta.
 */
@Component({
  selector: 'app-telefono',
  imports: [ChatBubble, Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="screen">
      <header class="bar">
        <img class="bar__logo" src="icons/icon-192.png" width="32" height="32" alt="" />
        <a class="bar__who" routerLink="/panel" title="Cambiar de proyecto, ver el estado y desplegar">
          <strong>{{ device() }}</strong>
          <span class="bar__state" [class.is-off]="!online()">
            <span class="dot" aria-hidden="true"></span>{{ online() ? (client.project().name ?? 'Sin proyecto abierto') : 'Computadora sin conexión' }}
          </span>
        </a>
        <nav class="bar__nav" aria-label="Secciones">
          <a routerLink="/mi-app" aria-label="Mi app: verla y probarla" title="Mi app"><app-icon name="monitor" [size]="20" /></a>
          <a routerLink="/propuestas" aria-label="Propuestas" title="Propuestas"><app-icon name="inbox" [size]="20" /></a>
          <a routerLink="/panel" aria-label="Panel: proyecto, estado y despliegue" title="Panel y despliegue"><app-icon name="rocket" [size]="20" /></a>
          <a routerLink="/nueva" aria-label="Nuevo encargo" title="Nuevo encargo"><app-icon name="plus" [size]="20" /></a>
          <a routerLink="/ajustes" aria-label="Ajustes y vinculación" title="Ajustes"><app-icon name="settings" [size]="20" /></a>
        </nav>
      </header>
      @if (!online()) {
        <p class="offline" role="alert">
          Abre Guardian en tu computadora y activa <strong>Ajustes → Control desde el teléfono</strong>.
          <button type="button" class="link" (click)="check()">Reintentar</button>
        </p>
      } @else if (!client.project().ready) {
        <p class="offline" role="status">En la computadora no hay un proyecto abierto. <a class="link" routerLink="/panel">Elige uno de tus recientes</a> para chatear sobre él.</p>
      }
      <app-chat-bubble [page]="true" />
    </div>
  `,
  styles: `
    :host { display: block; height: 100dvh; background: var(--color-surface); }
    .screen { display: flex; flex-direction: column; height: 100%; }
    .bar {
      display: flex; align-items: center; gap: var(--space-3); flex: none;
      padding: calc(var(--space-2) + env(safe-area-inset-top)) var(--space-3) var(--space-2);
      border-bottom: 1px solid var(--color-border); background: var(--color-surface);
    }
    .bar__logo { border-radius: var(--radius-sm); }
    .bar__who { flex: 1; min-width: 0; display: grid; font-size: var(--font-sm); color: var(--color-text); text-decoration: none; }
    .bar__who strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bar__state { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-text-muted); font-size: var(--font-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .dot { width: 8px; height: 8px; flex: none; border-radius: var(--radius-full); background: var(--color-success); }
    .is-off .dot { background: var(--color-danger); }
    .bar__nav { display: flex; gap: 0; flex: none; }
    .bar__nav a { display: grid; place-items: center; width: 38px; height: 38px; border-radius: var(--radius-full); color: var(--color-text); }
    .bar__nav a:active { background: var(--color-surface-alt); }
    .bar__nav a:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .offline { margin: 0; padding: var(--space-2) var(--space-4); background: var(--color-warning-soft); font-size: var(--font-sm); }
    .link { border: 0; background: none; color: inherit; text-decoration: underline; font: inherit; cursor: pointer; }
  `,
})
export class Telefono implements OnInit, OnDestroy {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  protected readonly online = computed(() => this.client.relay()?.device?.online ?? false);
  protected readonly device = computed(() => this.client.relay()?.device?.name ?? 'Tu computadora');
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly checking = signal(false);

  ngOnInit(): void {
    // Cada 20 s se comprueba si la computadora sigue en línea (al volver, se recarga el proyecto).
    this.timer = setInterval(() => void this.check(), 20_000);
    document.addEventListener('visibilitychange', this.onVisible);
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
    document.removeEventListener('visibilitychange', this.onVisible);
  }

  private readonly onVisible = () => {
    if (document.visibilityState === 'visible') void this.check();
  };

  protected async check(): Promise<void> {
    if (this.checking()) return;
    this.checking.set(true);
    try {
      const wasOnline = this.online();
      const s = await this.client.relaySession();
      if (!s.paired) return void this.router.navigate(['/vincular']);
      if (s.device?.online && !wasOnline) {
        await this.client.refreshProject().catch(() => undefined);
        this.client.projectVersion.update((v) => v + 1);
      }
    } catch {
      /* sin red: se reintenta en el siguiente ciclo */
    } finally {
      this.checking.set(false);
    }
  }
}
