import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { LlmPresetDto, LlmStatusDto, LlmTestDto } from '@guardian/contracts';
import { Router, RouterLink } from '@angular/router';
import { Attention } from '../core/attention';
import { GuardianClient } from '../core/guardian-client';
import { UiPrefs } from '../core/ui-prefs';
import { LangSwitch } from '../shared/lang-switch';
import { Icon } from '../shared/icon';
import { ConfigLink } from '../shared/config-link';

const ICONS: Record<string, string> = {
  anthropic: 'spark',
  'claude-code': 'terminal',
  openai: 'layers',
  gemini: 'globe',
  qwen: 'bolt',
  ollama: 'server',
  'openai-compatible': 'code',
};

/**
 * Ajustes: proyecto, conexión y asistente de IA.
 * Tarjetas de proveedor según .guardian/design/selection/seleccion.md
 */
import { AboutCard } from '../shared/about-card';
@Component({
  selector: 'app-ajustes',
  imports: [AboutCard, FormsModule, Icon, LangSwitch, RouterLink, ConfigLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-head">
      <h1>Ajustes</h1>
      <p class="muted">Apariencia, proyecto, conexión y el modelo de IA que usa Guardian.</p>
      <div class="lang-row"><span class="muted">Idioma de la interfaz y de las respuestas de la IA</span><app-lang-switch /></div>
    </header>

    <section class="panel">
      <header class="panel__head">
        <div>
          <h2>Apariencia</h2>
          <p class="muted">Temas definidos en <app-config-link path=".guardian/design/design.yaml" key="themes" label=".guardian/design/design.yaml" /> (themes). Se guarda en este equipo.</p>
        </div>
        <a class="btn" routerLink="/seguridad"><app-icon name="lock" [size]="18" /> Opciones de seguridad</a>
      </header>
      <div class="themes" role="radiogroup" aria-label="Tema">
        @for (t of prefs.themes; track t.id) {
          <button type="button" class="theme" role="radio" [attr.aria-checked]="prefs.theme() === t.id" [class.is-active]="prefs.theme() === t.id" (click)="prefs.setTheme(t.id)">
            <app-icon [name]="t.id === 'sistema' ? 'monitor' : t.scheme === 'dark' ? 'moon' : 'sun'" [size]="20" />
            <span>{{ t.label }}</span>
          </button>
        }
      </div>
      <label class="switch-row">
        <input type="checkbox" role="switch" [checked]="prefs.railCollapsed()" (change)="prefs.toggleRail()" />
        <span>Menú lateral contraído (solo iconos)</span>
      </label>
      <label class="switch-row">
        <input type="checkbox" role="switch" [checked]="prefs.barkSound()" (change)="prefs.barkSound.set(!prefs.barkSound())" />
        <span>Ladrido de la mascota al pulsarla</span>
      </label>
      <label class="switch-row">
        <input type="checkbox" role="switch" [checked]="prefs.alertSound()" (change)="prefs.alertSound.set(!prefs.alertSound())" />
        <span>Sonido cuando llega algo para aprobar o revisar</span>
        <button type="button" class="link-btn" (click)="attention.chime()">Probar</button>
      </label>
    </section>

    @if (client.isDesktop) {
      <section class="panel">
        <header class="panel__head">
          <div>
            <h2>Asistente de IA</h2>
            <p class="muted">Elige el modelo. Todo lo que propone pasa por las mismas verificaciones de Guardian.</p>
          </div>
          @if (current(); as c) { <span class="badge badge-ok">Activo: {{ c.label }}</span> }
        </header>

        @if (status(); as s) {
          <div class="providers" role="radiogroup" aria-label="Proveedor de IA">
            @for (p of s.presets; track p.id) {
              <button type="button" class="choice" role="radio" [attr.aria-checked]="pick() === p.id" [class.is-selected]="pick() === p.id" (click)="choose(p)">
                <span class="choice__bubble"><app-icon [name]="icon(p.id)" [size]="22" /></span>
                <strong>{{ p.label }}</strong>
                <span class="choice__tag">{{ p.auth === 'session' ? 'Tu sesión' : p.auth === 'none' ? 'Local' : (s.keys[p.id] ? 'Clave guardada' : 'API key') }}</span>
              </button>
            }
          </div>

          @if (preset(); as p) {
            <form class="form" (submit)="$event.preventDefault(); save()">
              <p class="muted">{{ p.description }} <a [href]="p.docsUrl" target="_blank" rel="noopener">Documentación</a></p>

              @if (p.id === 'claude-code') {
                <ol class="steps">
                  <li>
                    <span class="step__num">1</span>
                    <div>
                      <strong>Inicia sesión en la Terminal</strong>
                      <p class="muted">Se abre la Terminal con <code>claude</code>. Escribe <code>/login</code> y sigue los pasos del CLI oficial. Guardian nunca ve tus credenciales.</p>
                      <button type="button" class="btn" (click)="openLogin()"><app-icon name="terminal" [size]="18" /> Abrir Terminal</button>
                    </div>
                  </li>
                  <li>
                    <span class="step__num">2</span>
                    <div>
                      <strong>Guarda y verifica tu sesión</strong>
                      <p class="muted">Guardian ejecuta <code>claude -p</code> sin herramientas y comprueba que responde.</p>
                    </div>
                  </li>
                </ol>
                <p class="note">Uso personal en tu equipo. Anthropic no permite que apps de terceros ofrezcan el inicio de sesión de Claude a otras personas: si distribuyes Guardian, cada usuario debe usar su propia API key.</p>
              }

              <label class="field">
                <span class="field__label">Modelo{{ p.auth === 'session' ? ' (opcional)' : '' }}</span>
                <input [(ngModel)]="model" name="model" [placeholder]="p.defaultModel ?? p.modelHint" autocomplete="off" />
                <span class="muted">{{ p.modelHint }}</span>
              </label>

              @if (p.regions?.length) {
                <label class="field">
                  <span class="field__label">Región</span>
                  <select [(ngModel)]="baseUrl" name="region">
                    @for (r of p.regions; track r.id) { <option [value]="r.baseUrl">{{ r.label }}</option> }
                  </select>
                  <span class="muted">La misma región donde creaste la API key en Qwen Cloud (<a href="https://home.qwencloud.com/api-keys" target="_blank" rel="noopener">home.qwencloud.com</a>): una clave de otra región se rechaza (401).</span>
                </label>
              }

              @if (p.customBaseUrl) {
                <label class="field">
                  <span class="field__label">URL base de la API</span>
                  <input [(ngModel)]="baseUrl" name="baseUrl" placeholder="https://api.servicio.com/v1" required />
                  <span class="muted">Solo https (http únicamente para localhost).</span>
                </label>
              }

              @if (p.auth === 'api-key') {
                <label class="field">
                  <span class="field__label">API key</span>
                  <input [(ngModel)]="apiKey" name="apiKey" type="password" autocomplete="off"
                    [placeholder]="status()?.keys?.[p.id] ? 'Guardada y cifrada · escribe para reemplazarla' : 'Pega tu clave'" />
                  <span class="muted">Se cifra con el almacén seguro del sistema (Keychain en macOS) y no vuelve a mostrarse.</span>
                </label>
              }

              <div class="actions">
                <button class="btn btn-primary" type="submit" [disabled]="busy()">{{ busy() ? 'Guardando…' : 'Guardar' }}</button>
                <button class="btn" type="button" (click)="test()" [disabled]="busy() || testing()">
                  <app-icon name="check" [size]="18" /> {{ testing() ? 'Probando…' : (p.id === 'claude-code' ? 'Verificar sesión' : 'Probar conexión') }}
                </button>
              </div>

              @if (result(); as r) {
                <div class="result" [class.result--ok]="r.ok" role="status">
                  <app-icon [name]="r.ok ? 'check' : 'alert'" [size]="18" />
                  <div>
                    @if (r.claudeCode; as cc) {
                      <strong>{{ !cc.installed ? 'Claude Code no está instalado' : cc.loggedIn ? 'Sesión activa' : 'Sin sesión activa' }}</strong>
                      @if (cc.version) { <span class="muted"> · {{ cc.version }}</span> }
                    } @else {
                      <strong>{{ r.ok ? 'Conexión correcta' : 'No se pudo conectar' }}</strong>
                      @if (r.ms) { <span class="muted"> · {{ r.ms }} ms</span> }
                    }
                    @if (r.error) { <p class="muted">{{ r.error }}</p> }
                    @if (r.claudeCode && !r.claudeCode.installed) { <p class="muted">Instálalo con <code>npm install -g &#64;anthropic-ai/claude-code</code> y vuelve a verificar.</p> }
                  </div>
                </div>
              }
              @if (message()) { <p class="badge" role="status">{{ message() }}</p> }
            </form>
          }
        } @else if (loadError(); as err) {
          <div class="load-error" role="alert">
            <p><strong>No se pudo leer la configuración de la IA.</strong></p>
            <p class="muted">{{ err }}</p>
            <button type="button" class="btn" (click)="load()">Reintentar</button>
          </div>
        } @else {
          <p class="muted">Cargando proveedores…</p>
        }
      </section>

      <section class="panel">
        <header class="panel__head">
          <div>
            <h2>Proyecto</h2>
            <p class="muted">{{ client.project().path ?? 'Sin proyecto abierto' }}</p>
          </div>
          <div class="actions">
            <a class="btn" routerLink="/adecuacion"><app-icon name="shield" [size]="18" /> Diagnóstico y versiones</a>
            <button class="btn" type="button" (click)="changeProject()"><app-icon name="folder" [size]="18" /> Cambiar proyecto</button>
          </div>
        </header>
      </section>

      <section class="panel">
        <header class="panel__head">
          <div>
            <h2>Control desde el teléfono</h2>
            <p class="muted">Ahora tiene su propia sección en el menú: vincula tu teléfono (iPhone o Android) con el QR y revisa qué pidió.</p>
          </div>
          <a class="btn" routerLink="/telefono"><app-icon name="phone" [size]="18" /> Abrir Teléfono</a>
        </header>
      </section>
    } @else if (client.isRelay) {
      <section class="panel">
        <header class="panel__head">
          <div>
            <h2>Vinculado a {{ client.relay()?.device?.name ?? 'tu computadora' }}</h2>
            <p class="muted">{{ client.relay()?.device?.online ? 'En línea' : 'Sin conexión' }} · {{ client.project().name ?? 'sin proyecto abierto' }}. Lo que pides desde aquí se ejecuta en esa computadora y pasa por Guardian.</p>
          </div>
          <a class="btn" routerLink="/chat"><app-icon name="chat" [size]="18" /> Ir al chat</a>
        </header>
        <div class="actions">
          <a class="btn" routerLink="/mi-app"><app-icon name="monitor" [size]="18" /> Mi app</a>
          <a class="btn" routerLink="/automatizacion"><app-icon name="bolt" [size]="18" /> Automatizaciones</a>
          <a class="btn" routerLink="/historial"><app-icon name="history" [size]="18" /> Historial</a>
          <button class="btn" type="button" (click)="unlink()">Desvincular este teléfono</button>
        </div>
      </section>
    } @else {
      <form class="panel form" (submit)="$event.preventDefault(); connect()">
        <h2>Conexión al servidor</h2>
        <label class="field"><span class="field__label">URL de la API</span><input [(ngModel)]="url" name="url" placeholder="https://api.tudominio.com" required /></label>
        <label class="field"><span class="field__label">Token</span><input [(ngModel)]="token" name="token" type="password" autocomplete="off" required /></label>
        <p class="muted">El token se guarda solo en memoria (nunca en localStorage). El modelo de IA del servidor se elige en <app-config-link path=".guardian/guardian.config.yaml" key="provider.name" label=".guardian/guardian.config.yaml" /> (provider.name).</p>
        <div class="actions"><button class="btn btn-primary" type="submit">Conectar</button></div>
        @if (message()) { <p class="badge" role="status">{{ message() }}</p> }
      </form>
    }

    @defer (on viewport) { <app-about-card /> } @placeholder { <div class="about-ph"></div> }
  `,
  styles: `
    .about-ph { min-height: 160px; }
    .load-error { display: grid; gap: var(--space-2); justify-items: start; padding: var(--space-4); border-radius: var(--radius-md); background: var(--color-warning-soft); }
    .load-error p { margin: 0; }
    :host { display: grid; gap: var(--space-6); max-width: 960px; margin: 0 auto; }
    .page-head h1 { margin-bottom: var(--space-2); }
    .lang-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); margin-top: var(--space-3); }
    .panel { display: grid; gap: var(--space-4); padding: var(--space-6); border-radius: var(--radius-lg); background: var(--color-surface); box-shadow: 0 8px 24px var(--color-shadow-soft); }
    .panel__head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--space-3); }
    .panel__head h2 { margin-bottom: var(--space-1); }
    .panel__head p { margin: 0; }
    .themes { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: var(--space-3); }
    .theme {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      min-height: 56px;
      padding: 0 var(--space-4);
      border: 1px solid var(--color-border);
      border-radius: var(--radius-md);
      background: var(--color-surface);
      color: var(--color-text);
      font: inherit;
      white-space: nowrap;
      cursor: pointer;
      transition: background var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard);
    }
    .theme:hover { background: var(--color-surface-alt); }
    .theme.is-active { background: var(--color-primary); border-color: var(--color-primary); color: var(--color-primary-contrast); box-shadow: 0 8px 20px var(--color-shadow-primary); }
    .switch-row { display: flex; align-items: center; gap: var(--space-3); min-height: 44px; font-size: var(--font-sm); }
    .link-btn { border: 0; background: none; color: var(--color-primary); font: inherit; font-size: var(--font-sm); text-decoration: underline; cursor: pointer; }
    .switch-row input { width: 20px; height: 20px; accent-color: var(--color-primary); }
    .badge-ok { background: var(--color-success-soft); color: var(--color-success); }

    .providers { display: grid; gap: var(--space-3); grid-template-columns: repeat(2, 1fr); }
    .choice {
      display: grid;
      justify-items: center;
      gap: var(--space-2);
      padding: var(--space-4) var(--space-3);
      border: 1px solid var(--color-border);
      border-radius: var(--radius-lg);
      background: var(--color-surface);
      color: var(--color-text);
      font: inherit;
      font-size: var(--font-sm);
      text-align: center;
      cursor: pointer;
      transition: transform var(--dur-base) var(--ease-standard), box-shadow var(--dur-base) var(--ease-standard), background var(--dur-base) var(--ease-standard);
    }
    .choice:hover { transform: translateY(-4px); }
    .choice:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 4px; }
    .choice__bubble { display: grid; place-items: center; width: 48px; height: 48px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .choice__tag { font-size: var(--font-xs); color: var(--color-text-muted); }
    .choice.is-selected { border-color: var(--color-primary); background: var(--color-primary); color: var(--color-primary-contrast); box-shadow: 0 16px 32px var(--color-shadow-primary); }
    .choice.is-selected .choice__tag { color: var(--color-primary-contrast); }
    .choice.is-selected .choice__bubble { background: var(--color-primary-strong); color: var(--color-primary-contrast); }

    .form { display: grid; gap: var(--space-4); }
    .field { display: grid; gap: var(--space-1); }
    .field__label { font-size: var(--font-sm); font-weight: 600; }
    .actions { display: flex; flex-wrap: wrap; gap: var(--space-3); }
    .steps { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-4); }
    .steps li { display: flex; gap: var(--space-3); }
    .steps p { margin: var(--space-1) 0 var(--space-2); }
    .step__num { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); font-weight: 600; }
    .note { margin: 0; padding: var(--space-3) var(--space-4); border-radius: var(--radius-sm); background: var(--color-warning-soft); font-size: var(--font-sm); }
    .result { display: flex; gap: var(--space-3); align-items: flex-start; padding: var(--space-3) var(--space-4); border-radius: var(--radius-sm); background: var(--color-surface-alt); color: var(--color-danger); }
    .result--ok { background: var(--color-success-soft); color: var(--color-success); }
    .result div { color: var(--color-text); }
    .result p { margin: var(--space-1) 0 0; }
    code { font-size: var(--font-xs); }

    @media (min-width: 720px) {
      .providers { grid-template-columns: repeat(3, 1fr); }
    }
    @media (prefers-reduced-motion: reduce) {
      .choice:hover { transform: none; }
    }
  `,
})
export class Ajustes {
  protected readonly client = inject(GuardianClient);
  protected readonly prefs = inject(UiPrefs);
  private readonly router = inject(Router);
  protected readonly attention = inject(Attention);

  protected readonly status = signal<LlmStatusDto | undefined>(undefined);
  protected readonly pick = signal<string>('');
  protected readonly preset = computed<LlmPresetDto | undefined>(() => this.status()?.presets.find((p) => p.id === this.pick()));
  protected readonly current = computed(() => {
    const s = this.status();
    return s?.presets.find((p) => p.id === (s.selected?.id ?? 'anthropic'));
  });
  protected readonly model = signal('');
  protected readonly baseUrl = signal('');
  protected readonly apiKey = signal('');
  protected readonly busy = signal(false);
  protected readonly testing = signal(false);
  protected readonly result = signal<LlmTestDto | undefined>(undefined);
  protected readonly message = signal('');

  protected readonly url = signal(this.client.apiUrl());
  protected readonly token = signal('');

  constructor() {
    if (this.client.isDesktop) void this.load();
  }

  icon(id: string): string {
    return ICONS[id] ?? 'spark';
  }

  protected readonly loadError = signal('');

  /** Antes, si esto fallaba la sección quedaba en "Cargando…" para siempre y sin aviso. */
  protected async load(): Promise<void> {
    this.loadError.set('');
    try {
      const s = await this.client.llm.status();
      this.status.set(s);
      const sel = s.selected ?? { id: 'anthropic' };
      this.pick.set(sel.id);
      this.model.set(sel.model ?? '');
      this.baseUrl.set(sel.baseUrl ?? s.presets.find((p) => p.id === sel.id)?.regions?.[0]?.baseUrl ?? '');
    } catch (e) {
      this.loadError.set((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  }

  choose(p: LlmPresetDto): void {
    this.pick.set(p.id);
    const sel = this.status()?.selected;
    this.model.set(sel?.id === p.id ? (sel.model ?? '') : '');
    this.baseUrl.set(sel?.id === p.id ? (sel.baseUrl ?? p.regions?.[0]?.baseUrl ?? '') : (p.regions?.[0]?.baseUrl ?? ''));
    this.apiKey.set('');
    this.result.set(undefined);
    this.message.set('');
  }

  async save(): Promise<boolean> {
    this.busy.set(true);
    this.message.set('');
    try {
      await this.client.llm.save({ id: this.pick(), model: this.model(), baseUrl: this.baseUrl() || undefined, apiKey: this.apiKey() || undefined });
      this.apiKey.set('');
      await this.load();
      this.message.set('Guardado. Guardian ya usa este proveedor.');
      return true;
    } catch (e) {
      this.message.set((e as Error).message);
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  async test(): Promise<void> {
    // Se prueba lo que está en pantalla: primero se guarda.
    if (!(await this.save())) return;
    this.testing.set(true);
    this.result.set(undefined);
    try {
      this.result.set(await this.client.llm.test());
    } catch (e) {
      this.result.set({ ok: false, error: (e as Error).message });
    } finally {
      this.testing.set(false);
    }
  }

  async openLogin(): Promise<void> {
    await this.client.llm.openLogin();
    this.message.set('Terminal abierta: escribe /login, termina el proceso y luego pulsa "Verificar sesión".');
  }

  protected async unlink(): Promise<void> {
    await this.client.relayLogout();
    await this.router.navigate(['/vincular']);
  }

  async changeProject(): Promise<void> {
    const s = await this.client.openProject();
    if (s.ready && s.initialized) await this.router.navigate(['/adecuacion']);
  }

  async connect(): Promise<void> {
    try {
      this.client.configureRemote(this.url(), this.token());
      const h = await this.client.health();
      await this.client.refreshProject();
      this.message.set(h.ok ? `Conectado (modo ${h.mode}, v${h.version}).` : 'El servidor respondió con error.');
    } catch (e) {
      this.client.disconnect();
      this.message.set((e as Error).message);
    }
  }
}
