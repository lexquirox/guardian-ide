import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { depInstalledUp } from './run-apps.js';

/**
 * Diagnóstico de ejecución: cuando el proyecto no arranca o la vista previa no
 * responde, Guardian lee los logs y explica la causa con soluciones concretas.
 *
 * Las soluciones que ejecutan comandos (npm install, cambiar de puerto) siempre
 * requieren el permiso explícito de la persona; las que cambian código se
 * convierten en una tarea de Guardian (propuesta → aprobación).
 */

export type RunFixKind = 'install' | 'install-package' | 'port' | 'task' | 'chat' | 'terminal';

export interface RunFix {
  kind: RunFixKind;
  label: string;
  /** Comando exacto que se ejecutará (se muestra antes de pedir permiso). */
  command?: string;
  pkg?: string;
  port?: number;
  /** Encargo para Guardian cuando la solución cambia código. */
  task?: string;
  /** 'terminal': el comando sugerido necesita privilegios de administrador. */
  admin?: boolean;
}

export interface RunIssue {
  id: string;
  severity: 'error' | 'warning';
  title: string;
  detail: string;
  /** Línea del log que lo demuestra. */
  evidence?: string;
  fixes: RunFix[];
}

export interface RunFacts {
  log: string[];
  running: boolean;
  exitCode?: number | null;
  script?: string;
  /** Comando real del script (de package.json). */
  command?: string;
  url?: string;
  /** El servidor respondió a la URL detectada. */
  ready?: boolean;
  /** Milisegundos desde que arrancó. */
  elapsedMs?: number;
  hasNodeModules?: boolean;
  /** Dependencias declaradas (en la raíz o en los workspaces) que no están instaladas. */
  missingDeps?: string[];
  /** La misma dependencia con versiones mayores distintas entre partes del monorepo. */
  conflicts?: VersionConflict[];
}

export interface VersionConflict {
  name: string;
  /** Parte del monorepo ('.' = raíz) → versión declarada. */
  specs: { where: string; range: string }[];
}

const PKG_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;

function find(log: string[], re: RegExp): { line: string; m: RegExpExecArray } | undefined {
  for (let i = log.length - 1; i >= 0; i--) {
    const m = re.exec(log[i]!);
    if (m) return { line: log[i]!.slice(0, 300), m };
  }
  return undefined;
}

function tail(log: string[], n = 60): string {
  return log.slice(-n).join('\n');
}

function aiFixes(facts: RunFacts, what: string): RunFix[] {
  const logs = tail(facts.log);
  return [
    {
      kind: 'task',
      label: 'Solucionar con Guardian',
      task: `# Corregir: ${what}\n\nAl ejecutar \`npm run ${facts.script ?? ''}\` (${facts.command ?? ''}) el proyecto falla.\n\n## Log\n\`\`\`\n${logs}\n\`\`\`\n\n## Criterios de aceptación\n- El script vuelve a ejecutarse sin errores.\n- No se desactivan validaciones, tipos ni controles de seguridad para "hacerlo pasar".\n- Incluye pruebas si se toca lógica o endpoints.`,
    },
    { kind: 'chat', label: 'Preguntar al chat', task: `El proyecto no arranca (${what}). ¿Cuál es la causa y cómo lo corrijo dentro de las reglas?\n\n\`\`\`\n${tail(facts.log, 40)}\n\`\`\`` },
  ];
}

export function nextPort(port: number): number {
  return port >= 65000 ? 4200 : port + 1;
}

/** Puerto de la URL o del mensaje de error. */
function portOf(facts: RunFacts, line?: string): number | undefined {
  const fromLine = line && /(?:port|:)\s*(\d{2,5})\b/i.exec(line)?.[1];
  const fromUrl = facts.url && /:(\d{2,5})(?:\/|$)/.exec(facts.url)?.[1];
  const p = Number(fromLine || fromUrl);
  return Number.isInteger(p) && p > 0 ? p : undefined;
}

