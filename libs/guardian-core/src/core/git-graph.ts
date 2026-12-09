import { execFile } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * Gráfico de commits al estilo GitKraken: todas las ramas, con carriles (lanes) calculados aquí
 * para que la vista solo dibuje. También ramas locales y remotas, y los pull requests abiertos del
 * remoto (GitHub con «gh», Gitea/Forgejo con su API y el acceso que git ya guardó en tu llavero).
 * Todo es de solo lectura.
 */

export interface GraphRef {
  name: string;
  kind: 'head' | 'local' | 'remote' | 'tag';
}
export interface GraphSegment {
  /** Carril de arriba (o del nodo) → carril de abajo. */
  from: number;
  to: number;
  color: number;
}
export interface GraphRow {
  hash: string;
  short: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  subject: string;
  refs: GraphRef[];
  guardian: boolean;
  lane: number;
  color: number;
  /** Mitad de arriba: de la fila anterior hasta la altura del nodo. */
  top: GraphSegment[];
  /** Mitad de abajo: del nodo hacia la fila siguiente. */
  bottom: GraphSegment[];
  /** Carriles en uso en esta fila (ancho del gráfico). */
  width: number;
}
export interface GraphBranch {
  name: string;
  kind: 'local' | 'remote';
  remote?: string;
  hash: string;
  current?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  date?: string;
}
export interface PullRequest {
  provider: 'github' | 'gitea';
  remote: string;
  number: number;
  title: string;
  author: string;
  head: string;
  base: string;
  headSha?: string;
  url: string;
  draft: boolean;
  updatedAt?: string;
  /** Revisión: aprobada, cambios pedidos o pendiente. */
  review: 'aprobada' | 'cambios' | 'pendiente';
  /** Comprobaciones (CI): bien, mal, en curso o sin comprobaciones. */
  checks: 'bien' | 'mal' | 'en-curso' | 'ninguna';
  /** ¿Se puede fusionar sin conflictos? */
  mergeable?: boolean;
}

function run(cwd: string, cmd: string, args: string[], input?: string, timeout = 30_000): Promise<string> {
  return new Promise((ok, fail) => {
    const child = execFile(cmd, args, { cwd: resolve(cwd), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }, (err, stdout, stderr) =>
      err ? fail(new Error(String(stderr || err.message).trim().split('\n').slice(-3).join(' '))) : ok(String(stdout)),
    );
    if (input !== undefined) {
      child.stdin?.write(input);
      child.stdin?.end();
    }
  });
}

const FORMAT = ['%H', '%h', '%P', '%an', '%ae', '%aI', '%s', '%D'].join('%x1f');

export function parseRefs(d: string): GraphRef[] {
  const out: GraphRef[] = [];
  for (const raw of d.split(', ').map((x) => x.trim()).filter(Boolean)) {
    if (raw === 'HEAD') continue;
    if (raw.startsWith('HEAD -> ')) out.push({ name: raw.slice(8), kind: 'head' });
    else if (raw.startsWith('tag: ')) out.push({ name: raw.slice(5), kind: 'tag' });
    else if (/\/HEAD$/.test(raw)) continue;
    else out.push({ name: raw, kind: raw.includes('/') ? 'remote' : 'local' });
  }
  return out;
}

/**
 * Carriles: cada carril «espera» un commit. Un commit ocupa el carril que lo esperaba (o uno
 * libre); su primer padre sigue en ese carril y los demás padres (merges) abren o se unen a otros.
 */
export function layoutGraph(commits: { hash: string; parents: string[] }[]): { lane: number; color: number; top: GraphSegment[]; bottom: GraphSegment[]; width: number }[] {
  const lanes: (string | null)[] = [];
  const colors: number[] = [];
  let nextColor = 0;
  const newLane = (hash: string): number => {
    let i = lanes.indexOf(null);
    if (i === -1) i = lanes.push(null) - 1;
    lanes[i] = hash;
    colors[i] = nextColor++ % 8;
    return i;
  };
  return commits.map((c) => {
    let lane = lanes.indexOf(c.hash);
    if (lane === -1) lane = newLane(c.hash);
    const color = colors[lane]!;
    const top: GraphSegment[] = [];
    // Mitad de arriba: lo que venía; quienes esperaban este commit convergen en su carril.
    lanes.forEach((h, j) => {
      if (h === null) return;
      if (h === c.hash) top.push({ from: j, to: lane, color: colors[j]! });
      else top.push({ from: j, to: j, color: colors[j]! });
    });
    for (let j = 0; j < lanes.length; j++) if (j !== lane && lanes[j] === c.hash) lanes[j] = null;
    // Padres.
    const bottom: GraphSegment[] = [];
    const [first, ...rest] = c.parents;
    lanes[lane] = first ?? null;
    // El primer padre sigue en este carril aunque otro también lo espere: las ramas convergen
    // en el commit común (en el carril de más a la izquierda), así main queda recta.
    if (first) bottom.push({ from: lane, to: lane, color });
    for (const p of rest) {
      const existing = lanes.indexOf(p);
      const target = existing !== -1 ? existing : newLane(p);
      bottom.push({ from: lane, to: target, color: colors[target]! });
    }
    lanes.forEach((h, j) => {
      if (h !== null && j !== lane && !bottom.some((b) => b.to === j)) bottom.push({ from: j, to: j, color: colors[j]! });
    });
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    const width = Math.max(lane + 1, ...top.map((s) => Math.max(s.from, s.to) + 1), ...bottom.map((s) => Math.max(s.from, s.to) + 1));
    return { lane, color, top, bottom, width };
  });
}

