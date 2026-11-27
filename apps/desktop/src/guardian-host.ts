/**
 * Proceso aislado (utilityProcess) que ejecuta Guardian: NestJS sin HTTP,
 * PGlite guardado en la carpeta de datos del usuario y el proveedor de IA.
 * No abre ningún puerto: solo habla con el proceso principal.
 */
import { loadProject, type LlmProvider } from '@guardian/core';
import { createProvider, type ProviderId } from '@guardian/core/adapters/providers';
import { migrate, openDatabase, type Database } from '@guardian/db';
import { createDesktopContext, GuardianService } from '@guardian/server';
import type { HostRequest, HostResponse } from './ipc-contract.js';

let service: GuardianService | undefined;
let database: Database | undefined;

const port = process.parentPort;
const send = (msg: HostResponse) => port.postMessage(msg);

const noProvider: LlmProvider = {
  complete: async () => {
    throw new Error('Falta la API key del proveedor de IA. Configúrala en Ajustes.');
  },
};

port.on('message', async (e) => {
  const msg = e.data as HostRequest;
  if (msg.type === 'init') {
    try {
      const project = loadProject(msg.projectDir);
      database = await openDatabase({ mode: 'local', dataDir: msg.dataDir });
      await migrate(database);
      const p = project.config.provider;
      const sel = msg.llm ?? { id: p.name, model: p.model, baseUrl: p.baseUrl };
      let provider: LlmProvider;
      try {
        provider = createProvider({ id: sel.id as ProviderId, model: sel.model, baseUrl: sel.baseUrl, maxTokens: p.maxTokens }, async (name) => {
          const k = msg.keys[name];
          if (!k) throw new Error('Falta la API key del proveedor de IA. Configúrala en Ajustes → Asistente de IA.');
          return k;
        });
      } catch {
        provider = noProvider;
      }
      const ctx = await createDesktopContext({ project, provider, database, version: msg.version });
      service = ctx.get(GuardianService);
      // Cadenas de solicitudes: se revisan solas cada 30 s (la IA solo al completarse un paso).
      service!.startAutomation();
      send({ type: 'ready', ok: true });
    } catch (err) {
      send({ type: 'ready', ok: false, error: (err as Error).message });
    }
    return;
  }

  if (msg.type === 'call') {
    if (!service) return send({ type: 'result', id: msg.id, ok: false, error: 'Guardian no está listo: abre un proyecto.' });
    try {
      const fn = service[msg.method] as (...a: unknown[]) => Promise<unknown>;
      const value = await fn.apply(service, msg.args);
      send({ type: 'result', id: msg.id, ok: true, value: JSON.parse(JSON.stringify(value ?? null)) });
    } catch (err) {
      send({ type: 'result', id: msg.id, ok: false, error: (err as Error).message });
    }
  }
});

process.on('exit', () => {
  void database?.close();
});
