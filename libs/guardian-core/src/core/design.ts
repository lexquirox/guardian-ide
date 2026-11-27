import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, posix } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { matchesAny, normalizePath } from './paths.js';
import type { Violation } from './types.js';

/**
 * Sistema de diseño "sin inventar".
 * - .guardian/design/design.yaml define tokens, reglas, componentes, menú y vistas previas.
 * - .guardian/design/<carpeta>/ contiene tus ejemplos: imágenes, textos (.md/.txt) y código.
 * - Guardian envía a la IA las referencias de los componentes de la tarea (con imágenes),
 *   bloquea valores fuera de los tokens y exige que cada componente cite su referencia.
 */

const TokensSchema = z.object({
  colors: z.record(z.string()).default({}),
  fontSizes: z.record(z.string()).default({}),
  radii: z.record(z.string()).default({}),
  spacing: z.record(z.string()).default({}),
  durations: z.record(z.string()).default({}),
  easings: z.record(z.string()).default({}),
  /** Familias tipográficas: body, heading. */
  fonts: z.record(z.string()).default({}),
});

const ComponentSchema = z.object({
  kind: z.string(),
  title: z.string(),
  folder: z.string(),
  /** Regex que detectan el componente en el código. */
  detect: z.array(z.string()).default([]),
  /** Palabras que lo identifican en la tarea. */
  keywords: z.array(z.string()).default([]),
  rules: z.array(z.string()).default([]),
});

const NavItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  icon: z.string(),
  route: z.string(),
  emphasized: z.boolean().default(false),
});

const DesignFileSchema = z.object({
  /** Marca: nombre visible, logo (ruta en .guardian/design) y lo elegido en el asistente. */
  brand: z
    .object({
      name: z.string().optional(),
      logo: z.string().optional(),
      primary: z.string().optional(),
      accent: z.string().optional(),
      neutral: z.enum(['frio', 'neutro', 'calido']).optional(),
      themes: z.enum(['claro', 'oscuro', 'ambos']).optional(),
      shape: z.enum(['recto', 'suave', 'redondeado']).optional(),
      font: z.string().optional(),
      headingFont: z.string().optional(),
    })
    .optional(),
  rules: z.array(z.string()).default([]),
  tokens: TokensSchema,
  tokenFiles: z.array(z.string()).default(['**/styles/tokens.scss', '**/styles/tokens.css']),
  enforce: z
    .object({
      colorsOnlyFromTokens: z.boolean().default(true),
      fontSizesOnlyFromTokens: z.boolean().default(true),
      motionOnlyFromTokens: z.boolean().default(true),
      requireReferenceForComponents: z.boolean().default(true),
      /** Las vistas que cargan datos muestran esqueletos de carga (no spinners de pantalla completa). */
      loadingSkeletons: z.boolean().default(true),
    })
    .default({}),
  components: z.array(ComponentSchema).default([]),
  navigation: z
    .object({
      style: z.string().default('bottom-centered'),
      showLabels: z.boolean().default(true),
      items: z.array(NavItemSchema).default([]),
    })
    .optional(),
  /** Temas (claro, oscuro…): sobrescriben colores de los tokens. "sistema" sigue al sistema operativo. */
  themes: z
    .record(
      z.string().regex(/^[a-z0-9-]+$/),
      z.object({
        label: z.string(),
        scheme: z.enum(['light', 'dark']).default('light'),
        colors: z.record(z.string(), z.string()).default({}),
      }),
    )
    .default({}),
  /** Tema por defecto y tema que se usa con "sistema" en modo oscuro. */
  defaultTheme: z.string().default('claro'),
  darkTheme: z.string().optional(),
  previews: z
    .object({
      mobile: z.object({ width: z.number(), height: z.number(), label: z.string().optional() }),
      web: z.object({ width: z.number(), height: z.number() }),
    })
    .optional(),
  limits: z
    .object({
      maxImages: z.number().int().min(0).max(20).default(12),
      maxImageBytes: z.number().int().positive().default(3_500_000),
      maxTextBytes: z.number().int().positive().default(20_000),
    })
    .default({}),
});

export type DesignTokens = z.infer<typeof TokensSchema>;
export type DesignComponent = z.infer<typeof ComponentSchema>;

export type ReferenceKind = 'image' | 'text' | 'code';