/** Commits de todas las ramas con sus carriles. */
export async function gitGraph(top: string, limit = 300): Promise<GraphRow[]> {
  const n = Math.min(Math.max(limit, 50), 3000);
  const out = await run(top, 'git', ['log', '--branches', '--remotes', '--tags', 'HEAD', '--date-order', `--max-count=${n}`, `--format=${FORMAT}%x1e`]).catch(() => '');
  const commits = out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((rec) => {
      const [hash, short, parents, author, email, date, subject, refs] = rec.split('\x1f');
      return { hash: hash!, short: short!, parents: parents ? parents.split(' ').filter(Boolean) : [], author: author!, email: email!, date: date!, subject: subject!, refs: parseRefs(refs ?? ''), guardian: /^guardian:/i.test(subject ?? '') };
    });
  const layout = layoutGraph(commits);
  return commits.map((c, i) => ({ ...c, ...layout[i]! }));
}

/** Ramas locales (con adelante/atrás de su remoto) y remotas. */
export async function gitBranches(top: string): Promise<GraphBranch[]> {
  const out = await run(top, 'git', ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(objectname)%00%(HEAD)%00%(upstream:short)%00%(upstream:track)%00%(committerdate:iso-strict)', 'refs/heads', 'refs/remotes']).catch(() => '');
  const res: GraphBranch[] = [];
  for (const line of out.split('\n').filter(Boolean)) {
    const [ref, hash, head, upstream, track, date] = line.split('\0');
    if (ref!.startsWith('refs/heads/')) {
      const ahead = Number(/ahead (\d+)/.exec(track ?? '')?.[1] ?? 0);
      const behind = Number(/behind (\d+)/.exec(track ?? '')?.[1] ?? 0);
      res.push({ name: ref!.slice(11), kind: 'local', hash: hash!, current: head === '*', upstream: upstream || undefined, ahead, behind, date });
    } else {
      const name = ref!.slice(13);
      if (name.endsWith('/HEAD')) continue;
      res.push({ name, kind: 'remote', remote: name.split('/')[0], hash: hash!, date });
    }
  }
  return res;
}

/** owner/repo y host de una URL de remoto (https o ssh). */
export function parseRemote(url: string): { host: string; owner: string; repo: string; https: boolean } | undefined {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|(?:ssh:\/\/)?(?:[^@]+@)?([^:/]+)[:/])(.+?)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m) return undefined;
  return { host: (m[1] ?? m[2])!, owner: m[3]!, repo: m[4]!, https: /^https?:/.test(url) };
}

/** Usuario y contraseña/token que git ya guardó para ese servidor (llavero), sin preguntar. */
async function storedCredential(top: string, host: string): Promise<{ username: string; password: string } | undefined> {
  try {
    const out = await run(top, 'git', ['credential', 'fill'], `protocol=https\nhost=${host}\n\n`, 10_000);
    const get = (k: string) => new RegExp(`^${k}=(.*)$`, 'm').exec(out)?.[1];
    const username = get('username');
    const password = get('password');
    return username && password ? { username, password } : undefined;
  } catch {
    return undefined;
  }
}

async function githubPrs(top: string, remote: string, owner: string, repo: string): Promise<PullRequest[]> {
  const json = await run(top, 'gh', ['pr', 'list', '--repo', `${owner}/${repo}`, '--state', 'open', '--limit', '50', '--json', 'number,title,author,headRefName,baseRefName,headRefOid,url,isDraft,updatedAt,reviewDecision,statusCheckRollup,mergeable']);
  type GhPr = { number: number; title: string; author?: { login?: string }; headRefName: string; baseRefName: string; headRefOid?: string; url: string; isDraft: boolean; updatedAt?: string; reviewDecision?: string; statusCheckRollup?: { conclusion?: string; status?: string; state?: string }[]; mergeable?: string };
  return (JSON.parse(json) as GhPr[]).map((p) => {
    const checks = p.statusCheckRollup ?? [];
    const bad = checks.some((c) => /FAILURE|ERROR|CANCELLED|TIMED_OUT/.test(`${c.conclusion ?? ''}${c.state ?? ''}`));
    const running = checks.some((c) => /IN_PROGRESS|QUEUED|PENDING|EXPECTED/.test(`${c.status ?? ''}${c.state ?? ''}`));
    return {
      provider: 'github',
      remote,
      number: p.number,
      title: p.title,
      author: p.author?.login ?? '',
      head: p.headRefName,
      base: p.baseRefName,
      headSha: p.headRefOid,
      url: p.url,
      draft: p.isDraft,
      updatedAt: p.updatedAt,
      review: p.reviewDecision === 'APPROVED' ? 'aprobada' : p.reviewDecision === 'CHANGES_REQUESTED' ? 'cambios' : 'pendiente',
      checks: !checks.length ? 'ninguna' : bad ? 'mal' : running ? 'en-curso' : 'bien',
      mergeable: p.mergeable === 'MERGEABLE' ? true : p.mergeable === 'CONFLICTING' ? false : undefined,
    } satisfies PullRequest;
  });
}

