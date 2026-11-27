// Paso de despliegue (una vez por versión): migra con el usuario administrador
// y deja el rol guardian_app con permisos mínimos. El servidor NO migra en producción.
import { applyServerRoles, migrate, openDatabase } from '@guardian/db';
import { loadConfig, readSecret } from './config.js';

const config = loadConfig(process.env.GUARDIAN_CONFIG ?? '/app/config/app.config.yaml');
const db = config.database;
if (db.mode !== 'server') {
  console.log('Modo local: no hace falta migrar aquí (lo hace la app al iniciar).');
  process.exit(0);
}
const admin = await openDatabase({ ...db, user: process.env.GUARDIAN_DB_ADMIN_USER ?? 'postgres', password: readSecret('db_admin_password') });
try {
  const applied = await migrate(admin);
  await applyServerRoles(admin, readSecret('db_password'));
  console.log(applied.length ? `Migraciones aplicadas: ${applied.join(', ')}` : 'Base de datos al día.');
} finally {
  await admin.close();
}
