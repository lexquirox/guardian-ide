import { type RemoteInfoDto, type RemotePairingDto, type RemoteStatusDto } from '@guardian/contracts';
/**
 * Control desde el teléfono. La app abre una conexión SALIENTE (wss) al relay;
 * la computadora no expone ningún puerto. Los teléfonos vinculados piden acciones
 * de REMOTE_METHODS y se ejecutan aquí igual que si las pidiera la propia ventana:
 * pasan por Guardian, su auditoría y sus controles.
 */
export declare const DEFAULT_RELAY = "wss://guardian.info-mat.com/relay/desktop";
export interface RemoteSettings {
    enabled?: boolean;
    relay?: string;
    deviceId?: string;
}
export interface RemoteDeps {
    call(method: string, args: unknown[]): Promise<unknown>;
    /** Métodos que resuelve el propio escritorio (la app en ejecución y su vista). */
    local?(method: string, args: unknown[]): Promise<unknown> | undefined;
    info(): Promise<RemoteInfoDto['project']>;
    readSettings(): RemoteSettings;
    writeSettings(s: RemoteSettings): void;
    getSecret(): string | undefined;
    setSecret(v: string): void;
    /** Avisa a las ventanas de un cambio de estado. */
    notify(status: RemoteStatusDto): void;
    /** Para pruebas: implementación de WebSocket. */
    WebSocketImpl?: typeof WebSocket;
}
export declare function deviceName(): string;
export declare function validRelayUrl(raw: string): string;
/** URL https de la PWA para el QR (mismo dominio que el relay). */
export declare function pairUrl(relay: string, code: string): string;
export declare class RemoteLink {
    private readonly deps;
    private ws;
    private state;
    private error;
    private phones;
    private retry;
    private retryTimer;
    private waitingCode;
    private stopped;
    /** Últimas acciones pedidas desde el teléfono (se ven en Ajustes). */
    private recent;
    constructor(deps: RemoteDeps);
    status(): RemoteStatusDto;
    /** Arranca si quedó activado en una sesión anterior. */
    boot(): void;
    setEnabled(on: boolean): Promise<RemoteStatusDto>;
    setRelay(raw: string): Promise<RemoteStatusDto>;
    pair(): Promise<RemotePairingDto>;
    revoke(phoneId: string): Promise<RemoteStatusDto>;
    private credentials;
    private start;
    private stop;
    private set;
    private send;
    private connect;
    private schedule;
    private onMessage;
    private log;
    private onCall;
}
