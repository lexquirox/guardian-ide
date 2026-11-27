import { createHash, timingSafeEqual } from 'node:crypto';
import { CanActivate, ExecutionContext, Inject, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

export const IS_PUBLIC = 'guardian:public';
/** Marca una ruta como pública (sin token). Todo lo demás está protegido por defecto. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const API_TOKEN = Symbol('API_TOKEN');

@Injectable()
export class TokenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(API_TOKEN) private readonly token: string,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, unknown> }>();
    const auth = req.headers.authorization;
    const t = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : undefined;
    if (!t) throw new UnauthorizedException();
    const a = createHash('sha256').update(t).digest();
    const b = createHash('sha256').update(this.token).digest();
    if (!timingSafeEqual(a, b)) throw new UnauthorizedException();
    return true;
  }
}