export interface DesignReference {
  /** Ruta relativa a .guardian/design, p. ej. "cards/producto-ejemplo.png". */
  path: string;
  folder: string;
  kind: ReferenceKind;
  bytes: number;
  mediaType?: string;
  /** Imágenes: contenido en base64 (si no supera el límite). */
  base64?: string;
  /** Textos y código: contenido (recortado al límite). */
  content?: string;
}

export interface DesignSystem extends z.infer<typeof DesignFileSchema> {
  dir: string;
  references: DesignReference[];
}

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
const TEXT_EXT = new Set(['.md', '.txt']);
const CODE_EXT = new Set(['.html', '.scss', '.css', '.ts', '.svg', '.json']);

export function designDir(root: string): string {
  return join(root, '.guardian', 'design');
}

/** Carga el sistema de diseño del proyecto, o undefined si no tiene. */
export function loadDesign(root: string): DesignSystem | undefined {
  const dir = designDir(root);
  const file = join(dir, 'design.yaml');
  if (!existsSync(file)) return undefined;
  const parsed = DesignFileSchema.parse(parse(readFileSync(file, 'utf8')));
  for (const c of parsed.components) {
    for (const d of c.detect) {
      try {
        new RegExp(d, 'i');
      } catch (e) {
        throw new Error(`Regex inválida en el componente ${c.kind}: ${d} (${(e as Error).message})`);
      }
    }
  }

  const references: DesignReference[] = [];
  for (const folder of readdirSync(dir).sort()) {
    const fdir = join(dir, folder);
    if (!statSync(fdir).isDirectory()) continue;
    for (const name of readdirSync(fdir).sort()) {
      if (name.startsWith('.')) continue;
      const full = join(fdir, name);
      const st = statSync(full);
      if (!st.isFile()) continue;
      const ext = extname(name).toLowerCase();
      const kind: ReferenceKind | undefined = IMAGE_TYPES[ext] ? 'image' : TEXT_EXT.has(ext) ? 'text' : CODE_EXT.has(ext) ? 'code' : undefined;
      if (!kind) continue;
      const ref: DesignReference = { path: `${folder}/${name}`, folder, kind, bytes: st.size };
      if (kind === 'image') {
        ref.mediaType = IMAGE_TYPES[ext];
        if (st.size <= parsed.limits.maxImageBytes) ref.base64 = readFileSync(full).toString('base64');
      } else {
        ref.content = readFileSync(full, 'utf8').slice(0, parsed.limits.maxTextBytes);
      }
      references.push(ref);
    }
  }
  return { ...parsed, dir, references };
}

// ── Detección de componentes ─────────────────────────────────────────────

const STYLE_FILE = /\.(s?css|sass|less|html?)$/i;
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/i;

/** Componentes de UI presentes en un archivo. */
export function detectComponents(path: string, content: string, ds: DesignSystem): string[] {
  if (!STYLE_FILE.test(path) && !SCRIPT_FILE.test(path)) return [];
  return ds.components.filter((c) => c.detect.some((d) => new RegExp(d, 'i').test(content))).map((c) => c.kind);
}

/** Componentes mencionados en la tarea. */
export function componentsForTask(task: string, ds: DesignSystem): string[] {
  const t = task.toLowerCase();
  return ds.components.filter((c) => [c.kind, ...c.keywords].some((k) => t.includes(k.toLowerCase()))).map((c) => c.kind);
}

/** Referencias de las carpetas de esos componentes + la carpeta shared/ (aplica a todo). */
export function referencesFor(kinds: string[], ds: DesignSystem, task = ''): DesignReference[] {
  // También las carpetas que la tarea nombra por ruta (.guardian/design/<carpeta>/).
  const named = ds.components.filter((c) => task.includes(`.guardian/design/${c.folder}`)).map((c) => c.folder);
  const folders = new Set([...ds.components.filter((c) => kinds.includes(c.kind)).map((c) => c.folder), ...named]);
  // Primero lo específico (la pantalla o componente de la tarea) y al final las ideas generales:
  // si hay que recortar imágenes, se conservan las más relevantes.
  return [...ds.references.filter((r) => folders.has(r.folder)), ...ds.references.filter((r) => r.folder === 'shared')];
}

// ── Prompt ───────────────────────────────────────────────────────────────

function list(rec: Record<string, string>): string {
  return Object.entries(rec)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ') || '(sin definir)';
}

