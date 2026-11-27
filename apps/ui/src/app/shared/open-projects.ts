import { ChangeDetectionStrategy, Component, inject, output, signal } from '@angular/core';
import { safeResource } from '../core/safe-resource';
import type { RecentProjectDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

/**
 * "Tus proyectos" en la bienvenida: los abiertos recientemente como tarjetas.
 * Al elegir uno, Guardian lo carga con su política, reglas, diseño, chat e historial.
 * Referencia: .guardian/design/selection/ (tarjetas centrales de selección).
 */
@Component({
  selector: 'app-open-projects',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (list.value()?.length) {
      <section class="projects" aria-label="Proyectos abiertos recientemente">
        <header class="head">
          <h2>Continuar con un proyecto</h2>
          <span class="muted">Se carga con su política, reglas, diseño, conversaciones y archivos abiertos.</span>
        </header>
        <div class="grid">
          @for (p of list.value()!.slice(0, 6); track p.path; let first = $first) {
            <button type="button" class="card" [class.card--main]="first" [disabled]="!p.available || busy()" (click)="open(p)" [title]="p.path">
              <span class="bubble"><app-icon name="folder" [size]="22" /></span>
              <span class="txt">
                <strong>{{ p.name }}</strong>
                <span class="muted path">{{ p.available ? p.path : 'Ya no existe o no tiene .guardian/' }}</span>
              </span>
              @if (first && p.available) { <span class="tag">Último</span> }
              <app-icon name="arrow" [size]="18" class="go" />
            </button>
          }
        </div>
        @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
        <p class="or muted">o elige cómo quieres usar Guardian:</p>
      </section>
    }
  `,
  styles: `
    .projects { display: grid; gap: var(--space-3); }
    .head h2 { margin: 0 0 var(--space-1); font-size: var(--font-lg); }
    .muted { color: var(--color-text-muted); font-size: var(--font-sm); }
    .grid { display: grid; gap: var(--space-3); grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
    .card {
      position: relative; display: flex; align-items: center; gap: var(--space-3);
      padding: var(--space-4); border: 0; border-radius: var(--radius-xl);
      background: var(--color-surface); color: var(--color-text); font: inherit; text-align: left; cursor: pointer;
      box-shadow: 0 8px 24px var(--color-shadow-soft);
      transition: transform var(--dur-base) var(--ease-standard), background var(--dur-base) var(--ease-standard);
    }
    .card:hover:not([disabled]) { transform: translateY(-3px); }
    .card[disabled] { cursor: not-allowed; opacity: 0.55; }
    .card--main { background: var(--color-primary); color: var(--color-primary-contrast); box-shadow: 0 12px 28px var(--color-shadow-primary); }
    .card--main .muted { color: var(--color-primary-contrast); opacity: 0.8; }
    .bubble { display: grid; place-items: center; flex: none; width: 44px; height: 44px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .txt { display: grid; flex: 1; min-width: 0; }
    .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--font-xs); }
    .tag { position: absolute; top: var(--space-2); right: var(--space-3); padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary-strong); font-size: var(--font-xs); }
    .go { flex: none; opacity: 0.7; }
    .err { margin: 0; color: var(--color-danger); font-size: var(--font-sm); }
    .or { margin: var(--space-3) 0 0; }
    @media (prefers-reduced-motion: reduce) { .card { transition: none; } }
  `,
})
export class OpenProjects {
  private readonly client = inject(GuardianClient);
  readonly opened = output<{ initialized?: boolean }>();
  protected readonly list = safeResource({ loader: () => this.client.recentProjects() });
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected async open(p: RecentProjectDto): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const s = await this.client.openRecentProject(p.path);
      if (s.ready) this.opened.emit({ initialized: s.initialized });
      else this.error.set(s.error ?? 'No se pudo abrir el proyecto.');
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
