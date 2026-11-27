import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { Icon } from './icon';

/**
 * Parte de «Cómo luce»: formulario con campos rellenos de etiqueta flotante, halo al enfocar,
 * error con icono, contraseña con mostrar/ocultar, chips seleccionables e interruptor.
 * Usa las variables --g-* que define app-style-guide (se heredan).
 */
let seq = 0;

@Component({
  selector: 'app-style-guide-form',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="sg-panel sg-form">
    <strong class="sg-form__t">Solicitar servicio</strong>
    <label class="sg-fl">
    <input type="email" value="ana&#64;correo.com" placeholder=" " autocomplete="off" />
    <span>Correo electrónico</span>
    </label>
    <label class="sg-fl">
    <input type="text" inputmode="decimal" placeholder=" " autocomplete="off" />
    <span>Monto estimado (RD$)</span>
    </label>
    <label class="sg-fl sg-fl--error">
    <input type="tel" value="809-000" placeholder=" " aria-invalid="true" [attr.aria-describedby]="errId" autocomplete="off" />
    <span>Teléfono</span>
    </label>
    <small [id]="errId" class="sg-err"><app-icon name="alert" [size]="12" /> Número incompleto</small>
    <label class="sg-fl sg-fl--icon">
    <input [type]="show() ? 'text' : 'password'" value="clave-segura" placeholder=" " autocomplete="off" />
    <span>Contraseña</span>
    <button type="button" class="sg-eye" (click)="show.set(!show())" [attr.aria-label]="show() ? 'Ocultar contraseña' : 'Mostrar contraseña'"><app-icon name="eye" [size]="16" /></button>
    </label>
    <div class="sg-chips" role="group" aria-label="Categorías">
    @for (t of tags; track t) { <button type="button" class="sg-chip" [class.is-on]="tag() === t" [attr.aria-pressed]="tag() === t" (click)="tag.set(t)">{{ t }}</button> }
    </div>
    <label class="sg-switch"><input type="checkbox" checked /><i aria-hidden="true"></i> Avisarme por correo</label>
    </section>


  `,
  styles: `
    :host { display: block; }
    button { font: inherit; color: inherit; cursor: pointer; }
    small { font-size: var(--font-xs); }
    .sg-panel { display: grid; gap: var(--space-3); padding: var(--space-4); border-radius: var(--g-rx); background: var(--g-surface); box-shadow: 0 8px 24px var(--g-shadow); }
    .sg-form__t { font-family: var(--g-hfont); font-size: var(--font-base); }
    .sg-fl { position: relative; display: block; }
    .sg-fl input { width: 100%; height: 54px; padding: 22px var(--space-4) var(--space-2); border: 2px solid transparent; border-radius: var(--g-rm); background: var(--g-alt); color: var(--g-text); font: inherit; font-size: var(--font-sm); outline: 0; box-sizing: border-box; transition: border-color var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard); }
    .sg-fl > span { position: absolute; left: var(--space-4); top: 17px; color: var(--g-muted); font-size: var(--font-sm); pointer-events: none; transform-origin: left top; transition: transform var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard); }
    .sg-fl input:focus + span, .sg-fl input:not(:placeholder-shown) + span { transform: translateY(-10px) scale(0.78); }
    .sg-fl input:hover { background: color-mix(in srgb, var(--g-alt) 70%, var(--g-border)); }
    .sg-fl input:focus { border-color: var(--g-primary); background: var(--g-surface); box-shadow: 0 0 0 4px var(--g-soft); }
    .sg-fl input:focus + span { color: var(--g-primary); }
    .sg-fl--error input { border-color: var(--g-danger); box-shadow: 0 0 0 4px var(--g-danger-soft); }
    .sg-fl--error > span { color: var(--g-danger); }
    .sg-fl--icon input { padding-right: 48px; }
    .sg-eye { position: absolute; right: var(--space-2); top: 9px; display: grid; place-items: center; width: 36px; height: 36px; border: 0; border-radius: var(--radius-full); background: transparent; color: var(--g-muted); }
    .sg-eye:hover { background: var(--g-surface); }
    .sg-err { display: flex; align-items: center; gap: var(--space-1); margin-top: calc(var(--space-2) * -1); color: var(--g-danger); }
    .sg-chips { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .sg-chip { min-height: 34px; padding: 0 var(--space-3); border: 1px solid var(--g-border); border-radius: var(--radius-full); background: var(--g-surface); font-size: var(--font-xs); font-weight: 600; transition: background var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard); }
    .sg-chip.is-on { border-color: var(--g-text); background: var(--g-text); color: var(--g-surface); }
    .sg-switch { display: flex; align-items: center; gap: var(--space-2); font-size: var(--font-sm); cursor: pointer; }
    .sg-switch input { position: absolute; opacity: 0; }
    .sg-switch i { position: relative; width: 44px; height: 26px; border-radius: var(--radius-full); background: var(--g-border); transition: background var(--dur-fast) var(--ease-standard); }
    .sg-switch i::after { content: ''; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: var(--radius-full); background: var(--g-surface); box-shadow: 0 2px 6px var(--g-shadow); transition: transform var(--dur-fast) var(--ease-standard); }
    .sg-switch input:checked + i { background: var(--g-ok); }
    .sg-switch input:checked + i::after { transform: translateX(18px); }
    .sg-switch input:focus-visible + i { box-shadow: 0 0 0 4px var(--g-soft); }
    @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
  `,
})
export class StyleGuideForm {
  /** Id único: «Cómo luce» muestra la vista móvil y la de escritorio a la vez. */
  protected readonly errId = `sg-err-${++seq}`;
  protected readonly tags = ['Plomería', 'Electricidad', 'Pintura', 'A/C'];
  protected readonly tag = signal('Plomería');
  protected readonly show = signal(false);
}
