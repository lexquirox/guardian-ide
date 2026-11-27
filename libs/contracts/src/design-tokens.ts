/**
 * Archivo de tokens: genera la paleta de colores del diseño (y los colores sugeridos).
 * Está en tokenFiles de .guardian/design/design.yaml: aquí los colores literales son la fuente.
 */
import type { DesignNeutral } from './index.js';

/** Colores sugeridos para el color principal en el asistente de diseño. */
export const COLOR_PRESETS: readonly { name: string; hex: string }[] = [
  { name: 'Índigo', hex: '#4F46E5' },
  { name: 'Azul', hex: '#2563EB' },
  { name: 'Cian', hex: '#0891B2' },
  { name: 'Verde azulado', hex: '#0F766E' },
  { name: 'Verde', hex: '#16A34A' },
  { name: 'Ámbar', hex: '#D97706' },
  { name: 'Naranja', hex: '#EA580C' },
  { name: 'Rojo', hex: '#DC2626' },
  { name: 'Rosa', hex: '#DB2777' },
  { name: 'Violeta', hex: '#7C3AED' },
  { name: 'Grafito', hex: '#334155' },
];

// Color: utilidades puras (las usa el núcleo para generar la paleta y la UI para la vista previa).
function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h.slice(0, 6);
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return [h, s * 100, l * 100];
}
function hslToHex(h: number, s: number, l: number): string {
  s /= 100; l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return rgbToHex(f(0) * 255, f(8) * 255, f(4) * 255);
}
function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Contraste WCAG entre dos colores (1 a 21). */
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
export function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
}

/**
 * Genera la paleta completa (tokens de color) a partir del color principal, el de acento
 * y el tono de los grises. Devuelve el tema claro y el oscuro, con contraste AA en el texto
 * sobre el color principal.
 */
export function derivePalette(primary: string, accent?: string, neutral: DesignNeutral = 'neutro'): { light: Record<string, string>; dark: Record<string, string> } {
  const p = isHexColor(primary) ? primary.toUpperCase() : '#4F46E5';
  const [ph, ps] = rgbToHsl(...hexToRgb(p));
  const a = isHexColor(accent) ? accent.toUpperCase() : hslToHex((ph + 40) % 360, Math.min(ps, 70), 45);
  const [ah, as] = rgbToHsl(...hexToRgb(a));
  const nh = neutral === 'frio' ? 220 : neutral === 'calido' ? 30 : ph;
  const ns = neutral === 'neutro' ? 6 : 14;
  const contrast = (bg: string) => (contrastRatio(bg, '#FFFFFF') >= 4.5 ? '#FFFFFF' : '#111827');
  const [pr, pg, pb] = hexToRgb(p);
  const light: Record<string, string> = {
    primary: p,
    'primary-contrast': contrast(p),
    'primary-soft': hslToHex(ph, Math.min(ps, 90), 95),
    'primary-strong': hslToHex(ph, Math.min(ps, 80), 28),
    accent: a,
    'accent-soft': hslToHex(ah, Math.min(as, 80), 94),
    surface: '#FFFFFF',
    'surface-alt': hslToHex(nh, ns, 97),
    text: hslToHex(nh, ns + 10, 11),
    'text-muted': hslToHex(nh, ns, 42),
    border: hslToHex(nh, ns, 90),
    ink: hslToHex(ph, Math.min(ps, 60), 18),
    info: '#1D4ED8',
    'info-soft': '#DBEAFE',
    success: '#16A34A',
    'success-soft': '#DCFCE7',
    warning: '#F59E0B',
    'warning-soft': '#FEF3C7',
    danger: '#DC2626',
    'danger-soft': '#FEE2E2',
    'shadow-primary': `rgba(${pr}, ${pg}, ${pb}, 0.28)`,
    'shadow-soft': 'rgba(17, 24, 39, 0.08)',
  };
  const pd = hslToHex(ph, Math.min(ps, 85), 62);
  const [dr, dg, db] = hexToRgb(pd);
  const dark: Record<string, string> = {
    primary: pd,
    'primary-contrast': contrast(pd),
    'primary-soft': hslToHex(ph, Math.min(ps, 50), 18),
    'primary-strong': hslToHex(ph, Math.min(ps, 90), 82),
    accent: hslToHex(ah, Math.min(as, 80), 70),
    'accent-soft': hslToHex(ah, Math.min(as, 50), 18),
    surface: hslToHex(nh, ns + 6, 10),
    'surface-alt': hslToHex(nh, ns + 6, 7),
    text: hslToHex(nh, ns, 91),
    'text-muted': hslToHex(nh, ns, 65),
    border: hslToHex(nh, ns + 4, 20),
    ink: hslToHex(ph, 60, 92),
    info: '#60A5FA',
    'info-soft': '#172554',
    success: '#22C55E',
    'success-soft': '#052E16',
    warning: '#FBBF24',
    'warning-soft': '#422006',
    danger: '#F87171',
    'danger-soft': '#450A0A',
    'shadow-primary': `rgba(${dr}, ${dg}, ${db}, 0.35)`,
    'shadow-soft': 'rgba(0, 0, 0, 0.45)',
  };
  return { light, dark };
}

