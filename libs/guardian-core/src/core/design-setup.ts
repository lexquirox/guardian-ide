import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { parseDocument, type Document } from 'yaml';
import {
  COMPONENT_PATTERNS,
  derivePalette,
  FONT_OPTIONS,
  isHexColor,
  SCREEN_CATALOG,
  SHAPE_RADII,
  type DesignOverviewDto,
  type DesignRefDto,
  type DesignScreenInput,
  type DesignSetupDto,
} from '@guardian/contracts';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import { designDir, loadDesign, type DesignSystem } from './design.js';
import { snapshotGuardian } from './versions.js';
import { templatesDir } from './templates-dir.js';

/**
 * Diseño del proyecto desde la app (sin editar YAML a mano):
 * marca, paleta generada desde el color principal, forma, tipografía y las pantallas
 * (login, registro, dashboard…) con sus referencias (imágenes y notas).
 *
 * Todo queda en .guardian/design/: design.yaml + una carpeta por pantalla (pantalla-<id>/).
 * Cada pantalla es un componente del sistema de diseño: la IA recibe sus referencias
 * cuando la tarea la menciona, y Guardian exige que el código cite una de ellas.
 */

export class DesignSetupError extends Error {}

const TEMPLATE = join(templatesDir(), 'project', '.guardian', 'design', 'design.yaml.example');
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const TEXT_EXT = new Set(['.md', '.txt']);
const MAX_IMAGE = 3_500_000;
const MAX_TEXT = 20_000;
const MAX_IMAGES_PER_FOLDER = 20;
const FOLDER_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

export const screenFolder = (id: string) => `pantalla-${id}`;

function slug(v: string, max = 40): string {
  return v
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max);
}

function decodeBase64(b64: string, max: number): Buffer {
  const clean = b64.replace(/^data:[^;]+;base64,/, '');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(clean)) throw new DesignSetupError('Imagen inválida.');
  const buf = Buffer.from(clean, 'base64');
  if (!buf.length) throw new DesignSetupError('Imagen vacía.');
  if (buf.length > max) throw new DesignSetupError(`La imagen supera ${Math.round(max / 1_000_000)} MB.`);
  return buf;
}

/** Comprueba la firma real del archivo (no basta con la extensión). */
function sniffImage(buf: Buffer): string | undefined {
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
  if (buf.subarray(0, 6).toString('ascii') === 'GIF89a' || buf.subarray(0, 6).toString('ascii') === 'GIF87a') return '.gif';
  return undefined;
}

function uniqueName(dir: string, base: string, ext: string): string {
  let name = `${base}${ext}`;
  for (let i = 2; existsSync(join(dir, name)); i++) name = `${base}-${i}${ext}`;
  return name;
}

function writeImage(dir: string, name: string, b64: string): string {
  const buf = decodeBase64(b64, MAX_IMAGE);
  const ext = sniffImage(buf);
  if (!ext) throw new DesignSetupError(`«${name}» no es una imagen PNG, JPG, WEBP ni GIF.`);
  mkdirSync(dir, { recursive: true });
  const count = readdirSync(dir).filter((f) => IMAGE_EXT.has(extname(f).toLowerCase())).length;
  if (count >= MAX_IMAGES_PER_FOLDER) throw new DesignSetupError(`Máximo ${MAX_IMAGES_PER_FOLDER} imágenes por carpeta.`);
  const file = uniqueName(dir, slug(name.replace(/\.[a-z0-9]+$/i, '')) || 'referencia', ext);
  writeFileSync(join(dir, file), buf);
  return file;
}

function catalogScreen(id: string) {
  return SCREEN_CATALOG.find((s) => s.id === id);
}

function screenComponent(input: DesignScreenInput) {
  const cat = catalogScreen(input.id);
  const title = cat?.title ?? (input.title ?? input.id).trim().slice(0, 60);
  const id = cat ? cat.id : slug(input.title ?? input.id);
  if (!id) throw new DesignSetupError('Pantalla sin nombre.');
  const words = cat?.keywords ?? [title.toLowerCase(), id.replace(/-/g, ' ')];
  return {
    kind: `pantalla-${id}`,
    title: `Pantalla: ${title}`,
    folder: screenFolder(id),
    detect: cat?.detect ?? [`path:\\s*['"]${id}['"]`, `selector:\\s*['"]app-${id}`],
    keywords: words,
    rules: cat?.rules ?? [],
    id,
    titleOnly: title,
    summary: cat?.summary,
  };
}

