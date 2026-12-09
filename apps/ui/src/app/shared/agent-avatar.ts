import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { AgentAvatarDto } from '@guardian/contracts';

/** Cara del agente según lo que está pasando: trabaja, espera, le aprobaste algo o hay un error. */
export type AgentMood = 'alerta' | 'feliz' | 'espera' | 'triste';
/** Las razas se miran hacia un lado u otro: así dos agentes con el mismo pelaje se distinguen. */
const MIRRORED = new Set(['husky', 'dalmata', 'caniche', 'boxer']);

/** Pelaje y fondo de cada perrito: solo tokens del sistema de diseño (claro y oscuro). */
const COATS: { fur: string; bg: string }[] = [
  { fur: 'var(--color-warning)', bg: 'var(--color-warning-soft)' },
  { fur: 'var(--color-text-muted)', bg: 'var(--color-surface-alt)' },
  { fur: 'var(--color-accent)', bg: 'var(--color-accent-soft)' },
  { fur: 'var(--color-info)', bg: 'var(--color-info-soft)' },
  { fur: 'var(--color-navy)', bg: 'var(--color-primary-soft)' },
  { fur: 'var(--color-primary)', bg: 'var(--color-success-soft)' },
];

/**
 * El retrato de cada agente: un chihuahua con el estilo de Guardian. La cara cambia con lo que
 * pasa (trabajando, esperando, le aprobaste algo, error), el pelaje y el lado al que mira salen de
 * su nombre y su rol, y la insignia de la esquina dice su rol (escudo = Seguridad, lupa = QA…).
 */
