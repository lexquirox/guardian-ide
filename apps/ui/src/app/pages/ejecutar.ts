import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, untracked, viewChild, viewChildren } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { LinkedApiDto, RunAppDto, RunFixDto, RunIssueDto, RunScriptDto } from '@guardian/contracts';
import { WorkContext } from '../core/work-context';
import { PREVIEWS } from '../core/design.generated';
import { GuardianClient } from '../core/guardian-client';
import { TerminalSession } from '../core/terminal-session';
import { Icon } from '../shared/icon';

/** Solo se previsualizan URLs locales o https (igual que la CSP del escritorio). */
function safeUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:') return u.toString();
    if (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)) return u.toString();
  } catch {
    /* inválida */
  }
  return undefined;
}

/**
 * Ejecutar el proyecto con un clic y verlo a la vez en móvil y escritorio.
 * Los scripts salen del package.json del proyecto; los logs llegan en vivo.
 */
/** Texto de un error (sin el prefijo técnico del puente de Electron). */
function message(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

@Component({
  selector: 'app-ejecutar',
  imports: [Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!client.isDesktop) {
      <section class="card empty">
        <app-icon name="play" [size]="28" />
        <h1>Ejecutar el proyecto</h1>
        <p class="muted">Ejecutar scripts del proyecto está disponible en la app de escritorio.</p>
      </section>
    } @else if (elsewhere() && !detached()) {
      <section class="card empty">
        <app-icon name="play" [size]="28" />
        <h1>La ejecución está en otra ventana</h1>
        <p class="muted">La desacoplaste para verla aparte. Sigue ejecutándose; al cerrar esa ventana, vuelve aquí.</p>
        <div class="empty__cta">
          <button type="button" class="btn-run" (click)="client.detachWindow('ejecutar')"><app-icon name="external" [size]="14" /> Ir a la ventana</button>
          <button type="button" class="icon-btn icon-btn--text" (click)="dock()">Traer de vuelta</button>
        </div>
      </section>
    } @else {
      <section class="run" [class.run--window]="detached()">
        @if (scriptsLoaded() && !canServe() && appPath() === '.' && !otherServeApps().length) {
          <div class="setup" role="status">
            <app-icon name="alert" [size]="18" />
            <div class="setup__text">
              <strong>Este proyecto no tiene cómo levantarse para verlo</strong>
              <span>Solo tiene {{ scriptNames() || 'ningún script' }}, que compilan o prueban pero no muestran la app. Guardian puede agregar <code>npm run dev</code> (web + API juntas), <code>dev:web</code>, <code>dev:api</code> y los builds, sin tocar lo que ya existe.</span>
            </div>
            <button class="btn btn-primary" type="button" [disabled]="settingUp()" (click)="prepare()">{{ settingUp() ? 'Preparando…' : 'Preparar para ejecutar' }}</button>
          </div>
        }
        @if (setupDone(); as d) { <p class="howto"><app-icon name="check" [size]="14" /> Listo: {{ d }}</p> }
        @if (runError(); as e) {
          <p class="load-error" role="alert"><app-icon name="alert" [size]="16" /> {{ e }}
            @if (!scriptsLoaded()) { <button type="button" class="load-error__retry" (click)="loadScripts()"><app-icon name="refresh" [size]="14" /> Reintentar</button> }
          </p>
        }
        @if (appRun(); as r) {
          <p class="howto"><app-icon name="spark" [size]="14" /> Esta app se ejecuta con <code>npm run {{ r.script }}</code>@if (r.web) { (web en <code>{{ r.web }}</code>) }@if (r.api) { y la API en <code>{{ r.api }}</code> }. Pulsa Ejecutar y aquí verás la vista móvil y la de escritorio.@if (!run().running && !scripts().length) { Primero completa la estructura en Arquitectura. }</p>
        }
        <header class="bar">
          <span class="status" [class.status--on]="run().running">
            <span class="led" aria-hidden="true"></span>{{ run().running ? 'Ejecutando' : 'Detenido' }}
            @if (run().script) { · <span class="mono">npm run {{ run().script }}</span> }
          </span>
          @if (apps().length > 1) {
            <label class="select select--app" title="App del proyecto que se ejecuta (cada carpeta con package.json)">
              <span class="sr-only">App</span>
              <select [value]="appPath()" (change)="chooseApp($any($event.target).value)" [disabled]="run().running">
                @for (a of apps(); track a.path) {
                  <option [value]="a.path" [selected]="a.path === appPath()">{{ a.path === '.' ? 'Raíz del proyecto' : a.path }}{{ a.hasNodeModules ? '' : ' · sin dependencias' }}</option>
                }
              </select>
            </label>
          }
          <label class="select">
            <span class="sr-only">Script</span>
            <select [value]="script()" (change)="script.set($any($event.target).value)" [disabled]="!scripts().length">
              @for (s of scripts(); track s.name) { <option [value]="s.name" [selected]="s.name === script()">{{ s.name }}</option> } @empty { <option value="">Sin scripts en package.json</option> }
            </select>
          </label>
          @if (run().running) {
            <button type="button" class="btn-run btn-run--stop" (click)="stop()"><app-icon name="stop" [size]="14" /> Detener</button>
          } @else {
            <button type="button" class="btn-run" [disabled]="!script()" (click)="start()"><app-icon name="play" [size]="14" /> Ejecutar</button>
          }
          <span class="spacer"></span>
          @if (detached()) {
            <button type="button" class="icon-btn" (click)="dock()" title="Acoplar: volver a la ventana principal" aria-label="Acoplar a la ventana principal"><app-icon name="collapse" [size]="16" /></button>
          } @else {
            <button type="button" class="icon-btn" (click)="detach()" title="Desacoplar: ver la ejecución en su propia ventana" aria-label="Desacoplar la ejecución en otra ventana"><app-icon name="detach" [size]="16" /></button>
          }
          <label class="url">
            <app-icon name="globe" [size]="14" />
            <input [value]="url()" (change)="setUrl($any($event.target).value)" placeholder="http://localhost:4200" aria-label="URL de la vista previa" />
          </label>
          <button type="button" class="icon-btn" (click)="reload()" title="Recargar vistas" aria-label="Recargar vistas"><app-icon name="refresh" [size]="16" /></button>
          <button type="button" class="icon-btn" [disabled]="!url()" (click)="popout()" title="Abrir en ventana" aria-label="Abrir en ventana"><app-icon name="external" [size]="16" /></button>
          <div class="seg" role="group" aria-label="Vistas">
            <button type="button" [class.is-on]="view() === 'ambas'" (click)="view.set('ambas')">Ambas</button>
            <button type="button" [class.is-on]="view() === 'movil'" (click)="view.set('movil')"><app-icon name="phone" [size]="14" /></button>
            <button type="button" [class.is-on]="view() === 'web'" (click)="view.set('web')"><app-icon name="monitor" [size]="14" /></button>
          </div>
        </header>

        @if (linkedApis().length) {
          <section class="apis" aria-label="API vinculada">
            @for (a of linkedApis(); track a.id) {
              @let st = client.apiRuns()[a.id];
              <div class="api">
                <span class="led" [class.led--on]="st?.running" [class.led--ready]="st?.ready" aria-hidden="true"></span>
                <span><strong>API</strong> {{ a.name }}</span>
                <span class="muted">{{ !a.available ? 'carpeta no encontrada' : st?.running ? (st?.ready ? 'en ejecución' : 'arrancando…') : 'detenida' }}@if (st?.script) { · <span class="mono">npm run {{ st!.script }}</span> }@if (st?.url) { · <span class="mono">{{ st!.url }}</span> }</span>
                <span class="spacer"></span>
                @if (st?.issues?.length) { <a class="api__warn" routerLink="/datos" [queryParams]="{ seccion: 'backend' }"><app-icon name="alert" [size]="12" /> {{ st!.issues![0]!.title }}</a> }
                @if (st?.running) {
                  <button type="button" class="btn-run btn-run--stop btn-run--sm" (click)="stopApi(a.id)"><app-icon name="stop" [size]="12" /> Detener API</button>
                } @else {
                  <button type="button" class="btn-run btn-run--sm" [disabled]="!a.available || !(a.script || a.scripts[0])" (click)="startApi(a)"><app-icon name="play" [size]="12" /> Ejecutar API</button>
                }
              </div>
            }
          </section>
        }

        @if (issues().length) {
          <section class="issues" aria-label="Diagnóstico de ejecución">
            @for (i of issues(); track i.id) {
              <article class="issue" [class.issue--warn]="i.severity === 'warning'">
                <span class="issue__icon"><app-icon name="alert" [size]="16" /></span>
                <div class="issue__body">
                  <strong>{{ i.title }}</strong>
                  <p>{{ i.detail }}</p>
                  @if (i.evidence) { <code class="evidence">{{ i.evidence }}</code> }
                  <div class="fixes">
                    @for (f of i.fixes; track $index) {
                      <button type="button" class="fix" [class.fix--cmd]="isCommand(f)" [disabled]="run().running && run().task === 'fix'" (click)="applyFix(i, $index, f)">
                        <app-icon [name]="isCommand(f) ? 'lock' : f.kind === 'terminal' ? 'terminal' : f.kind === 'chat' ? 'chat' : f.kind === 'port' ? 'play' : 'spark'" [size]="12" /> {{ f.label }}
                      </button>
                    }
                  </div>
                  @if (hasCommand(i)) { <p class="perm"><app-icon name="lock" [size]="11" /> Los botones con candado ejecutan un comando en tu equipo: Guardian te mostrará el comando exacto y pedirá tu permiso.</p> }
                </div>
              </article>
            }
          </section>
        }

        <div class="stage" #stage>
          @if (frameUrl()) {
            @if (view() !== 'movil') {
              <figure class="device device--web">
                <figcaption><app-icon name="monitor" [size]="12" /> Escritorio · {{ previews.web.width }}×{{ previews.web.height }}</figcaption>
                <div class="screen" [style.width.px]="previews.web.width * webScale()" [style.height.px]="previews.web.height * webScale()">
                  <iframe #frame title="Vista escritorio" sandbox="allow-scripts allow-same-origin allow-forms" [style.width.px]="previews.web.width" [style.height.px]="previews.web.height" [style.transform]="'scale(' + webScale() + ')'"></iframe>
                </div>
              </figure>
            }
            @if (view() !== 'web') {
              <figure class="device device--mobile">
                <figcaption><app-icon name="phone" [size]="12" /> {{ previews.mobile.label ?? 'Móvil' }} · {{ previews.mobile.width }}×{{ previews.mobile.height }}</figcaption>
                <div class="phone" [style.width.px]="previews.mobile.width * mobileScale() + 20" [style.height.px]="previews.mobile.height * mobileScale() + 20">
                  <div class="screen screen--phone" [style.width.px]="previews.mobile.width * mobileScale()" [style.height.px]="previews.mobile.height * mobileScale()">
                    <iframe #frame title="Vista móvil" sandbox="allow-scripts allow-same-origin allow-forms" [style.width.px]="previews.mobile.width" [style.height.px]="previews.mobile.height" [style.transform]="'scale(' + mobileScale() + ')'"></iframe>
                  </div>
                </div>
              </figure>
            }
          } @else if (waiting()) {
            <div class="placeholder">
              <span class="spinner" aria-hidden="true"></span>
              <p><strong>Esperando a que {{ url() }} responda…</strong></p>
              <p class="muted">El servidor está arrancando o compilando. La vista previa se abre sola cuando acepte conexiones.</p>
            </div>
          } @else {
            <div class="placeholder">
              <app-icon name="play" [size]="32" />
              <p><strong>Ejecuta el proyecto para verlo aquí</strong></p>
              <p class="muted">Guardian detecta la URL del servidor de desarrollo (por ejemplo http://localhost:4200) y la muestra en móvil y escritorio a la vez.</p>
            </div>
          }
        </div>

        <section class="console" [class.console--open]="showLog()">
          <button type="button" class="console__head" (click)="showLog.set(!showLog())" [attr.aria-expanded]="showLog()">
            <app-icon name="terminal" [size]="14" /> Consola
            <span class="muted">{{ run().log.length }} línea(s)</span>
            @if (run().exitCode !== undefined && run().exitCode !== null && !run().running) { <span class="tag" [class.tag--bad]="run().exitCode !== 0">código {{ run().exitCode }}</span> }
          </button>
          @if (showLog()) {
            <pre class="log" #log>@for (l of run().log; track $index) {<span class="line" [class.line--err]="isError(l)">{{ l }}</span>}</pre>
          }
        </section>
      </section>
    }
  `,
  styles: `
    :host { display: block; height: 100%; }
    .run--window { height: 100dvh; }
    .empty__cta { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-2); }
    .icon-btn--text { width: auto; padding: 0 var(--space-3); }
    .empty { display: grid; justify-items: center; gap: var(--space-3); max-width: 520px; margin: var(--space-8) auto; text-align: center; }
    .run { display: grid; grid-template-rows: auto auto 1fr auto; height: calc(100dvh - 2 * var(--space-8)); min-height: 560px; border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); overflow: hidden; }
    .setup { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-4); background: var(--color-warning-soft); font-size: var(--font-sm); }
    .setup__text { flex: 1; min-width: 260px; display: grid; gap: var(--space-1); }
    .setup code { font-size: var(--font-xs); }
    .howto { margin: 0; padding: var(--space-2) var(--space-4); background: var(--color-info-soft); font-size: var(--font-sm); display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); }
    .howto code { font-size: var(--font-xs); }
    .apis { display: grid; gap: var(--space-1); padding: var(--space-2) var(--space-4); border-bottom: 1px solid var(--color-border); background: var(--color-surface-alt); }
    .api { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); font-size: var(--font-sm); }
    .api .led { width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--color-border); }
    .api .led--on { background: var(--color-warning); }
    .api .led--ready { background: var(--color-success); }
    .api__warn { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-warning); font-size: var(--font-xs); text-decoration: none; }
    .btn-run--sm { min-height: 28px; font-size: var(--font-xs); }
    .bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-3) var(--space-4); border-bottom: 1px solid var(--color-border); }
    .status { display: inline-flex; align-items: center; gap: var(--space-2); color: var(--color-text-muted); font-size: var(--font-sm); }
    .led { width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--color-text-muted); }
    .status--on { color: var(--color-text); }
    .status--on .led { background: var(--color-success); box-shadow: 0 0 0 4px var(--color-success-soft); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-xs); }
    .muted { color: var(--color-text-muted); font-size: var(--font-xs); }
    .spacer { flex: 1; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    .select select { min-height: 34px; padding: 0 var(--space-6) 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font-size: var(--font-sm); }
    .btn-run { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 34px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-sm); background: var(--color-success); color: var(--color-primary-contrast); font-size: var(--font-sm); font-weight: 600; cursor: pointer; }
    .btn-run[disabled] { opacity: 0.45; cursor: default; }
    .btn-run--stop { background: var(--color-danger); }
    .url { display: flex; align-items: center; gap: var(--space-2); min-width: 240px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-sm); color: var(--color-text-muted); }
    .url input { flex: 1; min-height: 32px; border: 0; background: transparent; color: var(--color-text); font: var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; }
    .url input:focus-visible { outline: none; }
    .url:focus-within { border-color: var(--color-primary); }
    .icon-btn { display: inline-grid; place-items: center; width: 34px; height: 34px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .icon-btn:hover:not([disabled]) { background: var(--color-surface-alt); color: var(--color-text); }
    .icon-btn[disabled] { opacity: 0.4; }
    .seg { display: inline-flex; padding: 2px; border-radius: var(--radius-sm); background: var(--color-surface-alt); }
    .seg button { display: inline-flex; align-items: center; min-height: 30px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); font-size: var(--font-xs); cursor: pointer; }
    .seg button.is-on { background: var(--color-surface); color: var(--color-text); }
    .stage { display: flex; align-items: flex-start; justify-content: center; gap: var(--space-6); padding: var(--space-6); overflow: auto; background: var(--color-surface-alt); }
    .device { display: grid; gap: var(--space-2); margin: 0; }
    figcaption { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-text-muted); font-size: var(--font-xs); }
    .screen { position: relative; overflow: hidden; border-radius: var(--radius-md); background: var(--color-surface); box-shadow: 0 12px 32px var(--color-shadow-soft); }
    .screen iframe { position: absolute; top: 0; left: 0; border: 0; transform-origin: 0 0; background: var(--color-surface); }
    .phone { display: grid; place-items: center; border-radius: var(--radius-xl); background: var(--color-navy); box-shadow: 0 16px 40px var(--color-shadow-soft); }
    .screen--phone { border-radius: var(--radius-lg); box-shadow: none; }
    .placeholder { display: grid; justify-items: center; align-self: center; gap: var(--space-2); max-width: 420px; color: var(--color-text-muted); text-align: center; }
    .placeholder p { margin: 0; }
    .issues { display: grid; gap: var(--space-2); padding: var(--space-3) var(--space-4); border-bottom: 1px solid var(--color-border); background: var(--color-surface); max-height: 34vh; overflow: auto; }
    .issue { display: flex; gap: var(--space-3); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-warning-soft); }
    .issue--warn { background: var(--color-surface-alt); }
    .issue__icon { flex: none; color: var(--color-danger); }
    .issue--warn .issue__icon { color: var(--color-warning); }
    .issue__body { display: grid; gap: var(--space-1); min-width: 0; font-size: var(--font-sm); }
    .issue__body p { margin: 0; }
    .evidence { display: block; padding: var(--space-1) var(--space-2); overflow: hidden; border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-danger); font: var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; text-overflow: ellipsis; white-space: nowrap; }
    .fixes { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-1); }
    .fix { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 30px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-sm); background: var(--color-primary); color: var(--color-primary-contrast); font: inherit; font-size: var(--font-xs); font-weight: 600; cursor: pointer; }
    .fix--cmd { background: var(--color-surface); color: var(--color-text); box-shadow: inset 0 0 0 1px var(--color-warning); }
    .fix[disabled] { opacity: 0.5; cursor: default; }
    .perm { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-text-muted); font-size: var(--font-xs); }
    .spinner { width: 28px; height: 28px; border: 3px solid var(--color-border); border-top-color: var(--color-primary); border-radius: var(--radius-full); animation: spin var(--dur-slow) var(--ease-standard) infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
    .console { border-top: 1px solid var(--color-border); background: var(--color-surface); }
    .console__head { display: flex; align-items: center; gap: var(--space-2); width: 100%; min-height: 34px; padding: 0 var(--space-4); border: 0; background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .tag { padding: 1px var(--space-2); border-radius: var(--radius-full); background: var(--color-success-soft); color: var(--color-success); }
    .tag--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .log { height: 200px; margin: 0; padding: var(--space-2) var(--space-4) var(--space-4); overflow: auto; background: var(--color-surface-alt); color: var(--color-text); font: var(--font-xs) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace; }
    .line { display: block; white-space: pre-wrap; overflow-wrap: anywhere; }
    .line--err { color: var(--color-danger); }
  `,
})
export class Ejecutar {
  protected readonly client = inject(GuardianClient);
  /** /ejecutar?ventana=1: la ejecución en su propia ventana. */
  readonly ventana = input<string>('');
  protected readonly detached = computed(() => this.ventana() === '1');
  protected readonly elsewhere = signal(false);
  private readonly channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('guardian.ejecutar');
  /** Apps del proyecto (raíz y subcarpetas con package.json) y la elegida. */
  protected readonly apps = signal<RunAppDto[]>([]);
  protected readonly appPath = signal('.');
  /** Otras apps (no la raíz) que sí pueden levantarse: no tiene sentido «preparar» la raíz. */
  protected readonly otherServeApps = computed(() => this.apps().filter((a) => a.path !== '.' && a.canServe));
  protected readonly previews = PREVIEWS;
  protected readonly scripts = signal<RunScriptDto[]>([]);
  protected readonly script = signal('');
  protected readonly view = signal<'ambas' | 'movil' | 'web'>('ambas');
  protected readonly showLog = signal(true);
  protected readonly manualUrl = signal('');
  private readonly nonce = signal(0);
  private readonly stage = viewChild<ElementRef<HTMLDivElement>>('stage');
  private readonly logEl = viewChild<ElementRef<HTMLPreElement>>('log');
  private readonly frames = viewChildren<ElementRef<HTMLIFrameElement>>('frame');
  private readonly stageWidth = signal(1200);
  private readonly stageHeight = signal(700);
  private observer?: ResizeObserver;

  protected readonly run = computed(() => this.client.run());
  /** APIs de otra carpeta conectadas en Datos y API → Backend: corren como un proceso propio. */
  protected readonly linkedApis = signal<LinkedApiDto[]>([]);

  protected async loadLinkedApis(): Promise<void> {
    if (!this.client.isDesktop) return;
    try {
      this.linkedApis.set(await this.client.apiRunner.links());
    } catch {
      this.linkedApis.set([]);
    }
  }

  protected async startApi(a: LinkedApiDto): Promise<void> {
    try {
      await this.client.apiRunner.start(a.id, a.script ?? a.scripts[0]);
    } catch (e) {
      this.runError.set(message(e));
    }
  }

  protected async stopApi(id: string): Promise<void> {
    try {
      await this.client.apiRunner.stop(id);
    } catch (e) {
      this.runError.set(message(e));
    }
  }
  protected readonly issues = computed(() => this.run().issues ?? []);
  private readonly router = inject(Router);
  private readonly work = inject(WorkContext);
  private readonly term = inject(TerminalSession);
  /** Hay URL local pero todavía no responde: no se cargan los iframes (evita ERR_CONNECTION_REFUSED). */
  protected readonly waiting = computed(() => !this.manualUrl() && !!this.run().url && this.run().running && this.run().ready === false);
  protected readonly url = computed(() => this.manualUrl() || this.run().url || '');
  protected readonly frameUrl = computed(() => {
    if (this.waiting()) return undefined;
    const u = safeUrl(this.url());
    if (!u) return undefined;
    // Cambiar el nonce fuerza la recarga de ambos iframes.
    return `${u}${u.includes('#') ? '' : `#g${this.nonce()}`}`;
  });

  /** Escalas para que ambas vistas quepan juntas en el espacio disponible. */
  protected readonly mobileScale = computed(() => {
    const h = this.stageHeight() - 80;
    return Math.max(0.4, Math.min(1, h / (this.previews.mobile.height + 20)));
  });
  protected readonly webScale = computed(() => {
    const mobileW = this.view() === 'web' ? 0 : this.previews.mobile.width * this.mobileScale() + 60;
    const w = this.stageWidth() - mobileW - 64;
    const h = this.stageHeight() - 80;
    return Math.max(0.25, Math.min(1, w / this.previews.web.width, h / this.previews.web.height));
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.observer?.disconnect();
      if (this.detached()) this.channel?.postMessage('cerrado');
      window.removeEventListener('pagehide', this.onPageHide);
      this.channel?.close();
    });
    if (this.client.isDesktop) queueMicrotask(() => this.listenWindows());
    // Al abrir otro proyecto, sus scripts (no los del anterior).
    effect(() => {
      this.client.projectVersion();
      if (this.client.isDesktop) untracked(() => {
        void this.loadScripts();
        void this.loadLinkedApis();
      });
    });
    effect(() => {
      const el = this.stage()?.nativeElement;
      if (!el || this.observer) return;
      this.observer = new ResizeObserver(([e]) => {
        this.stageWidth.set(e!.contentRect.width);
        this.stageHeight.set(e!.contentRect.height);
      });
      this.observer.observe(el);
    });
    // La URL ya está validada (localhost o https); se asigna directo, sin desactivar la sanitización de Angular.
    effect(() => {
      const u = this.frameUrl();
      for (const f of this.frames()) if (u && f.nativeElement.src !== u) f.nativeElement.src = u;
    });
    effect(() => {
      this.run().log.length;
      queueMicrotask(() => {
        const el = this.logEl()?.nativeElement;
        if (el) el.scrollTop = el.scrollHeight;
      });
    });
  }

  protected readonly scriptsLoaded = signal(false);
  /** Motivo de la última acción que falló (leer scripts, ejecutar, detener). */
  protected readonly runError = signal('');
  protected readonly settingUp = signal(false);
  protected readonly setupDone = signal('');
  /** Hay un script que levanta la app (no solo build/test/lint). */
  protected readonly canServe = computed(() => this.scripts().some((x) => /^(dev|start|serve)(:|$)/.test(x.name)));
  protected readonly scriptNames = computed(() => this.scripts().map((x) => x.name).join(', '));

  protected async prepare(): Promise<void> {
    this.settingUp.set(true);
    try {
      const r = await this.client.runner.setup();
      this.setupDone.set(
        r.added.length || r.files.length
          ? `se agregaron ${[...r.added.map((a) => `npm run ${a}`), ...r.files].join(', ')}. Pulsa Ejecutar con «dev».`
          : 'el proyecto ya tenía todo lo necesario.',
      );
      await this.loadScripts();
      if (r.script) this.script.set(r.script);
    } catch (e) {
      this.setupDone.set((e as Error).message.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
    } finally {
      this.settingUp.set(false);
    }
  }

  /** App nueva creada con Guardian: cómo se ejecuta (script y URLs). */
  protected readonly appRun = signal<{ script: string; web?: string; api?: string } | undefined>(undefined);

  private appKey(): string {
    return `guardian.run.app:${this.client.project().path ?? ''}`;
  }

  /** Cambia la app que se ejecuta (se recuerda por proyecto). */
  protected chooseApp(path: string): void {
    this.appPath.set(path);
    try {
      localStorage.setItem(this.appKey(), path);
    } catch {
      /* almacenamiento no disponible */
    }
    void this.loadScripts(false);
  }

  protected async loadScripts(withApps = true): Promise<void> {
    try {
      if (withApps) {
        const { apps, default: def } = await this.client.runner.apps();
        this.apps.set(apps);
        let saved: string | null = null;
        try {
          saved = localStorage.getItem(this.appKey());
        } catch {
          /* sin almacenamiento */
        }
        const running = this.run().app;
        const pick = [running, saved, def, '.'].find((p) => p && apps.some((a) => a.path === p));
        this.appPath.set(pick ?? apps[0]?.path ?? '.');
      }
      const [list, st] = await Promise.all([this.client.runner.scripts(this.appPath()), this.client.pipelineStatus().catch(() => undefined)]);
      this.scripts.set(list);
      this.scriptsLoaded.set(true);
      const run = st?.build?.run;
      this.appRun.set(run);
      const preferred = run && this.appPath() === '.' && list.some((x) => x.name === run.script) ? run.script : list.find((x) => /^(dev|start|serve)$/.test(x.name))?.name;
      const current = this.run().app === this.appPath() ? this.run().script : undefined;
      this.script.set((current && list.some((x) => x.name === current) ? current : undefined) ?? preferred ?? list[0]?.name ?? '');
      if (run?.web && !this.run().running) this.manualUrl.set('');
      this.runError.set('');
    } catch (e) {
      this.scripts.set([]);
      this.runError.set(`No se pudieron leer los scripts del proyecto: ${message(e)}`);
    }
  }

  protected async start(): Promise<void> {
    this.manualUrl.set('');
    this.runError.set('');
    try {
      await this.client.runner.start(this.script(), this.appPath());
    } catch (e) {
      this.runError.set(`No se pudo ejecutar «npm run ${this.script()}»: ${message(e)}`);
    }
  }

  protected async stop(): Promise<void> {
    this.runError.set('');
    try {
      await this.client.runner.stop();
    } catch (e) {
      this.runError.set(`No se pudo detener: ${message(e)}`);
    }
  }

  private readonly onPageHide = () => {
    if (this.detached()) this.channel?.postMessage('cerrado');
  };

  /** Ventana principal ↔ desacoplada. El proceso sigue en el escritorio: solo cambia dónde se ve. */
  private listenWindows(): void {
    const ch = this.channel;
    if (!ch) return;
    window.addEventListener('pagehide', this.onPageHide);
    ch.onmessage = (ev: MessageEvent) => {
      if (this.detached()) {
        if (ev.data === 'quien') ch.postMessage('abierto');
        if (ev.data === 'acoplar') window.close();
        return;
      }
      if (ev.data === 'abierto') this.elsewhere.set(true);
      if (ev.data === 'cerrado') this.elsewhere.set(false);
    };
    ch.postMessage(this.detached() ? 'abierto' : 'quien');
  }

  protected detach(): void {
    this.elsewhere.set(true);
    void this.client.detachWindow('ejecutar');
  }

  protected dock(): void {
    if (this.detached()) window.close();
    else this.channel?.postMessage('acoplar');
  }

  protected setUrl(raw: string): void {
    this.manualUrl.set(raw.trim() && safeUrl(raw.trim()) ? raw.trim() : '');
  }

  protected reload(): void {
    this.nonce.update((n) => n + 1);
  }

  protected popout(): void {
    const u = safeUrl(this.url());
    if (u) void this.client.openPreview(u, this.view() === 'movil' ? 'mobile' : this.view() === 'web' ? 'web' : 'both');
  }

  protected isCommand(f: RunFixDto): boolean {
    return f.kind === 'install' || f.kind === 'install-package';
  }

  protected hasCommand(i: RunIssueDto): boolean {
    return i.fixes.some((f) => this.isCommand(f));
  }

  /** Comandos → permiso nativo en el escritorio; cambios de código → tarea de Guardian; dudas → chat. */
  protected async applyFix(i: RunIssueDto, index: number, f: RunFixDto): Promise<void> {
    if (f.kind === 'task' && f.task) {
      void this.router.navigate(['/nueva'], { queryParams: { tarea: f.task } });
      return;
    }
    if (f.kind === 'terminal') {
      // Abre la terminal del IDE con el comando listo: Guardian lo revisa y pide permiso al ejecutarlo.
      if (f.command) this.term.suggest(f.command, f.admin === true);
      else this.term.open.set(true);
      void this.router.navigate(['/archivos']);
      return;
    }
    if (f.kind === 'chat' && f.task) {
      this.work.set({ note: `Ejecución de npm run ${this.run().script ?? ''}: ${i.title}` });
      this.work.askChat(f.task);
      return;
    }
    try {
      this.manualUrl.set('');
      await this.client.runner.fix(i.id, index);
    } catch (e) {
      this.client.run.update((r) => ({ ...r, log: [...r.log, `Guardian: ${(e as Error).message}`] }));
    }
  }

  protected isError(line: string): boolean {
    return /\b(error|failed|ERR!|exception)\b/i.test(line);
  }
}
