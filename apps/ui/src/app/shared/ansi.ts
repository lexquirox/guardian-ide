/**
 * Convierte la salida de la terminal (con códigos ANSI) en segmentos con clase CSS.
 * No genera HTML: la plantilla pinta cada segmento como texto (sin innerHTML).
 * Los colores se asignan a tokens del tema (ver .term-c-* en terminal.ts).
 */
export interface AnsiSegment {
  text: string;
  cls: string;
}

const BASE = ['k', 'r', 'g', 'y', 'b', 'm', 'c', 'w'];
// eslint-disable-next-line no-control-regex
const CSI = /\u001b\[([0-9;?]*)([@-~])|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][A-Z0-9]|\u001b[=>78]/g;

function color256(n: number): string {
  if (n < 8) return BASE[n] as string;
  if (n < 16) return BASE[n - 8] as string;
  if (n >= 232) return n > 243 ? 'w' : 'k';
  const i = n - 16;
  const r = Math.floor(i / 36), g = Math.floor((i % 36) / 6), b = i % 6;
  if (r > g && r > b) return g > 2 ? 'y' : 'r';
  if (g > r && g > b) return 'g';
  if (b > r && b > g) return r > 2 ? 'm' : 'b';
  return r > 2 ? 'w' : 'k';
}

/** Aplica los \r (barras de progreso): en cada línea queda lo último escrito. */
function collapseCarriageReturns(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const clean = line.endsWith('\r') ? line.slice(0, -1) : line;
      const i = clean.lastIndexOf('\r');
      return i >= 0 ? clean.slice(i + 1) : clean;
    })
    .join('\n');
}

export function ansiToSegments(raw: string): AnsiSegment[] {
  const text = collapseCarriageReturns(raw);
  const out: AnsiSegment[] = [];
  let fg = '';
  let bold = false;
  let dim = false;
  let last = 0;
  const cls = () => [fg && `term-c-${fg}`, bold && 'term-b', dim && 'term-d'].filter(Boolean).join(' ');
  const push = (t: string) => {
    if (!t) return;
    const c = cls();
    const prev = out[out.length - 1];
    if (prev && prev.cls === c) prev.text += t;
    else out.push({ text: t, cls: c });
  };
  CSI.lastIndex = 0;
  for (let m = CSI.exec(text); m; m = CSI.exec(text)) {
    push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[2] !== 'm') continue;
    const codes = (m[1] || '0').split(';').map((x) => Number(x) || 0);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i] as number;
      if (c === 0) { fg = ''; bold = false; dim = false; }
      else if (c === 1) bold = true;
      else if (c === 2) dim = true;
      else if (c === 22) { bold = false; dim = false; }
      else if (c >= 30 && c <= 37) fg = BASE[c - 30] as string;
      else if (c >= 90 && c <= 97) fg = BASE[c - 90] as string;
      else if (c === 39) fg = '';
      else if (c === 38 && codes[i + 1] === 5) { fg = color256(codes[i + 2] ?? 7); i += 2; }
      else if (c === 38 && codes[i + 1] === 2) {
        const [r, g, b] = [codes[i + 2] ?? 0, codes[i + 3] ?? 0, codes[i + 4] ?? 0];
        fg = r > 160 && g < 120 ? 'r' : g > 160 && r < 140 ? 'g' : b > 160 && r < 140 ? 'b' : r > 160 && g > 160 ? 'y' : 'w';
        i += 4;
      } else if (c === 48) i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0;
    }
  }
  push(text.slice(last));
  return out;
}

/** Texto sin códigos ANSI (para copiar o enviar al chat). */
export function stripAnsi(raw: string): string {
  return collapseCarriageReturns(raw).replace(CSI, '');
}
