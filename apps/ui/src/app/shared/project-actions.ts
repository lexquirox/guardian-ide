import { ChangeDetectionStrategy, Component, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

/**
 * Acciones de un proyecto de la lista: informe en PDF para imprimir y quitarlo de Guardian.
 * Al quitarlo se guarda antes su informe final (cómo estaba); la configuración (.guardian) solo se
 * borra si lo eliges. El código del proyecto nunca se toca.
 */
@Component({
  selector: 'app-project-actions',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="acts" [class.acts--compact]="compact()">
      <button type="button" class="mini" [disabled]="!available() || busy()" (click)="report($event)" title="Informe del proyecto en PDF, listo para imprimir">
        <app-icon name="file" [size]="13" />@if (!compact()) { Informe }
      </button>
      <button type="button" class="mini mini--danger" [disabled]="busy()" (click)="ask($event)" [attr.aria-label]="'Quitar ' + name() + ' de Guardian'" title="Quitar de Guardian">
        <app-icon name="trash" [size]="13" />@if (!compact()) { Quitar }
      </button>
    </span>

    <!-- <dialog> con showModal(): va a la capa superior, aunque la tarjeta tenga transform. -->
    <dialog #dlg class="dlg" [attr.aria-labelledby]="'rm-' + name()" (cancel)="$event.preventDefault(); close()" (click)="$event.stopPropagation()">
      @if (dialog()) {
          @if (done(); as d) {
            <h2 [id]="'rm-' + name()">{{ name() }} se quitó de Guardian</h2>
            <p class="small">
              @if (d.deletedConfig) { Se borró su configuración de Guardian (.guardian). }
              Tu código sigue en <span class="mono">{{ path() }}</span>.
            </p>
            @if (d.report) {
              <p class="small">El informe final quedó en <span class="mono">Documentos/Guardian/Informes</span>.</p>
              <div class="row">
                <button type="button" class="btn btn--primary" (click)="openFile(d.report.pdf)"><app-icon name="file" [size]="14" /> Abrir el informe (PDF)</button>
                <button type="button" class="btn" (click)="close()">Cerrar</button>
              </div>
            } @else {
              <div class="row"><button type="button" class="btn btn--primary" (click)="close()">Cerrar</button></div>
            }
          } @else {
            <h2 [id]="'rm-' + name()">¿Quitar {{ name() }} de Guardian?</h2>
            <p class="small">Antes de quitarlo, Guardian guarda un <strong>informe final en PDF</strong> con cómo estaba: etapa, camino a producción, auditoría, pen testing, lo hecho y lo que faltaba.</p>
            <label class="check">
              <input type="checkbox" [checked]="deleteConfig()" (change)="deleteConfig.set($any($event.target).checked)" />
              <span>Borrar también su configuración de Guardian (carpeta <span class="mono">.guardian</span>: reglas, conversaciones, propuestas, informes y automatizaciones). <strong>Tu código no se toca.</strong></span>
            </label>
            @if (!deleteConfig()) { <p class="small muted">Solo sale de tu lista: si vuelves a abrir la carpeta, Guardian la retoma donde quedó.</p> }
            @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
            <div class="row">
              <button type="button" class="btn" (click)="close()" [disabled]="busy()">Cancelar</button>
              <button type="button" class="btn btn--danger" (click)="remove()" [disabled]="busy()">{{ busy() ? 'Guardando el informe…' : deleteConfig() ? 'Guardar informe y borrar' : 'Guardar informe y quitar' }}</button>
            </div>
          }
      }
    </dialog>
  `,
  styles: `
    .acts { display: inline-flex; gap: var(--space-1); }
    .mini { display: inline-flex; align-items: center; gap: var(--space-1); font: inherit; font-size: var(--font-xs); padding: var(--space-1) var(--space-2); border-radius: var(--radius-md); border: 1px solid var(--color-border); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .mini:hover:not(:disabled) { color: var(--color-text); border-color: var(--color-text-muted); }
    .mini--danger:hover:not(:disabled) { color: var(--color-danger); border-color: var(--color-danger); }
    .mini:disabled { opacity: 0.5; cursor: default; }
    .acts--compact .mini { border-color: transparent; }
    .dlg::backdrop { background: color-mix(in srgb, var(--color-bg) 70%, transparent); }
    .dlg[open] { display: grid; }
    .dlg:not([open]) { display: none; }
    .dlg { width: min(520px, calc(100vw - 2 * var(--space-4))); color: var(--color-text); display: grid; gap: var(--space-3); padding: var(--space-5, var(--space-4)); border-radius: var(--radius-lg); background: var(--color-surface); border: 1px solid var(--color-border); box-shadow: var(--shadow-lg, none); text-align: left; }
    .dlg h2 { margin: 0; font-size: var(--font-lg); overflow-wrap: anywhere; }
    .dlg p { margin: 0; }
    .check { display: flex; gap: var(--space-2); align-items: flex-start; font-size: var(--font-sm); }
    .check input { margin-top: 3px; }
    .row { display: flex; gap: var(--space-2); justify-content: flex-end; flex-wrap: wrap; }
    .btn--danger { background: var(--color-danger); border-color: var(--color-danger); color: var(--color-surface); }
    .err { color: var(--color-danger); font-size: var(--font-sm); }
    .mono { font-family: var(--font-mono); font-size: 0.92em; overflow-wrap: anywhere; }
  `,
})
export class ProjectActions {
  private readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  readonly path = input.required<string>();
  readonly name = input.required<string>();
  readonly available = input(true);
  readonly compact = input(false);
  /** La lista debe recargarse (se quitó el proyecto). */
  readonly changed = output<void>();

  private readonly dlg = viewChild<ElementRef<HTMLDialogElement>>('dlg');
  protected readonly dialog = signal(false);
  protected readonly busy = signal(false);
  protected readonly deleteConfig = signal(true);
  protected readonly error = signal('');
  protected readonly done = signal<{ deletedConfig: boolean; current: boolean; report?: { html: string; pdf: string } } | undefined>(undefined);

  protected async report(ev: Event): Promise<void> {
    ev.stopPropagation();
    this.busy.set(true);
    try {
      await this.client.projectReport(this.path());
    } catch (e) {
      this.error.set((e as Error).message);
      this.show();
    } finally {
      this.busy.set(false);
    }
  }

  protected ask(ev: Event): void {
    ev.stopPropagation();
    this.error.set('');
    this.done.set(undefined);
    this.deleteConfig.set(true);
    this.show();
  }

  private show(): void {
    this.dialog.set(true);
    const d = this.dlg()?.nativeElement;
    if (d && !d.open) d.showModal();
  }

  protected async remove(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const r = await this.client.removeProject(this.path(), this.deleteConfig());
      this.done.set(r);
      if (r.current) void this.router.navigate(['/bienvenida']);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected openFile(file: string): void {
    void this.client.openReport(file).catch((e: Error) => this.error.set(e.message));
  }

  protected close(): void {
    if (this.busy()) return;
    const removed = !!this.done();
    this.dialog.set(false);
    this.dlg()?.nativeElement.close();
    this.done.set(undefined);
    if (removed) this.changed.emit();
  }
}