async function giteaPrs(top: string, remote: string, host: string, owner: string, repo: string, fetchImpl: typeof fetch): Promise<PullRequest[]> {
  const base = `https://${host}/api/v1`;
  const ver = await fetchImpl(`${base}/version`, { signal: AbortSignal.timeout(8000) }).catch(() => undefined);
  if (!ver?.ok) throw new Error(`${host} no es GitHub ni Gitea/Forgejo (no se pueden leer sus pull requests).`);
  const cred = await storedCredential(top, host);
  const headers: Record<string, string> = { accept: 'application/json', ...(cred ? { authorization: `Basic ${Buffer.from(`${cred.username}:${cred.password}`).toString('base64')}` } : {}) };
  const get = async <T>(path: string): Promise<T> => {
    const r = await fetchImpl(`${base}${path}`, { headers, signal: AbortSignal.timeout(15_000) });
    if (r.status === 401 || r.status === 403 || r.status === 404) throw new Error(cred ? `${host} no dio acceso a ${owner}/${repo} con el usuario que git guardó.` : `${host} pide acceso: haz un push o pull una vez desde la terminal para que el llavero lo guarde.`);
    if (!r.ok) throw new Error(`${host} respondió ${r.status}.`);
    return (await r.json()) as T;
  };
  type GtPr = { number: number; title: string; user?: { login?: string }; head: { ref: string; sha: string }; base: { ref: string }; html_url: string; draft?: boolean; updated_at?: string; mergeable?: boolean };
  const prs = await get<GtPr[]>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&limit=50`);
  return Promise.all(
    prs.slice(0, 30).map(async (p) => {
      const [reviews, status] = await Promise.all([
        get<{ state: string; user?: { login?: string } }[]>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${p.number}/reviews`).catch(() => []),
        get<{ state?: string; total_count?: number }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${p.head.sha}/status`).catch(() => ({}) as { state?: string; total_count?: number }),
      ]);
      // Última revisión de cada revisor.
      const last = new Map<string, string>();
      for (const r of reviews) if (/APPROVED|REQUEST_CHANGES/.test(r.state)) last.set(r.user?.login ?? '?', r.state);
      const states = [...last.values()];
      return {
        provider: 'gitea',
        remote,
        number: p.number,
        title: p.title,
        author: p.user?.login ?? '',
        head: p.head.ref,
        base: p.base.ref,
        headSha: p.head.sha,
        url: p.html_url,
        draft: !!p.draft || /^(WIP|\[WIP\]|Draft)/i.test(p.title),
        updatedAt: p.updated_at,
        review: states.includes('REQUEST_CHANGES') ? 'cambios' : states.includes('APPROVED') ? 'aprobada' : 'pendiente',
        checks: !status.total_count ? 'ninguna' : status.state === 'success' ? 'bien' : status.state === 'pending' ? 'en-curso' : 'mal',
        mergeable: p.mergeable,
      } satisfies PullRequest;
    }),
  );
}

/** Pull requests abiertos de cada remoto. Lo que no se pudo leer va en «errors», con el motivo. */
export async function gitPullRequests(top: string, remotes: { name: string; url: string }[], fetchImpl: typeof fetch = fetch): Promise<{ prs: PullRequest[]; errors: { remote: string; message: string }[] }> {
  const prs: PullRequest[] = [];
  const errors: { remote: string; message: string }[] = [];
  const seen = new Set<string>();
  for (const r of remotes) {
    const p = parseRemote(r.url);
    if (!p) continue;
    const key = `${p.host}/${p.owner}/${p.repo}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      if (p.host === 'github.com') prs.push(...(await githubPrs(top, r.name, p.owner, p.repo)));
      else prs.push(...(await giteaPrs(top, r.name, p.host, p.owner, p.repo, fetchImpl)));
    } catch (e) {
      const msg = (e as Error).message;
      errors.push({ remote: r.name, message: p.host === 'github.com' && /ENOENT|not found|gh auth/i.test(msg) ? 'Para ver los pull requests de GitHub instala GitHub CLI e inicia sesión: gh auth login.' : msg });
    }
  }
  return { prs, errors };
}
