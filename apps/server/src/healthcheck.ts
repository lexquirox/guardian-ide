// Healthcheck del contenedor: llama a /api/health con el Host y el header de borde válidos.
import { request } from 'node:http';
import { loadConfig, readSecret } from './config.js';

const config = loadConfig(process.env.GUARDIAN_CONFIG ?? '/app/config/app.config.yaml');
const headers: Record<string, string> = { host: config.security.allowedHosts[0]! };
if (config.security.requireEdgeHeader) headers['x-origin-auth'] = readSecret('origin_auth');

const req = request({ host: '127.0.0.1', port: config.server.port, path: '/api/health', headers, timeout: 4000 }, (res) => {
  res.resume();
  process.exit(res.statusCode === 200 ? 0 : 1);
});
req.on('error', () => process.exit(1));
req.on('timeout', () => {
  req.destroy();
  process.exit(1);
});
req.end();
