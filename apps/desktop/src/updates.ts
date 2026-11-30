/**
 * ¿Hay una versión nueva de Guardian? Lo consulta el proceso principal (no la UI).
 * La fuente es GitHub (lexquirox/guardian-ide: solo la app, sin la página principal):
 *  1. La última versión publicada (release) en GitHub, con su instalador si lo trae.
 *  2. Si aún no hay releases, la versión del package.json de la rama main de GitHub.
 *  3. Solo si GitHub no responde, el manifiesto de la página oficial.
 * Si la página ofrece el instalador de ESA misma versión, se usa como descarga.
 * Solo lee (GET, sin cookies ni datos tuyos). No descarga ni instala nada solo: la
 * persona decide y el instalador se abre en su navegador.
 */
export const SITE = 'https://guardian.info-mat.com';
export const MANIFEST_URL = `${SITE}/descargas/descargas.json`;
export const DOWNLOADS_PAGE = `${SITE}/#descargas`;
export const GITHUB_REPO = 'lexquirox/guardian-ide';
export const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;
export const GITHUB_RELEASES = `${GITHUB_URL}/releases`;
const GITHUB_API = `https://api.github.com/repos/${GITHUB_REPO}`;
const GITHUB_RAW_PKG = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/package.json`;

export interface UpdateInfo {
  current: string;
  latest?: string;
  available: boolean;
  checkedAt?: string;
  /** De dónde salió la versión: un release de GitHub, la rama main de GitHub o la página oficial. */
  source?: 'github' | 'github-main' | 'pagina';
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
    if (!res.ok) throw new HttpError(res.status);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`respondió ${status}`);
  }
}

const SAFE_FILE = /^[\w.-]+\/[\w.+-]+$/;

interface GithubAsset {
  name?: string;
  size?: number;
  browser_download_url?: string;
}

const ASSET_TYPE: Record<string, RegExp> = { dmg: /\.dmg$/i, exe: /\.exe$/i, appimage: /\.appimage$/i, deb: /\.deb$/i };

/** El instalador del release de GitHub para esta computadora (por extensión y arquitectura). */
export function pickGithubAsset(assets: GithubAsset[], platform: string, arch: string): GithubAsset | undefined {
  const p = PLATFORM[platform];
  if (!p) return undefined;
  const ok = assets.filter((a) => typeof a.name === 'string' && typeof a.browser_download_url === 'string' && a.browser_download_url.startsWith('https://github.com/'));
  const want = arch === 'arm64' ? /arm64|aarch64/i : /x64|x86_64|amd64/i;
  const other = arch === 'arm64' ? /x64|x86_64|amd64/i : /arm64|aarch64/i;
  for (const t of p.types) {
    const ofType = ok.filter((a) => ASSET_TYPE[t]!.test(a.name!));
    const hit = ofType.find((a) => want.test(a.name!)) ?? ofType.find((a) => !other.test(a.name!)) ?? ofType[0];
    if (hit) return hit;
  }
  return undefined;
}

function archLabel(platform: string, name: string): string {
  const p = PLATFORM[platform]!;
  const a = /arm64|aarch64/i.test(name) ? ' (Apple Silicon / ARM)' : /x64|x86_64|amd64/i.test(name) ? ' (Intel / x64)' : '';
  return `${p.label}${a}`;
}

/** Instalador de la página oficial, solo si es de la misma versión que GitHub. */
async function siteInstaller(version: string | undefined, platform: string, arch: string, timeoutMs: number): Promise<{ version: string; fecha?: string; download?: UpdateInfo['download'] }> {
  const m = (await getJson(MANIFEST_URL, timeoutMs)) as { version?: string; fecha?: string; archivos?: ManifestFile[] };
  if (typeof m.version !== 'string') throw new Error('manifiesto sin versión');
  if (version && m.version.replace(/^v/i, '') !== version) return { version: m.version, fecha: m.fecha };
  const f = pickInstaller(Array.isArray(m.archivos) ? m.archivos : [], platform, arch);
  if (!f || !SAFE_FILE.test(f.archivo)) return { version: m.version, fecha: m.fecha };
  const p = PLATFORM[platform]!;
  return {
    version: m.version,
    fecha: m.fecha,
    download: { url: `${SITE}/descargas/${f.archivo}`, name: f.archivo.split('/').pop()!, bytes: f.bytes, sha256: f.sha256, label: `${p.label}${f.arch !== 'universal' ? ` (${f.arch === 'arm64' ? 'Apple Silicon / ARM' : 'Intel / x64'})` : ''}` },
  };
}

export async function checkForUpdate(current: string, platform: string = process.platform, arch: string = process.arch, timeoutMs = 8000): Promise<UpdateInfo> {
  const base: UpdateInfo = { current, available: false, page: DOWNLOADS_PAGE, github: GITHUB_URL, checkedAt: new Date().toISOString() };
  const errors: string[] = [];
  let found: UpdateInfo | undefined;

  // 1. Último release de GitHub.
  try {
    const r = (await getJson(`${GITHUB_API}/releases/latest`, timeoutMs)) as { tag_name?: string; html_url?: string; published_at?: string; assets?: GithubAsset[] };
    if (typeof r.tag_name !== 'string') throw new Error('release sin versión');
    const latest = r.tag_name.replace(/^v/i, '');
    found = { ...base, latest, source: 'github', publishedAt: r.published_at, available: newer(latest, current), github: typeof r.html_url === 'string' && r.html_url.startsWith('https://github.com/') ? r.html_url : GITHUB_RELEASES };
    const a = pickGithubAsset(Array.isArray(r.assets) ? r.assets : [], platform, arch);
    if (a) found.download = { url: a.browser_download_url!, name: a.name!, bytes: a.size, label: archLabel(platform, a.name!) };
  } catch (e) {
    // 404 = el repositorio aún no tiene releases: se usa la versión de la rama main.
    if (!(e instanceof HttpError && e.status === 404)) errors.push(`GitHub releases: ${(e as Error).message}`);
  }

  // 2. Sin releases: la versión del código publicado en main.
  if (!found) {
    try {
      const pkg = (await getJson(GITHUB_RAW_PKG, timeoutMs)) as { version?: string };
      if (typeof pkg.version !== 'string') throw new Error('package.json sin versión');
      const latest = pkg.version.replace(/^v/i, '');
      found = { ...base, latest, source: 'github-main', available: newer(latest, current) };
    } catch (e) {
      errors.push(`GitHub: ${(e as Error).message}`);
    }
  }

  // Instalador de la página para la misma versión (si GitHub no trae uno).
  if (found) {
    if (found.available && !found.download) {
      try {
        const s = await siteInstaller(found.latest, platform, arch, timeoutMs);
        if (s.download) found.download = s.download;
        found.publishedAt ??= s.fecha;
      } catch {
        /* la página es opcional: el enlace a GitHub basta */
      }
    }
    return found;
  }

  // 3. GitHub no respondió: la página oficial.
  try {
    const s = await siteInstaller(undefined, platform, arch, timeoutMs);
    return { ...base, latest: s.version, source: 'pagina', publishedAt: s.fecha, available: newer(s.version, current), download: s.download };
  } catch (e) {
    errors.push(`página: ${(e as Error).message}`);
  }
  return { ...base, error: `No se pudo consultar si hay versión nueva (${errors.join(' · ')}).` };
}
