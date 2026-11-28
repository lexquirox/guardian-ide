/**
 * ¿Hay una versión nueva de Guardian? Lo consulta el proceso principal (no la UI):
 *  1. El manifiesto de la página oficial (/descargas/descargas.json), que trae el
 *     instalador de cada plataforma con su tamaño y su huella SHA-256.
 *  2. Si la página no responde, la última versión publicada en GitHub.
 * Solo lee (GET, sin cookies ni datos tuyos). No descarga ni instala nada solo: la
 * persona decide y el instalador se abre en su navegador.
 */

export const SITE = 'https://guardian.info-mat.com';
export const MANIFEST_URL = `${SITE}/descargas/descargas.json`;
export const DOWNLOADS_PAGE = `${SITE}/#descargas`;
export const GITHUB_REPO = 'lexquirox/guardian-ide';
export const GITHUB_RELEASES = `https://github.com/${GITHUB_REPO}/releases`;

export interface UpdateInfo {
  current: string;
  latest?: string;
  available: boolean;
  checkedAt?: string;
  /** De dónde salió la versión: la página oficial o GitHub. */
  source?: 'pagina' | 'github';
  /** Instalador para esta computadora (si la página lo publica). */
  download?: { url: string; name: string; bytes?: number; sha256?: string; label: string };
  page: string;
  github: string;
  /** Fecha de publicación. */
  publishedAt?: string;
  error?: string;
}

interface ManifestFile {
  plataforma: string;
  tipo: string;
  arch: string;
  archivo: string;
  bytes?: number;
  sha256?: string;
}

/** 0.2.10 > 0.2.9 (ignora un prefijo «v» y sufijos -beta). */
export function newer(a: string, b: string): boolean {
  const parse = (v: string) => v.replace(/^v/i, '').split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

const PLATFORM: Record<string, { id: string; label: string; types: string[] }> = {
  darwin: { id: 'macos', label: 'macOS', types: ['dmg'] },
  win32: { id: 'windows', label: 'Windows', types: ['exe'] },
  linux: { id: 'linux', label: 'Linux', types: ['appimage', 'deb'] },
};

/** El instalador que corresponde a esta computadora (plataforma y arquitectura). */
export function pickInstaller(files: ManifestFile[], platform: string, arch: string): ManifestFile | undefined {
  const p = PLATFORM[platform];
  if (!p) return undefined;
  const mine = files.filter((f) => f.plataforma === p.id && p.types.includes(f.tipo));
  const a = arch === 'arm64' ? 'arm64' : 'x64';
  const byType = (list: ManifestFile[]) => p.types.map((t) => list.find((f) => f.tipo === t)).find(Boolean);
  return byType(mine.filter((f) => f.arch === a)) ?? byType(mine.filter((f) => f.arch === 'universal')) ?? byType(mine);
}

async function getJson(url: string, timeoutMs: number): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { accept: 'application/json', 'user-agent': 'Guardian-IDE' } });
    if (!res.ok) throw new Error(`respondió ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

const SAFE_FILE = /^[\w.-]+\/[\w.+-]+$/;

export async function checkForUpdate(current: string, platform: string = process.platform, arch: string = process.arch, timeoutMs = 8000): Promise<UpdateInfo> {
  const base: UpdateInfo = { current, available: false, page: DOWNLOADS_PAGE, github: GITHUB_RELEASES, checkedAt: new Date().toISOString() };
  const errors: string[] = [];
  try {
    const m = (await getJson(MANIFEST_URL, timeoutMs)) as { version?: string; fecha?: string; archivos?: ManifestFile[] };
    if (typeof m.version !== 'string') throw new Error('manifiesto sin versión');
    const info: UpdateInfo = { ...base, latest: m.version, source: 'pagina', publishedAt: m.fecha, available: newer(m.version, current) };
    const f = pickInstaller(Array.isArray(m.archivos) ? m.archivos : [], platform, arch);
    if (f && SAFE_FILE.test(f.archivo)) {
      const p = PLATFORM[platform]!;
      info.download = { url: `${SITE}/descargas/${f.archivo}`, name: f.archivo.split('/').pop()!, bytes: f.bytes, sha256: f.sha256, label: `${p.label}${f.arch !== 'universal' ? ` (${f.arch === 'arm64' ? 'Apple Silicon / ARM' : 'Intel / x64'})` : ''}` };
    }
    return info;
  } catch (e) {
    errors.push(`página: ${(e as Error).message}`);
  }
  try {
    const r = (await getJson(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, timeoutMs)) as { tag_name?: string; html_url?: string; published_at?: string };
    if (typeof r.tag_name !== 'string') throw new Error('sin versiones publicadas');
    const latest = r.tag_name.replace(/^v/i, '');
    return { ...base, latest, source: 'github', publishedAt: r.published_at, available: newer(latest, current), github: typeof r.html_url === 'string' && r.html_url.startsWith('https://github.com/') ? r.html_url : GITHUB_RELEASES };
  } catch (e) {
    errors.push(`GitHub: ${(e as Error).message}`);
  }
  return { ...base, error: `No se pudo consultar si hay versión nueva (${errors.join(' · ')}).` };
}
