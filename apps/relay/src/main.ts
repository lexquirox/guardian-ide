import { createAdminKey, githubTokenFile, saveGithubToken } from './feedback.js';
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
 *
 * Token de GitHub para crear cada opinión como issue (se pega y Enter, luego Ctrl+D):
 *   sudo -u guardian-relay node /opt/guardian-relay/guardian-relay.mjs guardar-token-github
 */
const stateFile = process.env.GUARDIAN_RELAY_STATE ?? '/var/lib/guardian-relay/estado.json';
if (process.argv[2] === 'guardar-token-github') {
  // El token se lee de la entrada estándar (no queda en el historial de la terminal ni en un .env).
  // Basta con pegarlo y pulsar Enter: se guarda con la primera línea.
  process.stderr.write('Pega el token de GitHub (github_pat_…) y pulsa Enter: ');
  let input = '';
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    try {
      saveGithubToken(stateFile, input.split(/\r?\n/)[0] ?? '');
      console.log(`\nToken guardado en ${githubTokenFile(stateFile)} (0600). Reinicia el relay: cada opinión nueva se creará como issue en GitHub.`);
      process.exit(0);
    } catch (e) {
      console.error(`\n${(e as Error).message}`);
      process.exit(1);
    }
  };
  process.stdin.setEncoding('utf8');
  // En una terminal no se muestra lo que pegas (como una contraseña).
  const tty = process.stdin.isTTY;
  if (tty) process.stdin.setRawMode(true);
  process.stdin.on('data', (c: string) => {
    if (!tty) {
      input += c;
      if (/\r?\n/.test(input)) finish();
      return;
    }
    for (const ch of c) {
      if (ch === '\u0003') {
        process.stdin.setRawMode(false);
        console.error('\nCancelado.');
        process.exit(130);
      }
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        process.stdin.setRawMode(false);
        return finish();
      }
      if (ch === '\u007f' || ch === '\b') input = input.slice(0, -1);
      else input += ch;
    }
  });
  process.stdin.on('end', finish);
} else if (process.argv[2] === 'crear-clave-opiniones') {
  const key = createAdminKey(stateFile);
  console.log(`Clave de administración de opiniones (guárdala en tu gestor de contraseñas; no se vuelve a mostrar):\n\n  ${key}\n\nÚsala en https://<tu dominio>/opiniones/admin.html`);
  process.exit(0);
} else {
  start();
}

function start(): void {
  const port = Number(process.env.GUARDIAN_RELAY_PORT ?? 8086);
  const relay = createRelay({
    stateFile,
    publicOrigin: process.env.GUARDIAN_RELAY_ORIGIN ?? 'https://guardian.info-mat.com',
    maxDevices: Number(process.env.GUARDIAN_RELAY_MAX_DEVICES ?? 20),
    feedback: { githubRepo: process.env.GUARDIAN_FEEDBACK_REPO ?? 'lexquirox/guardian-ide' },
    downloads: { githubRepo: process.env.GUARDIAN_RELEASES_REPO ?? 'lexquirox/guardian-ide' },
  });
  relay.server.listen(port, '127.0.0.1', () => console.log(`Relay de Guardian en 127.0.0.1:${port}`));

  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      void relay.close().then(() => process.exit(0));
    });
  }
}
