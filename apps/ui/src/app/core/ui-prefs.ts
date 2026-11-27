import { DOCUMENT } from '@angular/common';
import { Injectable, effect, inject, signal } from '@angular/core';
import { DEFAULT_THEME, THEMES } from './design.generated';

const KEY_THEME = 'guardian.theme';
const KEY_RAIL = 'guardian.rail.collapsed';
const KEY_BARK = 'guardian.mascot.sound';
const KEY_ALERT = 'guardian.alertSound';

/** Lectura y escritura tolerantes: el almacenamiento puede no existir o fallar. */
function read(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
function write(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    /* sin almacenamiento: la preferencia dura solo esta sesión */
  }
}

/**
 * Preferencias de interfaz del usuario: tema (definido en .guardian/design/design.yaml)
 * y menú lateral contraído. Solo afectan a este navegador/equipo.
 */
@Injectable({ providedIn: 'root' })
export class UiPrefs {
  private readonly doc = inject(DOCUMENT);
  readonly themes = THEMES;
  readonly theme = signal<string>(this.valid(read(KEY_THEME)) ?? DEFAULT_THEME);
  readonly railCollapsed = signal(read(KEY_RAIL) === '1');
  /** Ladrido corto al pulsar la mascota (sonido sintetizado, sin archivos externos). */
  readonly barkSound = signal(read(KEY_BARK) !== '0');
  /** Campanita cuando llega algo para aprobar o revisar. */
  readonly alertSound = signal(read(KEY_ALERT) !== '0');

  constructor() {
    effect(() => {
      const t = this.theme();
      this.doc.documentElement.dataset['theme'] = t;
      write(KEY_THEME, t);
    });
    effect(() => write(KEY_RAIL, this.railCollapsed() ? '1' : '0'));
    effect(() => write(KEY_BARK, this.barkSound() ? '1' : '0'));
    effect(() => write(KEY_ALERT, this.alertSound() ? '1' : '0'));
  }

  private valid(id: string | null): string | null {
    return id && THEMES.some((t) => t.id === id) ? id : null;
  }

  setTheme(id: string): void {
    if (this.valid(id)) this.theme.set(id);
  }

  /** ¿El tema efectivo es oscuro? (resuelve "sistema" con el sistema operativo). */
  isDark(): boolean {
    const id = this.theme();
    if (id === 'sistema') return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    return THEMES.find((t) => t.id === id)?.scheme === 'dark';
  }

  /** Alterna rápido entre el primer tema claro y el primer oscuro. */
  toggleDark(): void {
    const target = this.isDark() ? THEMES.find((t) => t.scheme === 'light' && t.id !== 'sistema') : THEMES.find((t) => t.scheme === 'dark');
    if (target) this.theme.set(target.id);
  }

  toggleRail(): void {
    this.railCollapsed.update((v) => !v);
  }
}
