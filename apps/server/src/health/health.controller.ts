import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../security/token.guard.js';
import { GuardianService } from '../guardian/guardian.service.js';

@Controller('api/health')
export class HealthController {
  constructor(private readonly guardian: GuardianService) {}

  @Public()
  @SkipThrottle()
  @Get()
  async health() {
    try {
      return await this.guardian.health();
    } catch {
      // Sin detalles: no exponer el motivo interno.
      throw new ServiceUnavailableException({ ok: false });
    }
  }
}
