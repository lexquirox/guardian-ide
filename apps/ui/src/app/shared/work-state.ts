import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { WorkStatusDto } from '@guardian/contracts';

/**
 * Estado del trabajo ya encargado para una sugerencia, venga de la sección que venga
 * (Adecuación, Pase a producción, Datos y API, chat, cadenas). Lo usan todas las secciones
 * para no volver a sugerir lo que ya está en marcha, por aprobar o hecho.
 */
@Component({
  selector: 'app-work-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    @if (status(); as s) {
      <span class="ws" [attr.data-state]="s.state" [title]="s.related ? 'Encargado desde otra tarea: ' + s.title : s.title">
        {{ label(s) }}@if (s.related) { <span class="ws__from"> · otra sección</span> }
        @if (s.taskId && s.state === 'por-aprobar') { <a [routerLink]="['/propuestas', s.taskId]">Revisar</a> }
        @if (s.taskId && (s.state === 'aplicada' || s.state === 'ya-cumplida')) { <a [routerLink]="['/propuestas', s.taskId]">Ver</a> }
      </span>
    }
  `,
  styles: `
    .ws { display: inline-flex; align-items: center; gap: var(--space-1); padding: 0 var(--space-2); border-radius: var(--radius-full); font-size: var(--font-xs); font-weight: 600; background: var(--color-info-soft); color: var(--color-info); white-space: nowrap; }
    .ws[data-state='aplicada'], .ws[data-state='ya-cumplida'] { background: var(--color-warning-soft); color: var(--color-warning); }
    .ws__from { font-weight: 400; }
    .ws a { color: inherit; text-decoration: underline; }
  `,
})
export class WorkState {
  readonly status = input<WorkStatusDto | null | undefined>();

  protected label(s: WorkStatusDto): string {
    if (s.state === 'en-curso') return 'La IA ya lo está haciendo';
    if (s.state === 'por-aprobar') return 'Propuesta por aprobar';
    const day = s.at.slice(0, 10);
    // Si la sección lo sigue mostrando, su revisión aún falla: se puede volver a encargar.
    return s.state === 'ya-cumplida' ? `Marcado como hecho el ${day} · sigue abierto` : `Aplicado el ${day} · sigue abierto`;
  }
}

/** ¿Hay que esperar (no volver a encargar)? En marcha o por aprobar. */
export function workBusy(s: WorkStatusDto | null | undefined): boolean {
  return !!s && (s.state === 'en-curso' || s.state === 'por-aprobar');
}
