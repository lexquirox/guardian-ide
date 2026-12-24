import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** Etiqueta de tipo de archivo con color del sistema de diseño (como los iconos de VS Code / WebStorm). */
const KINDS: { test: RegExp; label: string; tone: string }[] = [
  { test: /(^|\/)pubspec\.(yaml|lock)$/i, label: 'P', tone: 'info' },
  { test: /\.(spec|test|e2e-spec)\.[cm]?[jt]sx?$/i, label: 'T', tone: 'success' },
  { test: /\.controller\.[cm]?ts$/i, label: 'C', tone: 'warning' },
  { test: /\.service\.[cm]?ts$/i, label: 'S', tone: 'accent' },
  { test: /\.module\.[cm]?ts$/i, label: 'M', tone: 'danger' },
  { test: /\.[cm]?tsx?$/i, label: 'TS', tone: 'info' },
  { test: /\.[cm]?jsx?$/i, label: 'JS', tone: 'warning' },
  { test: /\.json$/i, label: '{}', tone: 'warning' },
  { test: /\.ya?ml$/i, label: 'Y', tone: 'accent' },
  { test: /\.html?$/i, label: '<>', tone: 'danger' },
  { test: /\.(s?css|sass|less)$/i, label: '#', tone: 'accent' },
  { test: /\.md$/i, label: 'M↓', tone: 'muted' },
  { test: /\.sql$/i, label: 'DB', tone: 'info' },
  { test: /\.dart$/i, label: 'D', tone: 'info' },
  { test: /\.(kt|kts|gradle)$/i, label: 'K', tone: 'accent' },
  { test: /\.swift$/i, label: 'SW', tone: 'warning' },
  { test: /\.py$/i, label: 'PY', tone: 'info' },
  { test: /\.go$/i, label: 'GO', tone: 'info' },
  { test: /\.java$/i, label: 'J', tone: 'danger' },
  { test: /(^|\/)(Dockerfile|docker-compose[^/]*|Caddyfile)$/i, label: 'D', tone: 'info' },
  { test: /\.(png|jpe?g|gif|webp|svg|ico)$/i, label: 'IMG', tone: 'success' },
  { test: /(^|\/)\.(env[^/]*|gitignore|npmrc)$/i, label: '•', tone: 'muted' },
];

@Component({
  selector: 'app-file-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="fi" [class]="'fi fi--' + kind().tone" aria-hidden="true">{{ kind().label }}</span>`,
  styles: `
    :host { display: inline-flex; flex: none; }
    .fi {
      display: inline-grid;
      place-items: center;
      min-width: 18px;
      height: 16px;
      padding: 0 2px;
      border-radius: var(--radius-sm);
      font: 700 var(--font-xs) / 1 ui-monospace, SFMono-Regular, Menlo, monospace;
      letter-spacing: -0.04em;
      transform: scale(0.82);
    }
    .fi--info { color: var(--color-info); background: var(--color-info-soft); }
    .fi--warning { color: var(--color-warning); background: var(--color-warning-soft); }
    .fi--accent { color: var(--color-accent); background: var(--color-accent-soft); }
    .fi--danger { color: var(--color-danger); background: var(--color-warning-soft); }
    .fi--success { color: var(--color-success); background: var(--color-success-soft); }
    .fi--muted { color: var(--color-text-muted); background: var(--color-surface-alt); }
  `,
})
export class FileIcon {
  readonly path = input.required<string>();
  protected readonly kind = computed(() => KINDS.find((k) => k.test.test(this.path())) ?? { label: '·', tone: 'muted' });
}

/** Método HTTP con su color (referencia .guardian/design/editor/). */
@Component({
  selector: 'app-method',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="method" [class]="'method method--' + method().toLowerCase()">{{ short() }}</span>`,
  styles: `
    :host { display: inline-flex; flex: none; }
    .method { min-width: 40px; font: 600 var(--font-xs) / 1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.02em; }
    .method--get { color: var(--color-success); }
    .method--post { color: var(--color-warning); }
    .method--put, .method--patch { color: var(--color-info); }
    .method--delete { color: var(--color-danger); }
    .method--all { color: var(--color-accent); }
  `,
})
export class MethodBadge {
  readonly method = input.required<string>();
  protected readonly short = computed(() => (this.method().toUpperCase() === 'DELETE' ? 'DEL' : this.method().toUpperCase()));
}