export function designPromptBlock(ds: DesignSystem, refs: DesignReference[]): string {
  const t = ds.tokens;
  const nav = ds.navigation;
  const comps = ds.components
    .map((c) => {
      const n = ds.references.filter((r) => r.folder === c.folder).length;
      return `- ${c.kind} (${c.title}) → carpeta ${c.folder}/ (${n} referencia(s))${c.rules.length ? `: ${c.rules.join(' ')}` : ''}`;
    })
    .join('\n');
  const texts = refs
    .filter((r) => r.content !== undefined)
    .map((r) => `<design-reference path="${r.path}">\n${r.content}\n</design-reference>`)
    .join('\n\n');
  const images = refs.filter((r) => r.kind === 'image').map((r) => r.path);

  const brand = ds.brand;
  return `## Sistema de diseño (OBLIGATORIO: no inventes)
${brand?.name ? `Marca: ${brand.name}${brand.logo ? ` (logo en .guardian/design/${brand.logo})` : ''}.\n` : ''}Usa solo estos tokens, preferiblemente como variables CSS (var(--color-primary), var(--space-4), var(--dur-base), var(--ease-standard)…).
- Colores: ${list(t.colors)}
- Tipografía: ${list(t.fonts)}
- Tamaños de fuente: ${list(t.fontSizes)}
- Radios: ${list(t.radii)}
- Espaciado: ${list(t.spacing)}
- Duraciones: ${list(t.durations)}
- Curvas: ${list(t.easings)}

Reglas:
${ds.rules.map((r) => `- ${r}`).join('\n') || '- (sin reglas)'}

Componentes y sus carpetas de referencia:
${comps || '- (sin componentes)'}
${
  nav?.items.length
    ? `\nMenú de la app (${nav.style}, etiquetas ${nav.showLabels ? 'visibles' : 'ocultas'}): ${nav.items
        .map((i) => `${i.label}[${i.icon}→${i.route}]${i.emphasized ? '(destacado)' : ''}`)
        .join(', ')}`
    : ''
}
${ds.previews ? `\nVistas: móvil ${ds.previews.mobile.width}x${ds.previews.mobile.height}, web ${ds.previews.web.width}x${ds.previews.web.height}. Mismo código para ambas (responsive).` : ''}

Referencias enviadas para esta tarea: ${refs.map((r) => r.path).join(', ') || '(ninguna)'}
${
  images.length
    ? `Imágenes adjuntas: ${images.join(', ')}.

## Cómo usar las imágenes de referencia (OBLIGATORIO)
Son el modelo visual de la app: el resultado debe parecerse a ellas a simple vista.
- Reproduce su composición: estructura de la pantalla, cabecera y navegación, jerarquía de títulos, agrupación en tarjetas o listas, y densidad (espacio en blanco).
- Reproduce su estilo: radios, sombras o bordes, peso visual de botones y campos, tamaño de iconos y avatares, ilustraciones o fondos, y uso del color (dónde va el color principal y dónde el neutro).
- Llévalo a los tokens: cada color, radio, espacio o duración sale de las variables del diseño; si la imagen usa un color que no existe en los tokens, usa el token más cercano y dilo en "reasoning".
- No copies textos, marcas, logos ni fotos de terceros: usa los de la app (o marcadores) con la misma disposición.
- En "reasoning", indica qué tomaste de cada imagen.`
    : ''
}

${ds.enforce.loadingSkeletons ? `## Estados de carga (OBLIGATORIO)
- Cada vista que carga datos (httpResource/resource/rxResource) muestra esqueletos de carga mientras \`isLoading()\`: el componente reutilizable \`app-skeleton\` (patrón en .guardian/design/skeletons/) con la forma y el tamaño del contenido real (líneas, avatar, tarjetas, filas), para que no haya saltos al llegar los datos.
- Después del esqueleto: el contenido, el estado vacío (con acción) o el error (con reintento). Nada de spinners de pantalla completa.
- Cada \`@defer\` lleva \`@placeholder\` (y \`@loading\` si tarda) con el esqueleto.
- Brillo con tokens (var(--dur-…), var(--ease-…)) y estático con \`prefers-reduced-motion\`; contenedor con \`aria-busy\` y esqueletos con \`aria-hidden="true"\`.
Guardian rechaza las vistas con datos sin esqueleto y los @defer sin marcador.
` : ''}
Por cada componente NUEVO que agregues a un archivo (los que ya estaban en él no hace falta), declara en
"designReferences" { "component", "file", "reference" } con una referencia REAL de su carpeta.
Si su carpeta no tiene ejemplos, constrúyelo solo con los tokens y las reglas de arriba y dilo en "reasoning".

