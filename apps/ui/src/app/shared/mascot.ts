import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import type { MascotMood } from '../core/mascot-mood';
import { UiPrefs } from '../core/ui-prefs';

/**
 * Mascota de Guardian (chihuahua "THE GUARDIAN").
 * Caras: guardián (trabajando, la de marca), espera, error y feliz (también al ladrar).
 * Recurso de marca: .guardian/design/brand/mascota.md → apps/ui/public/brand/guardian-*.webp
 *
 * Al pulsarla "ladra": sacude la cabeza, salta, emite ondas de sonido y un globo "¡Guau!".
 * El sonido es un ladrido corto sintetizado con Web Audio (sin archivos ni red) y se
 * puede apagar en Ajustes → Apariencia. Con "reducir movimiento" solo cambia el brillo.
 */
@Component({
  selector: 'app-mascot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.is-barking]': 'barking()',
    '[class.is-busy]': 'busy() || mood() === \'trabajando\'',
    '[attr.data-mood]': 'mood()',
    '[class.is-glow]': 'glow()',
    '[style.--m-size.px]': 'size()',
  },
  template: `
    <span class="halo" aria-hidden="true"></span>
    <img class="face" [src]="src()" [width]="size()" [height]="size()" alt="" draggable="false" decoding="async" />
    @if (mood() === 'espera' && attention()) { <span class="mark" aria-hidden="true">!</span> }
    <span class="wave wave--l" aria-hidden="true"></span>
    <span class="wave wave--r" aria-hidden="true"></span>
    @if (showWoof()) { <span class="woof" aria-hidden="true">¡Guau!</span> }
  `,
  styles: `
    :host { position: relative; display: inline-grid; place-items: center; flex: none; width: var(--m-size); height: var(--m-size); }
    .face {
      position: relative;
      z-index: 1;
      width: 100%;
      height: 100%;
      filter: drop-shadow(0 6px 16px var(--color-shadow-primary));
      user-select: none;
      transform-origin: 50% 85%;
    }
    .halo {
      position: absolute;
      inset: -18%;
      border-radius: var(--radius-full);
      background: radial-gradient(closest-side, var(--color-glow), transparent);
      opacity: 0;
      transition: opacity var(--dur-slow) var(--ease-standard);
    }
    :host(.is-glow) .halo, :host(.is-barking) .halo, :host(.is-busy) .halo { opacity: 1; }

    .wave {
      position: absolute;
      top: 30%;
      width: 34%;
      height: 40%;
      border: 3px solid var(--color-accent);
      border-color: transparent;
      border-radius: var(--radius-full);
      opacity: 0;
      pointer-events: none;
    }
    .wave--l { left: -22%; border-left-color: var(--color-accent); }
    .wave--r { right: -22%; border-right-color: var(--color-accent); }

    .woof {
      position: absolute;
      z-index: 2;
      top: -6%;
      left: 72%;
      padding: var(--space-1) var(--space-2);
      border-radius: var(--radius-md);
      background: var(--color-accent);
      color: var(--color-primary-contrast);
      font-size: var(--font-xs);
      font-weight: 700;
      white-space: nowrap;
      pointer-events: none;
      animation: woof calc(var(--dur-slow) * 3) var(--ease-emphasized) both;
    }

    :host(.is-barking) .face { animation: bark calc(var(--dur-slow) * 2) var(--ease-emphasized) 2; }
    :host(.is-barking) .wave { animation: wave calc(var(--dur-slow) * 2) var(--ease-standard) 2; }
    :host(.is-barking) .wave--r { animation-delay: var(--dur-fast); }
    :host(.is-busy:not(.is-barking)) .face { animation: bob calc(var(--dur-slow) * 4) var(--ease-standard) infinite alternate; }

    .mark {
      position: absolute;
      z-index: 2;
      top: -4%;
      right: -4%;
      display: grid;
      place-items: center;
      width: 34%;
      height: 34%;
      border-radius: var(--radius-full);
      background: var(--color-warning);
      color: var(--color-ink);
      font-size: var(--font-xs);
      font-weight: 800;
      box-shadow: 0 0 0 2px var(--color-surface);
      animation: pulse calc(var(--dur-slow) * 3) var(--ease-standard) infinite;
    }
    :host([data-mood='error']) .face { animation: shake calc(var(--dur-slow) * 1.5) var(--ease-emphasized) 1; }
    :host([data-mood='error']) .halo { opacity: 1; background: radial-gradient(closest-side, var(--color-accent-soft), transparent); }
    :host([data-mood='feliz']:not(.is-barking)) .face { animation: hop calc(var(--dur-slow) * 2) var(--ease-emphasized) 2; }
    @keyframes pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.15); } }
    @keyframes shake { 0%, 100% { transform: translateX(0); } 20% { transform: translateX(-6%); } 40% { transform: translateX(5%); } 60% { transform: translateX(-4%); } 80% { transform: translateX(2%); } }
    @keyframes hop { 0%, 100% { transform: translateY(0) scale(1); } 35% { transform: translateY(-10%) scale(1.05); } 60% { transform: translateY(0) scale(0.98); } }
    @keyframes bark {
      0% { transform: translateY(0) rotate(0) scale(1); }
      15% { transform: translateY(-10%) rotate(-9deg) scale(1.08); }
      30% { transform: translateY(-4%) rotate(8deg) scale(1.05); }
      45% { transform: translateY(-9%) rotate(-6deg) scale(1.08); }
      65% { transform: translateY(0) rotate(4deg) scale(0.97); }
      100% { transform: translateY(0) rotate(0) scale(1); }
    }
    @keyframes wave {
      0% { opacity: 0; transform: scale(0.6); }
      30% { opacity: 1; }
      100% { opacity: 0; transform: scale(1.5); }
    }
    @keyframes woof {
      0% { opacity: 0; transform: translateY(30%) scale(0.6) rotate(-8deg); }
      20% { opacity: 1; transform: translateY(0) scale(1.1) rotate(4deg); }
      75% { opacity: 1; transform: translateY(-10%) scale(1) rotate(0); }
      100% { opacity: 0; transform: translateY(-40%) scale(0.9); }
    }
    @keyframes bob {
      from { transform: translateY(0) rotate(-2deg); }
      to { transform: translateY(-6%) rotate(2deg); }
    }

    @media (prefers-reduced-motion: reduce) {
      :host(.is-barking) .face, :host(.is-busy) .face, :host(.is-barking) .wave, .woof, .mark, :host([data-mood]) .face { animation: none; }
      .woof { opacity: 1; }
    }
  `,
})
export class Mascot {
  private readonly prefs = inject(UiPrefs);
  readonly size = input(48);
  /** Muestra el halo azul permanente (héroe de Nueva, saludo del chat). */
  readonly glow = input(false);
  /** Animación suave mientras la IA trabaja. */
  readonly busy = input(false);
  /** Cara según el estado (sin indicar: la cara de marca). Al ladrar se ve feliz. */
  readonly mood = input<MascotMood | undefined>(undefined);
  /** Con la cara de espera: algo necesita tu aprobación (muestra «!»). */
  readonly attention = input(false);
  readonly barked = output<void>();

