// Sesiones de IA en la terminal: cuando alguien ejecuta `claude`, `codex`, `gemini`… dentro de la
// terminal de Guardian, lo que esa IA cambie también queda auditado, revisado y en el historial.
//
// Cómo, sin tocar tu trabajo:
// - Una «foto» del proyecto al empezar y otra al terminar, con git y un índice TEMPORAL
//   (GIT_INDEX_FILE): tu índice, tus archivos y tus ramas no se modifican.
// - Se comparan las dos fotos: archivos creados, modificados y borrados, líneas, y commits nuevos.
// - Lo que cambió pasa por la misma revisión que un commit (scanFile: secretos, rutas, diseño…).
// - Todo se escribe en la auditoría encadenada como `terminal.ai-session`.

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { AuditLog, type AuditEntry } from './audit.js';
import { auditFile } from './config.js';
import { scanFile } from './file-scan.js';
import { redactSecrets } from './secrets.js';
import type { GuardianProject, Violation } from './types.js';

/** IAs de línea de comandos que Guardian reconoce. `match` se prueba contra el comando completo del proceso. */
export const AI_CLIS: readonly { id: string; name: string; match: RegExp }[] = [
  { id: 'claude', name: 'Claude Code', match: /(^|[\s/])claude(\s|$)|@anthropic-ai[/\\]claude-code/ },
  { id: 'codex', name: 'OpenAI Codex', match: /(^|[\s/])codex(\s|$)|@openai[/\\]codex/ },
  { id: 'gemini', name: 'Gemini CLI', match: /(^|[\s/])gemini(\s|$)|@google[/\\]gemini-cli/ },
  { id: 'qwen', name: 'Qwen Code', match: /(^|[\s/])qwen(\s|$)|@qwen-code[/\\]qwen-code/ },
  { id: 'aider', name: 'Aider', match: /(^|[\s/])aider(\s|$)/ },
  { id: 'opencode', name: 'OpenCode', match: /(^|[\s/])opencode(\s|$)/ },
  { id: 'cursor', name: 'Cursor Agent', match: /(^|[\s/])cursor-agent(\s|$)/ },
  { id: 'goose', name: 'Goose', match: /(^|[\s/])goose(\s|$)/ },
  { id: 'ollama', name: 'Ollama', match: /(^|[\s/])ollama\s+run(\s|$)/ },
];

/** ¿Este comando de proceso es una IA de terminal? Ignora los propios procesos de Guardian/Electron. */
export function detectAiCli(command: string): { id: string; name: string } | null {
  const c = command.trim();
  if (!c || /electron|Guardian(\.app| Helper)/i.test(c) || /(^|\/)(grep|ps|pgrep)\s/.test(c)) return null;
  const hit = AI_CLIS.find((t) => t.match.test(c));
  return hit ? { id: hit.id, name: hit.name } : null;
}

// ── Fotos del proyecto ──

export interface TreeSnapshot {
  /** Commit al que apunta HEAD (vacío si el repo aún no tiene commits). */
  head: string;
  /** Árbol de Git con TODO el contenido de trabajo (incluye lo no versionado que no esté en .gitignore). */
  tree: string;
  at: string;
}

/** Carpetas que escribe el propio Guardian: no son cambios de la IA. Políticas, skills, diseño y agentes sí se vigilan. */
const GUARDIAN_RUNTIME = ['audit', 'reports', 'runs', 'pending', 'chat', 'cache', 'benchmarks', 'backups', 'automation', 'progress', 'pentest', 'usage'];
const RUNTIME_PATHS = GUARDIAN_RUNTIME.flatMap((d) => [`:(glob).guardian/${d}/**`, `:(glob)**/.guardian/${d}/**`]);

const git = (cwd: string, args: string[], env?: NodeJS.ProcessEnv) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }).trim();

export function isGitRepo(root: string): boolean {
  try {
    return git(root, ['rev-parse', '--is-inside-work-tree']) === 'true';
  } catch {
    return false;
  }
}

