import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, safeStorage } from 'electron';

/**
 * Secretos del escritorio cifrados con safeStorage:
 * Keychain (macOS), DPAPI (Windows), Secret Service/libsecret (Linux).
 * Si el sistema no ofrece cifrado real, se niega a guardar (nunca texto plano).
 */
const ALLOWED = new Set(['anthropic_api_key', 'openai_api_key', 'gemini_api_key', 'compatible_api_key', 'relay_device_secret', 'team_private_key']);

function file(): string {
  return join(app.getPath('userData'), 'secrets.bin.json');
}

function readAll(): Record<string, string> {
  if (!existsSync(file())) return {};
  return JSON.parse(readFileSync(file(), 'utf8')) as Record<string, string>;
}

export function assertSecureStorage(): void {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('El sistema no ofrece cifrado seguro para guardar secretos.');
  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
    throw new Error('Linux sin Secret Service (gnome-keyring/kwallet): no se guardan secretos en texto plano.');
  }
}

/** Contraseñas de bases de datos y de SSH por conexión (db_<id>_password / db_<id>_ssh). */
const DB_SECRET = /^(?:db_[a-z0-9-]{4,40}_(?:password|ssh)|deploy_[a-z0-9-]{4,40}_(?:ssh|ftp|agent|cloud))$/;

export function setSecret(name: string, value: string): void {
  if (!ALLOWED.has(name) && !DB_SECRET.test(name)) throw new Error(`Secreto no permitido: ${name}`);
  const min = DB_SECRET.test(name) ? 1 : 8;
  if (typeof value !== 'string' || value.length < min || value.length > (DB_SECRET.test(name) ? 8000 : 500)) throw new Error('Valor de secreto inválido.');
  assertSecureStorage();
  const all = readAll();
  all[name] = safeStorage.encryptString(value).toString('base64');
  writeFileSync(file(), JSON.stringify(all), { mode: 0o600 });
}

export function getSecret(name: string): string | undefined {
  const enc = readAll()[name];
  if (!enc) return undefined;
  assertSecureStorage();
  return safeStorage.decryptString(Buffer.from(enc, 'base64'));
}

export function deleteSecret(name: string): void {
  if (!DB_SECRET.test(name)) throw new Error(`Secreto no permitido: ${name}`);
  const all = readAll();
  if (!(name in all)) return;
  delete all[name];
  writeFileSync(file(), JSON.stringify(all), { mode: 0o600 });
}
