import { ChangeDetectionStrategy, Component, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { DatePipe } from '@angular/common';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

/** Texto de un error (sin el prefijo técnico del puente de Electron). */
function message(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

/**
 * Aviso de versión nueva al pie del menú lateral (solo escritorio). Guardian consulta la
 * versión publicada en GitHub (lexquirox/guardian-ide) al abrir y cada 6 horas. Al pulsarlo: el instalador para esta
 * computadora, la página de descargas y las versiones en GitHub. Nada se instala solo.
 */
@Component({
  selector: 'app-update-notice',
  imports: [DatePipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:click)': 'outside($event)', '(document:keydown.escape)': 'open.set(false)', '(window:resize)': 'open.set(false)' },
  template: `
    @if (client.isDesktop) {
      @if (client.appUpdate(); as u) {
        @if (u.available) {
          <button #trigger type="button" class="upd" [class.upd--compact]="compact()" [attr.aria-expanded]="open()" aria-haspopup="dialog" [title]="'Nueva versión ' + u.latest + ' disponible'" (click)="toggle()">
            <span class="upd__icon"><app-icon name="rocket" [size]="16" /><span class="upd__dot" aria-hidden="true"></span></span>
            @if (!compact()) { <span class="upd__text"><strong>Nueva versión {{ u.latest }}</strong><span>Tienes la {{ u.current }} · actualizar</span></span> }
          </button>
        } @else if (!compact()) {
          <button #trigger type="button" class="ver" [disabled]="checking()" (click)="check()" [title]="u.error ?? 'Buscar una versión nueva en GitHub'">
            Guardian {{ u.current }} · {{ checking() ? 'buscando…' : u.error ? 'no se pudo comprobar' : 'al día' }}
          </button>
        }

        @if (open() && u.available) {
          <div class="pop" role="dialog" aria-label="Versión nueva de Guardian" [style.left.px]="pos().left" [style.bottom.px]="pos().bottom">
            <header>
              <strong>Guardian {{ u.latest }} está disponible</strong>
              <span class="muted">Tienes la {{ u.current }}@if (u.publishedAt) { · publicada el {{ u.publishedAt | date: 'd MMM y' }} }</span>
            </header>
            @if (u.download; as d) {
              <a class="btn-main" [href]="d.url" target="_blank" rel="noopener"><app-icon name="up" [size]="14" class="rot" /> Descargar para {{ d.label }}@if (d.bytes) { · {{ mb(d.bytes) }} MB }</a>
              @if (d.sha256) { <span class="muted mono" title="Huella SHA-256 del instalador">SHA-256 {{ d.sha256.slice(0, 16) }}…</span> }
            }
            <a class="btn-alt" [href]="u.page" target="_blank" rel="noopener"><app-icon name="globe" [size]="14" /> Página de descargas</a>
            <a class="btn-alt" [href]="u.github" target="_blank" rel="noopener"><app-icon name="git" [size]="14" /> {{ u.source === 'github-main' ? 'Código en GitHub' : 'Versiones en GitHub' }}</a>
            <p class="muted">Descarga el instalador, ciérrame y ábrelo: reemplaza Guardian y conserva tus proyectos, ajustes y llaves del Llavero.</p>
            <button type="button" class="link" [disabled]="checking()" (click)="check()">{{ checking() ? 'Buscando…' : 'Buscar de nuevo' }}</button>
            @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
          </div>
        }
      }
    }
  `,
  styles: `
    :host { display: block; }
    .upd { display: flex; align-items: center; gap: var(--space-2); width: 100%; min-height: 44px; padding: var(--space-2) var(--space-3); border: 1px solid var(--color-primary); border-radius: var(--radius-md); background: var(--color-primary-soft); color: var(--color-primary); font: inherit; text-align: left; cursor: pointer; }
    .upd--compact { justify-content: center; padding: var(--space-2); }
    .upd:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .upd__icon { position: relative; display: inline-flex; flex: none; }
    .upd__dot { position: absolute; top: -3px; right: -4px; width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--color-danger); box-shadow: 0 0 0 2px var(--color-surface); }
    .upd__text { display: grid; min-width: 0; font-size: var(--font-sm); }
    .upd__text span { font-size: var(--font-xs); color: var(--color-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ver { width: 100%; padding: var(--space-1) var(--space-3); border: 0; background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); text-align: left; cursor: pointer; }
    .ver:hover { color: var(--color-text); }
    .pop { position: fixed; z-index: 1000; display: grid; gap: var(--space-2); width: 300px; padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); box-shadow: 0 12px 32px var(--color-shadow-soft); }
    .pop header { display: grid; gap: var(--space-1); }
    .pop p { margin: 0; font-size: var(--font-xs); }
    .muted { color: var(--color-text-muted); font-size: var(--font-xs); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .btn-main, .btn-alt { display: inline-flex; align-items: center; justify-content: center; gap: var(--space-2); min-height: 40px; padding: 0 var(--space-4); border-radius: var(--radius-full); font-size: var(--font-sm); text-decoration: none; }
    .btn-main { background: var(--color-primary); color: var(--color-primary-contrast); font-weight: 600; }
    .btn-alt { border: 1px solid var(--color-border); color: var(--color-text); }
    .btn-main:focus-visible, .btn-alt:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .rot { transform: rotate(180deg); }
    .link { justify-self: start; border: 0; background: none; padding: 0; color: var(--color-primary); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .err { color: var(--color-danger); }
  `,
})
export class UpdateNotice {
  protected readonly client = inject(GuardianClient);
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly trigger = viewChild<ElementRef<HTMLButtonElement>>('trigger');
  readonly compact = input(false);
  protected readonly open = signal(false);
  protected readonly checking = signal(false);
  protected readonly error = signal('');
  protected readonly pos = signal<{ left: number; bottom: number }>({ left: 0, bottom: 0 });

  protected toggle(): void {
    if (this.open()) return this.open.set(false);
    const r = this.trigger()?.nativeElement.getBoundingClientRect();
    if (r) this.pos.set(this.compact() ? { left: r.right + 8, bottom: Math.max(8, window.innerHeight - r.bottom) } : { left: r.left, bottom: window.innerHeight - r.top + 6 });
    this.open.set(true);
  }

  protected outside(e: Event): void {
    if (this.open() && !this.host.nativeElement.contains(e.target as Node)) this.open.set(false);
  }

  protected async check(): Promise<void> {
    this.checking.set(true);
    this.error.set('');
    try {
      const u = await this.client.checkAppUpdate();
      if (u?.error) this.error.set(u.error);
    } catch (e) {
      this.error.set(message(e));
    } finally {
      this.checking.set(false);
    }
  }

  protected mb(bytes: number): string {
    return (bytes / 1_048_576).toFixed(0);
  }
}