/** Foto del directorio de trabajo con un índice temporal: no toca tu índice ni tus archivos. */
export function snapshotTree(root: string, now = new Date()): TreeSnapshot {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-foto-'));
  const env = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    let head = '';
    try {
      head = git(root, ['rev-parse', '--verify', 'HEAD']);
    } catch {
      /* repo sin commits */
    }
    // Se parte de una COPIA de tu índice: git reutiliza su caché y solo lee los archivos que
    // cambiaron. Tu índice real nunca se escribe.
    const real = git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    if (existsSync(real)) {
      copyFileSync(real, env.GIT_INDEX_FILE);
      // Misma fecha que el original: si no, git cree «limpios» archivos cambiados en el mismo
      // segundo y con el mismo tamaño (racy git) y la foto los perdería.
      const st = statSync(real);
      utimesSync(env.GIT_INDEX_FILE, st.atime, st.mtime);
    }
    else if (head) git(root, ['read-tree', head], env);
    git(root, ['add', '-A', '--', '.'], env);
    // Lo que escribe el propio Guardian no cuenta: se quita del índice temporal (no del tuyo).
    git(root, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...RUNTIME_PATHS], env);
    const tree = git(root, ['write-tree'], env);
    return { head, tree, at: now.toISOString() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface SessionFileChange {
  path: string;
  action: 'create' | 'modify' | 'delete' | 'rename';
  from?: string;
  added: number;
  removed: number;
}

export interface SessionChanges {
  files: SessionFileChange[];
  commits: { sha: string; subject: string }[];
  /** Hubo más archivos de los que se listan. */
  truncated: boolean;
}

const MAX_FILES = 500;

/** Qué cambió entre dos fotos. */
export function diffSnapshots(root: string, before: TreeSnapshot, after: TreeSnapshot): SessionChanges {
  const status = before.tree === after.tree ? '' : git(root, ['diff', '--no-color', '-M', '--name-status', before.tree, after.tree]);
  const nums = before.tree === after.tree ? '' : git(root, ['diff', '--no-color', '-M', '--numstat', before.tree, after.tree]);
  const lines = new Map<string, { added: number; removed: number }>();
  for (const l of nums.split('\n').filter(Boolean)) {
    const [a, r, ...rest] = l.split('\t');
    const p = rest.at(-1) ?? '';
    // Renombres en numstat: "dir/{a => b}" o "a => b"; nos quedamos con el destino.
    const dest = p.includes(' => ') ? p.replace(/\{([^}]*) => ([^}]*)\}/, '$2').replace(/^.* => /, '').replace(/\/\//g, '/') : p;
    lines.set(dest, { added: Number(a) || 0, removed: Number(r) || 0 });
  }
  const all: SessionFileChange[] = [];
  for (const l of status.split('\n').filter(Boolean)) {
    const [code, a, b] = l.split('\t');
    const kind = code?.[0];
    const path = (kind === 'R' ? b : a) ?? '';
    const n = lines.get(path) ?? { added: 0, removed: 0 };
    all.push({
      path,
      action: kind === 'A' ? 'create' : kind === 'D' ? 'delete' : kind === 'R' ? 'rename' : 'modify',
      ...(kind === 'R' ? { from: a } : {}),
      ...n,
    });
  }
  let commits: SessionChanges['commits'] = [];
  if (after.head && after.head !== before.head) {
    const range = before.head ? `${before.head}..${after.head}` : after.head;
    try {
      commits = git(root, ['log', '--format=%H%x1f%s', '-n', '200', range])
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [sha, subject] = l.split('\x1f');
          return { sha: sha ?? '', subject: (subject ?? '').slice(0, 200) };
        });
    } catch {
      /* historia reescrita: solo se informa el nuevo HEAD */
    }
  }
  return { files: all.slice(0, MAX_FILES), commits, truncated: all.length > MAX_FILES };
}

/** Revisión de Guardian sobre lo que cambió (igual que al revisar un commit). */
export function reviewSessionChanges(project: GuardianProject, after: TreeSnapshot, changes: SessionChanges): Violation[] {
  const out: Violation[] = [];
  for (const f of changes.files) {
    if (f.action === 'delete') continue;
    let content: string | undefined;
    try {
      content = git(project.root, ['show', `${after.tree}:${f.path}`]);
    } catch {
      continue;
    }
    if (content.length > 1_000_000 || content.includes('\u0000')) continue;
    const found = scanFile(f.path, content, project.policy, project.design);
    out.push(...(f.path.startsWith('.guardian/') ? found.filter((v) => v.code === 'secreto-detectado') : found));
  }
  return out.slice(0, 200);
}

// ── Lo que se le pidió a la IA (Claude Code guarda la conversación en local) ──

