import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { safeResource } from '../core/safe-resource';
import type { RecentProjectDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

/** Acceso rápido a los últimos proyectos (escritorio). */
@Component({
  selector: 'app-recent-projects',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (client.isDesktop) {
      <header class="head">
        <h2>Proyectos recientes <span class="count">{{ list.value()?.length ?? 0 }}</span></h2>
        <button type="button" class="more" (click)="openNew()">Abrir… <app-icon name="chevron" [size]="14" /></button>
      </header>
      <ul class="side-list" role="list">
        @for (r of list.value() ?? []; track r.path) {
          <li>
            <button type="button" class="item" [class.is-current]="r.path === client.project().path" [disabled]="!r.available || r.path === client.project().path" (click)="open(r)" [title]="r.path">
              <span class="ico"><app-icon name="folder" [size]="16" /></span>
              <span class="txt"><strong>{{ r.name }}</strong><span class="muted">{{ r.path === client.project().path ? 'Abierto ahora' : r.available ? r.path : 'No disponible' }}</span></span>
              @if (r.path !== client.project().path && r.available) { <app-icon name="chevron" [size]="14" /> }
            </button>
          </li>
        } @empty {
          <li class="muted empty">Los proyectos que abras aparecerán aquí.</li>
        }
      </ul>
      @if (error()) { <p class="err">{{ error() }}</p> }
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-3); }
    .head { display: flex; align-items: center; justify-content: space-between; }
    .head h2 { margin: 0; font-size: var(--font-lg); }
    .count { color: var(--color-success); font-size: var(--font-sm); }
    .more { display: inline-flex; align-items: center; gap: 2px; border: 0; background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .side-list { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
    .item { display: flex; align-items: center; gap: var(--space-3); width: 100%; padding: var(--space-3); border: 0; border-radius: var(--radius-md); background: var(--color-surface-alt); color: var(--color-text); font: inherit; text-align: left; cursor: pointer; }
    .item:hover:not([disabled]) { background: var(--color-primary-soft); }
    .item[disabled] { cursor: default; }
    .item.is-current { box-shadow: inset 0 0 0 1px var(--color-primary); }
    .ico { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: var(--radius-full); background: var(--color-info-soft); color: var(--color-info); }
    .txt { display: grid; flex: 1; min-width: 0; font-size: var(--font-sm); }
    .txt .muted { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .muted { color: var(--color-text-muted); font-size: var(--font-xs); }
    .empty { padding: var(--space-3); }
    .err { margin: 0; color: var(--color-danger); font-size: var(--font-xs); }
  `,
})
export class RecentProjects {
  protected readonly client = inject(GuardianClient);
  protected readonly list = safeResource({ params: () => this.client.projectVersion(), loader: () => this.client.recentProjects() });
  protected readonly error = signal('');

  protected async open(r: RecentProjectDto): Promise<void> {
    try {
      await this.client.openRecentProject(r.path);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected async openNew(): Promise<void> {
    try {
      await this.client.openProject();
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }
}
