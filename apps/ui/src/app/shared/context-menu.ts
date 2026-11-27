import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, input, output, signal, viewChild } from '@angular/core';
import { Icon } from './icon';

/** Opción del menú contextual. `id` vuelve en (pick); `sep` dibuja una línea antes. */
export interface MenuItem {
  id: string;
  label: string;
  icon?: string;
  /** Atajo que se muestra a la derecha (solo texto). */
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  sep?: boolean;
}

/**
 * Menú de clic derecho (como en WebStorm/VS Code): se posiciona en el cursor sin salirse de la
 * ventana, se navega con flechas/Enter, y se cierra con Escape, clic fuera, scroll o al elegir.
 */
@Component({
  selector: 'app-context-menu',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:pointerdown)': 'onOutside($event)',
    '(window:blur)': 'closed.emit()',
    '(window:resize)': 'closed.emit()',
    '(document:wheel)': 'onOutside($event)',
  },
  template: `
    <div #box class="menu" role="menu" tabindex="-1" [style.left.px]="pos().x" [style.top.px]="pos().y" [attr.aria-label]="label()" (keydown)="onKey($event)" (contextmenu)="$event.preventDefault()">
      @for (it of items(); track it.id; let i = $index) {
        @if (it.sep && i > 0) { <div class="sep" role="separator"></div> }
        <button
          type="button"
          role="menuitem"
          class="item"
          [class.is-danger]="it.danger"
          [class.is-focus]="focus() === i"
          [disabled]="it.disabled"
          (pointerenter)="focus.set(i)"
          (click)="choose(it)"
        >
          <span class="ic">@if (it.icon) { <app-icon [name]="it.icon" [size]="14" /> }</span>
          <span class="lbl">{{ it.label }}</span>
          @if (it.hint) { <kbd>{{ it.hint }}</kbd> }
        </button>
      }
    </div>
  `,
  styles: `
    .menu {
      position: fixed; z-index: 1000; min-width: 220px; max-width: 320px; max-height: calc(100dvh - 16px); overflow-y: auto;
      padding: var(--space-1); border-radius: var(--radius-sm); border: 1px solid var(--color-border);
      background: var(--color-surface); box-shadow: 0 16px 40px var(--color-shadow-soft);
      animation: pop var(--dur-fast) var(--ease-standard);
    }
    .menu:focus { outline: none; }
    @keyframes pop { from { opacity: 0; transform: scale(0.98); } }
    .item {
      display: flex; align-items: center; gap: var(--space-2); width: 100%; min-height: 28px; padding: 0 var(--space-2);
      border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text);
      font-size: var(--font-sm); text-align: left; cursor: pointer;
    }
    .item.is-focus:not(:disabled) { background: var(--color-primary-soft); }
    .item:disabled { color: var(--color-text-muted); opacity: 0.6; cursor: default; }
    .item.is-danger:not(:disabled) { color: var(--color-danger); }
    .ic { display: inline-grid; place-items: center; width: 16px; flex: none; color: var(--color-text-muted); }
    .is-danger .ic { color: inherit; }
    .lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    kbd { font-family: inherit; font-size: var(--font-xs); color: var(--color-text-muted); }
    .sep { height: 1px; margin: var(--space-1) var(--space-2); background: var(--color-border); }
  `,
})
export class ContextMenu {
  readonly items = input.required<MenuItem[]>();
  readonly x = input.required<number>();
  readonly y = input.required<number>();
  readonly label = input('Opciones');
  readonly pick = output<string>();
  readonly closed = output<void>();

  protected readonly focus = signal(-1);
  private readonly box = viewChild.required<ElementRef<HTMLElement>>('box');
  private readonly size = signal({ w: 0, h: 0 });

  /** Si no cabe a la derecha/abajo del cursor, se abre hacia el otro lado. */
  protected readonly pos = computed(() => {
    const { w, h } = this.size();
    const vw = globalThis.innerWidth ?? 1200;
    const vh = globalThis.innerHeight ?? 800;
    const x = this.x() + w > vw - 8 ? Math.max(8, this.x() - w) : this.x();
    const y = this.y() + h > vh - 8 ? Math.max(8, vh - h - 8) : this.y();
    return { x, y };
  });

  constructor() {
    afterNextRender(() => {
      const el = this.box().nativeElement;
      this.size.set({ w: el.offsetWidth, h: el.offsetHeight });
      el.focus();
    });
  }

  protected choose(it: MenuItem): void {
    if (it.disabled) return;
    this.pick.emit(it.id);
    this.closed.emit();
  }

  protected onOutside(ev: Event): void {
    if (!this.box().nativeElement.contains(ev.target as Node)) this.closed.emit();
  }

  protected onKey(ev: KeyboardEvent): void {
    const list = this.items();
    const step = (d: number) => {
      let i = this.focus();
      for (let n = 0; n < list.length; n++) {
        i = (i + d + list.length) % list.length;
        if (!list[i].disabled) return this.focus.set(i);
      }
    };
    if (ev.key === 'ArrowDown') step(1);
    else if (ev.key === 'ArrowUp') step(-1);
    else if (ev.key === 'Home') (this.focus.set(-1), step(1));
    else if (ev.key === 'End') (this.focus.set(list.length), step(-1));
    else if (ev.key === 'Enter' || ev.key === ' ') {
      const it = list[this.focus()];
      if (it) this.choose(it);
    } else if (ev.key === 'Escape' || ev.key === 'Tab') this.closed.emit();
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  }
}