${texts}`.trim();
}

// ── Validación determinista de tokens ────────────────────────────────────

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function normHex(h: string): string {
  let x = h.toLowerCase();
  if (x.length === 4 || x.length === 5) x = `#${[...x.slice(1)].map((c) => c + c).join('')}`;
  if (x.length === 9 && x.endsWith('ff')) x = x.slice(0, 7);
  return x;
}

const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();

function toMs(v: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)(ms|s)$/.exec(v.trim());
  if (!m) return undefined;
  return m[2] === 's' ? Number(m[1]) * 1000 : Number(m[1]);
}

const EASING_KEYWORDS = /\b(ease-in-out|ease-in|ease-out|ease|linear|step-start|step-end)\b|cubic-bezier\([^)]*\)|steps\([^)]*\)/gi;

/** ¿Se debe validar este archivo contra los tokens? */
function appliesTo(path: string, content: string, ds: DesignSystem): boolean {
  if (matchesAny(path, ds.tokenFiles)) return false;
  if (STYLE_FILE.test(path)) return true;
  if (SCRIPT_FILE.test(path)) return /@Component\s*\(|\bstyles\s*:|\banimate\(|\btrigger\(/.test(content) || detectComponents(path, content, ds).length > 0;
  return false;
}

/**
 * Bloquea en archivos de UI los valores fuera de los tokens:
 * colores, tamaños de fuente, duraciones y curvas de animación.
 * Los archivos de tokens (tokenFiles) quedan exentos.
 */
export function scanDesign(path: string, content: string, ds: DesignSystem): Violation[] {
  const file = normalizePath(path);
  if (!appliesTo(file, content, ds)) return [];
  const v: Violation[] = [];
  const push = (code: string, message: string, idx: number) => v.push({ code: `design:${code}`, message, file, line: lineOf(content, idx) });
  const t = ds.tokens;

  // Solo se miran VALORES de CSS (declaraciones dentro de estilos): así no cuentan como color las
  // referencias de plantilla (<input #add>), los selectores (#fade { … }), las entidades HTML
  // (&#1234;) ni los fragmentos de URL.
  const decls = cssDeclarations(file, content);

  if (ds.enforce.colorsOnlyFromTokens) {
    const all = [...Object.values(t.colors), ...Object.values(ds.themes ?? {}).flatMap((th) => Object.values(th.colors))];
    const palette = new Set(all.map((c) => (c.trim().startsWith('#') ? normHex(c.trim()) : norm(c))));
    const seen = new Set<number>(); // un mismo color no se avisa dos veces (enlace + texto suelto)
    const checkColor = (raw: string, idx: number) => {
      if (seen.has(idx)) return;
      seen.add(idx);
      if (raw.startsWith('#')) {
        if ([4, 5, 7, 9].includes(raw.length) && !palette.has(normHex(raw))) push('color', `Color ${raw} fuera de la paleta. Usa var(--color-…).`, idx);
      } else if (!palette.has(norm(raw))) push('color', `Color ${raw} fuera de la paleta.`, idx);
    };
    for (const d of decls) for (const c of colorsIn(d.value)) checkColor(c.raw, d.index + c.at);
    // En código (TS/JS): textos que son SOLO un color, p. ej. { color: '#ff0000' } en una gráfica.
    if (SCRIPT_FILE.test(file)) {
      for (const m of content.matchAll(/(['"`])(#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?)\([^'"`()]*\))\1/g)) {
        const before = content.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0);
        if (/(querySelector(All)?|getElementById|closest|matches|href|routerLink|fragment)\s*[:=(]\s*$/.test(before)) continue;
        checkColor(m[2]!, (m.index ?? 0) + 1);
      }
    }
  }

  if (ds.enforce.fontSizesOnlyFromTokens && Object.keys(t.fontSizes).length) {
    const sizes = new Set(Object.values(t.fontSizes).map(norm));
    for (const d of decls) {
      if (d.prop !== 'font-size') continue;
      const val = norm(d.value.replace(/!important/i, ''));
      // Construido con tokens (var(), calc(var()), clamp(var(), …)) o palabras clave: válido.
      if (!val || val.includes('var(') || ['inherit', 'initial', 'unset', 'revert', 'smaller', 'larger'].includes(val)) continue;
      if (!sizes.has(val)) push('font-size', `Tamaño de fuente ${d.value.trim()} fuera de los tokens (${Object.values(t.fontSizes).join(', ')}).`, d.index);
    }
  }

  if (ds.enforce.motionOnlyFromTokens) {
    const durations = new Set(Object.values(t.durations).map((d) => toMs(d)).filter((x): x is number => x !== undefined));
    const easings = new Set(Object.values(t.easings).map(norm));
    const contexts = [
      /\b(?:transition|animation)(?:-duration|-delay|-timing-function)?\s*:\s*([^;}\n]+)/gi,
      /\banimate\(\s*['"`]([^'"`]+)['"`]/g,
    ];
    for (const re of contexts) {
      for (const m of content.matchAll(re)) {
        // Las variables CSS (var(--dur-base), var(--ease-standard)) son tokens: se ignoran.
        const seg = (m[1] ?? '').replace(/var\([^)]*\)/g, ' ');
        if (Object.keys(t.durations).length) {
          for (const d of seg.matchAll(/(?<![\w-])(\d+(?:\.\d+)?)(ms|s)\b/g)) {
            const ms = toMs(d[0]);
            if (ms === undefined || ms === 0) continue;
            if (!durations.has(ms)) push('duration', `Duración ${d[0]} fuera de los tokens (${Object.values(t.durations).join(', ')}).`, m.index ?? 0);
          }
        }
        if (Object.keys(t.easings).length) {
          for (const e of seg.matchAll(EASING_KEYWORDS)) {
            if (!easings.has(norm(e[0]))) push('easing', `Curva ${e[0]} fuera de los tokens. Usa var(--ease-…).`, m.index ?? 0);
          }
        }
      }
    }
  }

  return v;
}

// ── Lectura de CSS (sin parser completo: lo justo para no confundir selectores con valores) ──

const STYLE_SHEET = /\.(s?css|sass|less)$/i;

/** Zonas de un archivo que contienen CSS: hojas de estilo, <style>, style="…" y styles: [`…`]. */
function styleRegions(file: string, content: string): { start: number; text: string; inline: boolean }[] {
  if (STYLE_SHEET.test(file)) return [{ start: 0, text: content, inline: false }];
  const out: { start: number; text: string; inline: boolean }[] = [];
  const add = (re: RegExp, group: number, inline: boolean) => {
    for (const m of content.matchAll(re)) {
      const text = m[group] ?? '';
      out.push({ start: (m.index ?? 0) + m[0].indexOf(text), text, inline });
    }
  };
  add(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, 1, false);
  add(/\sstyle\s*=\s*"([^"]*)"/gi, 1, true);
  add(/\sstyle\s*=\s*'([^']*)'/gi, 1, true);
  if (SCRIPT_FILE.test(file)) {
    // styles: `…`  o  styles: [`…`, `…`]. Se recorre carácter a carácter: un ] dentro del CSS
    // (button[disabled]) no cierra la lista.
    for (const m of content.matchAll(/\bstyles\s*:\s*/g)) out.push(...styleLiterals(content, (m.index ?? 0) + m[0].length));
  }
  return out;
}

/** Textos (`…`, '…' o "…") de `styles:` a partir de `pos`: uno suelto o los de una lista [ … ]. */
function styleLiterals(content: string, pos: number): { start: number; text: string; inline: boolean }[] {
  const out: { start: number; text: string; inline: boolean }[] = [];
  const list = content[pos] === '[';
  let i = list ? pos + 1 : pos;
  while (i < content.length) {
    const ch = content[i]!;
    if (ch === '`' || ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < content.length && content[j] !== ch) j += content[j] === '\\' ? 2 : 1;
      out.push({ start: i + 1, text: content.slice(i + 1, j), inline: false });
      i = j + 1;
      if (!list) break;
    } else if (list && (ch === ',' || /\s/.test(ch))) i++;
    else break; // fin de la lista (]) o algo que no es un texto
  }
  return out;
}

/** camelCase → kebab-case (fontSize → font-size), como hace Angular con [ngStyle]. */
function kebab(prop: string): string {
  return prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/**
 * Estilos en enlaces de plantilla de Angular, como declaraciones CSS:
 * [style.color]="'#f00'", [style.font-size.px]="13", [style]="'color: red'" y
 * [ngStyle]/[style]="{ 'color': '#f00', fontSize: '13px' }". Solo valores escritos tal cual.
 */
function bindingDeclarations(content: string): { prop: string; value: string; index: number }[] {
  const out: { prop: string; value: string; index: number }[] = [];
  for (const m of content.matchAll(/\[style\.([a-zA-Z-]+)(?:\.([a-z%]+))?\]\s*=\s*"([^"]*)"/g)) {
    const prop = m[1]!.toLowerCase();
    const exprAt = (m.index ?? 0) + m[0].length - m[3]!.length - 1;
    if (m[2] && /^\s*-?\d+(\.\d+)?\s*$/.test(m[3]!)) {
      out.push({ prop, value: `${m[3]!.trim()}${m[2] === 'percent' ? '%' : m[2]}`, index: exprAt });
      continue;
    }
    for (const lit of m[3]!.matchAll(/'([^']*)'/g)) out.push({ prop, value: `${lit[1]!}${m[2] && m[2] !== 'percent' ? m[2] : ''}`, index: exprAt + (lit.index ?? 0) + 1 });
  }
  for (const m of content.matchAll(/\[(?:ngStyle|style)\]\s*=\s*"([^"]*)"/g)) {
    const exprAt = (m.index ?? 0) + m[0].length - m[1]!.length - 1;
    const expr = m[1]!;
    if (expr.includes('{')) {
      for (const p of expr.matchAll(/(['"]?)([\w-]+)\1\s*:\s*'([^']*)'/g)) out.push({ prop: kebab(p[2]!).toLowerCase(), value: p[3]!, index: exprAt + (p.index ?? 0) + p[0].lastIndexOf(p[3]!) });
    } else {
      for (const lit of expr.matchAll(/'([^']*)'/g)) {
        for (const d of lit[1]!.matchAll(/(?:^|;)\s*([a-zA-Z-]+)\s*:\s*([^;]+)/g)) out.push({ prop: d[1]!.toLowerCase(), value: d[2]!, index: exprAt + (lit.index ?? 0) + 1 + (d.index ?? 0) + d[0].lastIndexOf(d[2]!) });
      }
    }
  }
  return out;
}

/** Declaraciones `propiedad: valor` dentro de las zonas de CSS (los selectores y @reglas se saltan). */
export function cssDeclarations(file: string, content: string): { prop: string; value: string; index: number }[] {
  const out: { prop: string; value: string; index: number }[] = [];
  for (const r of styleRegions(file, content)) {
    // Sin comentarios (misma longitud, para conservar posiciones).
    const text = r.text.replace(/\/\*[\s\S]*?\*\//g, (c) => ' '.repeat(c.length));
    // Una declaración: después de {, ; o inicio, `prop: valor` hasta ; } o fin. Un selector va seguido de {, no de ;.
    const re = r.inline ? /(?:^|;)\s*(--[\w-]+|[a-zA-Z-]+)\s*:\s*([^;]+)/g : /(?:^|[{;])\s*(--[\w-]+|[a-zA-Z-]+)\s*:(?!:)\s*([^;{}]+?)\s*(?=;|}|$)/g;
    for (const m of text.matchAll(re)) {
      const value = m[2] ?? '';
      // Selector con pseudo-clase (a:hover {): lo que sigue es un bloque, no un valor.
      if (!r.inline && text[(m.index ?? 0) + m[0].length] === '{') continue;
      if (m[1]!.startsWith('--')) continue; // definir variables es cosa de los archivos de tokens
      out.push({ prop: m[1]!.toLowerCase(), value, index: r.start + (m.index ?? 0) + m[0].lastIndexOf(value) });
    }
  }
  if (!STYLE_SHEET.test(file)) out.push(...bindingDeclarations(content));
  return out;
}

/** Colores escritos a mano dentro de un valor. Los que usan tokens (var(--…)) no cuentan. */
function colorsIn(value: string): { raw: string; at: number }[] {
  const out: { raw: string; at: number }[] = [];
  // Quita var(…) con paréntesis anidados (también su respaldo: var(--x, #fff) ya usa el token).
  let v = value;
  for (let guard = 0; guard < 20 && /var\(/i.test(v); guard++) v = v.replace(/var\((?:[^()]|\([^()]*\))*\)/gi, (s) => ' '.repeat(s.length));
  for (const m of v.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) out.push({ raw: m[0], at: m.index ?? 0 });
  for (const m of v.matchAll(/\b(?:rgba?|hsla?)\(/gi)) {
    // Paréntesis balanceados: rgba(var(--x), .5) queda vacío arriba y no se marca.
    let depth = 0;
    let end = m.index ?? 0;
    for (; end < v.length; end++) {
      if (v[end] === '(') depth++;
      else if (v[end] === ')' && --depth === 0) break;
    }
    // Las posiciones se conservan: si el original tenía var() ahí, el color usa tokens.
    if (/var\(/i.test(value.slice(m.index ?? 0, end + 1))) continue;
    out.push({ raw: value.slice(m.index ?? 0, end + 1), at: m.index ?? 0 });
  }
  return out;
}

// ── Esqueletos de carga ──────────────────────────────────────────────────

/** El componente carga datos de forma asíncrona (httpResource, resource, rxResource, estado de carga propio). */
const LOADS_DATA = /\b(?:httpResource|rxResource|resource)\s*(?:<[^>]*>)?\s*\(|\bisLoading\s*\(|\b(?:loading|cargando)\s*=\s*signal\s*[<(]/;
const SKELETON = /<app-[a-z-]*skeleton\b|class="[^"]*\bskeleton\b|\[class\.skeleton\]|\bskeleton\b[^\n]*aria-hidden/i;
const SPINNER = /<(?:mat-(?:progress-)?spinner|app-[a-z-]*(?:spinner|loader))\b|class="[^"]*\b(?:spinner|loader)\b/i;

function inlineTemplate(ts: string): string | undefined {
  const m = /\btemplate\s*:\s*`([\s\S]*?)`/.exec(ts);
  return m?.[1];
}

/**
 * Estados de carga del diseño: cada vista que carga datos muestra esqueletos con la forma
 * del contenido (no un spinner de pantalla completa) y cada `@defer` tiene `@placeholder`/`@loading`.
 * Revisa los componentes del cambio; con plantilla aparte, usa el .html del mismo cambio o el que ya existe.
 */
export function checkLoadingSkeletons(
  changes: { file: string; content?: string; action?: string }[],
  ds: DesignSystem,
  readExisting?: (file: string) => string | undefined,
): Violation[] {
  if (!ds.enforce.loadingSkeletons) return [];
  const v: Violation[] = [];
  const live = changes.filter((c) => c.content !== undefined && c.action !== 'delete').map((c) => ({ file: normalizePath(c.file), content: c.content! }));
  const byFile = new Map(live.map((c) => [c.file, c.content]));
  const seen = new Set<string>();

  for (const c of live) {
    // @defer sin marcador: la zona queda en blanco mientras se carga.
    if (/\.(html|ts)$/.test(c.file)) {
      for (const m of c.content.matchAll(/@defer\b[^{]*\{/g)) {
        const rest = c.content.slice((m.index ?? 0) + m[0].length);
        // Busca el cierre del bloque @defer y los bloques hermanos que lo siguen.
        let depth = 1;
        let i = 0;
        for (; i < rest.length && depth > 0; i++) {
          if (rest[i] === '{') depth++;
          else if (rest[i] === '}') depth--;
        }
        const after = rest.slice(i, i + 600);
        if (!/^\s*(?:@(?:placeholder|loading|error)\b[^{]*\{[\s\S]*?\}\s*)*@(?:placeholder|loading)\b/.test(after) && !/^\s*@(?:placeholder|loading)\b/.test(after)) {
          v.push({ code: 'design:defer-sin-esqueleto', message: `El bloque @defer de ${c.file} no tiene @placeholder ni @loading: usa el esqueleto de carga (app-skeleton) con la forma del contenido.`, file: c.file, line: lineOf(c.content, m.index ?? 0) });
        }
      }
    }

    if (!/\.ts$/.test(c.file) || /\.(spec|test)\.ts$/.test(c.file) || !/@Component\s*\(/.test(c.content)) continue;
    let template = inlineTemplate(c.content);
    let tplFile = c.file;
    if (template === undefined) {
      const url = /templateUrl\s*:\s*['"]([^'"]+)['"]/.exec(c.content)?.[1];
      if (!url) continue;
      const dir = c.file.includes('/') ? c.file.slice(0, c.file.lastIndexOf('/')) : '';
      tplFile = normalizePath(posix.join(dir, url));
      template = byFile.get(tplFile) ?? readExisting?.(tplFile);
      if (template === undefined) continue;
    }
    if (!LOADS_DATA.test(c.content) && !/\bisLoading\s*\(/.test(template)) continue;
    if (seen.has(tplFile)) continue;
    seen.add(tplFile);
    if (SKELETON.test(template)) continue;
    const spinner = SPINNER.test(template);
    v.push({
      code: 'design:sin-esqueleto',
      message: spinner
        ? `${c.file} carga datos y muestra un spinner: reemplázalo por esqueletos de carga (app-skeleton) con la forma del contenido, con aria-busy en el contenedor.`
        : `${c.file} carga datos pero su plantilla no muestra esqueletos de carga: mientras isLoading() muestra app-skeleton con la forma del contenido (y luego vacío o error).`,
      file: tplFile,
    });
  }
  // Plantillas cambiadas solas que muestran un estado de carga sin esqueleto.
  for (const c of live) {
    if (!/\.html$/.test(c.file) || seen.has(c.file)) continue;
    if (/\bisLoading\s*\(/.test(c.content) && !SKELETON.test(c.content)) {
      v.push({ code: 'design:sin-esqueleto', message: `${c.file} muestra un estado de carga sin esqueletos: usa app-skeleton con la forma del contenido mientras isLoading().`, file: c.file });
    }
  }
  return v;
}

// ── "Sin inventar": referencias por componente ───────────────────────────

export interface DesignReferenceDecl {
  component: string;
  file: string;
  reference: string;
}

/**
 * Cada componente detectado en el código propuesto debe declarar una referencia
 * real de su carpeta (o de shared/). Si su carpeta está vacía, no se puede crear.
 */
/**
 * Componentes que el cambio AGREGA a un archivo: los detectados en el contenido nuevo que no
 * estaban en el actual. Editar un archivo que ya tenía botones, formularios o rutas no obliga a
 * declarar referencias de todo lo que ya existía (p. ej. tocar app.routes.ts no «detecta» todas
 * las pantallas).
 */
export function introducedComponents(file: string, content: string, ds: DesignSystem, existing?: string): string[] {
  const now = detectComponents(file, content, ds);
  if (existing === undefined) return now;
  const before = new Set(detectComponents(file, existing, ds));
  return now.filter((k) => !before.has(k));
}

export function checkDesignReferences(
  changes: { file: string; content?: string; action?: string }[],
  declared: DesignReferenceDecl[],
  ds: DesignSystem,
  readExisting?: (file: string) => string | undefined,
): { violations: Violation[]; used: { file: string; component: string; reference?: string; withoutExamples?: boolean }[] } {
  const violations: Violation[] = [];
  const used: { file: string; component: string; reference?: string; withoutExamples?: boolean }[] = [];
  const known = new Map(ds.references.map((r) => [r.path, r]));

  for (const d of declared) {
    if (!known.has(normalizePath(d.reference))) {
      violations.push({
        code: 'design:referencia-invalida',
        message: `La referencia "${d.reference}" no existe en .guardian/design/.`,
        file: normalizePath(d.file),
      });
    }
  }

  if (!ds.enforce.requireReferenceForComponents) return { violations, used };

  for (const ch of changes) {
    if (ch.content === undefined) continue;
    const file = normalizePath(ch.file);
    const existing = ch.action === 'create' ? undefined : readExisting?.(file);
    for (const kind of introducedComponents(file, ch.content, ds, existing)) {
      const comp = ds.components.find((c) => c.kind === kind);
      if (!comp) continue;
      const available = ds.references.filter((r) => r.folder === comp.folder);
      if (available.length === 0) {
        // Sin ejemplos no hay nada que copiar: no se bloquea (la IA no podría corregirlo y gastaría
        // los reintentos). Se construye con los tokens y las reglas, y queda anotado en la propuesta.
        used.push({ file, component: kind, withoutExamples: true });
        continue;
      }
      const decl = declared.find((d) => d.component === kind && normalizePath(d.file) === file);
      if (!decl) {
        violations.push({
          code: 'design:referencia-faltante',
          message: `El componente "${kind}" en ${file} no declara en qué referencia se basa (opciones: ${available.map((r) => r.path).join(', ')}).`,
          file,
        });
        used.push({ file, component: kind });
        continue;
      }
      const ref = known.get(normalizePath(decl.reference));
      if (ref && ref.folder !== comp.folder && ref.folder !== 'shared') {
        violations.push({
          code: 'design:referencia-invalida',
          message: `"${decl.reference}" no es una referencia de ${comp.folder}/ para el componente "${kind}".`,
          file,
        });
      }
      used.push({ file, component: kind, reference: ref ? ref.path : undefined });
    }
  }
  return { violations, used };
}
