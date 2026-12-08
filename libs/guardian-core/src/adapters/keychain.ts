import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Lee un secreto del Keychain de macOS. No hay fallback a .env por diseño.
 * Para crear un secreto (te pide el valor sin que quede en el historial):
 *   security add-generic-password -s guardian -a <cuenta> -w
 */
export async function readKeychainSecret(service: string, account: string): Promise<string> {
  if (process.platform !== 'darwin') {
    throw new Error('Por ahora Guardian solo lee secretos del Keychain de macOS. No existe fallback a archivos .env por diseño.');
  }
  try {
    const { stdout } = await execFileAsync('security', ['find-generic-password', '-s', service, '-a', account, '-w']);
    const value = stdout.replace(/\n$/, '');
    if (!value) throw new Error('vacío');
    return value;
  } catch {
    throw new Error(
      `No se encontró el secreto "${account}" (servicio "${service}") en el Keychain. Créalo con:\n  security add-generic-password -s ${service} -a ${account} -w`,
    );
  }
}

/** vault://<cuenta> → cuenta del Keychain dentro del servicio de Guardian. */
export function parseVaultRef(ref: string): string {
  const m = /^vault:\/\/([A-Za-z0-9._/-]+)$/.exec(ref.trim());
  if (!m?.[1]) throw new Error(`Referencia inválida: ${ref} (formato: vault://proyecto/entorno/nombre)`);
  return m[1];
}

/**
 * Guarda (o reemplaza) un secreto en el Keychain de macOS. El valor va por argumento a «security»
 * (sin shell); no se escribe en archivos ni en el historial.
 */
export async function writeKeychainSecret(service: string, account: string, value: string): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('Por ahora Guardian solo guarda secretos en el Keychain de macOS.');
  try {
    await execFileAsync('security', ['add-generic-password', '-U', '-s', service, '-a', account, '-w', value]);
  } catch (e) {
    throw new Error(`No se pudo guardar en el Keychain: ${(e as Error).message.split('\n')[0]}`);
  }
}
