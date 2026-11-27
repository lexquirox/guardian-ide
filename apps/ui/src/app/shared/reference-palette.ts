/**
 * Colores de las imágenes de referencia, calculados en el navegador (canvas): agrupa los
 * píxeles por tono y luminosidad, descarta blancos, negros y grises, y ordena por presencia
 * y saturación. También dice si las capturas son mayormente claras u oscuras.
 */
export interface ReferencePalette {
  /** Colores con carácter (#RRGGBB), del más presente al menos. */
  colors: string[];
  /** Fondo dominante de las capturas. */
  scheme: 'claro' | 'oscuro';
}

const SIDE = 96;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('imagen'));
    img.src = src;
  });
}

function toHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function hsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const R = r / 255;
  const G = g / 255;
  const B = b / 255;
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  h = (h * 60 + 360) % 360;
  return { h, s, l };
}

interface Bucket {
  n: number;
  r: number;
  g: number;
  b: number;
  sat: number;
  hue: number;
}

export async function paletteFromImages(sources: string[], max = 6): Promise<ReferencePalette> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { colors: [], scheme: 'claro' };
  const buckets = new Map<string, Bucket>();
  let light = 0;
  let total = 0;

  for (const src of sources) {
    let img: HTMLImageElement;
    try {
      img = await loadImage(src);
    } catch {
      continue;
    }
    const k = Math.min(1, SIDE / Math.max(img.width, img.height));
    canvas.width = Math.max(1, Math.round(img.width * k));
    canvas.height = Math.max(1, Math.round(img.height * k));
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3]! < 200) continue;
      const r = px[i]!;
      const g = px[i + 1]!;
      const b = px[i + 2]!;
      const c = hsl(r, g, b);
      total++;
      if (c.l > 0.6) light++;
      // Neutros (fondos, texto, bordes): no definen la marca.
      if (c.s < 0.35 || c.l < 0.18 || c.l > 0.88) continue;
      const key = `${Math.floor(c.h / 15)}-${Math.floor(c.l * 4)}`;
      const bk = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0, sat: 0, hue: c.h };
      bk.n++;
      bk.r += r;
      bk.g += g;
      bk.b += b;
      bk.sat += c.s;
      buckets.set(key, bk);
    }
  }

  const ranked = [...buckets.values()]
    .filter((b) => b.n >= 4)
    .map((b) => ({ hex: toHex(b.r / b.n, b.g / b.n, b.b / b.n), hue: b.hue, score: b.n * (b.sat / b.n) }))
    .sort((a, b) => b.score - a.score);

  // Tonos distintos entre sí (no cinco azules casi iguales).
  const colors: string[] = [];
  const hues: number[] = [];
  for (const c of ranked) {
    if (hues.some((h) => Math.min(Math.abs(h - c.hue), 360 - Math.abs(h - c.hue)) < 20)) continue;
    colors.push(c.hex);
    hues.push(c.hue);
    if (colors.length >= max) break;
  }
  return { colors, scheme: total && light / total < 0.45 ? 'oscuro' : 'claro' };
}
