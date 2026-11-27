import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { GuardianClient } from '../core/guardian-client';

/** Nombres sueltos de archivos de configuración → su ruta en .guardian/. */
const KNOWN: Record<string, string> = {
  'guardian.config.yaml': '.guardian/guardian.config.yaml',
  'benchmark.yaml': '.guardian/benchmark.yaml',
  'deploy.config.yaml': '.guardian/deploy.config.yaml',
  'architecture.yaml': '.guardian/architecture.yaml',
  'security.yaml': '.guardian/policies/security.yaml',
  'production.yaml': '.guardian/policies/production.yaml',
  'design.yaml': '.guardian/design/design.yaml',
};
/** Claves sueltas cuyo archivo se sabe por su prefijo. */
const KEY_FILE: [RegExp, string][] = [
  [/^(usage|pipeline|provider|automation|app)\./, '.guardian/guardian.config.yaml'],
  [/^(resources|dataset|target|thresholds|environmentProfile|network)\./, '.guardian/benchmark.yaml'],
];

export function configPath(file: string): string {
  const f = file.replace(/^\.\//, '');
  if (f.startsWith('.guardian/')) return f;
  return KNOWN[f] ?? `.guardian/${f}`;
}

export function keyFile(key: string): string | undefined {
  return KEY_FILE.find(([re]) => re.test(key))?.[1];
}

/**
 * Enlace a un archivo de configuración de Guardian (y opcionalmente a una clave): abre el
 * editor en Archivos justo ahí. Fuera del escritorio (sin editor) se muestra como código.
 *
 *   <app-config-link path=".guardian/benchmark.yaml" key="resources.pid" />
 */
@Component({
  selector: 'app-config-link',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (desktop) {
      <a class="cfg-link" [routerLink]="['/archivos']" [queryParams]="params()" [title]="'Abrir ' + file() + (key() ? ' en ' + key() : '') + ' en el editor'"><code>{{ text() }}</code></a>
    } @else {
      <code>{{ text() }}</code>
    }
  `,
  styles: `
    .cfg-link { text-decoration: none; }
    .cfg-link code { color: var(--color-primary-strong); text-decoration: underline; text-decoration-style: dotted; text-underline-offset: 3px; cursor: pointer; }
    .cfg-link:hover code, .cfg-link:focus-visible code { text-decoration-style: solid; }
  `,
})
export class ConfigLink {
  protected readonly desktop = inject(GuardianClient).isDesktop;
  readonly path = input<string>('');
  readonly key = input<string>('');
  /** Texto visible (por defecto la ruta, o «clave · archivo»). */
  readonly label = input<string>('');
  protected readonly file = computed(() => (this.path() ? configPath(this.path()) : (keyFile(this.key()) ?? '.guardian/guardian.config.yaml')));
  protected readonly text = computed(() => this.label() || (this.key() ? (this.path() ? `${this.path()} → ${this.key()}` : this.key()) : this.path()));
  protected readonly params = computed(() => (this.key() ? { ruta: this.file(), clave: this.key() } : { ruta: this.file() }));
}

type Part = { text: string } | { text: string; path: string; key?: string };

const PATTERN =
  /([a-zA-Z][\w]*(?:\.[\w]+)+)\s+(?:de|en)\s+((?:\.guardian\/)?[\w./-]+\.ya?ml)|(\.guardian\/[\w./-]+\.(?:ya?ml|md))|\b((?:guardian\.config|benchmark|deploy\.config|architecture|security|production)\.yaml)\b|\b((?:usage|pipeline|resources|dataset)\.[a-zA-Z]+)\b/g;

/** Parte un texto en trozos de texto y enlaces a configuración. */
export function linkParts(text: string): Part[] {
  const out: Part[] = [];
  let last = 0;
  for (const m of text.matchAll(PATTERN)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at) });
    if (m[1] && m[2]) out.push({ text: `${m[1]} de ${m[2]}`, path: configPath(m[2]), key: m[1] });
    else if (m[3]) out.push({ text: m[3], path: m[3] });
    else if (m[4]) out.push({ text: m[4], path: configPath(m[4]) });
    else if (m[5]) {
      const f = keyFile(m[5]);
      out.push(f ? { text: m[5], path: f, key: m[5] } : { text: m[5] });
    }
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/**
 * Texto con las rutas y claves de configuración convertidas en enlaces al editor
 * (p. ej. «resources.pid de benchmark.yaml», «.guardian/policies/security.yaml», «usage.dailyBudgetUsd»).
 */
@Component({
  selector: 'app-linked-text',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@for (p of parts(); track $index) {@if (isLink(p) && desktop) {<a class="cfg-link" [routerLink]="['/archivos']" [queryParams]="p.key ? { ruta: p.path, clave: p.key } : { ruta: p.path }" [title]="'Abrir ' + p.path + ' en el editor'"><code>{{ p.text }}</code></a>} @else if (isLink(p)) {<code>{{ p.text }}</code>} @else {{{ p.text }}}}`,
  styles: `
    .cfg-link { text-decoration: none; }
    .cfg-link code { color: var(--color-primary-strong); text-decoration: underline; text-decoration-style: dotted; text-underline-offset: 3px; }
    .cfg-link:hover code, .cfg-link:focus-visible code { text-decoration-style: solid; }
  `,
})
export class LinkedText {
  protected readonly desktop = inject(GuardianClient).isDesktop;
  readonly text = input<string>('');
  protected readonly parts = computed(() => linkParts(this.text()));
  protected isLink(p: Part): p is { text: string; path: string; key?: string } {
    return 'path' in p;
  }
}
