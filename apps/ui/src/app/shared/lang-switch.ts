import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, signal, viewChild } from '@angular/core';
import { I18n, type Lang } from '../core/i18n';

interface LangOption {
  id: Lang;
  name: string;
  short: string;
  flag: string;
}

/**
 * Selector de idioma: muestra SOLO el idioma activo (bandera, y su nombre con el menú
 * abierto); al pulsarlo se despliega la lista para elegir otro. Con el menú lateral
 * recogido sale a la derecha; abierto, hacia arriba. Español (República Dominicana) es
 * el predeterminado.
 */
@Component({
  selector: 'app-lang-switch',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:click)': 'outside($event)', '(document:keydown.escape)': 'close()', '(window:resize)': 'close()' },
  template: `
    <div class="lang" data-no-i18n>
      <button
        #trigger
        type="button"
        class="lang__current"
        [class.lang__current--compact]="compact()"
        aria-haspopup="listbox"
        [attr.aria-expanded]="open()"
        [title]="'Idioma / Language: ' + active().name"
        [attr.aria-label]="'Idioma / Language: ' + active().name"
        (click)="toggle()"
      >
        <img [src]="active().flag" width="20" height="14" alt="" />
        @if (!compact()) {
          <span class="lang__name">{{ active().name }}</span>
          <svg class="lang__chev" [class.is-open]="open()" width="12" height="12" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        }
      </button>
      @if (open()) {
        <ul class="lang__menu" role="listbox" aria-label="Idioma / Language" [style.left.px]="pos().left" [style.top.px]="pos().top" [style.bottom.px]="pos().bottom">
          @for (l of langs; track l.id) {
            <li role="option" [attr.aria-selected]="l.id === i18n.lang()">
              <button type="button" class="lang__opt" [class.is-on]="l.id === i18n.lang()" (click)="pick(l.id)">
                <img [src]="l.flag" width="20" height="14" alt="" />
                <span>{{ l.name }}</span>
                @if (l.id === i18n.lang()) {
                  <svg class="lang__check" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
                }
              </button>
            </li>
          }
        </ul>
      }
    </div>
  `,
  styles: `
    :host { display: inline-block; min-width: 160px; }
    :host-context(.is-collapsed) { min-width: 0; }
    .lang { display: flex; justify-content: center; }
    .lang__current { display: inline-flex; align-items: center; gap: var(--space-2); width: 100%; min-height: 36px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .lang__current--compact { width: 40px; height: 36px; padding: 0; justify-content: center; }
    .lang__current:hover { border-color: var(--color-primary); }
    .lang__current:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .lang__current img, .lang__opt img { display: block; flex: none; border-radius: var(--radius-sm); box-shadow: 0 0 0 1px var(--color-border); }
    .lang__name { flex: 1; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .lang__chev { flex: none; transition: transform var(--dur-fast) var(--ease-standard); }
    .lang__chev.is-open { transform: rotate(180deg); }
    .lang__menu { position: fixed; z-index: 1000; min-width: 180px; max-height: min(420px, 80vh); overflow-y: auto; margin: 0; padding: var(--space-1); list-style: none; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); box-shadow: 0 8px 24px var(--color-shadow-soft); }
    .lang__opt { display: flex; align-items: center; gap: var(--space-2); width: 100%; min-height: 36px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-sm); background: none; color: var(--color-text); font: inherit; font-size: var(--font-sm); text-align: left; cursor: pointer; }
    .lang__opt span { flex: 1; }
    .lang__opt:hover, .lang__opt:focus-visible { background: var(--color-surface-alt); outline: none; }
    .lang__opt.is-on { color: var(--color-primary); font-weight: 600; }
    .lang__check { flex: none; }
  `,
})
export class LangSwitch {
  protected readonly i18n = inject(I18n);
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly trigger = viewChild<ElementRef<HTMLButtonElement>>('trigger');
  readonly compact = input(false);

  protected readonly langs: LangOption[] = [
    { id: 'es', name: 'Español', short: 'ES', flag: 'flags/do.svg' },
    { id: 'en', name: 'English', short: 'EN', flag: 'flags/us.svg' },
    { id: 'zh', name: '中文', short: 'ZH', flag: 'flags/cn.svg' },
    { id: 'ru', name: 'Русский', short: 'RU', flag: 'flags/ru.svg' },
    { id: 'fr', name: 'Français', short: 'FR', flag: 'flags/fr.svg' },
    { id: 'it', name: 'Italiano', short: 'IT', flag: 'flags/it.svg' },
    { id: 'ja', name: '日本語', short: 'JA', flag: 'flags/jp.svg' },
    { id: 'de', name: 'Deutsch', short: 'DE', flag: 'flags/de.svg' },
    { id: 'ar', name: 'العربية', short: 'AR', flag: 'flags/sa.svg' },
    { id: 'hi', name: 'हिन्दी', short: 'HI', flag: 'flags/in.svg' },
  ];
  protected readonly active = computed(() => this.langs.find((l) => l.id === this.i18n.lang()) ?? this.langs[0]!);
  protected readonly open = signal(false);
  protected readonly pos = signal<{ left: number; top?: number; bottom?: number }>({ left: 0 });

  protected toggle(): void {
    if (this.open()) return this.close();
    const r = this.trigger()?.nativeElement.getBoundingClientRect();
    if (r) {
      // Menú recogido: a la derecha del botón. Abierto: encima, alineado a la izquierda.
      if (this.compact()) this.pos.set({ left: r.right + 8, top: Math.max(8, Math.min(r.top, window.innerHeight - 100)) });
      // Abierto: hacia arriba si hay espacio (pie del menú lateral); si no, hacia abajo.
      else if (r.top > 140) this.pos.set({ left: r.left, bottom: window.innerHeight - r.top + 6 });
      else this.pos.set({ left: r.left, top: r.bottom + 6 });
    }
    this.open.set(true);
  }

  close(): void {
    this.open.set(false);
  }

  protected outside(e: Event): void {
    if (this.open() && !this.host.nativeElement.contains(e.target as Node)) this.close();
  }

  protected pick(l: Lang): void {
    this.close();
    if (l !== this.i18n.lang()) void this.i18n.set(l);
    this.trigger()?.nativeElement.focus();
  }
}
