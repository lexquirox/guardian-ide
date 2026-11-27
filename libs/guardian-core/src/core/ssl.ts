import { request } from 'node:https';
import { connect, type PeerCertificate, type TLSSocket } from 'node:tls';

export interface SslCheckOptions {
  host: string;
  port?: number;
  /** CA adicional (para pruebas con certificados propios). */
  ca?: string | Buffer;
  /** Días mínimos de validez restante antes de fallar. */
  minDaysValid?: number;
  /** Días a partir de los cuales se avisa. */
  warnDays?: number;
  /** HSTS mínimo exigido (segundos). */
  minHstsSeconds?: number;
  timeoutMs?: number;
  /** Ruta para comprobar cabeceras (HSTS). */
  path?: string;
}

export interface SslCheckItem {
  id: string;
  ok: boolean;
  level: 'ok' | 'warn' | 'fail';
  message: string;
}

export interface SslReport {
  host: string;
  port: number;
  ok: boolean;
  protocol?: string;
  cipher?: string;
  validTo?: string;
  daysLeft?: number;
  issuer?: string;
  checks: SslCheckItem[];
}

function handshake(opts: SslCheckOptions, extra: { minVersion?: 'TLSv1' | 'TLSv1.2'; maxVersion?: 'TLSv1.1' | 'TLSv1.3' } = {}): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: opts.host,
      port: opts.port ?? 443,
      servername: opts.host,
      ca: opts.ca,
      rejectUnauthorized: true,
      timeout: opts.timeoutMs ?? 10_000,
      ...extra,
    });
    socket.once('secureConnect', () => resolve(socket));
    socket.once('error', reject);
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error('timeout'));
    });
  });
}

function getHeaders(opts: SslCheckOptions): Promise<Record<string, string | string[] | undefined>> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: opts.host, port: opts.port ?? 443, path: opts.path ?? '/', method: 'HEAD', ca: opts.ca, servername: opts.host, timeout: opts.timeoutMs ?? 10_000 },
      (res) => {
        res.resume();
        resolve(res.headers);
      },
    );
    req.once('error', reject);
    req.once('timeout', () => req.destroy(new Error('timeout')));
    req.end();
  });
}

/**
 * Reglas SSL/TLS que Guardian exige a tus dominios:
 * certificado válido y que coincide con el dominio, TLS 1.2+ (ideal 1.3),
 * protocolos antiguos rechazados, vencimiento lejano y HSTS de al menos un año.
 */
export async function checkSsl(opts: SslCheckOptions): Promise<SslReport> {
  const port = opts.port ?? 443;
  const minDays = opts.minDaysValid ?? 7;
  const warnDays = opts.warnDays ?? 21;
  const minHsts = opts.minHstsSeconds ?? 31_536_000;
  const report: SslReport = { host: opts.host, port, ok: false, checks: [] };
  const add = (id: string, level: SslCheckItem['level'], message: string) => report.checks.push({ id, ok: level !== 'fail', level, message });

  // 1. Handshake moderno con validación completa (cadena + nombre)
  let cert: PeerCertificate | undefined;
  try {
    const s = await handshake(opts);
    report.protocol = s.getProtocol() ?? undefined;
    report.cipher = s.getCipher()?.name;
    cert = s.getPeerCertificate();
    s.end();
    add('certificado', 'ok', 'Certificado válido, de confianza y emitido para el dominio.');
  } catch (e) {
    add('certificado', 'fail', `No se pudo validar el certificado: ${(e as Error).message}`);
    return report;
  }

  if (report.protocol === 'TLSv1.3') add('protocolo', 'ok', 'Negocia TLS 1.3.');
  else if (report.protocol === 'TLSv1.2') add('protocolo', 'warn', 'Negocia TLS 1.2; habilita TLS 1.3.');
  else add('protocolo', 'fail', `Protocolo inseguro: ${report.protocol ?? 'desconocido'}.`);

  // 2. Protocolos antiguos deben ser rechazados
  try {
    // guardian-ignore SEC-TLS — el verificador intenta TLS antiguo a propósito para confirmar que el servidor lo rechaza
    const old = await handshake(opts, { minVersion: 'TLSv1', maxVersion: 'TLSv1.1' });
    old.destroy();
    add('protocolos-antiguos', 'fail', 'El servidor acepta TLS 1.0/1.1: desactívalos.');
  } catch {
    add('protocolos-antiguos', 'ok', 'TLS 1.0 y 1.1 rechazados.');
  }

  // 3. Vencimiento
  if (cert?.valid_to) {
    report.validTo = new Date(cert.valid_to).toISOString();
    const iss = cert.issuer?.O ?? cert.issuer?.CN;
    report.issuer = Array.isArray(iss) ? iss.join(', ') : iss;
    const days = Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86_400_000);
    report.daysLeft = days;
    if (days < minDays) add('vencimiento', 'fail', `El certificado vence en ${days} día(s).`);
    else if (days < warnDays) add('vencimiento', 'warn', `El certificado vence en ${days} días; verifica la renovación automática.`);
    else add('vencimiento', 'ok', `Vence en ${days} días.`);
  }

  // 4. HSTS
  try {
    const h = await getHeaders(opts);
    const hsts = String(h['strict-transport-security'] ?? '');
    const maxAge = Number(/max-age=(\d+)/i.exec(hsts)?.[1] ?? 0);
    if (!hsts) add('hsts', 'fail', 'Falta la cabecera Strict-Transport-Security.');
    else if (maxAge < minHsts) add('hsts', 'fail', `HSTS max-age=${maxAge} es menor que ${minHsts}.`);
    else add('hsts', /includesubdomains/i.test(hsts) ? 'ok' : 'warn', `HSTS ${hsts}`);
  } catch (e) {
    add('hsts', 'fail', `No se pudo leer cabeceras: ${(e as Error).message}`);
  }

  report.ok = report.checks.every((c) => c.ok);
  return report;
}
