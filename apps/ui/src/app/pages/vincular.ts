import { ChangeDetectionStrategy, Component, computed, inject, input, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { GuardianClient } from '../core/guardian-client';
import { LangSwitch } from '../shared/lang-switch';
import { Icon } from '../shared/icon';
import { Mascot } from '../shared/mascot';

/** iPhone/iPad en Safari, todavía sin instalar en la pantalla de inicio. */
function iosSafariNotInstalled(): boolean {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;
  return ios && !standalone;
}

function phoneLabel(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  return 'Navegador';
}

/**
 * Vincular cualquier teléfono (iPhone o Android) con Guardian abierto en tu computadora.
 * En Android el navegador y la app instalada comparten cookies: se vincula directo.
 * En iPhone, Safari y la app instalada en la pantalla de inicio guardan las cookies
 * por separado: por eso primero se instala y luego se vincula DENTRO de la app.
 */
@Component({
  selector: 'app-vincular',
  imports: [FormsModule, Icon, LangSwitch, Mascot],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="wrap">
      <app-lang-switch />
      <app-mascot [size]="96" [glow]="true" />
      <h1>Controla Guardian desde tu teléfono</h1>

      @if (install()) {
        <section class="card">
          <h2>1. Instálalo en tu iPhone</h2>
          <ol class="steps">
            <li><span class="n">1</span><span>Toca <strong>Compartir</strong> <app-icon name="up" [size]="16" /> en la barra de Safari.</span></li>
            <li><span class="n">2</span><span>Elige <strong>Añadir a pantalla de inicio</strong> y luego <strong>Añadir</strong>.</span></li>
            <li><span class="n">3</span><span>Abre <strong>Guardian</strong> desde el icono y escribe este código:</span></li>
          </ol>
          @if (code()) { <p class="code" aria-label="Código de vinculación">{{ pretty() }}</p> }
          <p class="muted small">El código vale una sola vez y vence a los 5 minutos. Si vence, genera otro en la computadora (Ajustes → Control desde el teléfono).</p>
          <button type="button" class="link" (click)="install.set(false)">Prefiero usarlo aquí en Safari</button>
        </section>
      } @else {
        <form class="card" (submit)="$event.preventDefault(); pair()">
          <p class="muted">En tu computadora, abre Guardian → <strong>Ajustes → Control desde el teléfono</strong> → <strong>Vincular un teléfono</strong>, y escribe el código que aparece.</p>
          <label class="field"><span>Código</span>
            <input class="code-input" [ngModel]="code()" (ngModelChange)="code.set($event)" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" inputmode="text" placeholder="XXXX-XXXX" maxlength="9" required />
          </label>
          @if (android) { <p class="muted small">Consejo: en Chrome abre el menú <strong>⋮</strong> → <strong>Instalar app</strong> (o <strong>Añadir a pantalla de inicio</strong>) para tener Guardian como una app.</p> }
          <button class="btn btn-primary" type="submit" [disabled]="busy() || clean().length !== 8">{{ busy() ? 'Vinculando…' : 'Vincular' }}</button>
          @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
        </form>
      }

      <p class="muted small foot">Lo que pidas se ejecuta en tu computadora y pasa por los controles de Guardian. La terminal, los archivos y los ajustes solo se usan allí.</p>
    </main>
  `,
  styles: `
    :host { display: block; min-height: 100dvh; background: var(--color-surface-alt); }
    .wrap { max-width: 460px; margin: 0 auto; padding: calc(var(--space-8) + env(safe-area-inset-top)) var(--space-4) var(--space-8); display: grid; justify-items: center; gap: var(--space-4); text-align: center; }
    h1 { margin: 0; font-size: var(--font-xl); }
    h2 { margin: 0; font-size: var(--font-base); }
    .card { width: 100%; display: grid; gap: var(--space-4); padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); text-align: left; }
    .card p { margin: 0; }
    .steps { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-3); font-size: var(--font-sm); }
    .steps li { display: flex; gap: var(--space-3); align-items: flex-start; }
    .steps app-icon { vertical-align: middle; }
    .n { display: grid; place-items: center; flex: none; width: 26px; height: 26px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); font-size: var(--font-xs); font-weight: 600; }
    .code { margin: 0; text-align: center; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-2xl); letter-spacing: 0.12em; }
    .field { display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .code-input { text-align: center; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-xl); letter-spacing: 0.12em; text-transform: uppercase; }
    .btn-primary { min-height: 48px; }
    .err { color: var(--color-danger); font-size: var(--font-sm); }
    .small { font-size: var(--font-xs); }
    .foot { max-width: 360px; }
    .link { justify-self: start; padding: 0; border: 0; background: none; color: var(--color-primary); font: inherit; font-size: var(--font-sm); text-decoration: underline; cursor: pointer; }
  `,
})
export class Vincular implements OnInit {
  private readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  /** ?c=CODIGO (lo trae el QR). */
  readonly c = input<string>('');
  protected readonly code = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly install = signal(false);
  protected readonly android = /Android/.test(navigator.userAgent);
  protected readonly clean = computed(() => this.code().toUpperCase().replace(/[^A-Z0-9]/g, ''));
  protected readonly pretty = computed(() => `${this.clean().slice(0, 4)}-${this.clean().slice(4)}`);

  async ngOnInit(): Promise<void> {
    const s = await this.client.relaySession().catch(() => ({ paired: false }));
    if (s.paired) return void this.router.navigate(['/chat']);
    this.code.set(this.c());
    // En Safari del iPhone no se canjea aquí: la app instalada no vería esta vinculación.
    if (iosSafariNotInstalled()) return this.install.set(true);
    if (this.clean().length === 8) await this.pair();
  }

  protected async pair(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.client.relayPair(this.clean(), phoneLabel());
      await this.router.navigate(['/chat']);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
