import { matchesAny, normalizePath } from './paths.js';

/**
 * Terminal de Guardian: antes de ejecutar un comando, Guardian lo revisa.
 *
 * - `blocked`: no se ejecuta (secretos, scripts descargados a ciegas, borrar el sistema,
 *   saltarse los hooks de Guardian, tocar la política…).
 * - `admin`: necesita privilegios de administrador (empieza por `sudo`); el sistema
 *   operativo pide la contraseña, Guardian nunca la ve.
 * - `normal`: se ejecuta en la carpeta del proyecto.
 *
 * Sea cual sea el nivel, el escritorio pide SIEMPRE el permiso de la persona antes de
 * ejecutar y lo deja en la auditoría. Las advertencias se muestran en ese diálogo.
 */
export type CommandLevel = 'normal' | 'admin' | 'blocked';

export interface CommandCheck {
  level: CommandLevel;
  /** Comando que se ejecutará (sin el `sudo` inicial cuando es de administrador). */
  command: string;
  /** Por qué se bloquea o por qué necesita administrador. */
  reasons: string[];
  /** Riesgos que la persona debe leer antes de permitirlo. */
  warnings: string[];
  /** Órdenes que resuelve la propia terminal, sin ejecutar nada. */
  builtin?: { name: 'cd'; target: string } | { name: 'clear' };
}

export const MAX_COMMAND_LENGTH = 2000;

/** Rutas que nunca se leen ni se tocan desde la terminal (aunque no estén en la política). */
const ALWAYS_SECRET = ['.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa*', 'id_ed25519*', '**/.ssh/**', '.ssh', '**/secrets/**', '.npmrc', '.netrc', '**/.aws/**', '**/.docker/config.json'];

/** Programas a pantalla completa: necesitan una terminal real (TTY). */
const TUI = new Set(['vim', 'vi', 'nvim', 'nano', 'emacs', 'top', 'htop', 'btop', 'less', 'more', 'man', 'watch', 'tmux', 'screen', 'ssh', 'mc']);

const MUTATING = /^(rm|rmdir|mv|cp|tee|truncate|chmod|chown|ln|touch|unlink|shred|install)$/;

interface Segment {
  words: string[];
  /** Operador que precede al segmento (`|`, `&&`, `;`…). */
  op: string;
}

/** Separa por operadores de shell y en palabras (respeta comillas simples y dobles). */
function parse(cmd: string): { segments: Segment[]; redirects: string[] } {
  const segments: Segment[] = [];
  const redirects: string[] = [];
  let words: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let op = '';
  let pendingRedirect = false;
  const pushWord = () => {
    if (!cur) return;
    if (pendingRedirect) {
      redirects.push(cur);
      pendingRedirect = false;
    } else words.push(cur);
    cur = '';
  };
  const pushSeg = (next: string) => {
    pushWord();
    if (words.length) segments.push({ words, op });
    words = [];
    op = next;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i] as string;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < cmd.length) cur += cmd[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === '\\' && i + 1 < cmd.length) {
      cur += cmd[++i];
      continue;
    }
    if (/\s/.test(c)) {
      pushWord();
      continue;
    }
    const two = cmd.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      pushSeg(two);
      i++;
      continue;
    }
    if (c === ';' || c === '|' || c === '&') {
      pushSeg(c);
      continue;
    }
    if (c === '>' || c === '<') {
      pushWord();
      if (cmd[i + 1] === '>' || cmd[i + 1] === '&') i++;
      if (c === '>') pendingRedirect = true;
      continue;
    }
    cur += c;
  }
  pushSeg('');
  return { segments, redirects };
}

/** Quita asignaciones de entorno iniciales (`FOO=1 npm run x`). */
function program(words: string[]): { name: string; args: string[] } {
  let i = 0;
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i] as string)) i++;
  const name = (words[i] ?? '').split('/').pop() ?? '';
  return { name, args: words.slice(i + 1) };
}

/** Quita "sudo" y sus opciones del principio. */
function stripSudo(words: string[]): string[] {
  let i = words.indexOf('sudo') + 1;
  while (i < words.length && (words[i] as string).startsWith('-')) i++;
  return words.slice(i);
}