/**
 * Mensajes que la persona escribió a Claude Code durante la sesión, leídos de su registro local
 * (~/.claude/projects/<carpeta>/*.jsonl). Solo texto escrito por la persona, con secretos tapados.
 */
export function claudePromptsBetween(root: string, from: Date, to: Date, home = homedir(), max = 20): string[] {
  const dir = join(home, '.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
  if (!existsSync(dir)) return [];
  const out: { at: number; text: string }[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.jsonl')) continue;
    const file = join(dir, name);
    try {
      if (statSync(file).mtimeMs < from.getTime() - 60_000) continue;
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.includes('"user"')) continue;
        let row: Record<string, unknown>;
        try {
          row = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (row.type !== 'user' || row.isMeta === true) continue;
        const at = Date.parse(String(row.timestamp ?? ''));
        if (!Number.isFinite(at) || at < from.getTime() - 5_000 || at > to.getTime() + 5_000) continue;
        const content = (row.message as { content?: unknown } | undefined)?.content;
        const text =
          typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? content
                  .filter((c) => (c as { type?: string }).type === 'text')
                  .map((c) => String((c as { text?: unknown }).text ?? ''))
                  .join('\n')
              : '';
        const clean = text.trim();
        // Fuera: respuestas de herramientas, comandos internos y avisos del sistema.
        if (!clean || clean.startsWith('<') || clean.startsWith('Caveat:')) continue;
        out.push({ at, text: redactSecrets(clean).text.slice(0, 400) });
      }
    } catch {
      /* archivo en uso o ilegible */
    }
  }
  return out
    .sort((a, b) => a.at - b.at)
    .slice(0, max)
    .map((x) => x.text);
}

// ── Registro ──

export interface AiTerminalSession {
  id: string;
  tool: { id: string; name: string };
  root: string;
  command: string;
  startedAt: string;
  before: TreeSnapshot | null;
}

export function recordAiSessionStart(s: AiTerminalSession): AuditEntry {
  return new AuditLog(auditFile(s.root)).append('terminal.ai-session', s.id, {
    phase: 'start',
    tool: s.tool.id,
    toolName: s.tool.name,
    command: redactSecrets(s.command).text.slice(0, 300),
    head: s.before?.head ?? null,
    git: !!s.before,
  });
}

export interface AiSessionResult {
  changes: SessionChanges | null;
  violations: Violation[];
  prompts: string[];
  durationMs: number;
}

/** Cierra la sesión: compara, revisa y registra. Nunca lanza: la auditoría no debe impedir trabajar. */
export function finishAiSession(s: AiTerminalSession, project: GuardianProject | null, now = new Date(), home = homedir()): AiSessionResult {
  let changes: SessionChanges | null = null;
  let violations: Violation[] = [];
  let after: TreeSnapshot | null = null;
  try {
    if (s.before) {
      after = snapshotTree(s.root, now);
      changes = diffSnapshots(s.root, s.before, after);
      if (project) violations = reviewSessionChanges(project, after, changes);
    }
  } catch {
    /* sin git utilizable: se registra igual la sesión */
  }
  const prompts = s.tool.id === 'claude' ? claudePromptsBetween(s.root, new Date(s.startedAt), now, home) : [];
  const durationMs = now.getTime() - Date.parse(s.startedAt);
  try {
    new AuditLog(auditFile(s.root)).append('terminal.ai-session', s.id, {
      phase: 'end',
      tool: s.tool.id,
      toolName: s.tool.name,
      durationMs,
      head: after?.head ?? null,
      files: changes?.files ?? [],
      commits: changes?.commits ?? [],
      truncated: changes?.truncated ?? false,
      violations: violations.map((v) => ({ code: v.code, message: v.message, file: v.file, line: v.line })),
      prompts,
      git: !!s.before,
    });
  } catch {
    /* sin acceso a la auditoría */
  }
  return { changes, violations, prompts, durationMs };
}

/** Nombre corto para mostrar el comando (sin rutas largas). */
export function shortCommand(command: string): string {
  const parts = command.trim().split(/\s+/);
  const bin = basename(parts[0] ?? '');
  return [bin === 'node' && parts[1] ? basename(parts[1]) : bin, ...parts.slice(bin === 'node' ? 2 : 1)].join(' ').slice(0, 120);
}