/** Referencia de texto con la técnica de Guardian para un componente. */
function patternDoc(p: (typeof COMPONENT_PATTERNS)[number]): string {
  return [
    `# ${p.title} — patrón recomendado por Guardian`,
    '',
    p.summary,
    '',
    '## Técnica',
    ...p.technique.map((t) => `- ${t}`),
    '',
    `## Móvil\n${p.mobile}`,
    '',
    `## Escritorio\n${p.desktop}`,
    '',
    'Usa solo los tokens del sistema de diseño. Si esta carpeta tiene imágenes o notas del equipo, tienen prioridad sobre este patrón.',
  ].join('\n');
}

/**
 * Agrega al design.yaml los componentes base que falten (con su carpeta y patron-guardian.md).
 * Devuelve la lista de componentes resultante.
 */
function seedPatterns(doc: Document, dir: string): { kind: string; folder: string }[] {
  const comps = plain<{ kind: string }[]>(doc.get('components'), []);
  const missing = COMPONENT_PATTERNS.filter((p) => !comps.some((c) => c.kind === p.kind)).map((p) => ({
    kind: p.kind,
    title: p.title,
    folder: p.folder,
    detect: p.detect,
    keywords: p.keywords,
    rules: [p.technique[0]!],
  }));
  if (missing.length) doc.set('components', [...comps, ...missing]);
  const current = plain<{ kind: string; folder: string }[]>(doc.get('components'), []);
  for (const p of COMPONENT_PATTERNS) {
    const folder = current.find((c) => c.kind === p.kind)?.folder ?? p.folder;
    const fdir = join(dir, folder);
    mkdirSync(fdir, { recursive: true });
    const doc0 = join(fdir, 'patron-guardian.md');
    if (!existsSync(doc0)) writeFileSync(doc0, patternDoc(p));
  }
  return current;
}

/**
 * Deja listo el diseño para recibir referencias aunque el proyecto no lo haya definido:
 * crea design.yaml (plantilla) y los componentes base con su patrón. No cambia colores ya definidos.
 */
export function ensureDesignBase(root: string): void {
  const dir = designDir(root);
  const existed = existsSync(join(dir, 'design.yaml'));
  const doc = ensureDesignFile(root);
  const before = plain<unknown[]>(doc.get('components'), []).length;
  seedPatterns(doc, dir);
  const after = plain<unknown[]>(doc.get('components'), []).length;
  if (existed && after === before) return;
  const file = join(dir, 'design.yaml');
  writeFileSync(`${file}.tmp`, doc.toString());
  renameSync(`${file}.tmp`, file);
  new AuditLog(auditFile(root)).append('design.updated', 'design-setup', { reason: existed ? 'Componentes base agregados' : 'Diseño base creado para subir referencias', screens: [] });
}

