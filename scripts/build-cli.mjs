#!/usr/bin/env node
// Empaqueta la CLI de Guardian en un solo archivo publicable (npm) que no necesita la app.
//   node scripts/build-cli.mjs [--name <paquete-npm>] [--version x.y.z]
// Resultado: dist/cli-npm/{guardian.mjs, package.json, README.md}
import { build } from 'esbuild';
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const core = JSON.parse(readFileSync(join(root, 'libs/guardian-core/package.json'), 'utf8'));
const name = arg('--name', 'guardian-ide-cli');
const version = arg('--version', core.version);
const out = join(root, 'dist/cli-npm');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(root, 'libs/guardian-core/src/cli/index.ts')],
  outfile: join(out, 'guardian.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  minify: false,
  sourcemap: false,
  legalComments: 'external',
  define: { __GUARDIAN_VERSION__: JSON.stringify(version) },
  // Dependencias CommonJS dentro de un bundle ESM necesitan require.
  banner: { js: "import { createRequire as __cr } from 'node:module';\nconst require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
// Plantillas (política, reglas, diseño, auditoría de seguridad) junto al archivo: init las copia.
cpSync(join(root, 'libs/guardian-core/templates'), join(out, 'templates'), { recursive: true });
// El shebang original queda en el archivo; se asegura que sea ejecutable.
chmodSync(join(out, 'guardian.mjs'), 0o755);

writeFileSync(
  join(out, 'package.json'),
  JSON.stringify(
    {
      name,
      version,
      description: 'Guardian: controles de seguridad, reglas de negocio y auditoría para lo que propone la IA. CLI y servidor MCP.',
      type: 'module',
      bin: { guardian: './guardian.mjs' },
      files: ['guardian.mjs', 'guardian.mjs.LEGAL.txt', 'templates', 'README.md'],
      engines: { node: '>=20' },
      license: 'UNLICENSED',
      homepage: 'https://guardian.info-mat.com',
      keywords: ['ai', 'security', 'mcp', 'code-review', 'audit'],
    },
    null,
    2,
  ) + '\n',
);
writeFileSync(
  join(out, 'README.md'),
  `# Guardian CLI

Controles de Guardian fuera de la app: revisión de archivos, propuestas de otras IA y servidor MCP.

\`\`\`bash
npx ${name} init                 # prepara .guardian/ en tu proyecto
npx ${name} mcp                  # servidor MCP (stdio) para Claude Code, VS Code o Cursor
npx ${name} check-staged         # pre-commit: bloquea secretos y patrones inseguros
npx ${name} pending              # propuestas esperando tu decisión
npx ${name} approve <id> && npx ${name} apply <id>
\`\`\`

Claude Code:

\`\`\`bash
claude mcp add guardian -- npx -y ${name} mcp
\`\`\`

El agente puede pedir instrucciones (guardian_brief), revisar archivos (guardian_check) y entregar
propuestas (guardian_propose). Aprobar y aplicar son solo tuyos: no existen como herramientas del agente.
`,
);
console.log(`CLI lista en ${out} (${name}@${version}). Publica con: cd dist/cli-npm && npm publish`);
