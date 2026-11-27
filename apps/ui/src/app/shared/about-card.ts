import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { GuardianClient } from '../core/guardian-client';

const YEAR = new Date().getFullYear();

/**
 * Ajustes → Acerca de Guardian: versión, desarrollador y derechos de autor,
 * con enlaces a su web y a los términos y condiciones.
 */
@Component({
  selector: 'app-about-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="about" aria-labelledby="about-title">
      <div class="about__app">
        <img src="brand/guardian-128.webp" width="56" height="56" alt="" />
        <div>
          <h2 id="about-title">Guardian IDE</h2>
          <p class="muted small">Versión {{ version() || '—' }} · Desarrolla con IA sin perder el control.</p>
        </div>
      </div>
      <a class="author" href="https://alexanderquiroz.com" target="_blank" rel="noopener" title="Abrir alexanderquiroz.com">
        <img src="brand/alexander-quiroz.webp" width="44" height="44" alt="" />
        <span><small>Diseñado y desarrollado por</small><strong>Alexander Quiroz</strong><small>alexanderquiroz.com</small></span>
      </a>
      <p class="muted small legal">
        © {{ year }} Alexander Quiroz. Todos los derechos reservados. Guardian IDE, su nombre, logotipo, mascota e interfaz son propiedad de Alexander Quiroz.
        El código de tus proyectos es tuyo. Los componentes de código abierto incluidos conservan sus licencias.
        <a href="https://guardian.info-mat.com/terminos.html" target="_blank" rel="noopener">Términos y condiciones</a> ·
        <a href="https://guardian.info-mat.com/terminos.html#privacidad" target="_blank" rel="noopener">Privacidad</a>
      </p>
    </section>
  `,
  styles: `
    .about { display: grid; gap: var(--space-4); padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    .about__app { display: flex; align-items: center; gap: var(--space-3); }
    .about__app img { border-radius: var(--radius-md); }
    h2 { margin: 0; font-size: var(--font-lg); font-weight: 600; }
    .about__app p { margin: var(--space-1) 0 0; }
    .small { font-size: var(--font-xs); }
    .author { display: inline-flex; align-items: center; gap: var(--space-3); width: fit-content; padding: var(--space-2) var(--space-4) var(--space-2) var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text); text-decoration: none; transition: border-color var(--dur-fast) var(--ease-standard); }
    .author:hover, .author:focus-visible { border-color: var(--color-primary); }
    .author img { border-radius: var(--radius-full); object-fit: cover; }
    .author span { display: grid; line-height: 1.25; }
    .author small { font-size: var(--font-xs); color: var(--color-text-muted); }
    .author strong { font-size: var(--font-sm); }
    .legal { margin: 0; line-height: 1.5; }
    .legal a { color: var(--color-primary); }
  `,
})
export class AboutCard {
  private readonly client = inject(GuardianClient);
  protected readonly year = Math.max(YEAR, 2026);
  protected readonly version = signal('');

  constructor() {
    this.client
      .health()
      .then((h) => this.version.set(h.version))
      .catch(() => undefined);
  }
}
