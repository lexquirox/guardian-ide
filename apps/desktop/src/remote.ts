import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import QRCode from 'qrcode';
import { isRemoteMethod, type RemoteInfoDto, type RemotePairingDto, type RemoteStatusDto } from '@guardian/contracts';
import { isPlainJson } from './ipc-contract.js';

/**
 * Control desde el teléfono. La app abre una conexión SALIENTE (wss) al relay;
 * la computadora no expone ningún puerto. Los teléfonos vinculados piden acciones
 * de REMOTE_METHODS y se ejecutan aquí igual que si las pidiera la propia ventana:
 * pasan por Guardian, su auditoría y sus controles.
 */
export const DEFAULT_RELAY = 'wss://guardian.info-mat.com/relay/desktop';

export interface RemoteSettings {
  enabled?: boolean;
  /** Permitir desplegar y revertir desde el teléfono (apagado por defecto). */
  allowDeploy?: boolean;
  relay?: string;
  deviceId?: string;
}

export interface RemoteDeps {
  call(method: string, args: unknown[]): Promise<unknown>;
  /** Métodos que resuelve el propio escritorio (la app en ejecución y su vista). */
  local?(method: string, args: unknown[], phone: string): Promise<unknown> | undefined;
  info(): Promise<RemoteInfoDto['project']>;
  readSettings(): RemoteSettings;
  writeSettings(s: RemoteSettings): void;
  getSecret(): string | undefined;
  setSecret(v: string): void;
  /** Avisa a las ventanas de un cambio de estado. */
  notify(status: RemoteStatusDto): void;
  /** Mensajes del equipo (`team-*`) y aviso de conexión lista: los maneja TeamSync. */
  onTeam?(msg: Record<string, unknown>): void;
  onReady?(): void;
  /** Para pruebas: implementación de WebSocket. */
  WebSocketImpl?: typeof WebSocket;
}

type Phone = RemoteStatusDto['phones'][number];

export function deviceName(): string {
  return hostname().replace(/\.local$/i, '').replace(/[-_]/g, ' ').slice(0, 60) || 'Computadora';
}

export function validRelayUrl(raw: string): string {
  const u = new URL(raw);
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'wss:' && !(local && u.protocol === 'ws:')) throw new Error('El relay debe usar wss:// (cifrado).');
  if (u.username || u.password) throw new Error('El relay no puede llevar usuario ni contraseña en la URL.');
  return u.toString();
}

/** URL https de la PWA para el QR (mismo dominio que el relay). */
export function pairUrl(relay: string, code: string): string {
  const u = new URL(relay);
  const scheme = u.protocol === 'ws:' ? 'http:' : 'https:';
  return `${scheme}//${u.host}/app/vincular?c=${encodeURIComponent(code)}`;
}

export class RemoteLink {
  private ws: WebSocket | undefined;
  private state: RemoteStatusDto['state'] = 'apagado';
  private error: string | undefined;
  private phones: Phone[] = [];
  private retry = 0;
  private opened = false;
  private retryTimer: NodeJS.Timeout | undefined;
  /** Latido: detecta la conexión «muerta» (cambio de red o de IP, Wi‑Fi que se cae, Mac que despierta). */
  private beat: NodeJS.Timeout | undefined;
  private lastSeen = 0;
  /** El relay responde a «ping» (versiones viejas no): solo entonces se exige respuesta. */
  private pongs = false;
  private waitingCode: ((r: { code: string; expiresAt: string } | Error) => void) | undefined;
  private stopped = true;
  /** Últimas acciones pedidas desde el teléfono (se ven en Ajustes). */
  private recent: RemoteStatusDto['recent'] = [];

  constructor(private readonly deps: RemoteDeps) {}

  status(): RemoteStatusDto {
    const s = this.deps.readSettings();
    return {
      enabled: !!s.enabled,
      state: this.state,
      relay: s.relay ?? DEFAULT_RELAY,
      device: deviceName(),
      error: this.error,
      phones: this.phones,
      recent: this.recent,
      allowDeploy: !!s.allowDeploy,
    };
  }

  /** ¿Se puede desplegar desde el teléfono? Lo decides en la computadora (Ajustes). */
  allowsDeploy(): boolean {
    return !!this.deps.readSettings().allowDeploy;
  }

  async setAllowDeploy(on: boolean): Promise<RemoteStatusDto> {
    this.deps.writeSettings({ ...this.deps.readSettings(), allowDeploy: on });
    const st = this.status();
    this.deps.notify(st);
    return st;
  }

  /** Arranca si quedó activado en una sesión anterior. */
  boot(): void {
    if (this.deps.readSettings().enabled) this.start();
  }

  async setEnabled(on: boolean): Promise<RemoteStatusDto> {
    const s = this.deps.readSettings();
    this.deps.writeSettings({ ...s, enabled: on });
    if (on) this.start();
    else this.stop();
    return this.status();
  }