export function diagnoseRun(facts: RunFacts): RunIssue[] {
  const issues: RunIssue[] = [];
  const log = facts.log;

  // 0. Versiones incompatibles entre partes del monorepo: npm install falla y nada se instala.
  const conflicts = facts.conflicts ?? [];
  const npmCrash = find(log, /reading 'edgesOut'|ERESOLVE|Conflicting peer dependency|could not resolve dependency/i);
  if (conflicts.length) {
    const list = conflicts.map((c) => `${c.name}: ${c.specs.map((x) => `${x.where === '.' ? 'raíz' : x.where} ${x.range}`).join(' · ')}`);
    issues.push({
      id: 'deps-conflict',
      severity: 'error',
      title: 'Versiones incompatibles entre la web y la API',
      detail: `Una misma dependencia pide versiones mayores distintas en cada parte del proyecto, y por eso \`npm install\` se detiene sin instalar nada (${list.slice(0, 3).join('; ')}${list.length > 3 ? '…' : ''}). Hay que alinearlas a una sola versión y volver a instalar.`,
      evidence: npmCrash?.line,
      fixes: [
        {
          kind: 'task',
          label: 'Alinear versiones con Guardian',
          task: `# Corregir: versiones incompatibles entre partes del monorepo\n\n\`npm install\` falla porque estas dependencias piden versiones mayores distintas:\n${list.map((l) => `- ${l}`).join('\n')}\n\n## Qué hacer\n- Alinea cada una a la versión mayor más reciente que ya usa el proyecto, en todos los package.json donde aparece (y sus paquetes hermanos, p. ej. @vitest/coverage-v8 con vitest).\n- Ajusta configuraciones o pruebas si la versión nueva lo requiere.\n\n## Criterios de aceptación\n- \`npm install\` en la raíz termina sin errores.\n- No se usan --force ni --legacy-peer-deps para "hacerlo pasar".`,
        },
      ],
    });
  } else if (npmCrash) {
    issues.push({
      id: 'deps-conflict',
      severity: 'error',
      title: 'npm no pudo resolver las dependencias',
      detail: 'La instalación se detuvo por versiones que no encajan entre sí (dependencias o peerDependencies). Hasta corregirlo no se instala nada.',
      evidence: npmCrash.line,
      fixes: aiFixes(facts, 'npm install no puede resolver las dependencias'),
    });
  }

  // 1. Dependencias sin instalar.
  const notFound = find(log, /(?:sh: |'|")?([\w.-]+)(?:'|")?: (?:command )?not found|is not recognized as an internal or external command|Cannot find (?:module|package) '([^']+)'|ERR_MODULE_NOT_FOUND/i);
  const missing = facts.missingDeps ?? [];
  if (facts.hasNodeModules === false || missing.length || (notFound && /not found|not recognized/i.test(notFound.line))) {
    issues.push({
      id: 'deps',
      severity: 'error',
      title: 'Faltan las dependencias del proyecto',
      detail:
        facts.hasNodeModules === false
          ? 'No existe la carpeta node_modules: hay que instalar las dependencias antes de ejecutar.'
          : missing.length
            ? `Hay ${missing.length} dependencia(s) declaradas sin instalar (${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}). Suele pasar cuando una parte (p. ej. la API) se creó y no se volvió a instalar en la raíz del monorepo.`
            : 'El comando del script no está instalado en el proyecto.',
      evidence: notFound?.line,
      // Con versiones incompatibles, instalar fallaría: primero se alinean (problema anterior).
      fixes: issues.some((i) => i.id === 'deps-conflict') ? [] : [{ kind: 'install', label: 'Instalar dependencias', command: 'npm install' }],
    });
  }

  // 2. Paquete concreto que falta (import sin instalar).
  const missingPkg = find(log, /(?:Can't resolve|Cannot find module|Cannot find package|Could not resolve|Failed to resolve import)\s+['"]([^'"./][^'"]*)['"]/i);
  if (missingPkg && !issues.some((i) => i.id === 'deps')) {
    const raw = missingPkg.m[1]!;
    const pkg = raw.startsWith('@') ? raw.split('/').slice(0, 2).join('/') : raw.split('/')[0]!;
    issues.push({
      id: 'missing-package',
      severity: 'error',
      title: `Falta el paquete "${pkg}"`,
      detail: 'El código importa un paquete que no está instalado. Puedes instalarlo (con tu permiso) o pedir a Guardian que corrija el import.',
      evidence: missingPkg.line,
      fixes: [
        ...(PKG_NAME.test(pkg) ? [{ kind: 'install-package' as const, label: `Instalar ${pkg}`, command: `npm install ${pkg}`, pkg }] : []),
        ...aiFixes(facts, `falta el paquete ${pkg}`),
      ],
    });
  }

  // 3. Puerto ocupado.
  const busy = find(log, /EADDRINUSE|address already in use|Port (\d+) is (?:already )?in use|port (\d+) is already being used/i);
  if (busy) {
    const port = portOf(facts, busy.line) ?? 4200;
    issues.push({
      id: 'port',
      severity: 'error',
      title: `El puerto ${port} ya está en uso`,
      detail: /scripts\/dev\.mjs/.test(facts.command ?? '')
        ? 'Otra aplicación usa ese puerto (por ejemplo, un «npm run dev» abierto en una terminal). Ciérrala y vuelve a ejecutar: cada parte tiene su puerto fijo.'
        : 'Otra aplicación (o una ejecución anterior) usa ese puerto. Detén la otra o ejecuta en otro puerto.',
      evidence: busy.line,
      // El lanzador de varias partes (scripts/dev.mjs) usa puertos fijos: cambiar PORT no sirve.
      fixes: /scripts\/dev\.mjs/.test(facts.command ?? '')
        ? [{ kind: 'terminal', label: `Ver qué usa el puerto ${port}`, command: `lsof -nP -iTCP:${port} -sTCP:LISTEN` }]
        : [{ kind: 'port', label: `Ejecutar en el puerto ${nextPort(port)}`, port: nextPort(port), command: `npm run ${facts.script ?? ''} -- --port ${nextPort(port)}` }],
    });
  }

  // 4. Errores de compilación (TypeScript / Angular / Vite).
  const compile = find(log, /error TS\d+|✘ \[ERROR\]|\[ERROR\]|ERROR in |SyntaxError:|Build failed|Compilation failed|NG\d{4}:/);
  if (compile && !issues.some((i) => i.id === 'missing-package')) {
    issues.push({
      id: 'compile',
      severity: 'error',
      title: 'El código no compila',
      detail: 'El servidor de desarrollo encontró errores en el código. La corrección pasa por Guardian: propuesta, validación y tu aprobación.',
      evidence: compile.line,
      fixes: aiFixes(facts, 'errores de compilación'),
    });
  }

  // 5. Permisos del sistema.
  const perm = find(log, /EACCES|EPERM|permission denied/i);
  if (perm) {
    issues.push({
      id: 'permissions',
      severity: 'error',
      title: 'El sistema negó un permiso',
      detail: 'El proceso intentó leer, escribir o abrir algo sin permiso (archivo, carpeta o puerto bajo 1024). Guardian no eleva permisos solo: puedes resolverlo en la terminal, donde revisa el comando y te pide permiso (y tu contraseña de administrador si hace falta).',
      evidence: perm.line,
      fixes: [...permissionTerminalFixes(perm.line), ...aiFixes(facts, 'permiso denegado')],
    });
  }

  // 6. Versión de Node.
  const engine = find(log, /requires? (?:a minimum )?Node(?:\.js)? (?:version )?v?([\d.]+)|Unsupported engine|The Angular CLI requires a minimum Node\.js version/i);
  if (engine) {
    issues.push({
      id: 'node',
      severity: 'error',
      title: 'Versión de Node.js no compatible',
      detail: 'El proyecto pide otra versión de Node.js. Cámbiala con nvm/fnm o Volta y vuelve a ejecutar.',
      evidence: engine.line,
      fixes: [],
    });
  }

  // 7. El proceso terminó sin causa reconocida.
  if (!facts.running && facts.exitCode !== undefined && facts.exitCode !== null && facts.exitCode !== 0 && !issues.length) {
    issues.push({
      id: 'exit',
      severity: 'error',
      title: `El script terminó con error (código ${facts.exitCode})`,
      detail: 'Guardian no reconoce la causa exacta. Revisa el log o pide ayuda con el contexto completo.',
      evidence: log.filter((l) => /error|fail|exception/i.test(l)).at(-1)?.slice(0, 300),
      fixes: aiFixes(facts, `el script termina con código ${facts.exitCode}`),
    });
  }

  // 8. Sigue corriendo pero la URL no responde (ERR_CONNECTION_REFUSED en la vista previa).
  if (facts.running && facts.url && facts.ready === false && (facts.elapsedMs ?? 0) > 45_000 && !issues.length) {
    issues.push({
      id: 'not-responding',
      severity: 'warning',
      title: 'La vista previa no responde',
      detail: `El proceso sigue activo pero ${facts.url} no acepta conexiones. Puede seguir compilando, estar escuchando en otra dirección o haber fallado sin terminar.`,
      fixes: aiFixes(facts, `${facts.url} no responde`),
    });
  }
  if (facts.running && !facts.url && (facts.elapsedMs ?? 0) > 60_000 && !issues.length) {
    issues.push({
      id: 'no-url',
      severity: 'warning',
      title: 'No se detectó la URL del servidor',
      detail: 'El script no imprimió una dirección local (http://localhost:…). Si es un servidor, escribe la URL a mano; si no, elige el script de desarrollo correcto.',
      fixes: [],
    });
  }
  return issues;
}

/**
 * Argumentos para cambiar de puerto según la herramienta del script.
 * Si no se reconoce, se usa la variable de entorno PORT.
 */
export function portArgs(command: string | undefined, port: number): { args: string[]; env: Record<string, string> } {
  const cmd = command ?? '';
  if (/\bng\s+serve\b|\bvite\b|\bnext\s+dev\b|\bnuxt\b|\bastro\b|\bwebpack(?:-dev-server| serve)\b|\bionic\s+serve\b/.test(cmd)) {
    return { args: ['--', '--port', String(port)], env: { PORT: String(port) } };
  }
  return { args: [], env: { PORT: String(port) } };
}

/** Carpetas que la compilación genera y vuelve a crear: borrarlas no pierde nada. */
const GENERATED_DIR = /^(?:dist|build|out|\.angular|\.next|\.nuxt|\.output|\.svelte-kit|coverage|\.turbo|\.cache)$/;

const shq = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;

/**
 * Comandos para la terminal según la línea del error (nunca se ejecutan solos).
 *
 * Un EACCES al borrar o renombrar dentro de una carpeta generada (dist, build, .angular…) casi
 * siempre es un archivo que quedó de otro usuario (una compilación con sudo o en un contenedor),
 * bloqueado (chflags uchg) o con una ACL que niega borrar: `chown` solo no lo arregla. Como la
 * carpeta se regenera al compilar, lo más seguro es borrarla con permiso de administrador.
 */
export function permissionTerminalFixes(line: string, platform: NodeJS.Platform = process.platform): RunFix[] {
  if (/[\\/]\.npm\b|_cacache|npm-cache/i.test(line)) {
    return [{ kind: 'terminal', label: 'Reparar la caché de npm en la terminal (administrador)', command: 'sudo chown -R "$(whoami)" ~/.npm', admin: true }];
  }
  if (/listen\s+EACCES|bind EACCES|:(?:[1-9]\d{0,2}|10[01]\d|102[0-3])\b/i.test(line) && /listen|bind|port/i.test(line)) {
    return [{ kind: 'terminal', label: 'Ver qué usa el puerto en la terminal', command: 'lsof -nP -iTCP -sTCP:LISTEN' }];
  }
  const path = /['"]((?:\/|[A-Za-z]:\\)[^'"]+)['"]/.exec(line)?.[1];
  if (!path) return [{ kind: 'terminal', label: 'Abrir la terminal para resolverlo' }];
  const windows = platform === 'win32';
  if (windows) return [{ kind: 'terminal', label: 'Revisar los permisos en la terminal', command: `icacls "${path.replace(/"/g, '')}"` }];

  const mac = platform === 'darwin';
  const parts = path.split('/');
  const genAt = parts.findIndex((p, i) => i > 0 && GENERATED_DIR.test(p));
  const fixes: RunFix[] = [];
  if (genAt > 0) {
    const dir = parts.slice(0, genAt + 1).join('/');
    const name = parts[genAt];
    fixes.push({
      kind: 'terminal',
      label: `Borrar la carpeta generada «${name}» (se vuelve a crear al compilar; pide tu contraseña)`,
      command: mac ? `sudo chflags -R nouchg ${shq(dir)} && sudo rm -rf ${shq(dir)}` : `sudo rm -rf ${shq(dir)}`,
      admin: true,
    });
  } else {
    // Borrar o renombrar depende de la carpeta que lo contiene; leer o escribir, del propio archivo.
    const target = /\b(?:unlink|rmdir|rename)\b/i.test(line) && parts.length > 2 ? parts.slice(0, -1).join('/') : path;
    fixes.push({
      kind: 'terminal',
      label: 'Devolverte el permiso sobre estos archivos (pide tu contraseña)',
      command: mac
        ? `sudo chflags -R nouchg ${shq(target)} && sudo chmod -RN ${shq(target)} && sudo chown -R "$(whoami)" ${shq(target)} && chmod -R u+rwX ${shq(target)}`
        : `sudo chown -R "$(whoami)" ${shq(target)} && chmod -R u+rwX ${shq(target)}`,
      admin: true,
    });
  }
  fixes.push({ kind: 'terminal', label: 'Ver quién es el dueño y los bloqueos', command: mac ? `ls -leO ${shq(path)}` : `ls -la ${shq(path)}` });
  return fixes;
}

/** Compatibilidad: la primera solución propuesta. */
export function permissionTerminalFix(line: string): RunFix {
  return permissionTerminalFixes(line)[0]!;
}

/**
 * Dependencias declaradas en package.json (raíz y workspaces) que no están en node_modules.
 * npm instala los workspaces en el node_modules de la raíz; si falta alguna, «npm install» la trae.
 */
/**
 * Dependencias declaradas que no están instaladas. `stop`: raíz del proyecto; se buscan
 * también en los node_modules de las carpetas superiores (workspaces que elevan paquetes).
 */
export function missingDependencies(root: string, max = 40, stop: string = root): string[] {
  const read = (file: string): { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; workspaces?: string[] | { packages?: string[] } } | undefined => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as never;
    } catch {
      return undefined;
    }
  };
  const rootPkg = read(join(root, 'package.json'));
  if (!rootPkg) return [];
  const ws = Array.isArray(rootPkg.workspaces) ? rootPkg.workspaces : (rootPkg.workspaces?.packages ?? []);
  const dirs = ['.', ...ws.filter((w) => !w.includes('*'))];
  const out: string[] = [];
  for (const d of dirs) {
    const pkg = d === '.' ? rootPkg : read(join(root, d, 'package.json'));
    if (!pkg) continue;
    for (const name of Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) })) {
      if (!PKG_NAME.test(name)) continue;
      const here = existsSync(join(root, 'node_modules', name)) || existsSync(join(root, d, 'node_modules', name)) || depInstalledUp(join(root, d), stop, name);
      if (!here && !out.includes(name)) out.push(name);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** Mayor de un rango semver sencillo (^5.1.1 → 5, ~6.0.2 → 6, >=4.8 → undefined). */
function majorOf(range: string): number | undefined {
  const m = /^\s*[\^~]?v?(\d+)(?:\.|$)/.exec(range);
  return m ? Number(m[1]) : undefined;
}

/**
 * Dependencias declaradas en varias partes del monorepo con versiones mayores distintas
 * (p. ej. vitest ^5 en la web y ^4 en la API): npm intenta instalarlas juntas y falla.
 */
export function versionConflicts(root: string): VersionConflict[] {
  const read = (file: string): { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; workspaces?: string[] | { packages?: string[] } } | undefined => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as never;
    } catch {
      return undefined;
    }
  };
  const rootPkg = read(join(root, 'package.json'));
  if (!rootPkg) return [];
  const ws = Array.isArray(rootPkg.workspaces) ? rootPkg.workspaces : (rootPkg.workspaces?.packages ?? []);
  if (!ws.length) return [];
  const seen = new Map<string, { where: string; range: string }[]>();
  for (const d of ['.', ...ws.filter((w) => !w.includes('*'))]) {
    const pkg = d === '.' ? rootPkg : read(join(root, d, 'package.json'));
    for (const [name, range] of Object.entries({ ...(pkg?.devDependencies ?? {}), ...(pkg?.dependencies ?? {}) })) {
      if (!PKG_NAME.test(name) || typeof range !== 'string' || majorOf(range) === undefined) continue;
      seen.set(name, [...(seen.get(name) ?? []), { where: d, range }]);
    }
  }
  return [...seen]
    .filter(([, specs]) => new Set(specs.map((x) => majorOf(x.range))).size > 1)
    .map(([name, specs]) => ({ name, specs }));
}
