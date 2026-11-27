import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { TechnologyDto } from '@guardian/contracts';
import { TECH_LOGOS } from './tech-logos';

/** Logo de una tecnología en un solo color (sigue el color del texto). */
@Component({
  selector: 'app-tech-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (path(); as d) {
      <svg viewBox="0 0 24 24" [attr.width]="size()" [attr.height]="size()" aria-hidden="true" focusable="false"><path [attr.d]="d" /></svg>
    }
  `,
  styles: `
    :host { display: inline-flex; flex: none; }
    svg { fill: currentColor; }
  `,
})
export class TechLogo {
  readonly id = input.required<string | undefined>();
  readonly size = input(16);
  protected readonly path = computed(() => (this.id() ? TECH_LOGOS[this.id()!] : undefined));
}

/** Tecnologías elegidas para el proyecto, con su logo, versión y para qué se usan. */
@Component({
  selector: 'app-tech-stack',
  imports: [TechLogo],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="techs" aria-label="Tecnologías del proyecto">
      @for (t of techs(); track t.id) {
        <li class="tech" [class.tech--lead]="t.id === 'angular'">
          <span class="tech__logo"><app-tech-logo [id]="t.id" [size]="22" /></span>
          <span class="tech__text">
            <strong>{{ t.name }}@if (t.version) { <span class="tech__ver">v{{ t.version }}</span> }</strong>
            <span class="tech__role" [title]="t.role">{{ t.role }}</span>
          </span>
        </li>
      }
    </ul>
  `,
  styles: `
    :host { display: block; }
    .techs { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: var(--space-2); }
    .tech { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3); border-radius: var(--radius-lg); background: var(--color-surface-alt); min-width: 0; }
    .tech__logo { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-text); }
    .tech--lead .tech__logo { background: var(--color-primary-soft); color: var(--color-primary); }
    .tech__text { display: grid; min-width: 0; }
    .tech__text strong { font-size: var(--font-sm); }
    .tech__ver { margin-left: var(--space-1); font-weight: 400; font-size: var(--font-xs); color: var(--color-text-muted); }
    .tech__role { font-size: var(--font-xs); color: var(--color-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  `,
})
export class TechStack {
  readonly techs = input.required<readonly TechnologyDto[]>();
}
