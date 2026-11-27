#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseVaultRef, readKeychainSecret } from '../adapters/keychain.js';
import { createProvider } from '../adapters/providers.js';
import { ApplyBlockedError, applyProposal, rollbackProposal } from '../core/apply.js';
import { AuditLog } from '../core/audit.js';
import { decide, listPending, submitExternalProposal, taskBrief, validateProposalText } from '../core/pipeline.js';
import { serveMcp } from '../mcp/server.js';
import { auditFile, loadProject } from '../core/config.js';
import { scanFile } from '../core/file-scan.js';
import { checkProduction } from '../core/production.js';
import { BenchmarkError, importK6Summary, runBenchmark, setBaseline, type BenchmarkResult } from '../core/benchmark.js';
import { buildStrategicReport, renderReportMarkdown } from '../core/history.js';
import type { Violation } from '../core/types.js';
import { checkSsl } from '../core/ssl.js';
import { initProject } from '../core/init.js';
import { assessProject } from '../core/assess.js';
import { restoreGuardianVersion, snapshotGuardian, versionStatus } from '../core/versions.js';
import { createGateway } from '../gateway/server.js';

const HELP = `guardian — control de todo lo que propone la IA

Uso:
  guardian init           [--project <dir>]   Prepara un proyecto existente (solo crea .guardian/)
  guardian assess         [--project <dir>]   Diagnóstico de adecuación de TODO el código existente
  guardian version        [--project <dir>]   Versión de la configuración de Guardian (y cambios sin guardar)
  guardian version save   [--project <dir>] [--note "..."]   Guarda una nueva versión
  guardian version restore <x.y.z> [--project <dir>]
  guardian serve          [--project <dir>]   Inicia el gateway local
  guardian mcp            [--project <dir>]   Servidor MCP (stdio) para Claude Code, VS Code, Cursor…
  guardian brief "<tarea>" [--project <dir>] [archivos...]   Instrucciones de Guardian para un agente externo
  guardian check-proposal [--project <dir>] [--task "..."] [archivo.json|-]   Revisa una propuesta (no deja rastro)
  guardian propose        [--project <dir>] --task "..." [--source x] [archivo.json|-]   La revisa y, si pasa, queda pendiente de tu aprobación
  guardian run            [--project <dir>] -- <comando>   Ejecuta con secretos del Keychain (sin .env)
  guardian check-staged   [--project <dir>]   Verifica los archivos en stage (pre-commit)
  guardian check-files    [--project <dir>] <archivos...>
  guardian pending        [--project <dir>]   Propuestas esperando tu decisión
  guardian approve <id>   [--project <dir>] [--note "..."]
  guardian reject  <id>   [--project <dir>] [--note "..."]
  guardian apply   <id>   [--project <dir>] [--commit]   Escribe una propuesta aprobada (con respaldo)
  guardian rollback <id>  [--project <dir>] [--force]    Deshace una propuesta aplicada
  guardian policy         [--project <dir>]   Muestra la política y los controles activos
  guardian history        [--project <dir>]   Historial estratégico en Markdown
  guardian ssl-check <dominio[:puerto]>...      Reglas SSL: TLS 1.2+/1.3, certificado, vencimiento, HSTS
  guardian audit-verify   [--project <dir>]   Verifica la cadena de hashes de la auditoría
  guardian audit-repair   [--project <dir>]   Re-enlaza la cadena rota por escrituras concurrentes (nunca contenido alterado)
  guardian release-check  [--project <dir>]   Pase a producción: falla si algún control no se cumple
  guardian benchmark      [--project <dir>]   Benchmark confiable según .guardian/benchmark.yaml (falla si no vale o no cumple)
    benchmark import <resumen-k6.json>        Importa un resumen de k6 (--summary-export) y lo juzga igual
    benchmark baseline <id>                   Fija una corrida válida como línea base
`;

declare const __GUARDIAN_VERSION__: string | undefined;

/** Versión: la fija el empaquetado (un solo archivo) o se lee del package.json en desarrollo. */
function cliVersion(): string {
  if (typeof __GUARDIAN_VERSION__ === 'string') return __GUARDIAN_VERSION__;
  try {
    return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
  } catch {
    return '0.0.0';
  }
}

interface Args {
  cmd?: string;
  project: string;
  rest: string[];
  passthrough: string[];
  note?: string;
  commit: boolean;
  force: boolean;
  json: boolean;
  task?: string;
  source?: string;
}