  async setRelay(raw: string): Promise<RemoteStatusDto> {
    const relay = validRelayUrl(raw);
    this.deps.writeSettings({ ...this.deps.readSettings(), relay });
    if (!this.stopped) {
      this.stop();
      this.start();
    }
    return this.status();
  }

  async pair(): Promise<RemotePairingDto> {
    if (this.state !== 'conectado' || !this.ws) throw new Error('Activa «Control desde el teléfono» y espera a que diga «Conectado».');
    const r = await new Promise<{ code: string; expiresAt: string } | Error>((resolve) => {
      const t = setTimeout(() => resolve(new Error('El relay no respondió.')), 10_000);
      this.waitingCode = (v) => {
        clearTimeout(t);
        resolve(v);
      };
      this.send({ type: 'pair-start' });
    });
    if (r instanceof Error) throw r;
    const url = pairUrl(this.status().relay, r.code);
    const qrImage = await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 1, width: 480 });
    return { code: r.code, url, qrImage, expiresAt: r.expiresAt };
  }

  async revoke(phoneId: string): Promise<RemoteStatusDto> {
    if (!/^[a-f0-9]{32}$/.test(phoneId)) throw new Error('Teléfono inválido.');
    this.send({ type: 'revoke', phoneId });
    return this.status();
  }

  /** Envía un mensaje del equipo por la misma conexión; false si no está conectada. */
  sendTeam(msg: Record<string, unknown>): boolean {
    if (this.state !== 'conectado' || !this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  connected(): boolean {
    return this.state === 'conectado';
  }

  /** El equipo necesita la conexión: la enciende si estaba apagada y espera a que quede lista. */
  async ensureConnected(timeoutMs = 12_000): Promise<void> {
    if (this.connected()) return;
    if (this.stopped) await this.setEnabled(true);
    const end = Date.now() + timeoutMs;
    while (!this.connected()) {
      if (Date.now() > end) throw new Error(this.error ? `Sin conexión con el relay: ${this.error}` : 'Sin conexión con el relay.');
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  private credentials(): { deviceId: string; secret: string } {
    const s = this.deps.readSettings();
    let deviceId = s.deviceId;
    let secret = this.deps.getSecret();
    if (!deviceId || !secret) {
      deviceId = randomBytes(16).toString('hex');
      secret = randomBytes(32).toString('hex');
      this.deps.setSecret(secret); // cifrado con el llavero del sistema (safeStorage)
      this.deps.writeSettings({ ...s, deviceId });
    }
    return { deviceId, secret };
  }

  private start(): void {
    this.stopped = false;
    clearTimeout(this.retryTimer);
    this.connect();
  }

  private stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = undefined;
    ws?.close(1000, 'apagado');
    this.set('apagado');
  }

  private set(state: RemoteStatusDto['state'], error?: string): void {
    this.state = state;
    this.error = error;
    this.deps.notify(this.status());
  }

  private send(msg: unknown): void {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  private connect(): void {
    let creds: { deviceId: string; secret: string };
    try {
      creds = this.credentials();
    } catch (e) {
      this.stopped = true;
      return this.set('apagado', (e as Error).message);
    }
    const Impl = this.deps.WebSocketImpl ?? WebSocket;
    this.set('conectando');
    let ws: WebSocket;
    try {
      ws = new Impl(this.status().relay);
    } catch (e) {
      return this.schedule((e as Error).message);
    }
    this.ws = ws;
    this.opened = false;
    ws.addEventListener('open', () => {
      this.opened = true;
      ws.send(JSON.stringify({ type: 'hello', deviceId: creds.deviceId, secret: creds.secret, name: deviceName() }));
      this.lastSeen = Date.now();
      clearInterval(this.beat);
      this.beat = setInterval(() => {
        if (this.ws !== ws) return clearInterval(this.beat);
        // Sin noticias del relay en 50 s: la conexión quedó colgada (otra red); se rehace.
        if (this.pongs && Date.now() - this.lastSeen > 50_000) return this.kick('La conexión con el relay dejó de responder.');
        this.send({ type: 'ping' });
      }, 20_000);
      this.beat.unref?.();
    });
    ws.addEventListener('message', (ev) => {
      this.lastSeen = Date.now();
      void this.onMessage(ws, String(ev.data));
    });
    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return;
      clearInterval(this.beat);
      this.ws = undefined;
      if (this.stopped) return;
      const reason =
        ev.code === 4401
          ? 'El relay rechazó las credenciales de este equipo.'
          : ev.code === 4409
            ? 'Guardian se conectó desde otra ventana o instalación de esta computadora (¿tienes abiertas la versión instalada y la de desarrollo a la vez?). Cierra una y vuelve a activar el control desde el teléfono.'
            : ev.code === 4429
              ? 'El relay recibió demasiados intentos desde tu red. Espera un minuto: Guardian reintentará solo.'
              : this.opened
                ? 'Se perdió la conexión con el relay: reintentando.'
                : 'No se pudo abrir la conexión con el relay (red, proxy o demasiados intentos seguidos). Reintentando…';
      // Otra instancia tomó la conexión: no se pelea con ella (antes se expulsaban una a otra
      // en bucle hasta agotar el límite del relay y nadie quedaba conectado).
      if (ev.code === 4401 || ev.code === 4403 || ev.code === 4409) {
        this.stopped = true;
        return this.set('sin-conexion', reason);
      }
      this.schedule(reason);
    });
    ws.addEventListener('error', () => {
      /* el cierre llega después y reprograma */
    });
  }

  /**
   * Rehace la conexión ya (sin esperar el reintento con espera creciente): la red cambió, la Mac
   * despertó o el latido no obtuvo respuesta. La conexión vieja puede estar «colgada» y no avisar.
   */
  kick(reason = 'La red cambió: reconectando.'): void {
    if (this.stopped) return;
    const old = this.ws;
    this.ws = undefined;
    clearInterval(this.beat);
    clearTimeout(this.retryTimer);
    try {
      old?.close(4000, 'reconectar');
    } catch {
      /* ya estaba cerrada */
    }
    this.retry = 0;
    this.set('conectando', reason);
    this.retryTimer = setTimeout(() => {
      if (!this.stopped) this.connect();
    }, 500);
  }

  private schedule(reason: string): void {
    this.set('sin-conexion', reason);
    const delay = Math.min(60_000, 1000 * 2 ** this.retry++);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (!this.stopped) this.connect();
    }, delay);
  }

  private async onMessage(ws: WebSocket, raw: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    switch (msg.type) {
      case 'ready':
        this.retry = 0;
        this.phones = (msg.phones as Phone[]) ?? [];
        this.set('conectado');
        this.deps.onReady?.();
        return;
      case 'pong':
        this.pongs = true;
        return;
      case 'phones':
        this.phones = (msg.phones as Phone[]) ?? [];
        return this.deps.notify(this.status());
      case 'paired':
        return; // la lista llega con 'phones'
      case 'pair-code':
        this.waitingCode?.({ code: String(msg.code), expiresAt: String(msg.expiresAt) });
        this.waitingCode = undefined;
        return;
      case 'call':
        return this.onCall(ws, msg);
      default:
        if (typeof msg.type === 'string' && msg.type.startsWith('team-')) this.deps.onTeam?.(msg);
        return;
    }
  }

  private log(phone: string, method: string, ok: boolean, error?: string): void {
    // Las lecturas frecuentes (estado, listas) no llenan el registro.
    if (/^(remoteInfo|health|pipelineStatus|listPending|taskJobs|taskJob|chatList|chatGet|chatImage|automationList|automationGet|progress|activity|policy|runState|runPreview|history\w*|readiness|production|benchmark|projectRecent|deployList|deployRuns|deployCurrent)$/.test(method) && ok) return;
    this.recent = [{ at: new Date().toISOString(), phone, method, ok, error }, ...(this.recent ?? [])].slice(0, 30);
    this.deps.notify(this.status());
  }

  private async onCall(ws: WebSocket, msg: Record<string, unknown>): Promise<void> {
    const id = String(msg.id ?? '');
    const method = msg.method;
    const phone = (msg.phone as { label?: string } | undefined)?.label ?? 'Teléfono';
    const reply = (body: Record<string, unknown>) => {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'result', id, ...body }));
    };
    // Segunda comprobación (además del relay): solo métodos permitidos y datos JSON simples.
    if (!isRemoteMethod(method)) return reply({ ok: false, error: 'Esa acción solo se puede hacer en la computadora.' });
    const args = Array.isArray(msg.args) ? msg.args : [];
    const limit = method === 'chatSend' ? 40_000_000 : method === 'submitTask' || method === 'taskStart' ? 20_000_000 : 2_000_000;
    if (!isPlainJson(args, limit)) return reply({ ok: false, error: 'Argumentos inválidos.' });
    // Desde el teléfono no se hace commit automático: aplicar deja los cambios para revisar en la computadora.
    if (method === 'apply') args[1] = false;
    try {
      const value =
        method === 'remoteInfo'
          ? ({ device: deviceName(), project: await this.deps.info() } satisfies RemoteInfoDto)
          : await (this.deps.local?.(method, args, phone) ?? this.deps.call(method, args));
      this.log(phone, method, true);
      reply({ ok: true, value: value ?? null });
    } catch (e) {
      const error = (e as Error).message;
      this.log(phone, method, false, error);
      reply({ ok: false, error });
    }
  }
}