/** Texto de referencia de una pantalla: lo que el catálogo y tú dicen de ella. */
function screenNotes(c: ReturnType<typeof screenComponent>, notes?: string): string {
  return [
    `# ${c.titleOnly}`,
    '',
    c.summary ? `${c.summary}\n` : '',
    c.rules.length ? `## Reglas\n${c.rules.map((r) => `- ${r}`).join('\n')}\n` : '',
    notes?.trim() ? `## Indicaciones del equipo\n${notes.trim()}\n` : '',
    'Usa los tokens del sistema de diseño (colores, tipografía, radios, espaciado) y las imágenes de esta carpeta si las hay.',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Valor de un nodo YAML como JS (sirve tanto para nodos como para valores puestos con set). */
function plain<T>(v: unknown, fallback: T): T {
  if (v && typeof (v as { toJSON?: unknown }).toJSON === 'function') return (v as { toJSON(): T }).toJSON();
  return (v as T) ?? fallback;
}

function ensureDesignFile(root: string): Document {
  const dir = designDir(root);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'design.yaml');
  if (!existsSync(file)) {
    const base = existsSync(TEMPLATE) ? readFileSync(TEMPLATE, 'utf8') : 'rules: []\ntokens:\n  colors: {}\n';
    writeFileSync(file, base);
  }
  return parseDocument(readFileSync(file, 'utf8'));
}

/**
 * Aplica (o actualiza) el diseño elegido en el asistente: escribe design.yaml conservando
 * los comentarios, crea las carpetas de las pantallas con su nota y guarda las imágenes.
 */
export function applyDesignSetup(root: string, input: DesignSetupDto, opts: { reason?: string; version?: boolean } = {}): DesignSystem {
  if (!isHexColor(input.primary)) throw new DesignSetupError('El color principal debe ser #RRGGBB.');
  if (input.accent && !isHexColor(input.accent)) throw new DesignSetupError('El color de acento debe ser #RRGGBB.');
  const neutral = input.neutral && ['frio', 'neutro', 'calido'].includes(input.neutral) ? input.neutral : 'neutro';
  const themes = input.themes && ['claro', 'oscuro', 'ambos'].includes(input.themes) ? input.themes : 'ambos';
  const shape = input.shape && input.shape in SHAPE_RADII ? input.shape : 'redondeado';
  const font = FONT_OPTIONS.find((f) => f.id === input.font) ?? FONT_OPTIONS[0]!;
  const heading = FONT_OPTIONS.find((f) => f.id === input.headingFont) ?? font;
  const screens = (input.screens ?? []).slice(0, 30).map((s) => ({ input: s, comp: screenComponent(s) }));

  const dir = designDir(root);
  const doc = ensureDesignFile(root);
  const { light, dark } = derivePalette(input.primary, input.accent, neutral);

  // Marca
  const name = (input.name ?? '').replace(/[\r\n]/g, ' ').trim().slice(0, 60);
  let logo: string | undefined;
  if (input.logo?.base64) {
    const file = writeImage(join(dir, 'shared'), `logo-${slug(name || 'marca')}`, input.logo.base64);
    logo = `shared/${file}`;
  }
  const prevBrand = plain<Record<string, unknown>>(doc.get('brand'), {});
  doc.set('brand', {
    ...prevBrand,
    ...(name ? { name } : {}),
    ...(logo ? { logo } : {}),
    primary: input.primary.toUpperCase(),
    ...(input.accent ? { accent: input.accent.toUpperCase() } : {}),
    neutral,
    themes,
    shape,
    font: font.id,
    headingFont: heading.id,
  });

  // Tokens: colores del tema principal, radios por forma y tipografía.
  const mainIsDark = themes === 'oscuro';
  // Se conservan los colores propios que no genera la paleta (p. ej. glow, navy).
  const json = (path: string[]) => {
    return plain<Record<string, unknown>>(doc.getIn(path), {});
  };
  doc.setIn(['tokens', 'colors'], { ...json(['tokens', 'colors']), ...(mainIsDark ? dark : light) });
  doc.setIn(['tokens', 'radii'], SHAPE_RADII[shape]);
  doc.setIn(['tokens', 'fonts'], { body: font.stack, heading: heading.stack });

  // Temas
  // Otros temas propios (p. ej. «medianoche») se conservan.
  const prevThemes = json(['themes']) as Record<string, { colors?: Record<string, string> }>;
  const others = Object.fromEntries(Object.entries(prevThemes).filter(([k]) => k !== 'claro' && k !== 'oscuro'));
  const themeMap: Record<string, unknown> = mainIsDark
    ? { oscuro: { label: 'Oscuro', scheme: 'dark' }, ...others }
    : themes === 'ambos'
      ? { claro: { label: 'Claro', scheme: 'light' }, oscuro: { label: 'Oscuro', scheme: 'dark', colors: { ...(prevThemes.oscuro?.colors ?? {}), ...dark } }, ...others }
      : { claro: { label: 'Claro', scheme: 'light' }, ...others };
  doc.set('themes', themeMap);
  doc.set('defaultTheme', mainIsDark ? 'oscuro' : 'claro');
  if (themes === 'ambos') doc.set('darkTheme', 'oscuro');
  else doc.delete('darkTheme');

  // Reglas propias (marcadas para poder reemplazarlas en la próxima edición).
  const MARK = '[equipo] ';
  const current = plain<string[]>(doc.get('rules'), []);
  const own = (input.notes ?? '')
    .split('\n')
    .map((l) => l.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 30)
    .map((l) => MARK + l.slice(0, 300));
  if (input.notes !== undefined) doc.set('rules', [...current.filter((r) => !r.startsWith(MARK)), ...own]);

  // Pantallas → componentes con su carpeta.
  if (input.screens) {
    const comps = plain<{ kind: string }[]>(doc.get('components'), []);
    const others = comps.filter((c) => !String(c.kind).startsWith('pantalla-'));
    const kept = comps.filter((c) => String(c.kind).startsWith('pantalla-') && screens.some((s) => s.comp.kind === c.kind));
    const added = screens
      .filter((s) => !kept.some((k) => k.kind === s.comp.kind))
      .map(({ comp }) => ({ kind: comp.kind, title: comp.title, folder: comp.folder, detect: comp.detect, keywords: comp.keywords, rules: comp.rules }));
    doc.set('components', [...others, ...kept, ...added]);

    for (const { input: s, comp } of screens) {
      const fdir = join(dir, comp.folder);
      mkdirSync(fdir, { recursive: true });
      const notesFile = join(fdir, 'descripcion.md');
      if (s.notes !== undefined || !existsSync(notesFile)) writeFileSync(notesFile, screenNotes(comp, s.notes));
      for (const img of (s.images ?? []).slice(0, MAX_IMAGES_PER_FOLDER)) writeImage(fdir, img.name, img.base64);
    }
  }

  // Componentes base con el patrón de Guardian (botones, campos, tarjetas…): se agregan los que
  // falten y cada carpeta recibe su patron-guardian.md; los ejemplos propios se suman.
  {
    const current = seedPatterns(doc, dir);
    for (const c of input.components ?? []) {
      const p = COMPONENT_PATTERNS.find((x) => x.kind === c.kind);
      const folder = current.find((x) => x.kind === c.kind)?.folder ?? p?.folder;
      if (!folder || !FOLDER_RE.test(folder)) continue;
      const fdir = join(dir, folder);
      mkdirSync(fdir, { recursive: true });
      if (c.notes?.trim()) writeFileSync(join(fdir, 'indicaciones-del-equipo.md'), `# ${p?.title ?? c.kind}: indicaciones del equipo\n\n${c.notes.trim().slice(0, MAX_TEXT)}\n`);
      for (const img of (c.images ?? []).slice(0, MAX_IMAGES_PER_FOLDER)) writeImage(fdir, img.name, img.base64);
    }
  }

  const file = join(dir, 'design.yaml');
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, doc.toString());
  renameSync(tmp, file);
  const ds = loadDesign(root);
  if (!ds) throw new DesignSetupError('No se pudo leer el diseño guardado.');

  new AuditLog(auditFile(root)).append('design.updated', 'design-setup', {
    reason: opts.reason ?? 'Diseño definido desde Guardian',
    primary: input.primary,
    themes,
    shape,
    font: font.id,
    screens: screens.map((s) => s.comp.id),
  });
  if (opts.version !== false) snapshotGuardian(root, { note: `Diseño: ${opts.reason ?? 'marca, colores y pantallas'}`, bump: 'minor' });
  return ds;
}

