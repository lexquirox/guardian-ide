import { createAdminKey } from './feedback.js';
import { createRelay } from './relay.js';

/**
 * Arranque del relay. Sin secretos: los equipos se registran con su propio secreto
 * (se guarda solo su hash) y los teléfonos se vinculan con un código de un solo uso.
 *
 *   GUARDIAN_RELAY_PORT    puerto local (por defecto 8086; solo escucha en 127.0.0.1)
 *   GUARDIAN_RELAY_STATE   archivo de estado (por defecto /var/lib/guardian-relay/estado.json)
 *   GUARDIAN_RELAY_ORIGIN  origen público (por defecto https://guardian.info-mat.com)
 *
 * Clave para administrar las opiniones de la página principal (se muestra una sola vez; en el
 * servidor queda solo su hash):
 *   sudo -u guardian-relay node /opt/guardian-relay/guardian-relay.mjs crear-clave-opiniones
 */
const stateFile = process.env.GUARDIAN_RELAY_STATE ?? '/var/lib/guardian-relay/estado.json';
if (process.argv[2] === 'crear-clave-opiniones') {
  const key = createAdminKey(stateFile);
  console.log(`Clave de administración de opiniones (guárdala en tu gestor de contraseñas; no se vuelve a mostrar):\n\n  ${key}\n\nÚsala en https://<tu dominio>/opiniones/admin.html`);
  process.exit(0);
}
const port = Number(process.env.GUARDIAN_RELAY_PORT ?? 8086);
const relay = createRelay({
  stateFile,
  publicOrigin: process.env.GUARDIAN_RELAY_ORIGIN ?? 'https://guardian.info-mat.com',
  maxDevices: Number(process.env.GUARDIAN_RELAY_MAX_DEVICES ?? 20),
});
relay.server.listen(port, '127.0.0.1', () => console.log(`Relay de Guardian en 127.0.0.1:${port}`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void relay.close().then(() => process.exit(0));
  });
}
