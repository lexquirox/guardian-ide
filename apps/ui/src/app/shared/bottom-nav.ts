import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { GuardianClient } from '../core/guardian-client';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { NAVIGATION } from '../core/design.generated';
import { Icon } from './icon';

/** En el teléfono vinculado: lo que se usa a distancia (el inicio es el chat). */
const PHONE_NAV = {
  ...NAVIGATION,
  items: [
    { emphasized: false, id: 'chat', label: 'Chat', icon: 'chat', route: '/chat' },
    { emphasized: false, id: 'app', label: 'Mi app', icon: 'monitor', route: '/mi-app' },
    { emphasized: true, id: 'new', label: 'Nueva', icon: 'plus', route: '/nueva' },
    { emphasized: false, id: 'proposals', label: 'Propuestas', icon: 'inbox', route: '/propuestas' },
    { emphasized: false, id: 'progress', label: 'Progreso', icon: 'flag', route: '/progreso' },
  ],
};

/**
 * Menú inferior flotante tipo Instagram (píldora sobre el contenido).
 * Referencia: .guardian/design/mobile-nav/flotante-instagram.md
 * Los elementos salen de design.yaml (navigation), no se definen aquí.
 */
@Component({
  selector: 'app-bottom-nav',
  imports: [RouterLink, RouterLinkActive, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.is-compact]': 'compact()' },
  template: `
    <nav class="bar" aria-label="Navegación principal">
      @for (item of nav.items; track item.id) {
        <a
          class="item"
          [class.item--center]="item.emphasized"
          [routerLink]="item.route"
          routerLinkActive="is-active"
          [attr.aria-label]="item.label"
          [title]="item.label"
        >
          <span class="item__icon"><app-icon [name]="item.icon" [size]="24" /></span>
          @if (nav.showLabels) { <span class="item__label">{{ item.label }}</span> }
        </a>
      }
    </nav>
  `,
  styles: `
    :host {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 30;
      display: flex;
      justify-content: center;
      padding: 0 var(--space-4) calc(var(--space-3) + env(safe-area-inset-bottom));
      pointer-events: none;
    }
    .bar {
      display: grid;
      grid-auto-flow: column;
      grid-auto-columns: 1fr;
      align-items: center;
      width: 100%;
      max-width: 420px;
      height: 60px;
      padding: 0 var(--space-2);
      border: 1px solid var(--color-border);
      border-radius: var(--radius-full);
      background: color-mix(in srgb, var(--color-surface) 82%, transparent);
      backdrop-filter: blur(18px) saturate(1.4);
      -webkit-backdrop-filter: blur(18px) saturate(1.4);
      box-shadow: 0 10px 30px var(--color-shadow-soft);
      pointer-events: auto;
      transform-origin: 50% 100%;
      transition: transform var(--dur-base) var(--ease-standard), opacity var(--dur-base) var(--ease-standard);
    }
    :host(.is-compact) .bar { transform: scale(0.94); opacity: 0.88; }
    .item {
      position: relative;
      display: grid;
      place-items: center;
      gap: var(--space-1);
      min-width: 44px;
      min-height: 44px;
      color: var(--color-text-muted);
      text-decoration: none;
      font-size: var(--font-xs);
      -webkit-tap-highlight-color: transparent;
      transition: color var(--dur-fast) var(--ease-standard);
    }
    .item__icon {
      display: grid;
      place-items: center;
      width: 48px;
      height: 40px;
      border-radius: var(--radius-full);
      transition: background var(--dur-fast) var(--ease-standard), transform var(--dur-fast) var(--ease-standard);
    }
    .item:active .item__icon { transform: scale(0.92); }
    .item.is-active { color: var(--color-primary); }
    .item.is-active .item__icon { background: var(--color-primary-soft); }
    .item.is-active::after {
      content: '';
      position: absolute;
      bottom: 0;
      width: 4px;
      height: 4px;
      border-radius: var(--radius-full);
      background: var(--color-primary);
    }
    .item--center .item__icon {
      width: 44px;
      height: 44px;
      border-radius: var(--radius-md);
      background: var(--color-primary);
      color: var(--color-primary-contrast);
      box-shadow: 0 6px 16px var(--color-shadow-primary);
    }
    .item--center.is-active .item__icon { background: var(--color-primary); }
    .item--center.is-active::after { display: none; }
    .item:focus-visible { outline: none; }
    .item:focus-visible .item__icon { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    @media (min-width: 960px) { :host { display: none; } }
    @media (prefers-reduced-motion: reduce) {
      .bar, .item__icon { transition: none; }
      :host(.is-compact) .bar { transform: none; }
    }
  `,
})
export class BottomNav {
  protected readonly nav = inject(GuardianClient).isRelay ? PHONE_NAV : NAVIGATION;
  /** Se compacta al bajar con el scroll y vuelve al subir (como Instagram). */
  protected readonly compact = signal(false);

  constructor() {
    const last = new WeakMap<EventTarget, number>();
    const onScroll = (ev: Event) => {
      const el = ev.target instanceof Element ? ev.target : document.scrollingElement;
      if (!el) return;
      const top = el.scrollTop;
      const prev = last.get(el) ?? 0;
      if (Math.abs(top - prev) < 8) return;
      this.compact.set(top > prev && top > 40);
      last.set(el, top);
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    inject(DestroyRef).onDestroy(() => document.removeEventListener('scroll', onScroll, { capture: true }));
  }
}