/** Variantes de una palabra que pueden ser rutas: `--file=.env` → `.env`. */
function pathCandidates(word: string): string[] {
  const out = [word];
  const eq = word.indexOf('=');
  if (eq > 0) out.push(word.slice(eq + 1));
  return out
    .map((w) => w.replace(/^~\//, '').replace(/^\$HOME\//, ''))
    .filter((w) => w && !w.startsWith('-'))
    .map((w) => normalizePath(w));
}

function hasFlags(args: string[], ...letters: string[]): boolean {
  const flags = args.filter((a) => /^-[a-zA-Z]+$/.test(a)).join('');
  const long = args.filter((a) => a.startsWith('--'));
  return letters.every((l) => flags.includes(l) || long.includes(l === 'r' ? '--recursive' : l === 'f' ? '--force' : `--${l}`));
}

export function classifyCommand(raw: string, opts: { forbiddenPaths?: string[] } = {}): CommandCheck {
  const command = raw.trim();
  const reasons: string[] = [];
  const warnings: string[] = [];
  const block = (why: string): CommandCheck => ({ level: 'blocked', command, reasons: [why], warnings });

  if (!command) return block('Escribe un comando.');
  if (command.length > MAX_COMMAND_LENGTH) return block(`El comando supera ${MAX_COMMAND_LENGTH} caracteres.`);
  if (/[\0\r\n]/.test(command)) return block('Un comando por línea: Guardian revisa y pide permiso para cada uno.');

  const { segments, redirects } = parse(command);
  if (!segments.length) return block('Escribe un comando.');

  // Órdenes propias de la terminal.
  const first = program((segments[0] as Segment).words);
  if (segments.length === 1 && !redirects.length) {
    if (first.name === 'cd') return { level: 'normal', command, reasons, warnings, builtin: { name: 'cd', target: first.args[0] ?? '' } };
    if (first.name === 'clear' || first.name === 'cls') return { level: 'normal', command, reasons, warnings, builtin: { name: 'clear' } };
  }

  // sudo: solo al principio, una vez, para que el sistema pida la contraseña una sola vez.
  let level: CommandLevel = 'normal';
  let run = command;
  segments.forEach((s, i) => {
    const p = program(s.words);
    if (p.name === 'su' || p.name === 'doas' || p.name === 'pkexec') reasons.push(`"${p.name}" no está permitido: empieza el comando con sudo y Guardian pedirá el permiso de administrador.`);
    if (p.name === 'sudo' && i > 0) reasons.push('Pon sudo al principio del comando: todo el comando se ejecutará como administrador con un único permiso.');
  });
  if (reasons.length) return { level: 'blocked', command, reasons, warnings };
  if (first.name === 'sudo') {
    level = 'admin';
    // Quita "sudo" y sus opciones (-E, -H…); "-u usuario" no se permite.
    const words = (segments[0] as Segment).words;
    let i = words.indexOf('sudo') + 1;
    while (i < words.length && (words[i] as string).startsWith('-')) {
      if (/^-(u|g)$/.test(words[i] as string) || /^--user/.test(words[i] as string)) return block('sudo -u no está permitido: Guardian solo eleva a administrador.');
      i++;
    }
    run = command.replace(/^\s*sudo(\s+-[A-Za-z-]+)*\s+/, '');
    if (!run.trim() || run === command) return block('Falta el comando después de sudo.');
    reasons.push('Empieza por sudo: el sistema te pedirá la contraseña de administrador (Guardian no la ve ni la guarda).');
  }

  const secret = [...ALWAYS_SECRET, ...(opts.forbiddenPaths ?? []).filter((g) => !g.startsWith('.guardian/'))];
  const guardianOnly = (opts.forbiddenPaths ?? []).filter((g) => g.startsWith('.guardian/'));

  for (const [i, s] of segments.entries()) {
    const words = i === 0 && level === 'admin' ? stripSudo(s.words) : s.words;
    const { name, args } = program(words);
    const prev = segments[i - 1];

    // Ejecutar a ciegas lo que llega por una tubería.
    if (s.op === '|' && /^(ba|z|da|k|fi)?sh$|^(python3?|node|perl|ruby|osascript|eval|source)$/.test(name)) {
      return block(`Ejecutar con ${name} lo que llega por una tubería no está permitido${prev && /^(curl|wget)$/.test(program(prev.words).name) ? ' (script descargado sin revisar)' : ''}. Descárgalo, revísalo y ejecútalo como archivo.`);
    }
    if (name === 'eval' || name === 'source' || name === '.') return block(`"${name}" ejecuta texto como código; ejecuta el comando directamente.`);
    if (TUI.has(name)) return block(`"${name}" necesita una terminal interactiva completa. Usa el editor de Guardian o tu terminal del sistema.`);
    if (/^mkfs/.test(name) || name === 'diskutil' && /erase|partition/i.test(args.join(' ')) || name === 'fdisk' || name === 'format') return block('Formatear o particionar discos no está permitido desde Guardian.');
    if (name === 'dd' && args.some((a) => /^of=\/dev\//.test(a))) return block('Escribir directamente en un dispositivo no está permitido.');
    if (name === 'shutdown' || name === 'reboot' || name === 'halt') return block('Apagar o reiniciar el equipo no está permitido desde Guardian.');

    if (name === 'rm' && (hasFlags(args, 'r') || hasFlags(args, 'R'))) {
      const targets = args.filter((a) => !a.startsWith('-'));
      if (targets.some((t) => /^(\/|\/\*|~|~\/|\$HOME\/?|\*|\.|\.\/|\.\.|\.\.\/.*)$/.test(t) || t === '/*')) return block('Borrar de forma recursiva la raíz, tu carpeta personal o el proyecto entero no está permitido.');
      warnings.push(`Borra de forma recursiva: ${targets.join(', ')}. No se puede deshacer.`);
    }
    if ((name === 'chmod' || name === 'chown') && args.some((a) => a === '/' || a === '~')) return block('Cambiar permisos de la raíz o de tu carpeta personal no está permitido.');
    if (name === 'chmod' && args.some((a) => /^0?777$/.test(a))) warnings.push('chmod 777 deja el archivo abierto a cualquier usuario.');

    if (name === 'git') {
      const sub = args.find((a) => !a.startsWith('-')) ?? '';
      if ((sub === 'commit' || sub === 'push' || sub === 'merge' || sub === 'rebase') && (args.includes('--no-verify') || (sub === 'commit' && args.some((a) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a))))) {
        return block('--no-verify se salta el hook de Guardian. Corrige lo que el hook marca.');
      }
      if (sub === 'config' && args.some((a) => /core\.hooksPath/.test(a))) return block('Cambiar core.hooksPath desactiva el hook de Guardian.');
      if (sub === 'push' && args.some((a) => a === '--force' || a === '-f' || a.startsWith('--force'))) warnings.push('git push --force reescribe el historial remoto.');
      if (sub === 'reset' && args.includes('--hard')) warnings.push('git reset --hard descarta tus cambios sin guardar.');
      if (sub === 'clean' && args.some((a) => /^-[a-z]*f/.test(a))) warnings.push('git clean borra archivos no versionados.');
    }
    if (name === 'npm' && args[0] === 'publish') warnings.push('npm publish publica el paquete en el registro público.');
    if ((name === 'curl' || name === 'wget') && !warnings.some((w) => w.includes('internet'))) warnings.push('Descarga contenido de internet.');
    if ((name === 'npm' || name === 'pnpm' || name === 'yarn') && /^(i|install|add|ci)$/.test(args[0] ?? '') && !warnings.some((w) => w.includes('paquetes'))) {
      warnings.push('Descarga paquetes y modifica node_modules y el archivo de bloqueo.');
    }
    if (name === 'npm' && (args.includes('-g') || args.includes('--global'))) warnings.push('Instala de forma global en tu equipo (fuera del proyecto).');

    // Rutas: secretos nunca; la carpeta de Guardian y .git solo en lectura.
    const mutating = MUTATING.test(name) || (name === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a)));
    for (const word of args) {
      for (const cand of pathCandidates(word)) {
        if (matchesAny(cand, secret)) return block(`${cand} es un secreto protegido por Guardian: no se lee ni se modifica desde la terminal.`);
        if (mutating && (cand === '.guardian' || cand.startsWith('.guardian/') || cand.startsWith('.git/') || matchesAny(cand, guardianOnly))) {
          return block(`${cand} solo lo modifica Guardian (políticas, auditoría, versiones). Usa Seguridad o Ajustes.`);
        }
      }
    }
  }
  for (const r of redirects) {
    for (const cand of pathCandidates(r)) {
      if (matchesAny(cand, secret)) return block(`Escribir en ${cand} no está permitido: es un secreto protegido.`);
      if (cand.startsWith('.guardian') || cand.startsWith('.git/')) return block(`${cand} solo lo modifica Guardian.`);
      if (cand.startsWith('/dev/') && cand !== '/dev/null') return block('Escribir en un dispositivo no está permitido.');
    }
  }
  if (/:\s*\(\s*\)\s*\{/.test(command)) return block('Definir funciones de shell no está permitido.');

  return { level, command: run, reasons, warnings };
}

/**
 * Resuelve `cd` dentro del proyecto. Devuelve la nueva ruta relativa o un error.
 * Nunca permite salir de la carpeta del proyecto.
 */
export function resolveCd(current: string, target: string): { cwd: string } | { error: string } {
  const t = target.trim();
  if (!t || t === '~' || t === '/') return { cwd: '' };
  if (t.startsWith('/') || t.startsWith('~') || /^[a-zA-Z]:/.test(t) || t.includes('$')) return { error: 'La terminal de Guardian trabaja dentro del proyecto: usa rutas relativas.' };
  const parts = normalizePath(current).split('/').filter(Boolean);
  for (const seg of normalizePath(t).split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return { error: 'No puedes salir de la carpeta del proyecto.' };
      parts.pop();
    } else parts.push(seg);
  }
  return { cwd: parts.join('/') };
}
