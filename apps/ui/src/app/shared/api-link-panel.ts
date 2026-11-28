import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ApiCallDto, ApiSourceDto, RunStatusDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { safeResource } from '../core/safe-resource';
import { Icon } from './icon';

type Filter = 'todas' | 'falta' | 'ok';

/** Texto de un error (sin el prefijo técnico del puente de Electron). */
function message(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

/**
 * La API que usa el app. Cuando el proyecto no trae su propia API, el app igual llama a
 * una (environment.apiUrl, .env, proxy): aquí se ve a dónde llama, se conecta la API
 * (otra carpeta del equipo o una URL con OpenAPI), se cruza cada llamada con su endpoint
 * y la carpeta conectada se ejecuta como un proceso propio, junto al app.
 */
@Component({
  selector: 'app-api-link-panel',
  imports: [Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (data.value(); as d) {
      <section class="panel" aria-labelledby="api-link-title">
        <header class="panel__head">
          <div>
            <h2 id="api-link-title"><app-icon name="globe" [size]="18" /> API que usa el app</h2>
            <p class="muted">
              @if (d.calls.length) {
                El app@if (d.app !== '.') { <code>{{ d.app }}</code> } hace {{ d.totals.calls }} llamadas a la API.
                @if (d.sources.length) { {{ d.totals.ok }} tienen endpoint, <strong [class.warn]="d.totals.missing">{{ d.totals.missing }} no lo encuentran</strong>. }
              } @else {
                No encontré llamadas HTTP en el app (HttpClient, fetch o axios).
              }
            </p>
          </div>
          <button type="button" class="ghost" (click)="data.reload()" aria-label="Volver a analizar"><app-icon name="refresh" [size]="14" /> Analizar de nuevo</button>
        </header>

        @if (!d.ownApi && !d.links.length) {
          <div class="callout" role="status">
            <app-icon name="server" [size]="18" />
            <div>
              <strong>Este proyecto no incluye su API.</strong>
              <span>Conéctala para ver qué llamadas del app tienen endpoint, cuáles faltan y ejecutar la API junto al app como un proceso aparte.</span>
            </div>
          </div>
        }

        @if (d.bases.length) {
          <div class="block">
            <h3>A dónde llama</h3>
            <ul class="bases">
              @for (b of d.bases; track b.file + b.key + b.value) {
                <li>
                  <span class="badge">{{ kindLabel[b.kind] }}</span>
                  <code class="mono">{{ b.key }}</code>
                  <span class="mono value">{{ b.value }}</span>
                  <button type="button" class="link mono" (click)="openFile.emit(b.file + ':' + b.line)">{{ b.file }}:{{ b.line }}</button>
                  @if (b.value.startsWith('http') && !linkedUrl(b.value) && !(b.port && sourcePort(b.port))) {
                    <button type="button" class="ghost ghost--sm" [disabled]="busy()" (click)="addUrl(b.value)">Conectar esta URL</button>
                  }
                </li>
              }
            </ul>
          </div>
        }

        @if (d.suggestions.length) {
          <div class="block">
            <h3>¿Es alguna de estas carpetas?</h3>
            <ul class="sugs">
              @for (s of d.suggestions; track s.path) {
                <li class="sug">
                  <app-icon name="folder" [size]="16" />
                  <div class="sug__text">
                    <strong>{{ s.name }}</strong> <span class="mono muted">{{ s.path }}</span>
                    <span class="muted">{{ s.reason }}.</span>
                  </div>
                  <button type="button" class="btn btn-primary btn--sm" [disabled]="busy()" (click)="addFolder(s.path)">Conectar</button>
                </li>
              }
            </ul>
          </div>
        }

        <div class="block connect">
          <h3>Conectar la API</h3>
          <div class="connect__row">
            @if (client.isDesktop) {
              <button type="button" class="btn btn--sm" [disabled]="busy()" (click)="pickFolder()"><app-icon name="folder" [size]="14" /> Elegir carpeta…</button>
            } @else {
              <input type="text" [value]="folder()" (input)="folder.set(val($event))" placeholder="Carpeta de la API (ej. ../mi-api)" aria-label="Carpeta de la API" />
              <button type="button" class="btn btn--sm" [disabled]="busy() || !folder().trim()" (click)="addFolder(folder())">Conectar carpeta</button>
            }
            <span class="muted">o</span>
            <input type="url" [value]="url()" (input)="url.set(val($event))" (keydown.enter)="addUrl(url())" placeholder="https://api.ejemplo.com" aria-label="URL de la API" />
            <button type="button" class="btn btn--sm" [disabled]="busy() || !url().trim()" (click)="addUrl(url())">Conectar URL</button>
          </div>
          <p class="muted hint">La carpeta se lee y se ejecuta con tu permiso; la URL solo se consulta para leer su OpenAPI. Sin usuario ni contraseña en la URL: las credenciales van al Llavero.</p>
          @if (error()) { <p class="note" role="alert">{{ error() }}</p> }
        </div>

        @if (d.sources.length) {
          <div class="sources">
            @for (s of d.sources; track s.id) {
              <article class="src" [class.src--err]="s.error">
                <header>
                  <strong>{{ s.name }}</strong>
                  <span class="badge" [class.badge-info]="s.kind === 'propia'">{{ s.kind === 'propia' ? 'en el proyecto' : s.kind === 'folder' ? 'carpeta' : 'URL' }}</span>
                  <span class="muted">{{ s.endpoints.length }} endpoints</span>
                  @if (s.globalPrefix) { <span class="muted">· /{{ s.globalPrefix }}</span> }
                  @if (s.port) { <span class="muted" [class.ok]="portMatches(s.port)">· puerto {{ s.port }}{{ portMatches(s.port) ? ' (coincide con el app)' : '' }}</span> }
                  @if (s.kind !== 'propia') {
                    <button type="button" class="ghost ghost--sm push" [disabled]="busy() || running(s.id)" (click)="remove(s)">Quitar</button>
                  }
                </header>
                <span class="mono muted loc">{{ s.location }}</span>
                @if (s.docsUrl) { <span class="muted">OpenAPI: <span class="mono">{{ s.docsUrl }}</span></span> }
                @if (s.error) { <p class="note">{{ s.error }}</p> }

                @if (s.kind === 'folder' && !s.error?.startsWith('La carpeta ya no')) {
                  @if (client.isDesktop) {
                    <div class="proc">
                      @let st = runOf(s.id);
                      <span class="dot" [class.dot--on]="st?.running" [class.dot--ready]="st?.ready" aria-hidden="true"></span>
                      <span class="proc__state">{{ stateText(st) }}</span>
                      @if (st?.url) { <span class="mono muted">{{ st!.url }}</span> }
                      <select [attr.aria-label]="'Script de ' + s.name" [disabled]="!!st?.running" (change)="pickScript(s.id, val($event))">
                        @for (sc of s.scripts ?? []; track sc) { <option [value]="sc" [selected]="sc === scriptOf(s)">{{ sc }}</option> }
                      </select>
                      @if (st?.running) {
                        <button type="button" class="btn-run btn-run--stop" (click)="stop(s.id)"><app-icon name="stop" [size]="14" /> Detener API</button>
                      } @else {
                        <button type="button" class="btn-run" [disabled]="busy() || !scriptOf(s)" (click)="start(s)"><app-icon name="play" [size]="14" /> Ejecutar API</button>
                      }
                      <a class="ghost ghost--sm" routerLink="/ejecutar">App: {{ client.run().running ? 'en ejecución' : 'detenido' }}</a>
                    </div>
                    @if (s.hasNodeModules === false && !st?.running) { <p class="muted">La API no tiene <code>node_modules</code>: al ejecutarla, Guardian te ofrece instalar sus dependencias.</p> }
                    @for (i of st?.issues ?? []; track i.id) {
                      <div class="issue" [class.issue--err]="i.severity === 'error'">
                        <strong>{{ i.title }}</strong> <span class="muted">{{ i.detail }}</span>
                        @for (f of i.fixes; track $index) {
                          @if (f.kind === 'install' || f.kind === 'install-package') {
                            <button type="button" class="ghost ghost--sm" (click)="fix(s.id, i.id, $index)">{{ f.label }}</button>
                          }
                        }
                      </div>
                    }
                    @if (st?.log?.length) {
                      <details class="log">
                        <summary>Registro de la API ({{ st!.log.length }} líneas)</summary>
                        <pre>{{ st!.log.slice(-60).join('\n') }}</pre>
                      </details>
                    }
                  } @else {
                    <p class="muted">Ejecutar la API vinculada está disponible en la app de escritorio.</p>
                  }
                }
              </article>
            }
          </div>
        }

        @if (d.calls.length) {
          <div class="block">
            <div class="calls__head">
              <h3>Llamadas del app</h3>
              <div class="seg" role="group" aria-label="Filtrar llamadas">
                <button type="button" [class.is-on]="filter() === 'todas'" (click)="filter.set('todas')">Todas {{ d.calls.length }}</button>
                @if (d.sources.length) {
                  <button type="button" [class.is-on]="filter() === 'falta'" (click)="filter.set('falta')">Sin endpoint {{ d.totals.missing }}</button>
                  <button type="button" [class.is-on]="filter() === 'ok'" (click)="filter.set('ok')">Con endpoint {{ d.totals.ok }}</button>
                }
              </div>
            </div>
            <ul class="calls">
              @for (c of shown(); track c.method + c.path + c.file + c.line) {
                <li>
                  <span class="method" [attr.data-method]="c.method">{{ c.method }}</span>
                  <span class="mono path" [title]="c.base ? c.base + c.path : c.path">{{ c.path }}</span>
                  <span class="st" [class.st--ok]="c.status === 'ok'" [class.st--bad]="c.status === 'falta'">{{ statusText(c) }}</span>
                  <button type="button" class="link mono" (click)="openFile.emit(c.file + ':' + c.line)">{{ short(c.file) }}:{{ c.line }}</button>
                </li>
              } @empty {
                <li class="muted">Nada en este filtro.</li>
              }
            </ul>
          </div>
        }

        @if (d.unused.length) {
          <details class="block">
            <summary><strong>Endpoints que el app no usa</strong> <span class="muted">({{ d.unused.length }})</span></summary>
            <ul class="calls">
              @for (e of d.unused; track e.source + e.method + e.path) {
                <li>
                  <span class="method" [attr.data-method]="e.method">{{ e.method }}</span>
                  <span class="mono path">{{ e.path }}</span>
                  @if (e.protected) { <app-icon name="lock" [size]="13" class="muted" /> }
                  <span class="muted">{{ sourceName(e.source) }}</span>
                </li>
              }
            </ul>
          </details>
        }
      </section>
    } @else if (data.error()) {
      <p class="note">{{ err(data.error()) }}</p>
    } @else {
      <p class="muted">Buscando a dónde llama el app…</p>
    }
  `,
  styles: `
    :host { display: block; }
    .panel { display: grid; gap: var(--space-4); padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); min-width: 0; }
    .panel__head { display: flex; justify-content: space-between; gap: var(--space-3); align-items: flex-start; flex-wrap: wrap; }
    h2 { display: flex; align-items: center; gap: var(--space-2); margin: 0 0 var(--space-1); font-size: var(--font-lg); }
    h3 { margin: 0 0 var(--space-2); font-size: var(--font-sm); text-transform: uppercase; letter-spacing: 0.04em; color: var(--color-text-muted); }
    p { margin: 0; }
    .warn { color: var(--color-warning); }
    .ok { color: var(--color-success); }
    code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-xs); }
    .block { display: grid; gap: var(--space-2); min-width: 0; }
    .callout { display: flex; gap: var(--space-3); align-items: flex-start; padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-info-soft); color: var(--color-text); }
    .callout div { display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .note { padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-warning-soft); font-size: var(--font-sm); }
    .hint { font-size: var(--font-xs); }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-1); }
    .bases li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); font-size: var(--font-sm); min-width: 0; }
    .bases .value { overflow-wrap: anywhere; }
    .sug { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-primary-soft); }
    .sug__text { flex: 1; min-width: 0; display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .connect__row { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
    .connect__row input { flex: 1 1 220px; width: auto; min-height: 36px; padding: var(--space-2) var(--space-3); font-size: var(--font-sm); }
    .btn--sm { min-height: 36px; padding: 0 var(--space-4); font-size: var(--font-sm); }
    .ghost { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 32px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; text-decoration: none; }
    .ghost--sm { min-height: 28px; }
    .ghost[disabled] { opacity: 0.5; cursor: not-allowed; }
    .push { margin-left: auto; }
    .link { border: 0; background: none; padding: 0; color: var(--color-primary); cursor: pointer; text-align: left; }
    .link:hover { text-decoration: underline; }
    .sources { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); gap: var(--space-3); }
    .src { display: grid; gap: var(--space-2); align-content: start; padding: var(--space-3); border-radius: var(--radius-lg); background: var(--color-surface-alt); min-width: 0; }
    .src header { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); font-size: var(--font-sm); }
    .loc { overflow-wrap: anywhere; }
    .proc { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); font-size: var(--font-sm); }
    .proc select { width: auto; min-height: 32px; padding: 0 var(--space-2); font-size: var(--font-xs); }
    .dot { width: 10px; height: 10px; border-radius: var(--radius-full); background: var(--color-border); flex: none; }
    .dot--on { background: var(--color-warning); }
    .dot--ready { background: var(--color-success); }
    .btn-run { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 32px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-full); background: var(--color-primary); color: var(--color-primary-contrast); font: inherit; font-size: var(--font-xs); font-weight: 600; cursor: pointer; }
    .btn-run[disabled] { opacity: 0.5; cursor: not-allowed; }
    .btn-run--stop { background: var(--color-danger); }
    .issue { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; padding: var(--space-2); border-radius: var(--radius-md); background: var(--color-warning-soft); font-size: var(--font-xs); }
    .issue--err { background: var(--color-accent-soft); }
    .log summary { cursor: pointer; font-size: var(--font-xs); color: var(--color-text-muted); }
    .log pre { max-height: 220px; overflow: auto; margin: var(--space-2) 0 0; padding: var(--space-2); border-radius: var(--radius-sm); background: var(--color-ink); color: var(--color-surface); font-size: var(--font-xs); white-space: pre-wrap; }
    .calls__head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-2); }
    .seg { display: inline-flex; border: 1px solid var(--color-border); border-radius: var(--radius-full); overflow: hidden; }
    .seg button { border: 0; background: none; padding: var(--space-1) var(--space-3); font: inherit; font-size: var(--font-xs); color: var(--color-text-muted); cursor: pointer; }
    .seg button.is-on { background: var(--color-primary-soft); color: var(--color-primary); }
    .calls li { display: flex; align-items: center; gap: var(--space-2); font-size: var(--font-sm); min-width: 0; }
    .path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .method { flex: none; min-width: 56px; text-align: center; padding: 0 var(--space-1); border-radius: var(--radius-sm); font-size: var(--font-xs); font-weight: 700; background: var(--color-info-soft); color: var(--color-info); }
    .method[data-method='POST'] { background: var(--color-success-soft); color: var(--color-success); }
    .method[data-method='PUT'], .method[data-method='PATCH'] { background: var(--color-warning-soft); color: var(--color-warning); }
    .method[data-method='DELETE'] { background: var(--color-accent-soft); color: var(--color-danger); }
    .st { flex: none; font-size: var(--font-xs); color: var(--color-text-muted); }
    .st--ok { color: var(--color-success); }
    .st--bad { color: var(--color-danger); }
    details > summary { cursor: pointer; font-size: var(--font-sm); }
    @media (max-width: 640px) {
      .calls li { flex-wrap: wrap; }
      .path { flex-basis: 60%; }
    }
  `,
})
export class ApiLinkPanel {
  protected readonly client = inject(GuardianClient);
  readonly openFile = output<string>();

  protected readonly data = safeResource({ loader: () => this.client.apiLinks() });
  protected readonly filter = signal<Filter>('todas');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly url = signal('');
  protected readonly folder = signal('');
  private readonly scripts = signal<Record<string, string>>({});

  protected readonly kindLabel: Record<string, string> = { environment: 'environment', env: '.env', proxy: 'proxy', config: 'config' };

  protected readonly shown = computed<ApiCallDto[]>(() => {
    const calls = this.data.value()?.calls ?? [];
    const f = this.filter();
    const order = { falta: 0, 'sin-api': 1, ok: 2 } as const;
    return (f === 'todas' ? calls : calls.filter((c) => c.status === f)).slice().sort((a, b) => order[a.status] - order[b.status] || a.path.localeCompare(b.path));
  });

  protected val(e: Event): string {
    return (e.target as HTMLInputElement | HTMLSelectElement).value;
  }

  protected short(file: string): string {
    const parts = file.split('/');
    return parts.length > 3 ? `…/${parts.slice(-2).join('/')}` : file;
  }

  protected linkedUrl(v: string): boolean {
    return !!this.data.value()?.links.some((l) => l.url && v.startsWith(l.url));
  }

  /** Ya hay una API conectada que escucha en ese puerto: no hace falta conectar la URL. */
  protected sourcePort(port: number): boolean {
    return !!this.data.value()?.sources.some((s) => s.port === port);
  }

  protected portMatches(port: number): boolean {
    return !!this.data.value()?.bases.some((b) => b.port === port);
  }

  protected sourceName(id: string): string {
    return this.data.value()?.sources.find((s) => s.id === id)?.name ?? id;
  }

  protected statusText(c: ApiCallDto): string {
    if (c.status === 'sin-api') return 'sin API conectada';
    if (c.status === 'falta') return 'no existe en la API';
    return `${this.sourceName(c.source!)} · ${c.endpoint!.path}`;
  }

  protected runOf(id: string): RunStatusDto | undefined {
    return this.client.apiRuns()[id];
  }

  protected running(id: string): boolean {
    return !!this.runOf(id)?.running;
  }

  protected stateText(st?: RunStatusDto): string {
    if (!st) return 'API detenida';
    if (st.task === 'fix' && st.running) return 'Instalando dependencias…';
    if (st.running) return st.ready ? 'API en ejecución' : 'Arrancando la API…';
    return st.exitCode && st.exitCode !== 0 ? `API detenida (código ${st.exitCode})` : 'API detenida';
  }

  protected scriptOf(s: ApiSourceDto): string | undefined {
    return this.scripts()[s.id] ?? s.script ?? s.scripts?.[0];
  }

  protected pickScript(id: string, script: string): void {
    this.scripts.update((m) => ({ ...m, [id]: script }));
  }

  private async act(fn: () => Promise<unknown>, reload = true): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await fn();
      if (reload) this.data.reload();
    } catch (e) {
      this.error.set(message(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected pickFolder(): Promise<void> {
    return this.act(async () => {
      await this.client.apiRunner.pickFolder();
    });
  }

  protected addFolder(path: string): Promise<void> {
    return this.act(async () => {
      await this.client.apiLinkAdd({ kind: 'folder', path: path.trim() });
      this.folder.set('');
    });
  }

  protected addUrl(url: string): Promise<void> {
    if (!url.trim()) return Promise.resolve();
    return this.act(async () => {
      await this.client.apiLinkAdd({ kind: 'url', url: url.trim() });
      this.url.set('');
    });
  }

  protected remove(s: ApiSourceDto): Promise<void> {
    return this.act(() => this.client.apiLinkRemove(s.id));
  }

  protected start(s: ApiSourceDto): Promise<void> {
    return this.act(() => this.client.apiRunner.start(s.id, this.scriptOf(s)), false);
  }

  protected stop(id: string): Promise<void> {
    return this.act(() => this.client.apiRunner.stop(id), false);
  }

  protected fix(id: string, issueId: string, index: number): Promise<void> {
    return this.act(() => this.client.apiRunner.fix(id, issueId, index), false);
  }

  protected err(e: unknown): string {
    return message(e);
  }
}