function refsOf(ds: DesignSystem, folder: string): DesignRefDto[] {
  return ds.references.filter((r) => r.folder === folder).map(({ path, folder: f, kind, bytes }) => ({ path, folder: f, kind, bytes }));
}

/** La página de ejemplo de `ng new` no es la app: se reemplaza, no se retoca. */
const REPLACE_PLACEHOLDER =
  'Reemplaza POR COMPLETO la página de ejemplo de Angular (`src/app/app.html` con «is only a placeholder», «Hello, …» y los enlaces a la documentación, y sus estilos en `app.scss`) por la estructura de la app con `<router-outlet />` y una ruta inicial a la pantalla principal. No la retoques ni le cambies colores: se elimina.';

/** La app sigue mostrando la página de ejemplo de `ng new`. */
export function hasAngularPlaceholder(root: string, webPath = 'apps/web'): boolean {
  for (const f of ['src/app/app.html', 'src/app/app.component.html']) {
    try {
      const html = readFileSync(join(root, webPath, f), 'utf8');
      if (/is only a placeholder|Delete the template below|Congratulations! Your app is running/i.test(html)) return true;
    } catch {
      /* no existe */
    }
  }
  return false;
}

/** Encargo para la IA: llevar el diseño al código (tokens, tema, tipografía y pantallas). */
export function designApplyTask(ds: DesignSystem | undefined, webPath = 'apps/web'): string {
  const screens = (ds?.components ?? []).filter((c) => c.kind.startsWith('pantalla-'));
  const images = (ds?.references ?? []).filter((r) => r.kind === 'image' && r.path !== ds?.brand?.logo);
  const refFolders = [...new Set(images.map((r) => r.folder))];
  // La primera pantalla con imágenes (o la primera de la lista) se construye ya, para ver el resultado.
  const first = screens.find((s) => refFolders.includes(s.folder)) ?? screens[0];
  const title = (c: { title: string }) => c.title.replace(/^Pantalla: /, '');
  const dashboardRefs = images.some((r) => r.folder === 'dashboard');

  const base = [
    `1. \`src/styles/tokens.scss\`: variables CSS de TODOS los tokens de .guardian/design/design.yaml (--color-*, --font-size-* o --font-*, --radius-*, --space-*, --dur-*, --ease-*, --font-body, --font-heading) y cada tema como \`[data-theme="<id>"]\` con sus colores; \`prefers-color-scheme\` elige el tema oscuro si existe.`,
    '2. `src/styles.scss`: tipografía base (font-family desde los tokens), fondo y texto desde los tokens, foco visible y `prefers-reduced-motion`.',
    '3. Un servicio de tema (signal) que guarda la preferencia del usuario y aplica `data-theme` en <html>.',
    '4. El componente `app-skeleton` (variantes línea, título, avatar, imagen, tarjeta, fila) según .guardian/design/skeletons/: toda vista que carga datos lo muestra mientras `isLoading()`, y los `@defer` lo usan en `@placeholder`.',
    ds?.brand?.logo ? `5. El logo (.guardian/design/${ds.brand.logo}) copiado a \`public/\` y usado en la cabecera y en el login.` : '',
  ].filter(Boolean);

  if (!images.length) {
    return [
      '# Diseño: aplicar el sistema de diseño al código',
      '',
      `En \`${webPath}\`:`,
      ...base,
      `${base.length + 1}. ${REPLACE_PLACEHOLDER}`,
      screens.length
        ? `\nDespués, una tarea por pantalla, en este orden: ${screens.map(title).join(', ')}. Cada pantalla sigue su carpeta .guardian/design/pantalla-*/ (descripción e imágenes) y declara la referencia usada en designReferences.`
        : '',
      '',
      'Sugerencia: sube capturas en «Referencias visuales» para que la IA tenga un modelo de cómo debe verse.',
      '',
      'No uses colores, tamaños ni duraciones fuera de los tokens: Guardian los rechaza.',
    ]
      .filter(Boolean)
      .join('\n');
  }

  const n = base.length;
  return [
    '# Diseño: construir la app con el aspecto de las referencias',
    '',
    `Las imágenes de referencia van adjuntas (${images.length}): ${refFolders.map((f) => `.guardian/design/${f}/`).join(', ')}. El resultado debe PARECERSE a ellas a simple vista; los tokens solo garantizan que los valores sean los del diseño.`,
    '',
    `En \`${webPath}\`:`,
    ...base,
    `${n + 1}. La estructura de la app (layout): cabecera y navegación con la misma disposición, estilo y densidad que las referencias (móvil primero; en escritorio, como se ve en las capturas de escritorio si las hay).`,
    `${n + 2}. Los componentes base (botón, campo, tarjeta, lista, aviso y esqueleto de carga \`app-skeleton\`) con el estilo de las referencias: radios, sombras o bordes, alturas, peso del texto y uso del color, siguiendo también los patron-guardian.md de sus carpetas.`,
    first
      ? `${n + 3}. La pantalla «${title(first)}» completa, siguiendo .guardian/design/${first.folder}/ y las imágenes adjuntas, con datos de ejemplo, para poder verla al ejecutar la app.`
      : `${n + 3}. La pantalla principal (panel de inicio) completa, siguiendo las imágenes adjuntas${dashboardRefs ? ' y .guardian/design/dashboard/' : ''}, con datos de ejemplo, para poder verla al ejecutar la app.`,
    `${n + 4}. ${REPLACE_PLACEHOLDER}`,
    '',
    'En "reasoning" explica qué tomaste de cada imagen (composición, tarjetas, navegación, color). No copies textos, marcas ni fotos de las capturas.',
    screens.length > 1
      ? `Después, una tarea por pantalla («Construir con la IA» en Diseño): ${screens.filter((s) => s !== first).map(title).join(', ')}.`
      : '',
    '',
    'No uses colores, tamaños ni duraciones fuera de los tokens: Guardian los rechaza.',
  ]
    .filter((l) => l !== '')
    .join('\n')
    .replace(/\n(?=Las imágenes|En `|Después|No uses|En "reasoning")/g, '\n\n');
}

export function designOverview(root: string, webPath?: string): DesignOverviewDto {
  let ds = loadDesign(root);
  // Proyectos creados antes de un patrón nuevo (p. ej. esqueletos de carga): se agrega lo que falte.
  if (ds && COMPONENT_PATTERNS.some((p) => !ds!.components.some((c) => c.kind === p.kind))) {
    ensureDesignBase(root);
    ds = loadDesign(root);
  }
  if (!ds) {
    return { exists: false, colors: {}, radii: {}, fonts: {}, rules: [], screens: [], components: [], shared: [], applyTask: designApplyTask(undefined, webPath), appPlaceholder: hasAngularPlaceholder(root, webPath) };
  }
  const themes = ds.themes ?? {};
  const darkId = ds.darkTheme ?? Object.keys(themes).find((k) => themes[k]?.scheme === 'dark');
  return {
    exists: true,
    brand: ds.brand,
    colors: ds.tokens.colors,
    dark: darkId && themes[darkId]?.colors && Object.keys(themes[darkId]!.colors).length ? themes[darkId]!.colors : undefined,
    radii: ds.tokens.radii,
    fonts: ds.tokens.fonts,
    rules: ds.rules,
    screens: ds.components
      .filter((c) => c.kind.startsWith('pantalla-'))
      .map((c) => {
        const id = c.kind.slice('pantalla-'.length);
        return { id, kind: c.kind, title: c.title.replace(/^Pantalla: /, ''), folder: c.folder, summary: catalogScreen(id)?.summary, refs: refsOf(ds, c.folder) };
      }),
    components: ds.components
      .filter((c) => !c.kind.startsWith('pantalla-'))
      .map((c) => {
        const refs = refsOf(ds, c.folder);
        return { kind: c.kind, title: c.title, folder: c.folder, summary: COMPONENT_PATTERNS.find((p) => p.kind === c.kind)?.summary, pattern: refs.some((r) => r.path.endsWith('/patron-guardian.md')), refs };
      }),
    shared: refsOf(ds, 'shared'),
    applyTask: designApplyTask(ds, webPath),
    appPlaceholder: hasAngularPlaceholder(root, webPath),
  };
}

function folderDir(root: string, folder: string): string {
  if (!FOLDER_RE.test(folder)) throw new DesignSetupError('Carpeta inválida.');
  // Sin diseño todavía, o falta un componente base: se prepara la base (sin tocar colores).
  if (!loadDesign(root) || COMPONENT_PATTERNS.some((p) => p.folder === folder)) ensureDesignBase(root);
  const ds = loadDesign(root);
  const allowed = new Set(['shared', ...(ds?.components ?? []).map((c) => c.folder)]);
  if (!allowed.has(folder)) throw new DesignSetupError(`La carpeta ${folder}/ no pertenece a ninguna pantalla ni componente.`);
  return join(designDir(root), folder);
}

/** Agrega una referencia (imagen o nota) a una pantalla o componente. */
export function addDesignReference(root: string, input: { folder: string; name: string; base64?: string; text?: string; note?: string }): DesignRefDto {
  const dir = folderDir(root, input.folder);
  let file: string;
  if (input.base64) {
    file = writeImage(dir, input.name, input.base64);
    // Qué tomar de esta imagen: nota al lado, con el mismo nombre.
    const note = input.note?.trim();
    if (note) writeFileSync(join(dir, file.replace(/\.[a-z]+$/, '.md')), `# Referencia: ${file}\n\n${note.slice(0, MAX_TEXT)}\n`);
  }
  else if (typeof input.text === 'string') {
    const text = input.text.trim();
    if (!text) throw new DesignSetupError('La nota está vacía.');
    if (Buffer.byteLength(text) > MAX_TEXT) throw new DesignSetupError('La nota es demasiado larga (máx. 20 KB).');
    mkdirSync(dir, { recursive: true });
    file = uniqueName(dir, slug(input.name.replace(/\.(md|txt)$/i, '')) || 'nota', '.md');
    writeFileSync(join(dir, file), `${text}\n`);
  } else throw new DesignSetupError('Falta la imagen o el texto.');
  new AuditLog(auditFile(root)).append('design.reference.added', `${input.folder}/${file}`, {});
  const st = statSync(join(dir, file));
  return { path: `${input.folder}/${file}`, folder: input.folder, kind: input.base64 ? 'image' : 'text', bytes: st.size };
}

function refPath(root: string, path: string): { full: string; folder: string } {
  const m = /^([a-z0-9][a-z0-9-]{0,40})\/([A-Za-z0-9][A-Za-z0-9._-]{0,120})$/.exec(path);
  if (!m) throw new DesignSetupError('Referencia inválida.');
  const base = resolve(designDir(root));
  const full = resolve(base, m[1]!, m[2]!);
  if (!full.startsWith(base + sep)) throw new DesignSetupError('Referencia fuera de .guardian/design.');
  if (!existsSync(full)) throw new DesignSetupError('La referencia no existe.');
  return { full, folder: m[1]! };
}

export function removeDesignReference(root: string, path: string): void {
  const { full } = refPath(root, path);
  const ext = extname(full).toLowerCase();
  if (!IMAGE_EXT.has(ext) && !TEXT_EXT.has(ext)) throw new DesignSetupError('Solo se quitan imágenes y notas.');
  rmSync(full);
  new AuditLog(auditFile(root)).append('design.reference.removed', path, {});
}

/** Imagen de referencia para mostrarla en la app (data URL). */
export function designReferenceImage(root: string, path: string): { mediaType: string; base64: string } {
  const { full } = refPath(root, path);
  const ext = extname(full).toLowerCase();
  if (!IMAGE_EXT.has(ext)) throw new DesignSetupError('No es una imagen.');
  const buf = readFileSync(full);
  if (buf.length > MAX_IMAGE * 2) throw new DesignSetupError('Imagen demasiado grande.');
  const type = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg';
  return { mediaType: type, base64: buf.toString('base64') };
}

/** Valor inicial del asistente a partir del design.yaml actual (para editarlo). */
export function designSetupFrom(root: string): DesignSetupDto | undefined {
  const ds = loadDesign(root);
  if (!ds) return undefined;
  const b = ds.brand ?? {};
  return {
    name: b.name,
    primary: b.primary ?? ds.tokens.colors.primary ?? '#4F46E5',
    accent: b.accent ?? ds.tokens.colors.accent,
    neutral: b.neutral,
    themes: b.themes,
    shape: b.shape,
    font: b.font,
    headingFont: b.headingFont,
    notes: ds.rules.filter((r) => r.startsWith('[equipo] ')).map((r) => r.slice(9)).join('\n'),
    screens: ds.components.filter((c) => c.kind.startsWith('pantalla-')).map((c) => ({ id: c.kind.slice(9), title: c.title.replace(/^Pantalla: /, '') })),
    components: ds.components
      .filter((c) => COMPONENT_PATTERNS.some((p) => p.kind === c.kind))
      .map((c) => {
        const f = join(designDir(root), c.folder, 'indicaciones-del-equipo.md');
        const notes = existsSync(f) ? readFileSync(f, 'utf8').replace(/^# .*\n\n/, '').trim() : undefined;
        return { kind: c.kind, notes };
      }),
  };
}