function parseArgs(argv: string[]): Args {
  const dd = argv.indexOf('--');
  const head = dd === -1 ? argv : argv.slice(0, dd);
  const passthrough = dd === -1 ? [] : argv.slice(dd + 1);
  let project = process.cwd();
  let note: string | undefined;
  let commit = false;
  let force = false;
  let json = false;
  let task: string | undefined;
  let source: string | undefined;
  const rest: string[] = [];
  for (let i = 1; i < head.length; i++) {
    const a = head[i] as string;
    if (a === '--project') project = head[++i] ?? project;
    else if (a === '--note') note = head[++i];
    else if (a === '--commit') commit = true;
    else if (a === '--force') force = true;
    else if (a === '--json') json = true;
    else if (a === '--task') task = head[++i];
    else if (a === '--source') source = head[++i];
    else rest.push(a);
  }
  return { cmd: head[0], project: resolve(project), rest, passthrough, note, commit, force, json, task, source };
}

function printViolations(vs: Violation[]): void {
  for (const v of vs) console.error(`  ✗ [${v.code}] ${v.file ?? ''}${v.line ? `:${v.line}` : ''} — ${v.message}`);
}

async function main(): Promise<number> {
  const { cmd, project: projectDir, rest, passthrough, note, commit, force, json, task, source } = parseArgs(process.argv.slice(2));
  const readInput = (arg?: string): string => (!arg || arg === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(arg), 'utf8'));

  switch (cmd) {
    case 'init': {
      const r = initProject(projectDir);
      if (!r.created) {
        console.log(`${r.root} ya tiene Guardian (.guardian/). No se cambió nada.`);
        return 0;
      }
      console.log(`Guardian listo en ${r.root}`);
      console.log(`  Pila detectada: ${r.stack.join(', ') || 'no identificada'}`);
      console.log('  Creado: .guardian/ (política de seguridad, configuración, plantillas de negocio, guías de reglas y diseño)');
      if (r.gitignoreUpdated) console.log('  .gitignore: añadidas las carpetas de registros de Guardian');
      console.log('  Tu código no se modificó. Siguiente paso: define tus reglas en .guardian/rules/ y, si quieres, tu diseño en .guardian/design/.');
      return 0;
    }

    case 'assess': {
      const project = loadProject(projectDir);
      const a = assessProject(project);
      console.log(`Adecuación: ${a.score}/100 · ${a.filesScanned} archivos · ${a.filesWithIssues} con hallazgos · ${a.findings} hallazgos${a.truncated ? ' (análisis parcial)' : ''}`);
      for (const g of a.groups.slice(0, 12)) console.log(`  · ${g.label}: ${g.count} en ${g.files.length} archivo(s)`);
      if (a.uncoveredFolders.length) console.log(`  Carpetas sin reglas de negocio: ${a.uncoveredFolders.map((f) => f.folder).join(', ')}`);
      console.log(`Reporte: ${a.reportPath}`);
      return 0;
    }

    case 'version': {
      const project = loadProject(projectDir);
      if (rest[0] === 'save') {
        const r = snapshotGuardian(project.root, { note });
        console.log(r.changed ? `Guardada la versión ${r.version} de Guardian.` : `Sin cambios: sigue la versión ${r.version}.`);
        return 0;
      }
      if (rest[0] === 'restore' && rest[1]) {
        const r = restoreGuardianVersion(project.root, rest[1]);
        console.log(`Restaurada ${rest[1]} (nueva versión ${r.version}).`);
        return 0;
      }
      const s = versionStatus(project.root);
      console.log(`Versión actual: ${s.current ?? 'ninguna'}${s.pendingChanges ? ' · hay cambios sin guardar (guardian version save)' : ''}`);
      for (const v of s.versions.slice(-10).reverse()) console.log(`  v${v.version}  ${v.createdAt.slice(0, 16).replace('T', ' ')}  ${v.note}`);
      return 0;
    }

    case 'serve': {
      const project = loadProject(projectDir);
      const p = project.config.provider;
      const token = await readKeychainSecret(p.keychainService, 'gateway_token');
      const keys = new Map<string, string>();
      const provider = createProvider({ id: p.name, model: p.model, baseUrl: p.baseUrl, maxTokens: p.maxTokens }, async (name) => {
        // El preset "anthropic" respeta keychainAccount de la config; el resto usa el nombre del preset.
        const account = p.name === 'anthropic' ? p.keychainAccount : name;
        if (!keys.has(account)) keys.set(account, await readKeychainSecret(p.keychainService, account));
        return keys.get(account)!;
      });
      const app = createGateway(project, provider, token);
      await app.listen({ host: project.config.server.host, port: project.config.server.port });
      return -1; // sigue corriendo
    }

    case 'mcp': {
      await serveMcp(projectDir, cliVersion());
      return 0;
    }

    case 'brief': {
      const [t, ...paths] = rest;
      if (!t) {
        console.error('Uso: guardian brief "<tarea>" [archivos...]');
        return 2;
      }
      const project = loadProject(projectDir);
      const files = paths.filter((f) => existsSync(resolve(project.root, f))).map((f) => ({ path: f, content: readFileSync(resolve(project.root, f), 'utf8') }));
      const b = taskBrief(project, t, files);
      console.log(json ? JSON.stringify(b, null, 2) : b.brief);
      return 0;
    }

    case 'check-proposal':
    case 'propose': {
      const project = loadProject(projectDir);
      const raw = readInput(rest[0]);
      if (cmd === 'propose') {
        if (!task) {
          console.error('Uso: guardian propose --task "..." [archivo.json|-]');
          return 2;
        }
        const r = submitExternalProposal(project, task, raw, source ?? 'cli');
        if (json) console.log(JSON.stringify(r, null, 2));
        else if (r.status === 'pending_approval') console.log(`Guardian aceptó la propuesta ${r.taskId}: queda pendiente de tu aprobación (guardian pending).`);
        else {
          console.error(`Guardian rechazó la propuesta (${r.violations.length} problema(s)):`);
          printViolations(r.violations);
        }
        return r.status === 'pending_approval' ? 0 : 1;
      }
      const c = validateProposalText(project, raw, task ?? '');
      const ok = c.violations.length === 0 && !!c.proposal;
      if (json) console.log(JSON.stringify({ ok, violations: c.violations, controls: c.controls, approvalLevel: c.approvalLevel, uncoveredFiles: c.uncoveredFiles }, null, 2));
      else if (ok) console.log(`Guardian: la propuesta cumple (${c.controls.length} control(es) revisados, aprobación ${c.approvalLevel === 'elevated' ? 'reforzada' : 'estándar'}).`);
      else {
        console.error(`Guardian: la propuesta no cumple (${c.violations.length} problema(s)):`);
        printViolations(c.violations);
      }
      return ok ? 0 : 1;
    }

    case 'run': {
      if (passthrough.length === 0) {
        console.error('Indica el comando después de "--". Ej: guardian run -- npm run dev');
        return 2;
      }
      const project = loadProject(projectDir);
      const mapFile = join(project.root, '.guardian', 'secrets.map');
      const env: NodeJS.ProcessEnv = { ...process.env };
      if (existsSync(mapFile)) {
        for (const raw of readFileSync(mapFile, 'utf8').split('\n')) {
          const line = raw.trim();
          if (!line || line.startsWith('#')) continue;
          const m = /^([A-Z_][A-Z0-9_]*)\s*=\s*(\S+)$/.exec(line);
          if (!m?.[1] || !m[2]) throw new Error(`Línea inválida en secrets.map: ${line}`);
          env[m[1]] = await readKeychainSecret(project.config.provider.keychainService, parseVaultRef(m[2]));
        }
      }
      const [bin, ...args] = passthrough as [string, ...string[]];
      const child = spawn(bin, args, { stdio: 'inherit', env, cwd: project.root });
      return await new Promise<number>((res) => child.on('exit', (code) => res(code ?? 1)));
    }

    case 'check-staged':
    case 'check-files': {
      const project = loadProject(projectDir);
      const files =
        cmd === 'check-files'
          ? rest
          : execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { cwd: project.root, encoding: 'utf8' })
              .split('\n')
              .filter(Boolean);
      const all: Violation[] = [];
      for (const f of files) {
        const content =
          cmd === 'check-files'
            ? readFileSync(resolve(project.root, f), 'utf8')
            : execFileSync('git', ['show', `:${f}`], { cwd: project.root, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
        const found = scanFile(f, content, project.policy, project.design);
        // Los archivos de Guardian (políticas, reglas) son tuyos: se revisan solo por secretos.
        all.push(...(f.startsWith('.guardian/') ? found.filter((v) => v.code === 'secreto-detectado') : found));
      }
      new AuditLog(auditFile(project.root)).append('commit.checked', 'git', { files, violations: all });
      if (all.length) {
        console.error(`Guardian bloqueó el commit (${all.length} problema(s)):`);
        printViolations(all);
        return 1;
      }
      console.log(`Guardian: ${files.length} archivo(s) verificados, sin problemas.`);
      return 0;
    }

    case 'pending': {
      const project = loadProject(projectDir);
      const list = listPending(project.root);
      if (list.length === 0) console.log('No hay propuestas pendientes.');
      for (const r of list) {
        console.log(`\n● ${r.taskId}  [aprobación ${r.approvalLevel === 'elevated' ? 'REFORZADA' : 'estándar'}]  ${r.createdAt}`);
        console.log(`  Tarea:    ${r.task}`);
        console.log(`  Plan:     ${r.proposal.plan}`);
        console.log(`  Impacto:  ${r.proposal.businessImpact}`);
        console.log(`  Reglas:   ${r.proposal.rulesAffected.join(', ') || 'ninguna'}`);
        for (const s of r.proposal.securityRisks) console.log(`  Riesgo:   ${s.risk} → ${s.mitigation}`);
        for (const c of r.proposal.changes) console.log(`  ${c.action.padEnd(7)} ${c.file} — ${c.explanation}`);
        if (r.uncoveredFiles.length) console.log(`  Fuera de reglas: ${r.uncoveredFiles.join(', ')}`);
      }
      return 0;
    }

    case 'approve':
    case 'reject': {
      const id = rest[0];
      if (!id) {
        console.error(`Uso: guardian ${cmd} <id> [--note "..."]`);
        return 2;
      }
      const project = loadProject(projectDir);
      decide(project.root, id, cmd === 'approve' ? 'approved' : 'rejected', note);
      console.log(cmd === 'approve' ? `Aprobada ${id}. Aplícala con: guardian apply ${id} --commit` : `Rechazada ${id}.`);
      return 0;
    }

    case 'apply':
    case 'rollback': {
      const id = rest[0];
      if (!id) {
        console.error(`Uso: guardian ${cmd} <id>`);
        return 2;
      }
      const project = loadProject(projectDir);
      try {
        if (cmd === 'apply') {
          const r = await applyProposal(project, id, { commit });
          console.log(`Aplicada ${id}: ${r.files.length} archivo(s)${r.commit ? `, commit ${r.commit.slice(0, 10)}` : ''}.`);
          for (const f of r.files) console.log(`  ✓ ${f}`);
          console.log(`Respaldo en ${r.backupDir}. Para deshacer: guardian rollback ${id}`);
        } else {
          const r = rollbackProposal(project, id, { force });
          console.log(`Revertida ${id}: ${r.files.join(', ')}`);
        }
        return 0;
      } catch (e) {
        if (e instanceof ApplyBlockedError) {
          console.error(`Guardian bloqueó la operación: ${e.message}`);
          printViolations(e.violations);
          return 1;
        }
        throw e;
      }
    }

    case 'policy': {
      const project = loadProject(projectDir);
      const pol = project.policy;
      console.log('Controles de seguridad (se revisan siempre):');
      for (const c of pol.securityControls) {
        const how = [c.always ? 'siempre' : '', c.triggers?.length ? 'detección automática' : '', c.appliesToPaths?.length ? `rutas ${c.appliesToPaths.join(', ')}` : '']
          .filter(Boolean)
          .join(' + ');
        console.log(`\n  ${c.id} — ${c.title}  [${how}]`);
        for (const q of c.requirements) console.log(`    · ${q}`);
        if (c.forbid?.length) console.log(`    Prohibidos: ${c.forbid.length} · Obligatorios al detectarse: ${c.requireWhenTriggered?.length ?? 0}`);
      }
      console.log(`\nArchivos prohibidos para la IA: ${pol.forbiddenPaths.join(', ')}`);
      console.log(`Aprobación reforzada: ${pol.approvalRequiredPaths.join(', ')}`);
      console.log(`Reglas de negocio: ${project.rules.map((r) => r.id).join(', ') || 'ninguna'}`);
      return 0;
    }

    case 'ssl-check': {
      if (rest.length === 0) {
        console.error('Uso: guardian ssl-check api.tudominio.com ide.tudominio.com');
        return 2;
      }
      let allOk = true;
      for (const target of rest) {
        const [host, p] = target.split(':');
        const r = await checkSsl({ host: host as string, port: p ? Number(p) : 443 });
        allOk &&= r.ok;
        console.log(`\n${r.ok ? '✓' : '✗'} ${r.host}:${r.port}  ${r.protocol ?? ''} ${r.cipher ?? ''}${r.daysLeft !== undefined ? `  vence en ${r.daysLeft} días` : ''}`);
        for (const c of r.checks) console.log(`  ${c.level === 'ok' ? '✓' : c.level === 'warn' ? '!' : '✗'} [${c.id}] ${c.message}`);
      }
      return allOk ? 0 : 1;
    }

    case 'history': {
      const project = loadProject(projectDir);
      const report = buildStrategicReport(new AuditLog(auditFile(project.root)).readAll(), project.rules, project.policy.securityControls);
      console.log(renderReportMarkdown(report));
      return 0;
    }

    case 'release-check': {
      const project = loadProject(projectDir);
      const r = checkProduction(project);
      const icon = { pass: '✓', fail: '✗', warn: '!', na: '·' } as const;
      console.log(`Pase a producción: ${r.ready ? 'LISTO' : 'BLOQUEADO'} (${r.score}/100)`);
      for (const c of r.checks) {
        console.log(`${icon[c.status]} ${c.id} — ${c.title}`);
        for (const e of c.evidence.slice(0, 4)) console.log(`    ${e}`);
      }
      return r.ready ? 0 : 1;
    }

    case 'benchmark': {
      const project = loadProject(projectDir);
      const print = (r: BenchmarkResult) => {
        const s = r.summary;
        console.log(`${r.passed ? '✓ APROBADO' : r.valid ? '✗ NO CUMPLE' : '! NO CONFIABLE'} · p95 ${s.p95Ms} ms · p99 ${s.p99Ms} ms · ${s.rps} req/s · errores ${(s.errorRate * 100).toFixed(2)} % · variación ${r.variancePct} %`);
        if (r.baseline) console.log(`  Línea base: p95 ${r.baseline.p95Ms} ms (${r.baseline.deltaP95Pct >= 0 ? '+' : ''}${r.baseline.deltaP95Pct} %)`);
        for (const i of r.issues) console.log(`  [${i.level}] ${i.message}`);
        console.log(`  id ${r.id}`);
      };
      try {
        const [sub, arg] = rest;
        if (sub === 'baseline') {
          const r = setBaseline(project.root, arg ?? '');
          console.log(`Línea base: ${r.id} (${r.at})`);
          return 0;
        }
        if (sub === 'import') {
          const r = importK6Summary(project, readFileSync(resolve(arg ?? ''), 'utf8'));
          print(r);
          return r.passed ? 0 : 1;
        }
        const r = await runBenchmark(project, { onProgress: (p) => process.stdout.write(`\r  corrida ${p.run}/${p.of} · ${p.phase} · ${p.elapsedS}s   `) });
        process.stdout.write('\n');
        print(r);
        return r.passed ? 0 : 1;
      } catch (e) {
        console.error(e instanceof BenchmarkError ? e.message : (e as Error).message);
        return 1;
      }
    }

    case 'audit-repair': {
      const project = loadProject(projectDir);
      try {
        const r = new AuditLog(auditFile(project.root)).repair();
        console.log(r.repaired ? `Auditoría re-enlazada en ${r.relinked.length} evento(s). Copia del original: ${r.backup}` : 'La auditoría ya estaba íntegra.');
        return 0;
      } catch (e) {
        console.error((e as Error).message);
        return 1;
      }
    }

    case 'audit-verify': {
      const project = loadProject(projectDir);
      const r = new AuditLog(auditFile(project.root)).verify();
      if (r.ok) console.log(`Auditoría íntegra: ${r.entries} eventos. Último hash: ${r.headHash}`);
      else console.error(`Auditoría ALTERADA en el evento ${r.brokenAt}: ${r.reason}`);
      return r.ok ? 0 : 1;
    }

    case '--version':
    case '-v':
      console.log(cliVersion());
      return 0;

    default:
      console.log(HELP);
      return cmd ? 2 : 0;
  }
}

main()
  .then((code) => {
    if (code >= 0) process.exit(code);
  })
  .catch((e: unknown) => {
    console.error(`guardian: ${(e as Error).message}`);
    process.exit(1);
  });
