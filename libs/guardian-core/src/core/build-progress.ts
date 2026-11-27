import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { BuildPhaseDto, BuildProgressDto } from '@guardian/contracts';
import { architectureStatus, webPorts, type ArchitectureCheck } from './architecture.js';
import { AuditLog } from './audit.js';
import { auditFile } from './config.js';
import { loadDesign } from './design.js';
import { buildHistoryTimeline } from './history-timeline.js';
import { functionalPhases } from './build-functional.js';
import { compileErrorsTask, compileStatus, isVerifying, readCompileReport } from './verify.js';
import { angularWiring } from './wiring.js';
import { installedSkillStatus } from './skills.js';

/**
 * Construcción de una app nueva, paso a paso. Mientras la arquitectura está en modo
 * «nueva» y la base no está completa, Guardian muestra en qué fase va la app
 * (estructura → arquitectura y datos → backend → base de datos → diseño → web → pantallas)
 * y cuál es el siguiente paso, en lugar de los controles de producción.
 */

const DB_CHECKS = new Set(['esquema', 'montos', 'fechas', 'indices', 'rls', 'vistas', 'libro', 'cargos', 'particiones', 'auditoria', 'migraciones']);
const API_CHECKS = new Set(['helmet', 'validacion', 'cors', 'config', 'throttler', 'errores', 'health', 'modulos']);
const WEB_CHECKS = new Set(['zoneless', 'strict', 'estructura', 'rutas-diferidas', 'interceptor', 'csp']);

const STANDARDS: Record<string, string> = {
  compila: 'Cada parte compila sin errores con el compilador del proyecto (ngc con plantillas estrictas en Angular, tsc en la API). Lo que no compila no cuenta como avance.',
  estructura: 'CLIs oficiales (Angular zoneless, Nest strict) y dependencias de seguridad, cada comando con tu permiso.',
  arquitectura: 'docs/arquitectura.md con módulos por dominio, modelo relacional (diagrama ER) e índices por consulta.',
  backend: 'NestJS por módulos de dominio, DTOs validados, Helmet, CORS con lista blanca, límite de peticiones, configuración validada y errores sin trazas.',
  datos: 'PostgreSQL relacional: claves identity + uuid público, montos numeric, timestamptz, FKs indexadas, migraciones versionadas.',
  diseno: 'Tokens del diseño (colores, tipografía, forma) como variables CSS y tema claro/oscuro.',
  web: 'Angular 22: standalone, zoneless, Signals, OnPush, Signal Forms y httpResource, TypeScript estricto, rutas diferidas, interceptor HTTP y CSP.',
  pantallas: 'Cada pantalla sigue su carpeta .guardian/design/pantalla-*/ y cita la referencia usada.',
  empaquetado: 'Builds reproducibles: web, API, Android/iOS con Capacitor y escritorio con Electron (firma y certificados como secretos del CI).',
  produccion: 'Controles de producción: secretos, TLS, cabeceras, pruebas, migraciones y despliegue.',
};

const ACTION: Record<string, string> = {
  compila: 'Corrigiendo errores de compilación',
  estructura: 'Creando la estructura del proyecto',
  arquitectura: 'Diseñando la arquitectura y la base de datos',
  backend: 'Creando el backend',
  datos: 'Creando la base de datos',
  diseno: 'Aplicando el diseño',
  web: 'Creando la web',
  pantallas: 'Construyendo las pantallas',
  empaquetado: 'Preparando los builds de producción',
  produccion: 'Preparando el pase a producción',
};

function readJson(file: string): { scripts?: Record<string, string> } | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as { scripts?: Record<string, string> };
  } catch {
    return undefined;
  }
}

const kindOf = (c: ArchitectureCheck) => c.id.split(':').pop() ?? '';

