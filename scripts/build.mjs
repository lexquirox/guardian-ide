#!/usr/bin/env node
/**
 * Build multiplataforma. La PWA se incluye SIEMPRE.
 *
 *   npm run build                                   # plataformas por defecto (config/targets.yaml)
 *   npm run build -- --targets=android,desktop-win  # las que indiques (+ pwa)
 *   npm run build -- --dry-run                      # muestra el plan sin ejecutar
 *   npm run build -- --skip-gate                    # NO recomendado
 *
 * Antes de construir pasa el gate: tests, Guardian sobre todo el código y auditoría íntegra.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const has = (f) => args.includes(`--${f}`);
const optArg = args.find((a) => a.startsWith('--targets='));
const cfg = parse(readFileSync(join(root, 'config', 'targets.yaml'), 'utf8'));
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

const requested = optArg ? optArg.slice('--targets='.length).split(',').map((s) => s.trim()).filter(Boolean) : cfg.default;
const unknown = requested.filter((t) => !cfg.available[t]);
if (unknown.length) {
  console.error(`Plataformas desconocidas: ${unknown.join(', ')}. Disponibles: ${Object.keys(cfg.available).join(', ')}`);
  process.exit(2);
}
const targets = ['pwa', ...requested.filter((t) => t !== 'pwa')];

function hostAllowed(t) {
  const h = cfg.available[t].host;
  if (!h) return true;
  return (Array.isArray(h) ? h : [h]).includes(process.platform);
}

/** Pasos de cada plataforma. */
const STEPS = {
  pwa: [['npm', ['run', 'build', '-w', '@guardian/ui']]],
  server: [
    ['docker', ['build', '-f', 'deploy/docker/Dockerfile.server', '-t', `guardian-server:${version}`, '.']],
    ['docker', ['build', '-f', 'deploy/docker/Dockerfile.web', '-t', `guardian-web:${version}`, '.']],
  ],
  'desktop-mac': [
    ['npm', ['run', 'build:desktop', '-w', '@guardian/ui']],
    ['npm', ['run', 'package:mac', '-w', '@guardian/desktop']],
  ],
  'desktop-win': [
    ['npm', ['run', 'build:desktop', '-w', '@guardian/ui']],
    ['npm', ['run', 'package:win', '-w', '@guardian/desktop']],
  ],
  'desktop-linux': [
    ['npm', ['run', 'build:desktop', '-w', '@guardian/ui']],
    ['npm', ['run', 'package:linux', '-w', '@guardian/desktop']],
  ],
  android: [['npm', ['run', 'build:android'], { cwd: join(root, 'apps', 'mobile') }]],
  ios: [['npm', ['run', 'build:ios'], { cwd: join(root, 'apps', 'mobile') }]],
};

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (['node_modules', 'dist', 'dist-test', 'release', '.angular', 'android', 'ios'].includes(name) || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|cts|mts|js|mjs|html|scss|css)$/.test(name) && !name.endsWith('.generated.ts')) out.push(relative(root, full));
  }
  return out;
}

const GATE = [];
if (!has('skip-gate')) {
  if (cfg.gate.tests) GATE.push(['npm', ['test']]);
  if (cfg.gate.guardianCheck) GATE.push(['node', ['libs/guardian-core/dist/cli/index.js', 'check-files', '--project', '.', ...walk(join(root, 'apps')), ...walk(join(root, 'libs', 'contracts')), ...walk(join(root, 'scripts'))]]);
  if (cfg.gate.auditIntegrity) GATE.push(['node', ['libs/guardian-core/dist/cli/index.js', 'audit-verify', '--project', '.']]);
}

function show(cmd, a, o) {
  const shown = a.length > 8 ? [...a.slice(0, 6), `… (+${a.length - 6} argumentos)`] : a;
  return `${o?.cwd ? `(en ${relative(root, o.cwd)}) ` : ''}${cmd} ${shown.join(' ')}`;
}

function exec(cmd, a, o = {}) {
  console.log(`\n$ ${show(cmd, a, o)}`);
  const r = spawnSync(cmd, a, { cwd: o.cwd ?? root, stdio: 'inherit', env: { ...process.env, GUARDIAN_BUILD_VERSION: version } });
  return r.status === 0;
}

console.log(`Guardian IDE ${version} — plataformas: ${targets.join(', ')}`);
const report = { version, startedAt: new Date().toISOString(), host: process.platform, targets: {} };

if (has('dry-run')) {
  console.log('\nGate:');
  for (const [c, a, o] of GATE) console.log(`  ${show(c, a, o)}`);
  for (const t of targets) {
    console.log(`\n${t}${hostAllowed(t) ? '' : `  (se omitirá: requiere ${[].concat(cfg.available[t].host).join('/')})`}`);
    for (const [c, a, o] of STEPS[t]) console.log(`  ${show(c, a, o)}`);
  }
  process.exit(0);
}

console.log('\n── Gate de Guardian ──');
// La CLI de Guardian debe estar compilada para el gate.
if (!exec('npm', ['run', 'build:libs'])) process.exit(1);
for (const [c, a, o] of GATE) {
  if (!exec(c, a, o)) {
    console.error('\n✗ El gate falló: no se construye nada. Corrige lo indicado arriba.');
    process.exit(1);
  }
}

for (const t of targets) {
  console.log(`\n── ${t} ──`);
  if (!hostAllowed(t)) {
    report.targets[t] = { status: 'omitido', reason: `requiere ${[].concat(cfg.available[t].host).join('/')}` };
    console.log(`Omitido: ${report.targets[t].reason} (usa CI con ese sistema).`);
    continue;
  }
  if (t === 'server' && spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
    report.targets[t] = { status: 'omitido', reason: 'Docker no está disponible' };
    console.log('Omitido: Docker no está disponible.');
    continue;
  }
  if ((t === 'android' || t === 'ios') && !existsSync(join(root, 'apps', 'mobile', t))) {
    report.targets[t] = { status: 'omitido', reason: `ejecuta primero: cd apps/mobile && npm install && npm run add:${t}` };
    console.log(`Omitido: ${report.targets[t].reason}`);
    continue;
  }
  const ok = STEPS[t].every(([c, a, o]) => exec(c, a, o));
  report.targets[t] = { status: ok ? 'ok' : 'error' };
  if (!ok && t === 'pwa') {
    console.error('✗ La PWA es obligatoria y falló.');
    break;
  }
}

report.finishedAt = new Date().toISOString();
mkdirSync(join(root, 'release'), { recursive: true });
writeFileSync(join(root, 'release', 'build-report.json'), JSON.stringify(report, null, 2));
console.log('\n── Resumen ──');
for (const [t, r] of Object.entries(report.targets)) console.log(`  ${r.status === 'ok' ? '✓' : r.status === 'omitido' ? '–' : '✗'} ${t}${r.reason ? ` (${r.reason})` : ''}`);
process.exit(Object.values(report.targets).some((r) => r.status === 'error') ? 1 : 0);
