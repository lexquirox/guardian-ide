import { loadProject } from '@guardian/core';
import { createProvider } from '@guardian/core/adapters/providers';
import { migrate, openDatabase } from '@guardian/db';
import { createServerApp, loadConfig, readSecret } from './app.factory.js';
import { GuardianService } from './guardian/guardian.service.js';

async function main() {
  const config = loadConfig(process.env.GUARDIAN_CONFIG ?? '/app/config/app.config.yaml');
  const project = loadProject(config.server.guardianProject);

  const dbCfg = config.database;
  const database =
    dbCfg.mode === 'local'
      ? await openDatabase({ mode: 'local', dataDir: dbCfg.dataDir })
      : await openDatabase({ ...dbCfg, password: readSecret('db_password') });
  // En modo servidor las migraciones las hace el paso "migrate" con el usuario administrador.
  if (dbCfg.mode === 'local') await migrate(database);

  const p = project.config.provider;
  // Las claves de los proveedores son Docker secrets (anthropic_api_key, openai_api_key, …).
  const provider = createProvider({ id: p.name, model: p.model, baseUrl: p.baseUrl, maxTokens: p.maxTokens }, async (name) => readSecret(name));

  const app = await createServerApp({
    config,
    deps: { project, provider, database, version: config.app.version },
    apiToken: readSecret('api_token'),
    edgeSecret: config.security.requireEdgeHeader ? readSecret('origin_auth') : undefined,
  });
  app.get(GuardianService).startAutomation();
  await app.listen(config.server.port, '0.0.0.0');
}

main().catch((e: unknown) => {
  console.error(`No se pudo iniciar el servidor: ${(e as Error).message}`);
  process.exit(1);
});
