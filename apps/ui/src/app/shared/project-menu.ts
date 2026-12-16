import { ProjectActions } from './project-actions';
import { ChangeDetectionStrategy, Component, ElementRef, HostListener, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { RecentProjectDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

/**
 * Selector de proyecto dentro de la app (sin depender del menú Archivo):
 * abrir otro proyecto, reabrir uno reciente o volver a la bienvenida.
 */
@Component({
  selector: 'app-project-menu',
  imports: [Icon, ProjectActions],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="trigger" [class.is-compact]="compact()" (click)="toggle()" [attr.aria-expanded]="open()" aria-haspopup="menu"
      [title]="'Proyecto: ' + (client.project().name ?? 'ninguno') + ' · cambiar'">
      <app-icon [name]="client.isDesktop ? 'folder' : 'server'" [size]="18" />
      @if (!compact()) {
        <span class="label">
          <strong>{{ client.project().name ?? 'Sin proyecto' }}</strong>
          <span class="muted">{{ client.isDesktop ? 'Escritorio · local' : 'Remoto' }}</span>
        </span>
        <app-icon name="chevron" [size]="14" class="chev" />
      }
    </button>

    @if (open()) {
      <div class="menu" role="menu" [class.menu--side]="compact()">
        @if (client.isDesktop) {
          <button type="button" role="menuitem" class="item item--primary" (click)="openNew()">
            <app-icon name="folder" [size]="16" /> Abrir proyecto… <kbd>⌘O</kbd>
          </button>
          @if (recent().length) {
            <p class="heading">Recientes</p>
            @for (r of recent(); track r.path) {
              <div class="ritem">
              <button type="button" role="menuitem" class="item" [disabled]="!r.available || r.path === client.project().path" (click)="openRecent(r)" [title]="r.path">
                <app-icon name="files" [size]="16" />
                <span class="item__text"><span>{{ r.name }}</span><span class="muted path">{{ r.path }}</span></span>
                @if (r.path === client.project().path) { <span class="tag">abierto</span> } @else if (!r.available) { <span class="tag">no disponible</span> }
              </button>
                <app-project-actions [path]="r.path" [name]="r.name" [available]="r.available" [compact]="true" (changed)="reloadRecent()" />
              </div>
            }
          }
          <span class="sep"></span>
        }
        <button type="button" role="menuitem" class="item" (click)="go('/bienvenida')"><app-icon name="home" [size]="16" /> Bienvenida y conexión</button>
        @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
      </div>
    }
  `,
  styles: `
    :host { position: relative; display: block; }
    .trigger {
      display: flex; align-items: center; gap: var(--space-3);
      width: 100%; min-height: 44px; padding: var(--space-3);
      border: 0; border-radius: var(--radius-sm);
      background: var(--color-surface-alt); color: var(--color-text);
      font: inherit; text-align: left; cursor: pointer;
    }
    .trigger:hover { background: var(--color-primary-soft); }
    .trigger.is-compact { justify-content: center; padding: 0; }
    .label { display: grid; flex: 1; min-width: 0; }
    .label strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .muted { color: var(--color-text-muted); font-size: var(--font-xs); }
    .chev { color: var(--color-text-muted); transform: rotate(-90deg); }
    .menu {
      position: absolute; bottom: calc(100% + var(--space-2)); left: 0; z-index: 20;
      display: grid; gap: 2px; width: 300px; padding: var(--space-2);
      border: 1px solid var(--color-border); border-radius: var(--radius-md);
      background: var(--color-surface); box-shadow: 0 12px 32px var(--color-shadow-soft);
    }
    .menu--side { bottom: 0; left: calc(100% + var(--space-3)); }
    .ritem { display: flex; align-items: center; gap: var(--space-1); }
    .ritem .item { flex: 1; min-width: 0; }
    .item {
      display: flex; align-items: center; gap: var(--space-3);
      min-height: 40px; padding: 0 var(--space-3);
      border: 0; border-radius: var(--radius-sm);
      background: transparent; color: var(--color-text);
      font: inherit; font-size: var(--font-sm); text-align: left; cursor: pointer;
    }
    .item:hover:not([disabled]) { background: var(--color-surface-alt); }
    .item[disabled] { cursor: default; opacity: 0.6; }
    .item--primary { color: var(--color-primary); font-weight: 600; }
    .item__text { display: grid; flex: 1; min-width: 0; }
    .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    kbd { margin-left: auto; color: var(--color-text-muted); font: var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; }
    .heading { margin: var(--space-2) var(--space-3) var(--space-1); color: var(--color-text-muted); font-size: var(--font-xs); font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
    .tag { padding: 1px var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); }
    .sep { height: 1px; margin: var(--space-1) 0; background: var(--color-border); }
    .error { margin: var(--space-2) var(--space-3); color: var(--color-danger); font-size: var(--font-xs); }
  `,
})
export class ProjectMenu {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  private readonly host = inject(ElementRef<HTMLElement>);
  /** Menú lateral contraído: solo el icono y el menú se abre a la derecha. */
  readonly compact = input(false);

  protected readonly open = signal(false);
  protected readonly recent = signal<RecentProjectDto[]>([]);
  protected readonly error = signal('');

  @HostListener('document:click', ['$event'])
  protected onDocClick(e: Event): void {
    if (this.open() && !this.host.nativeElement.contains(e.target as Node)) this.open.set(false);
  }

  @HostListener('document:keydown.escape')
  protected onEsc(): void {
    this.open.set(false);
  }

  protected async toggle(): Promise<void> {
    this.error.set('');
    this.open.update((v) => !v);
    if (this.open()) this.recent.set(await this.client.recentProjects());
  }

  protected async openNew(): Promise<void> {
    this.open.set(false);
    try {
      const s = await this.client.openProject();
      if (s.ready && s.initialized) await this.router.navigate(['/adecuacion']);
    } catch (e) {
      this.error.set((e as Error).message);
      this.open.set(true);
    }
  }

  protected async reloadRecent(): Promise<void> {
    this.recent.set(await this.client.recentProjects());
  }

  protected async openRecent(r: RecentProjectDto): Promise<void> {
    try {
      await this.client.openRecentProject(r.path);
      this.open.set(false);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected go(url: string): void {
    this.open.set(false);
    void this.router.navigateByUrl(url);
  }
}