@Component({
  selector: 'app-agent-avatar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[style.--a-size.px]': 'size()', role: 'img', '[attr.aria-label]': 'label() || null', '[attr.aria-hidden]': 'label() ? null : "true"' },
  template: `
    @if (!failed()) {
      <img class="pic" [class.pic--flip]="flip()" [src]="src()" [width]="size()" [height]="size()" alt="" decoding="async" (error)="failed.set(true)" />
      @if (a().accessory !== 'ninguno' && size() >= 30 && badge()) {
        <svg class="role" viewBox="0 0 14 14" aria-hidden="true">
          <circle cx="7" cy="7" r="6.6" fill="var(--color-primary)" stroke="var(--color-surface)" stroke-width="1.2" />
          <g fill="none" stroke="var(--color-primary-contrast)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" transform="translate(7 7) scale(0.78) translate(-7 -7)">
            @switch (a().accessory) {
              @case ('lupa') { <circle cx="6" cy="6" r="2.8" /><path d="M8.2 8.2 L11 11" /> }
              @case ('escudo') { <path d="M7 2.5 L11 4 V7.2 C11 9.6 9.2 11 7 11.8 C4.8 11 3 9.6 3 7.2 V4 Z" /> }
              @case ('lapiz') { <path d="M3.5 10.5 L4 8 L9 3 L11 5 L6 10 Z" /> }
              @case ('pincel') { <path d="M10.5 3.5 L6.5 7.5" /><path d="M6.5 7.5 C4.5 7.5 3.5 9 3.5 10.5 C5 10.5 6.5 9.5 6.5 7.5 Z" /> }
              @case ('grafica') { <path d="M3.5 11 V8" /><path d="M7 11 V5" /><path d="M10.5 11 V3" /> }
              @case ('llave') { <path d="M4 10 L8.5 5.5" /><circle cx="9.5" cy="4.5" r="2" /> }
              @case ('portapapeles') { <rect x="4" y="3.5" width="6" height="8" rx="1" /><path d="M5.5 6.5 h3 M5.5 8.5 h3" /> }
              @case ('megafono') { <path d="M3.5 6 H5.5 L10.5 3.5 V10.5 L5.5 8 H3.5 Z" /> }
              @case ('chip') { <rect x="4.5" y="4.5" width="5" height="5" rx="1" /><path d="M7 2.5 V4.5 M7 9.5 V11.5 M2.5 7 H4.5 M9.5 7 H11.5" /> }
              @case ('gafas') { <circle cx="4.6" cy="7.5" r="2" /><circle cx="9.4" cy="7.5" r="2" /><path d="M6.6 7.5 h0.8" /> }
              @case ('casco') { <path d="M3 9.5 a4 4 0 0 1 8 0 Z" /><path d="M2.5 9.5 h9" /> }
              @case ('auriculares') { <path d="M3.5 9 a3.5 3.5 0 0 1 7 0" /><rect x="2.8" y="8.5" width="1.6" height="2.6" rx="0.6" /><rect x="9.6" y="8.5" width="1.6" height="2.6" rx="0.6" /> }
            }
          </g>
        </svg>
      }
    } @else {
    <svg viewBox="0 0 48 48" [attr.width]="size()" [attr.height]="size()" aria-hidden="true">
      <circle cx="24" cy="24" r="24" [attr.fill]="coat().bg" />
      <g [attr.fill]="coat().fur" stroke="var(--color-ink)" stroke-opacity="0.35" stroke-width="0.8">
        @switch (a().breed) {
          @case ('pastor') { <path d="M11 22 L14 7 L21 17 Z" /><path d="M37 22 L34 7 L27 17 Z" /> }
          @case ('husky') { <path d="M12 21 L15 8 L21 16 Z" /><path d="M36 21 L33 8 L27 16 Z" /> }
          @case ('corgi') { <path d="M10 22 L12 5 L22 15 Z" /><path d="M38 22 L36 5 L26 15 Z" /> }
          @case ('caniche') { <circle cx="24" cy="12" r="6" /><circle cx="12" cy="24" r="5.5" /><circle cx="36" cy="24" r="5.5" /> }
          @case ('boxer') { <path d="M12 17 q-3 4 1 8 l4 -6 Z" /><path d="M36 17 q3 4 -1 8 l-4 -6 Z" /> }
          @default { <ellipse cx="12" cy="25" rx="4.2" ry="8" transform="rotate(14 12 25)" /><ellipse cx="36" cy="25" rx="4.2" ry="8" transform="rotate(-14 36 25)" /> }
        }
        <ellipse cx="24" cy="26" rx="12.5" ry="11.5" />
      </g>
      @if (a().breed === 'husky') { <path d="M24 18 C18 22 17 30 24 36 C31 30 30 22 24 18 Z" fill="var(--color-surface)" /> }
      @if (a().breed === 'dalmata') {
        <g fill="var(--color-ink)" fill-opacity="0.75"><circle cx="17" cy="21" r="1.6" /><circle cx="31" cy="19.5" r="1.3" /><circle cx="33" cy="29" r="1.5" /><circle cx="15" cy="30" r="1.2" /></g>
      }
      <ellipse cx="24" cy="31" rx="6.5" ry="4.8" [attr.fill]="a().breed === 'boxer' ? 'var(--color-ink)' : 'var(--color-surface)'" [attr.fill-opacity]="a().breed === 'boxer' ? 0.55 : 1" />
      <ellipse cx="24" cy="29" rx="2.4" ry="1.7" fill="var(--color-ink)" />
      <circle cx="19" cy="24" r="1.7" fill="var(--color-ink)" />
      <circle cx="29" cy="24" r="1.7" fill="var(--color-ink)" />
      @switch (a().accessory) {
        @case ('gafas') { <g fill="none" stroke="var(--color-ink)" stroke-width="1.2"><circle cx="19" cy="24" r="3.6" /><circle cx="29" cy="24" r="3.6" /><path d="M22.6 24 h2.8" /></g> }
        @case ('casco') { <path d="M13 19 a11 9 0 0 1 22 0 Z" fill="var(--color-warning)" stroke="var(--color-ink)" stroke-opacity="0.4" stroke-width="0.8" /> }
        @case ('auriculares') { <g fill="none" stroke="var(--color-ink)" stroke-width="1.6"><path d="M12 25 a12 12 0 0 1 24 0" /></g><rect x="9.5" y="23" width="4" height="7" rx="2" fill="var(--color-ink)" /><rect x="34.5" y="23" width="4" height="7" rx="2" fill="var(--color-ink)" /> }
        @case ('ninguno') {}
        @default {
          <g transform="translate(31 31)">
            <circle cx="7" cy="7" r="8" fill="var(--color-surface)" stroke="var(--color-border)" stroke-width="1" />
            <g fill="none" stroke="var(--color-primary)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              @switch (a().accessory) {
                @case ('lupa') { <circle cx="6" cy="6" r="2.8" /><path d="M8.2 8.2 L11 11" /> }
                @case ('escudo') { <path d="M7 2.5 L11 4 V7.2 C11 9.6 9.2 11 7 11.8 C4.8 11 3 9.6 3 7.2 V4 Z" /> }
                @case ('lapiz') { <path d="M3.5 10.5 L4 8 L9 3 L11 5 L6 10 Z" /> }
                @case ('pincel') { <path d="M10.5 3.5 L6.5 7.5" /><path d="M6.5 7.5 C4.5 7.5 3.5 9 3.5 10.5 C5 10.5 6.5 9.5 6.5 7.5 Z" /> }
                @case ('grafica') { <path d="M3.5 11 V8" /><path d="M7 11 V5" /><path d="M10.5 11 V3" /> }
                @case ('llave') { <path d="M4 10 L8.5 5.5" /><circle cx="9.5" cy="4.5" r="2" /> }
                @case ('portapapeles') { <rect x="4" y="3.5" width="6" height="8" rx="1" /><path d="M5.5 6.5 h3 M5.5 8.5 h3" /> }
                @case ('megafono') { <path d="M3.5 6 H5.5 L10.5 3.5 V10.5 L5.5 8 H3.5 Z" /> }
                @case ('chip') { <rect x="4.5" y="4.5" width="5" height="5" rx="1" /><path d="M7 2.5 V4.5 M7 9.5 V11.5 M2.5 7 H4.5 M9.5 7 H11.5" /> }
              }
            </g>
          </g>
        }
      }
    </svg>
    }
    `,
  styles: `
    :host { position: relative; display: inline-grid; place-items: center; flex: none; width: var(--a-size); height: var(--a-size); }
    .pic { display: block; width: 100%; height: 100%; object-fit: contain; }
    .pic--flip { transform: scaleX(-1); }
    .role { position: absolute; right: -8%; bottom: -8%; width: 44%; height: 44%; min-width: 15px; min-height: 15px; filter: drop-shadow(0 1px 2px var(--color-shadow-soft)); }
    svg { display: block; }
  `,
})
export class AgentAvatar {
  readonly avatar = input.required<AgentAvatarDto>();
  readonly size = input(32);
  /** Nombre del agente para lectores de pantalla (vacío = decorativo). */
  readonly label = input('');
  protected readonly a = computed(() => this.avatar());
  /** Cara según el estado (trabajando, esperando, aprobado, error). Sin estado: atento. */
  readonly mood = input<AgentMood | undefined>(undefined);
  /** Insignia de su rol (lupa, escudo…) en la esquina. */
  readonly badge = input(true);
  /** Retrato: un chihuahua con el estilo de Guardian; la cara dice qué le pasa y el pelaje quién es. */
  protected readonly src = computed(() => `agentes/animo-${this.mood() ?? 'espera'}-${Math.abs(this.avatar().coat) % 6}.webp`);
  protected readonly flip = computed(() => MIRRORED.has(this.avatar().breed));
  protected readonly failed = signal(false);
  protected readonly coat = computed(() => COATS[Math.abs(this.avatar().coat) % COATS.length]!);
}
