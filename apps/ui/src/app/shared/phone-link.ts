import { ChangeDetectionStrategy, Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { RemotePairingDto, RemoteStatusDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

const METHOD_LABEL: Record<string, string> = {
  chatSend: 'Mensaje en el chat',
  submitTask: 'Encargo a la IA',
  taskStart: 'Encargo a la IA',
  taskCancel: 'Canceló un encargo',
  approve: 'Aprobó una propuesta',
  reject: 'Rechazó una propuesta',
  apply: 'Aplicó una propuesta',
  automationCreate: 'Creó una automatización',
  automationUpdate: 'Cambió una automatización',
};

/**
 * Ajustes → Teléfono. Activa la conexión saliente con el relay, vincula un teléfono (iPhone o Android)
 * con un QR de un solo uso y muestra qué pidió cada teléfono.
 * Diseño: panel de Ajustes con interruptor y lista con icono circular.
 */
@Component({
  selector: 'app-phone-link',
  imports: [DatePipe, FormsModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="panel">
      <header class="panel__head">
        <div>
          <h2>Control desde el teléfono</h2>
          <p class="muted">Chatea con la IA, crea encargos, aprueba propuestas y lanza automatizaciones desde tu teléfono, sea iPhone o Android. Todo se ejecuta aquí, en esta computadora, y pasa por Guardian.</p>
        </div>
        @if (st(); as s) {
          <span class="state" [class]="'state--' + s.state" role="status">
            <span class="state__dot" aria-hidden="true"></span>{{ stateLabel() }}
          </span>
        }
      </header>

      @if (st(); as s) {
        <label class="switch-row">
          <input type="checkbox" role="switch" [checked]="s.enabled" [disabled]="busy()" (change)="toggle(!s.enabled)" />
          <span>Permitir que mis teléfonos vinculados controlen esta app</span>
        </label>
        @if (s.error && s.state !== 'conectado') { <p class="note" role="alert">{{ s.error }}</p> }

        @if (s.enabled) {
          @if (pairing(); as p) {
            <div class="pair">
              <img class="pair__qr" [src]="p.qrImage" alt="Código QR para vincular el teléfono" width="200" height="200" />
              <div class="pair__text">
                <strong>Escanéalo con la cámara de tu teléfono</strong>
                <ol class="howto">
                  <li><strong>iPhone:</strong> abre el enlace en Safari, toca <strong>Compartir</strong> → <strong>Añadir a pantalla de inicio</strong> y abre Guardian desde el icono; escribe ahí el código de abajo.</li>
                  <li><strong>Android:</strong> abre el enlace en Chrome y queda vinculado al instante. Si quieres el icono, usa el menú <strong>⋮</strong> → <strong>Instalar app</strong>.</li>
                </ol>
                <p class="muted">Código (también sirve en <code>{{ host() }}/app</code>):</p>
                <p class="code" aria-label="Código de vinculación">{{ p.code.slice(0, 4) }}-{{ p.code.slice(4) }}</p>
                <p class="muted small">Vale una sola vez y vence {{ p.expiresAt | date: 'HH:mm' }}.</p>
                <button class="btn" type="button" (click)="pairing.set(undefined)">Listo</button>
              </div>
            </div>
          } @else {
            <div class="actions">
              <button class="btn btn-primary" type="button" [disabled]="busy() || s.state !== 'conectado'" (click)="pair()">
                <app-icon name="plus" [size]="18" /> Vincular un teléfono
              </button>
            </div>
          }

          <label class="switch-row">
            <input type="checkbox" role="switch" [checked]="!!s.allowDeploy" [disabled]="busy()" (change)="allowDeploy(!s.allowDeploy)" />
            <span>Permitir desplegar y revertir desde el teléfono <span class="muted small">(cada despliegue se confirma en el teléfono y queda en la auditoría)</span></span>
          </label>

          <h3>Teléfonos vinculados</h3>
          <ul class="list">
            @for (ph of s.phones; track ph.id) {
              <li class="item">
                <span class="bubble"><app-icon name="phone" [size]="18" /></span>
                <div class="item__body"><strong>{{ ph.label }}</strong><span class="muted small">Vinculado {{ ph.createdAt | date: 'd MMM' }} · último uso {{ ph.lastSeen | date: 'd MMM, HH:mm' }}</span></div>
                <button class="btn btn-sm" type="button" (click)="revoke(ph.id)">Quitar</button>
              </li>
            } @empty {
              <li class="muted small">Ninguno todavía.</li>
            }
          </ul>

          @if (s.recent?.length) {
            <h3>Lo último que pidieron</h3>
            <ul class="list">
              @for (r of s.recent; track r.at + r.method) {
                <li class="item item--flat">
                  <span class="dot" [class.dot--bad]="!r.ok" aria-hidden="true"></span>
                  <div class="item__body"><span>{{ label(r.method) }} <span class="muted">· {{ r.phone }}</span></span>@if (r.error) { <span class="muted small">{{ r.error }}</span> }</div>
                  <span class="muted small">{{ r.at | date: 'HH:mm' }}</span>
                </li>
              }
            </ul>
          }

          <details class="adv">
            <summary>Avanzado</summary>
            <label class="field"><span class="field__label">Relay</span>
              <input [ngModel]="relayUrl()" (ngModelChange)="relayUrl.set($event)" name="relay" spellcheck="false" autocomplete="off" />
            </label>
            <div class="actions"><button class="btn btn-sm" type="button" [disabled]="busy()" (click)="saveRelay()">Guardar</button></div>
            <p class="muted small">La computadora se conecta hacia afuera (wss); no abre puertos. El teléfono solo puede pedir chat, encargos, propuestas y automatizaciones; la terminal, los archivos y los ajustes quedan en la computadora. Desde el teléfono, aplicar nunca hace commit.</p>
          </details>
        }
      } @else if (error()) {
        <p class="note" role="alert">{{ error() }}</p>
      }
      @if (message()) { <p class="note" role="alert">{{ message() }}</p> }
    </section>
  `,
  styles: `
    .panel { display: grid; gap: var(--space-4); padding: var(--space-6); border-radius: var(--radius-lg); background: var(--color-surface); box-shadow: 0 8px 24px var(--color-shadow-soft); }
    .panel__head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--space-3); }
    .panel__head > div { flex: 1; min-width: 240px; }
    .panel__head h2 { margin-bottom: var(--space-1); }
    .panel__head p { margin: 0; }
    h3 { margin: var(--space-2) 0 0; font-size: var(--font-sm); font-weight: 600; }
    .state { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--color-surface-alt); font-size: var(--font-sm); }
    .state__dot { width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--color-text-muted); }
    .state--conectado { background: var(--color-success-soft); color: var(--color-success); }
    .state--conectado .state__dot { background: var(--color-success); }
    .state--conectando .state__dot { background: var(--color-warning); }
    .state--sin-conexion { background: var(--color-warning-soft); }
    .state--sin-conexion .state__dot { background: var(--color-danger); }
    .switch-row { display: flex; align-items: center; gap: var(--space-3); min-height: 44px; font-size: var(--font-sm); }
    .switch-row input { width: 20px; height: 20px; accent-color: var(--color-primary); }
    .note { margin: 0; padding: var(--space-3) var(--space-4); border-radius: var(--radius-sm); background: var(--color-warning-soft); font-size: var(--font-sm); }
    .actions { display: flex; flex-wrap: wrap; gap: var(--space-3); }
    .btn-primary { display: inline-flex; align-items: center; gap: var(--space-2); }
    .btn-sm { min-height: 36px; padding: 0 var(--space-3); font-size: var(--font-sm); }
    .pair { display: flex; flex-wrap: wrap; gap: var(--space-6); align-items: flex-start; padding: var(--space-4); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .pair__qr { width: 200px; height: 200px; border-radius: var(--radius-sm); background: var(--color-surface); image-rendering: pixelated; }
    .pair__text { flex: 1; min-width: 220px; display: grid; gap: var(--space-2); justify-items: start; font-size: var(--font-sm); }
    .pair__text p { margin: 0; }
    .howto { margin: 0; padding-left: var(--space-6); display: grid; gap: var(--space-1); }
    .code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-2xl); letter-spacing: 0.12em; }
    .small { font-size: var(--font-xs); }
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .item { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .item--flat { padding: var(--space-2) var(--space-3); }
    .item__body { flex: 1; min-width: 0; display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .bubble { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: var(--radius-full); background: var(--color-info-soft); color: var(--color-info); }
    .dot { flex: none; width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--color-success); }
    .dot--bad { background: var(--color-danger); }
    .adv summary { cursor: pointer; font-size: var(--font-sm); color: var(--color-text-muted); }
    .adv { display: grid; gap: var(--space-2); }
    .field { display: grid; gap: var(--space-1); margin-top: var(--space-2); }
    .field__label { font-size: var(--font-sm); font-weight: 600; }
    code { font-size: var(--font-xs); }
  `,
})
export class PhoneLink implements OnInit, OnDestroy {
  private readonly client = inject(GuardianClient);
  protected readonly st = signal<RemoteStatusDto | undefined>(undefined);
  protected readonly pairing = signal<RemotePairingDto | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly message = signal('');
  protected readonly relayUrl = signal('');
  private off?: () => void;

  protected readonly stateLabel = computed(() => {
    const s = this.st()?.state;
    return s === 'conectado' ? 'Conectado' : s === 'conectando' ? 'Conectando…' : s === 'sin-conexion' ? 'Sin conexión' : 'Apagado';
  });
  protected readonly host = computed(() => {
    try {
      return new URL(this.st()?.relay ?? '').host;
    } catch {
      return '';
    }
  });

  async ngOnInit(): Promise<void> {
    try {
      const s = await this.client.remote.status();
      this.st.set(s);
      this.relayUrl.set(s.relay);
      this.off = this.client.remote.onChanged((n) => this.st.set(n));
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  ngOnDestroy(): void {
    this.off?.();
  }

  protected label(m: string): string {
    return METHOD_LABEL[m] ?? m;
  }

  private async run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    this.busy.set(true);
    this.message.set('');
    try {
      return await fn();
    } catch (e) {
      this.message.set((e as Error).message);
      return undefined;
    } finally {
      this.busy.set(false);
    }
  }

  protected async toggle(on: boolean): Promise<void> {
    const s = await this.run(() => this.client.remote.enable(on));
    if (s) this.st.set(s);
    if (!on) this.pairing.set(undefined);
  }

  protected async allowDeploy(on: boolean): Promise<void> {
    const s = await this.run(() => this.client.remote.allowDeploy(on));
    if (s) this.st.set(s);
  }

  protected async pair(): Promise<void> {
    const p = await this.run(() => this.client.remote.pair());
    if (p) this.pairing.set(p);
  }

  protected async revoke(id: string): Promise<void> {
    const s = await this.run(() => this.client.remote.revoke(id));
    if (s) this.st.set(s);
  }

  protected async saveRelay(): Promise<void> {
    const s = await this.run(() => this.client.remote.relay(this.relayUrl()));
    if (s) this.st.set(s);
  }
}
