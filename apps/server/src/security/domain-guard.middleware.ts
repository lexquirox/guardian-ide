import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface DomainPolicy {
  allowedOrigins: string[];
  appOrigins: string[];
  allowedHosts: string[];
  /** Si existe, toda petición debe traer X-Origin-Auth con este valor (lo añade Cloudflare). */
  edgeSecret?: string;
  /** Rutas que no exigen origen (p. ej. /health para el balanceador). */
  publicPaths?: string[];
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function same(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return undefined;
  }
}

/**
 * Solo acepta peticiones dirigidas a tus dominios y que vienen de tus dominios.
 *
 * 1. Host: debe ser uno de allowedHosts (bloquea el acceso por IP directa y el DNS rebinding).
 * 2. Borde: con edgeSecret, exige el header que inyecta Cloudflare (nadie se salta el WAF).
 * 3. Origen: si hay Origin, debe estar en allowedOrigins o appOrigins.
 *    Sin Origin, las operaciones que cambian estado exigen un Referer permitido.
 *
 * Importante: Origin y Referer los controla el navegador, no un script. Por eso
 * esto se combina con el token de la API, el header de Cloudflare y el firewall.
 */
export function domainGuard(policy: DomainPolicy) {
  const hosts = new Set(policy.allowedHosts.map((h) => h.toLowerCase()));
  const origins = new Set([...policy.allowedOrigins, ...policy.appOrigins]);
  const publicPaths = new Set(policy.publicPaths ?? []);

  return (req: Request, res: Response, next: NextFunction): void => {
    const deny = (reason: string) => {
      res.status(403).json({ error: 'acceso no permitido', reason });
    };

    const host = String(req.headers.host ?? '').toLowerCase();
    const hostname = host.replace(/:\d+$/, '');
    if (!hosts.has(host) && !hosts.has(hostname)) return deny('host');

    if (policy.edgeSecret) {
      const h = req.headers['x-origin-auth'];
      if (typeof h !== 'string' || !same(h, policy.edgeSecret)) return deny('edge');
    }

    if (publicPaths.has(req.path)) return next();

    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (origin !== undefined) {
      if (!origins.has(origin)) return deny('origin');
      return next();
    }

    if (!SAFE_METHODS.has(req.method)) {
      const ref = originOf(typeof req.headers.referer === 'string' ? req.headers.referer : undefined);
      if (!ref || !origins.has(ref)) return deny('referer');
    }
    next();
  };
}