  protected readonly barking = signal(false);
  protected readonly showWoof = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private static audio: AudioContext | undefined;

  protected src(): string {
    const s = this.size();
    const file = s <= 32 ? 64 : s <= 64 ? 128 : s <= 128 ? 256 : 512;
    const m = this.barking() ? 'feliz' : this.mood();
    return m && m !== 'trabajando' ? `brand/guardian-${m}-${file}.webp` : `brand/guardian-${file}.webp`;
  }

  /** Ladra. `sound=false` para animaciones que no vienen de un clic directo. */
  bark(sound = true): void {
    clearTimeout(this.timer);
    this.barking.set(false);
    this.showWoof.set(false);
    // Reinicia la animación en el siguiente cuadro.
    requestAnimationFrame(() => {
      this.barking.set(true);
      this.showWoof.set(true);
      this.timer = setTimeout(() => {
        this.barking.set(false);
        this.showWoof.set(false);
      }, 1200);
    });
    if (sound && this.prefs.barkSound()) this.woofSound();
    this.barked.emit();
  }

  /** Dos ladridos cortos: ruido filtrado + tono descendente. Volumen bajo. */
  private woofSound(): void {
    try {
      const Ctx = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = (Mascot.audio ??= new Ctx());
      void ctx.resume();
      const now = ctx.currentTime;
      for (const at of [0, 0.22]) {
        const t = now + at;
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(520, t);
        osc.frequency.exponentialRampToValueAtTime(180, t + 0.12);
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(900, t);
        filter.Q.value = 1.2;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.12, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        osc.connect(filter).connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.18);
      }
    } catch {
      /* sin audio: solo animación */
    }
  }
}
