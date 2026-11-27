import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { GuardianClient } from './guardian-client';

/** Sin proyecto (escritorio) o sin servidor (PWA/móvil) → pantalla de bienvenida. */
export const requireSetup: CanActivateFn = async () => {
  const client = inject(GuardianClient);
  const router = inject(Router);
  // Teléfono (PWA en /app/): hace falta estar vinculado; si la computadora está apagada
  // se entra igual y cada pantalla muestra el aviso.
  if (client.isRelay) {
    const s = await client.relaySession().catch(() => client.relay() ?? { paired: false });
    if (!s.paired) return router.createUrlTree(['/vincular']);
    if (!client.project().name) await client.refreshProject().catch(() => undefined);
    return true;
  }
  const status = await client.refreshProject().catch(() => ({ ready: false }));
  return status.ready ? true : router.createUrlTree(['/bienvenida']);
};