/** Archivos de código de la web (para saber qué pantallas ya existen). Acotado. */
function webSources(root: string, webPath: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 8 || out.length > 600 || !existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (name.startsWith('.') || name === 'node_modules' || name === 'dist') continue;
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full, depth + 1);
      else if (/\.(ts|html)$/.test(name) && st.size < 400_000) out.push(readFileSync(full, 'utf8'));
    }
  };
  walk(join(root, webPath, 'src'), 0);
  return out;
}

export function buildProgress(root: string): BuildProgressDto {
  const st = architectureStatus(root);
  const cfg = st.config;
  if (!cfg || cfg.mode !== 'nueva') return { active: false, phases: [], percent: 100 };

  const phases: BuildPhaseDto[] = [];
  const checksOf = (set: Set<string>, partKind?: string) =>
    st.checks.filter((c) => set.has(kindOf(c)) && (!partKind || cfg.parts.find((p) => p.name === c.part)?.kind === partKind));
  const fromChecks = (id: string, title: string, list: ArchitectureCheck[]): BuildPhaseDto | undefined => {
    if (!list.length) return undefined;
    const pend = list.filter((c) => c.status === 'pendiente').length;
    const done = list.filter((c) => c.status === 'pass').length;
    const failing = list.filter((c) => c.status === 'fail');
    return {
      id,
      title,
      action: ACTION[id]!,
      standards: STANDARDS[id]!,
      validated: [],
      done,
      total: list.length,
      status: pend === list.length ? 'pendiente' : failing.length || pend ? 'en-curso' : 'hecho',
      items: list.map((c) => ({ title: c.title, done: c.status === 'pass', waiting: c.status === 'pendiente' })),
      next: failing[0] ? { title: `${c0(failing[0].part)}${failing[0].title}`, kind: 'ia', task: failing[0].fix } : undefined,
    };
  };
  const c0 = (part: string) => (part ? `${part}: ` : '');

  // 1. Estructura (comandos de las CLIs)
  const cli = st.plan.filter((p) => p.kind === 'terminal');
  if (cli.length) {
    const next = cli.find((p) => !p.done);
    phases.push({
      id: 'estructura',
      title: 'Estructura del proyecto',
      action: ACTION['estructura']!,
      standards: STANDARDS['estructura']!,
      validated: [],
      done: cli.filter((p) => p.done).length,
      total: cli.length,
      status: cli.every((p) => p.done) ? 'hecho' : cli.some((p) => p.done) ? 'en-curso' : 'pendiente',
      items: cli.map((p) => ({ title: p.title, done: p.done })),
      next: next ? { title: next.title, kind: 'terminal', command: next.command } : undefined,
    });
  }

  // 2. Arquitectura y datos (documento de diseño)
  const design = st.plan.find((p) => p.id === 'diseno');
  if (design) {
    phases.push({
      id: 'arquitectura',
      title: 'Arquitectura y modelo de datos',
      action: ACTION['arquitectura']!,
      standards: STANDARDS['arquitectura']!,
      validated: [],
      done: design.done ? 1 : 0,
      total: 1,
      status: design.done ? 'hecho' : 'pendiente',
      items: [{ title: 'docs/arquitectura.md (módulos, diagrama ER, índices)', done: design.done }],
      next: design.done ? undefined : { title: design.title, kind: 'ia', task: design.task },
    });
  }

  // 2b. Compila: verificación REAL (ngc/tsc). Sin esto, el texto de los archivos no basta.
  // Las partes que aún no existen (sin carpeta o tsconfig) las cubre la fase de estructura.
  const compile = compileStatus(root).filter((c) => !(c.status === 'skipped' && /no tiene tsconfig|No existe la carpeta/.test(c.result?.reason ?? '')));
  const brokenParts = new Set(compile.filter((c) => c.status === 'error').map((c) => c.kind));
  if (compile.length) {
    const failing = compile.filter((c) => c.status === 'error').map((c) => c.result!);
    const fixTask = failing.length
      ? [
          '# Compilación: corregir los errores',
          '',
          'Guardian compiló el proyecto con su propio compilador y estos son los errores. Mientras existan, nada de lo escrito cuenta como avance y la app no arranca.',
          'Corrige TODOS los errores de los archivos listados (y crea lo que falte si un import apunta a un archivo inexistente). No agregues funcionalidad nueva en esta tarea.',
          '',
          compileErrorsTask(failing),
        ].join('\n')
      : undefined;
    phases.push({
      id: 'compila',
      title: 'El código compila',
      action: ACTION['compila']!,
      standards: STANDARDS['compila']!,
      validated: [],
      done: compile.filter((c) => c.status === 'ok' && !c.stale).length,
      total: compile.length,
      // Mientras se verifica no se detiene el plan; sí con errores o sin dependencias.
      status: compile.some((c) => c.status === 'error' || c.status === 'skipped') ? 'en-curso' : 'hecho',
      items: compile.map((c) => ({
        title:
          c.status === 'ok'
            ? `${c.path} compila${c.stale ? ' (cambió: verificando…)' : ''}`
            : c.status === 'error'
              ? `${c.path}: ${c.result!.errorCount} error(es) de compilación`
              : c.status === 'skipped'
                ? `${c.path}: no se pudo verificar (${c.result?.reason ?? 'sin compilador'})`
                : `${c.path}: sin verificar todavía`,
        done: c.status === 'ok' && !c.stale,
        waiting: c.status === 'sin-verificar' || c.stale,
      })),
      next: fixTask
        ? { title: `Corregir ${failing.reduce((n, r) => n + r.errorCount, 0)} error(es) de compilación`, kind: 'ia', task: fixTask }
        : compile.some((c) => c.status === 'skipped' && /npm install/.test(c.result?.reason ?? ''))
          ? { title: 'Instalar las dependencias para poder compilar', kind: 'terminal', command: 'npm install' }
          : undefined,
    });
  }

  // 3. Backend, 4. Base de datos
  const api = fromChecks('backend', 'Backend (API NestJS)', checksOf(API_CHECKS, 'nestjs'));
  if (api) phases.push(api);
  const db = fromChecks('datos', 'Base de datos (PostgreSQL)', checksOf(DB_CHECKS).filter((c) => kindOf(c) !== 'documento'));
  if (db) phases.push(db);

  // 4b. Lo funcional, verificado en el código: base conectada, login y módulos del negocio.
  const functional = functionalPhases(root, cfg);
  const take = (id: string) => functional.find((p) => p.id === id);
  const conexion = take('conexion');
  if (conexion) phases.push(conexion);
  // Con skills instalados, cada skill es una fase (pasos verificados por facción en el código)
  // y reemplaza las fases genéricas de autenticación y módulos.
  const skills = installedSkillStatus(root, cfg);
  if (skills.length) {
    for (const sk of skills) {
      const nextStep = sk.steps.find((st) => st.status !== 'hecho');
      phases.push({
        id: `skill:${sk.id}`,
        title: sk.title,
        action: `Construyendo: ${sk.title}${nextStep ? ` · ${nextStep.title}` : ''}`,
        standards: sk.summary,
        validated: [],
        done: sk.done,
        total: sk.total,
        status: sk.done === sk.total ? 'hecho' : sk.steps.some((st) => st.status !== 'pendiente') ? 'en-curso' : 'pendiente',
        items: sk.steps.map((st) => ({ title: `${st.title}${st.facciones.length > 1 ? ` · ${st.facciones.map((f) => f.id).join(', ')}` : ''}`, done: st.status === 'hecho', waiting: st.status === 'pendiente' })),
        next: nextStep ? { title: `${sk.title}: ${nextStep.title}`, kind: 'ia', task: nextStep.task } : undefined,
      });
    }
  } else {
    for (const id of ['autenticacion', 'modulos']) {
      const ph = take(id);
      if (ph) phases.push(ph);
    }
  }

  // 5. Diseño visual
  const applyDesign = st.plan.find((p) => p.id === 'aplicar-diseno');
  if (applyDesign) {
    phases.push({
      id: 'diseno',
      title: 'Diseño visual',
      action: ACTION['diseno']!,
      standards: STANDARDS['diseno']!,
      validated: [],
      done: applyDesign.done ? 1 : 0,
      total: 1,
      status: applyDesign.done ? 'hecho' : 'pendiente',
      items: [{ title: 'Tokens, tipografía y tema en el código', done: applyDesign.done }],
      next: applyDesign.done ? undefined : { title: applyDesign.title, kind: 'ia', task: applyDesign.task },
    });
  }

  // 6. Web
  const web = fromChecks('web', 'Web (Angular)', checksOf(WEB_CHECKS, 'angular'));
  if (web) phases.push(web);
  const appWeb = take('app-web');
  if (appWeb) {
    // Se construye con el encargo de diseño (estructura, componentes y pantalla principal).
    if (appWeb.status !== 'hecho' && applyDesign) appWeb.next = { title: 'Construir la app con el diseño', kind: 'ia', task: applyDesign.task };
    phases.push(appWeb);
  }

  // 7. Pantallas del diseño
  const webPart = cfg.parts.find((p) => p.kind === 'angular');
  const screens = (loadDesign(root)?.components ?? []).filter((c) => c.kind.startsWith('pantalla-'));
  if (webPart && screens.length) {
    // Una pantalla cuenta solo si su componente está en las rutas (si no, no se puede ver).
    const routed = cfg.parts.filter((p) => p.kind === 'angular').flatMap((p) => [...angularWiring(root, p.path).routed]);
    const sources = routed.map((f) => {
      try {
        const ts = readFileSync(join(root, f), 'utf8');
        const html = existsSync(join(root, f.replace(/\.ts$/, '.html'))) ? readFileSync(join(root, f.replace(/\.ts$/, '.html')), 'utf8') : '';
        return `${ts}\n${html}`;
      } catch {
        return '';
      }
    });
    void webSources;
    const items = screens.map((s) => {
      const built = sources.some((src) => s.detect.some((d) => new RegExp(d, 'i').test(src)));
      return { title: s.title.replace(/^Pantalla: /, ''), done: built, folder: s.folder };
    });
    const next = items.find((i) => !i.done);
    phases.push({
      id: 'pantallas',
      title: 'Pantallas',
      action: ACTION['pantallas']!,
      standards: STANDARDS['pantallas']!,
      validated: [],
      done: items.filter((i) => i.done).length,
      total: items.length,
      status: items.every((i) => i.done) ? 'hecho' : items.some((i) => i.done) ? 'en-curso' : 'pendiente',
      items: items.map(({ title, done }) => ({ title, done })),
      next: next
        ? {
            title: `Pantalla: ${next.title}`,
            kind: 'ia',
            task: `# Pantalla: ${next.title}\n\nConstruye la pantalla «${next.title}» siguiendo .guardian/design/${next.folder}/ (descripción e imágenes) y los tokens del diseño. Responsive (móvil primero), accesible y con sus estados (esqueletos de carga con app-skeleton mientras llegan los datos, vacío, error). Declara la referencia usada en designReferences.`,
          }
        : undefined,
    });
  }

  // 8. Empaquetado (builds para producción)
  const pkg = readJson(join(root, 'package.json'));
  const scripts = (pkg?.scripts ?? {}) as Record<string, string>;
  const mobile = cfg.parts.find((p) => p.kind === 'capacitor');
  const desk = cfg.parts.find((p) => p.kind === 'electron');
  const pkgItems: { title: string; done: boolean; command?: string }[] = [];
  // Un dist viejo no cuenta si el código actual no compila.
  if (scripts['build:web']) pkgItems.push({ title: 'Build de la web (npm run build:web)', done: existsSync(join(root, webPart?.path ?? 'apps/web', 'dist')) && !brokenParts.has('angular') });
  if (scripts['build:api']) pkgItems.push({ title: 'Build de la API (npm run build:api)', done: existsSync(join(root, cfg.parts.find((p) => p.kind === 'nestjs')!.path, 'dist')) && !brokenParts.has('nestjs') });
  if (mobile) {
    pkgItems.push({ title: 'Proyecto Android (Capacitor)', done: existsSync(join(root, mobile.path, 'android')), command: st.plan.find((p) => p.id === `${mobile.name}:plataformas`)?.command });
    pkgItems.push({ title: 'Proyecto iOS (Capacitor)', done: existsSync(join(root, mobile.path, 'ios')), command: st.plan.find((p) => p.id === `${mobile.name}:plataformas`)?.command });
  }
  if (desk) pkgItems.push({ title: 'Instaladores de escritorio (electron-builder)', done: existsSync(join(root, 'release', 'desktop')), command: 'npm run build:desktop' });
  if (pkgItems.length) {
    const nextPkg = pkgItems.find((i) => !i.done);
    const cmd = nextPkg?.command ?? (nextPkg ? (nextPkg.title.includes('web') ? 'npm run build:web' : 'npm run build:api') : undefined);
    phases.push({
      id: 'empaquetado',
      title: 'Empaquetado para producción',
      action: ACTION['empaquetado']!,
      standards: STANDARDS['empaquetado']!,
      validated: [],
      done: pkgItems.filter((i) => i.done).length,
      total: pkgItems.length,
      status: pkgItems.every((i) => i.done) ? 'hecho' : 'pendiente',
      items: pkgItems.map(({ title, done }) => ({ title, done })),
      next: nextPkg && cmd ? { title: nextPkg.title, kind: 'terminal', command: cmd } : undefined,
    });
  }

  // Qué validó Guardian en cada fase: tareas aplicadas o por decidir, con sus archivos y controles.
  try {
    const apiPath = cfg.parts.find((p) => p.kind === 'nestjs')?.path;
    const webPath = webPart?.path;
    const phaseOf = (file: string): string => {
      if (apiPath && file.startsWith(`${apiPath}/`)) {
        if (/\/(database|drizzle|migrations)\/|\.sql$|schema\.ts$/.test(file)) return phases.some((p) => p.id === 'conexion') ? 'conexion' : 'datos';
        if (/\/modules\/auth\//.test(file)) return 'autenticacion';
        if (/\/modules\//.test(file)) return 'modulos';
        return 'backend';
      }
      if (webPath && file.startsWith(`${webPath}/`)) {
        if (/\/styles\/|styles\.s?css$|tokens\./.test(file)) return 'diseno';
        if (/\/(features|pages|pantallas|screens)\//.test(file)) return phases.some((p) => p.id === 'pantallas') ? 'pantallas' : 'modulos';
        if (/\/(layout|shell)\/|app\.(html|routes\.ts)$/.test(file)) return 'app-web';
        if (/\/(android|ios)\//.test(file)) return 'empaquetado';
        return 'web';
      }
      if (file.startsWith('apps/desktop/')) return 'empaquetado';
      if (file.startsWith('libs/contracts/')) return 'backend';
      return 'arquitectura';
    };
    const timeline = buildHistoryTimeline(new AuditLog(auditFile(root)).readAll(), [], []);
    for (const t of timeline.tasks) {
      if (!t.files.length || !['applied', 'pending', 'approved'].includes(String(t.outcome))) continue;
      const byPhase = new Map<string, string[]>();
      for (const f of t.files) byPhase.set(phaseOf(f.file), [...(byPhase.get(phaseOf(f.file)) ?? []), f.file]);
      for (const [ph, files] of byPhase) {
        const phase = phases.find((p) => p.id === ph);
        if (!phase || phase.validated.length >= 6) continue;
        phase.validated.push({
          taskId: t.taskId,
          title: t.title,
          outcome: String(t.outcome),
          at: t.at,
          files: files.slice(0, 8),
          controlsOk: t.controls.filter((c) => c.status === 'cumple').length,
          controlsTotal: t.controls.length,
          designRefs: t.context.designRefs.slice(0, 6),
          retries: t.rejected.length,
        });
      }
    }
  } catch {
    /* sin auditoría todavía */
  }

  // Lo que no compila no cuenta: si la API o una web no compilan, sus fases no suman avance.
  const API_PHASES = new Set(['backend', 'datos', 'conexion', 'autenticacion', 'modulos']);
  const WEB_PHASES = new Set(['web', 'app-web', 'pantallas', 'diseno']);
  for (const p of phases) {
    const blocked = (brokenParts.has('nestjs') && (API_PHASES.has(p.id) || p.id.startsWith('skill:'))) || ((brokenParts.has('angular') || brokenParts.has('contracts')) && (WEB_PHASES.has(p.id) || p.id.startsWith('skill:')));
    if (!blocked || p.done === 0) continue;
    p.items = p.items.map((i) => (i.done ? { ...i, title: `${i.title} (escrito, pero no compila)`, done: false } : i));
    p.done = 0;
    p.status = 'pendiente';
  }

  // Fase actual: la primera sin terminar. Una fase cuya base aún no existe espera a la anterior.
  // Avance honesto: 40 % la base técnica (estructura, configuración, compilación) y 60 % la app
  // que funciona (base conectada, cuentas, módulos del negocio y pantallas que se pueden ver).
  const isApp = (id: string) => ['conexion', 'autenticacion', 'modulos', 'app-web', 'pantallas'].includes(id) || id.startsWith('skill:');
  const sum = (list: BuildPhaseDto[]) => list.reduce((a, p) => ({ done: a.done + p.done, total: a.total + p.total }), { done: 0, total: 0 });
  const appSum = sum(phases.filter((p) => isApp(p.id)));
  const baseSum = sum(phases.filter((p) => !isApp(p.id)));
  const appPercent = appSum.total ? Math.round((appSum.done / appSum.total) * 100) : 100;
  const basePercent = baseSum.total ? Math.round((baseSum.done / baseSum.total) * 100) : 100;
  const total = phases.reduce((n, p) => n + p.total, 0);
  const done = phases.reduce((n, p) => n + p.done, 0);
  const current = phases.find((p) => p.status !== 'hecho');
  // Se trabaja de a una fase: la primera sin terminar; las demás esperan su turno.
  for (const p of phases) if (p.status !== 'hecho') p.status = p === current ? 'en-curso' : 'pendiente';
  return {
    active: !!current,
    phases,
    current: current?.id,
    action: current?.action,
    next: current?.next,
    percent: total ? (appSum.total ? Math.round(basePercent * 0.4 + appPercent * 0.6) : Math.round((done / total) * 100)) : 100,
    appPercent,
    basePercent,
    compile: {
      at: readCompileReport(root)?.at,
      running: isVerifying(root),
      parts: compile.map((c) => ({ path: c.path, name: c.name, kind: c.kind, status: c.status, stale: c.stale, errorCount: c.result?.errorCount ?? 0, tool: c.result?.tool, reason: c.result?.reason, errors: (c.result?.errors ?? []).slice(0, 40).map((e) => ({ file: e.file, line: e.line, code: e.code, message: e.message })) })),
    },
    run: scripts['dev']
      ? {
          script: 'dev',
          web: webPart ? 'http://localhost:4200' : undefined,
          api: cfg.parts.some((p) => p.kind === 'nestjs') ? 'http://localhost:3000/health' : undefined,
          // Una web por facción: cada una en su puerto.
          ...(cfg.facciones?.length ? { webs: webPorts(cfg.parts).map((w) => ({ name: cfg.facciones!.find((f) => f.web === w.part.path)?.id ?? w.tag, url: `http://localhost:${w.port}` })) } : {}),
        }
      : undefined,
  };
}
