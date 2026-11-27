#!/usr/bin/env node
// Genera los tokens CSS y la navegación de la app a partir de .guardian/design/design.yaml.
// Así la UI usa exactamente los valores aprobados: nada se inventa a mano.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const designFile = process.env.GUARDIAN_DESIGN ?? join(root, '.guardian', 'design', 'design.yaml');
const d = parse(readFileSync(designFile, 'utf8'));
const t = d.tokens;

const prefix = { colors: 'color', fontSizes: 'font', radii: 'radius', spacing: 'space', durations: 'dur', easings: 'ease' };
const lines = [];
for (const [group, values] of Object.entries(t)) {
  for (const [k, v] of Object.entries(values)) lines.push(`  --${prefix[group] ?? group}-${k}: ${v};`);
}

// Temas: [data-theme="x"] sobrescribe colores; "sistema" sigue al sistema operativo.
const themes = d.themes ?? {};
const themeBlock = (name) => {
  const th = themes[name];
  if (!th) return '';
  const c = Object.entries(th.colors ?? {}).map(([k, v]) => `  --color-${k}: ${v};`);
  return [`  color-scheme: ${th.scheme ?? 'light'};`, ...c].join('\n');
};
const darkName = d.darkTheme ?? Object.keys(themes).find((k) => themes[k].scheme === 'dark');
let themeCss = '';
for (const name of Object.keys(themes)) {
  themeCss += `\n:root[data-theme='${name}'] {\n${themeBlock(name)}\n}\n`;
}
if (darkName) {
  themeCss += `\n@media (prefers-color-scheme: dark) {\n  :root[data-theme='sistema'] {\n${themeBlock(darkName).replace(/^/gm, '  ')}\n  }\n}\n`;
}

const scss = `// GENERADO por scripts/design-tokens.mjs desde .guardian/design/design.yaml. No editar a mano.
:root {
${lines.join('\n')}
}

${themeCss}
@media (prefers-reduced-motion: reduce) {
  :root {
${Object.keys(t.durations).map((k) => `    --dur-${k}: 0ms;`).join('\n')}
  }
}
`;

const ts = `// GENERADO por scripts/design-tokens.mjs desde .guardian/design/design.yaml. No editar a mano.
export interface NavItem { id: string; label: string; icon: string; route: string; emphasized: boolean; }

export const NAVIGATION = ${JSON.stringify(
  {
    style: d.navigation?.style ?? 'bottom-centered',
    showLabels: d.navigation?.showLabels ?? true,
    items: (d.navigation?.items ?? []).map((i) => ({ emphasized: false, ...i })),
  },
  null,
  2,
)} as const satisfies { style: string; showLabels: boolean; items: readonly NavItem[] };

export interface ThemeOption { id: string; label: string; scheme: 'light' | 'dark' }
export const THEMES: readonly ThemeOption[] = ${JSON.stringify(
  [
    { id: 'sistema', label: 'Sistema', scheme: 'light' },
    ...Object.entries(d.themes ?? {}).map(([id, th]) => ({ id, label: th.label ?? id, scheme: th.scheme ?? 'light' })),
  ],
  null,
  2,
)};
export const DEFAULT_THEME = ${JSON.stringify(d.defaultTheme ?? 'sistema')};

export const PREVIEWS = ${JSON.stringify(d.previews ?? { mobile: { width: 390, height: 844, label: 'iPhone 15' }, web: { width: 1440, height: 900 } }, null, 2)} as const;
`;

const ui = join(root, 'apps', 'ui', 'src');
mkdirSync(join(ui, 'styles'), { recursive: true });
mkdirSync(join(ui, 'app', 'core'), { recursive: true });
writeFileSync(join(ui, 'styles', 'tokens.scss'), scss);
writeFileSync(join(ui, 'app', 'core', 'design.generated.ts'), ts);
console.log(`Tokens de diseño generados (${lines.length} variables, ${d.navigation?.items?.length ?? 0} elementos de menú).`);
