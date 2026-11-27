import 'reflect-metadata';
import { Module, type DynamicModule, type INestApplication, type INestApplicationContext } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import helmet from 'helmet';
import type { AppConfig } from './config.js';
import { GuardianController } from './guardian/guardian.controller.js';
import { GUARDIAN_DEPS, GuardianService, type GuardianDeps } from './guardian/guardian.service.js';
import { HealthController } from './health/health.controller.js';
import { domainGuard } from './security/domain-guard.middleware.js';
import { API_TOKEN, TokenGuard } from './security/token.guard.js';

export { GuardianService } from './guardian/guardian.service.js';
export type { GuardianDeps } from './guardian/guardian.service.js';
export { loadConfig, readSecret, type AppConfig } from './config.js';
export { domainGuard, type DomainPolicy } from './security/domain-guard.middleware.js';

/** Núcleo sin HTTP: lo usan el servidor y el escritorio (por IPC). */
@Module({})
class GuardianCoreModule {
  static forRoot(deps: GuardianDeps): DynamicModule {
    return {
      module: GuardianCoreModule,
      providers: [{ provide: GUARDIAN_DEPS, useValue: deps }, GuardianService],
      exports: [GuardianService],
    };
  }
}

export interface ServerOptions {
  config: AppConfig;
  deps: GuardianDeps;
  apiToken: string;
  /** Valor del header X-Origin-Auth que añade Cloudflare. */
  edgeSecret?: string;
  logger?: boolean;
}

export async function createServerApp(opts: ServerOptions): Promise<INestApplication> {
  const { config, deps } = opts;
  if (config.security.requireEdgeHeader && !opts.edgeSecret) {
    throw new Error('requireEdgeHeader está activo pero falta el secreto "origin_auth".');
  }
  const rl = config.security.rateLimit;

  @Module({
    imports: [
      GuardianCoreModule.forRoot(deps),
      ThrottlerModule.forRoot([{ name: 'default', ttl: rl.windowSeconds * 1000, limit: rl.maxRequests }]),
    ],
    controllers: [GuardianController, HealthController],
    providers: [
      { provide: API_TOKEN, useValue: opts.apiToken },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
      { provide: APP_GUARD, useClass: TokenGuard },
    ],
  })
  class ServerModule {}

  const app = await NestFactory.create<NestExpressApplication>(ServerModule, {
    logger: opts.logger === false ? false : ['error', 'warn', 'log'],
    bodyParser: false,
  });

  app.set('trust proxy', config.server.trustProxy);
  app.disable('x-powered-by');
  app.useBodyParser('json', { limit: config.server.bodyLimit });

  // 1) Dominios: host, borde (Cloudflare) y origen.
  app.use(
    domainGuard({
      allowedOrigins: config.security.allowedOrigins,
      appOrigins: config.security.appOrigins,
      allowedHosts: config.security.allowedHosts,
      edgeSecret: config.security.requireEdgeHeader ? opts.edgeSecret : undefined,
      publicPaths: ['/api/health'],
    }),
  );

  // 2) Cabeceras: es una API, no sirve HTML.
  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-site' },
      hsts: { maxAge: 31_536_000, includeSubDomains: true, preload: true },
    }),
  );

  // 3) CORS: lista exacta, sin cookies (la API usa Bearer token → sin CSRF).
  const allowed = new Set([...config.security.allowedOrigins, ...config.security.appOrigins]);
  app.enableCors({
    origin: (origin, cb) => cb(null, origin !== undefined && allowed.has(origin)),
    credentials: false,
    methods: ['GET', 'POST'],
    allowedHeaders: ['authorization', 'content-type'],
    maxAge: 600,
  });

  app.enableShutdownHooks();
  return app;
}

/** Para el escritorio: los mismos servicios, sin abrir ningún puerto. */
export async function createDesktopContext(deps: GuardianDeps): Promise<INestApplicationContext> {
  return NestFactory.createApplicationContext(GuardianCoreModule.forRoot(deps), { logger: ['error', 'warn'] });
}
