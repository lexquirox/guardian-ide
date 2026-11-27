import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { I18n, type Lang } from '../core/i18n';

/** Selector de idioma con bandera: español (República Dominicana, predeterminado) e inglés. */
@Component({
  selector: 'app-lang-switch',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="lang" [class.lang--compact]="compact()" role="group" aria-label="Idioma / Language" data-no-i18n>
      @for (l of langs; track l.id) {
        <button type="button" class="lang__btn" [class.is-on]="i18n.lang() === l.id" [attr.aria-pressed]="i18n.lang() === l.id" [title]="l.name" (click)="pick(l.id)">
          <img [src]="l.flag" width="20" height="14" alt="" />
          @if (!compact()) { <span>{{ l.short }}</span> }
        </button>
      }
    </div>
  `,
  styles: `
    .lang { display: inline-flex; gap: var(--space-1); padding: var(--space-1); border-radius: var(--radius-full); background: var(--color-surface-alt); }
    .lang__btn { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 32px; padding: 0 var(--space-2); border: 1px solid transparent; border-radius: var(--radius-full); background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); font-weight: 600; cursor: pointer; }
    .lang__btn.is-on { border-color: var(--color-border); background: var(--color-surface); color: var(--color-text); }
    .lang__btn img { display: block; border-radius: var(--radius-sm); box-shadow: 0 0 0 1px var(--color-border); }
  `,
})
export class LangSwitch {
  protected readonly i18n = inject(I18n);
  readonly compact = input(false);
  protected readonly langs: { id: Lang; name: string; short: string; flag: string }[] = [
    { id: 'es', name: 'Español', short: 'ES', flag: 'flags/do.svg' },
    { id: 'en', name: 'English', short: 'EN', flag: 'flags/us.svg' },
  ];
  protected pick(l: Lang): void {
    void this.i18n.set(l);
  }
}
