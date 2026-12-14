import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import type { BenchmarkIssueDto, BenchmarkOverviewDto, BenchmarkResultDto } from '@guardian/contracts';
import { resourceError, safeResource } from '../core/safe-resource';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { ConfigLink, LinkedText } from '../shared/config-link';

const LEVEL: Record<BenchmarkIssueDto['level'], string> = { invalida: 'Invalida la medición', falla: 'No cumple', aviso: 'Aviso' };
const PHASE: Record<string, string> = { calentamiento: 'Calentando (no se mide)', midiendo: 'Midiendo', pausa: 'Pausa entre corridas' };

/**
 * Rendimiento: benchmark que Guardian valida antes de creerle. Una medición solo cuenta si la
 * máquina estaba libre, hubo calentamiento y 3 corridas sin ruido; luego se compara con los
 * umbrales y con la línea base. El resultado alimenta el pase a producción (PROD-BENCHMARK).
 */
@Component({
  selector: 'app-rendimiento',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, Icon, ConfigLink, LinkedText],
  template: `
    <header class="head">
      <div>
        <h1>Rendimiento</h1>
        <p class="muted">Benchmark contra staging que Guardian valida antes de creerle: entorno, datos, calentamiento, percentiles, errores, memoria y repetibilidad.</p>
      </div>
      @if (data.value()?.config) {
        <div class="head__actions">
          <label class="btn btn--ghost file">
            <app-icon name="file" [size]="16" /> Importar k6
            <input type="file" accept="application/json,.json" (change)="importK6($event)" [disabled]="busy()" />
          </label>
          <button class="btn" type="button" (click)="probe()" [disabled]="busy() || !!data.value()?.running" title="Una petición por escenario, sin carga: comprueba en segundos que cada uno responde bien."><app-icon name="test" [size]="16" /> {{ data.value()?.probing ? 'Probando…' : 'Probar escenarios' }}</button>
          @if (data.value()?.running) {
            <button class="btn" type="button" (click)="cancel()" [disabled]="busy()"><app-icon name="stop" [size]="16" /> Detener</button>
          } @else {
            <button class="btn btn--primary" type="button" (click)="start()" [disabled]="busy()"><app-icon name="play" [size]="16" /> Correr benchmark</button>
          }
        </div>
      }
    </header>

    @if (data.value()?.config) {
      <p class="engine muted">
        @if (data.value()?.k6) { Generador de carga: <strong>k6</strong> (instalado). «Correr benchmark» crea el script, hace las 3 corridas e importa los resultados solo; si tus rutas viven bajo /api, corrige la URL sola. }
        @else { Generador de carga: el de Guardian. Para medir con más usuarios sin saturar esta computadora, instala k6 (<code>brew install k6</code>) y Guardian lo usará solo. «Importar k6» es solo para resúmenes .json de corridas hechas fuera. }
      </p>
    }

    @if (error()) { <p class="load-error" role="alert">{{ error() }}</p> }
    @if (data.error()) { <p class="load-error" role="alert">No se pudo cargar: {{ loadError() }}</p> }

    @if (data.value(); as o) {
      @if (o.lastError) { <p class="load-error" role="alert">La última medición falló: {{ o.lastError }}</p> }
      @if (o.configError) { <p class="load-error" role="alert">.guardian/benchmark.yaml: {{ o.configError }}</p> }

      @if (!o.configured) {
        <section class="card setup" aria-labelledby="setup-title">
          <h2 id="setup-title">Configura el benchmark del proyecto</h2>
          <p class="muted">Guardian crea <app-config-link path=".guardian/benchmark.yaml" /> con escenarios sacados de tus endpoints. Luego lo ajustas (proporciones de tráfico, volumen de datos, hardware de staging y producción).</p>
          <ul class="checks">
            <li><strong>Entorno:</strong> contra staging, nunca producción; la máquina debe estar libre; red simulada (WiFi, 4G, 3G).</li>
            <li><strong>Datos y carga:</strong> volumen declarado, tráfico mixto por pesos, calentamiento descartado.</li>
            <li><strong>Métricas:</strong> p95/p99 (no promedios), tasa de errores, CPU y memoria del servidor (fugas).</li>
            <li><strong>Repetibilidad:</strong> 3 corridas sin variar más de 10 % y comparación con la línea base.</li>
          </ul>
          <div class="row">
            <label class="field grow">
              <span>URL de staging (o local para empezar)</span>
              <input type="url" placeholder="https://api-staging.tudominio.com" [value]="url()" (input)="url.set($any($event.target).value)" />
            </label>
            <button class="btn btn--primary" type="button" (click)="init()" [disabled]="busy()"><app-icon name="plus" [size]="16" /> Crear configuración</button>
          </div>
        </section>
      }

      @if (o.config; as c) {
        <section class="card cfg" aria-label="Configuración">
          <div class="chips">
            <span class="chip" [class.chip--warn]="c.target.environment === 'local'">{{ c.target.url }} · {{ c.target.environment }}</span>
            <span class="chip" [title]="isRemote(c.target.url) ? 'Servidor remoto: se mide con tu conexión real; la red simulada solo aplica contra localhost.' : ''">Red {{ isRemote(c.target.url) ? 'real (tu conexión)' : network(c.network) }}</span>
            <span class="chip" [class.chip--warn]="!!c.target.authEnv && !o.auth?.ready">{{ c.target.authEnv ? (o.auth?.ready ? 'con sesión de prueba' : 'sesión de prueba sin guardar') : 'sin sesión (solo rutas públicas)' }}</span>
            <span class="chip">{{ c.users }} usuarios</span>
            <span class="chip">{{ c.warmupSeconds }} s calentamiento + {{ c.durationSeconds }} s</span>
            <span class="chip">{{ c.runs }} corridas (variación ≤ {{ c.maxVariancePct }} %)</span>
            <span class="chip">p95 ≤ {{ c.thresholds.p95Ms }} ms · p99 ≤ {{ c.thresholds.p99Ms }} ms</span>
            <span class="chip">errores ≤ {{ pct(c.thresholds.maxErrorRate) }} · ≥ {{ c.thresholds.minRps }} req/s</span>
            <span class="chip" [class.chip--warn]="!c.dataset?.records">{{ c.dataset?.records ? num(c.dataset!.records!) + ' registros' : 'volumen de datos sin declarar' }}</span>
          </div>
          <details>
            <summary class="small">Tráfico: {{ c.scenarios.length }} escenario(s)</summary>
            <ul class="mix">
              @for (s of c.scenarios; track s.name) {
                <li><span class="bar" [style.width.%]="share(s.weight, c.scenarios)"></span><span class="mono">{{ s.method }} {{ s.path }}</span> <span class="muted small">{{ share(s.weight, c.scenarios) }} %</span></li>
              }
            </ul>
          </details>
        </section>
      }

      @if (o.config; as c) {
        <section class="card probe" aria-labelledby="probe-title">
          <header class="probe__head">
            <h2 id="probe-title">Antes de medir: ¿cada escenario responde bien?</h2>
            @if (o.probe; as pr) { <span class="small muted">Probado {{ pr.at | date: 'short' }}{{ pr.auth ? ' · con sesión' : ' · sin sesión' }}</span> }
          </header>
          <p class="small muted">Guardian hace una petición por escenario antes de cargar. Si responden con error (401, 404…), medir solo diría lo rápido que el servidor dice «no»: esos escenarios no se miden.</p>
          @if (o.probe; as pr) {
            <div class="table-wrap">
              <table>
                <thead><tr><th scope="col">Escenario</th><th scope="col" class="n">Respuesta</th><th scope="col" class="n">Tiempo</th><th scope="col">Qué significa</th></tr></thead>
                <tbody>
                  @for (x of pr.results; track x.name) {
                    <tr>
                      <td class="mono ellipsis">{{ x.method }} {{ x.path }}</td>
                      <td class="n"><span [class]="'tag tag--' + (x.ok ? 'ok' : 'bad')">{{ x.status || 'sin respuesta' }}</span></td>
                      <td class="n">{{ d(x.ms) }} ms</td>
                      <td class="small">{{ x.ok ? 'Responde bien' : x.note }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <p class="small">Aún no se probó. Pulsa «Probar escenarios» (tarda unos segundos).</p>
          }
          <div class="probe__forms">
            <form class="row" (submit)="$event.preventDefault(); saveUrl()">
              <label class="field grow"><span>URL base de la API</span>
                <input type="url" [value]="urlEdit() ?? c.target.url" (input)="urlEdit.set($any($event.target).value)" />
              </label>
              <button class="btn" type="submit" [disabled]="busy() || !urlEdit() || urlEdit() === c.target.url">Guardar URL</button>
            </form>
            <form class="row" (submit)="$event.preventDefault(); saveAuth()">
              <label class="field grow"><span>Sesión de prueba {{ o.auth?.ready ? '· guardada en el ' + (o.auth?.source === 'entorno' ? 'entorno' : 'llavero') : '' }}</span>
                <input type="password" autocomplete="off" [value]="authValue()" (input)="authValue.set($any($event.target).value)" placeholder="Token de un usuario de staging, «Cookie: sid=…» o «X-Api-Key: …»" />
              </label>
              <button class="btn" type="submit" [disabled]="busy() || !authValue().trim()">Guardar en el llavero</button>
            </form>
            <p class="small muted">Para medir rutas protegidas, inicia sesión en staging con un usuario de prueba y copia su token o cookie. Se guarda cifrado en el llavero; en el proyecto solo queda el nombre ({{ c.target.authEnv || 'GUARDIAN_BENCH_AUTH' }}).@if (o.auth?.error && !o.auth?.ready) { <span class="warn-text"> {{ o.auth?.error }}</span> }</p>
          </div>
        </section>
      }

      @if (o.running; as run) {
        <section class="card running" role="status">
          <strong>Corrida {{ run.progress?.run ?? 1 }} de {{ run.progress?.of ?? o.config?.runs }} · {{ phase(run.progress?.phase) }}</strong>
          <div class="meter"><span class="meter__fill" [style.width.%]="progressPct(o)"></span></div>
          <span class="small muted">Empezó {{ run.startedAt | date: 'shortTime' }}. No uses la máquina para otras tareas pesadas mientras mide.</span>
        </section>
      }

      @if (o.latest; as r) {
        <section class="card result" aria-labelledby="res-title">
          <header class="verdict" [class]="'verdict verdict--' + verdict(r)">
            <app-icon [name]="r.passed ? 'check' : 'alert'" [size]="18" />
            <div>
              <h2 id="res-title">{{ verdictText(r) }}</h2>
              <span class="small">{{ r.at | date: 'medium' }} · {{ r.source === 'k6' ? 'importado de k6' : 'Guardian' }} · {{ r.target.environment }} · red {{ r.environment.network.name }}</span>
            </div>
            @if (r.valid && r.passed && o.baseline?.id !== r.id) {
              <button class="btn btn--sm" type="button" (click)="baseline(r.id)" [disabled]="busy()">Fijar como línea base</button>
            }
            @if (o.baseline?.id === r.id) { <span class="pill">Línea base</span> }
          </header>

          <div class="kpis">
            @for (k of kpis(r); track k.label) {
              <div class="kpi" [class.kpi--bad]="k.bad">
                <span class="kpi__n">{{ k.value }}</span>
                <span class="kpi__l">{{ k.label }}</span>
                @if (k.hint) { <span class="kpi__h">{{ k.hint }}</span> }
              </div>
            }
          </div>

          @if (r.issues.length) {
            <ul class="issues">
              @for (i of r.issues; track $index) {
                <li [class]="'issue issue--' + i.level"><span class="issue__lvl">{{ level(i.level) }}</span> <app-linked-text [text]="i.message" /></li>
              }
            </ul>
          }

          <div class="cols">
            <div class="table-wrap">
              <table>
                <caption>Corridas</caption>
                <thead><tr><th scope="col">#</th><th scope="col" class="n">p50</th><th scope="col" class="n">p95</th><th scope="col" class="n">p99</th><th scope="col" class="n">req/s</th><th scope="col" class="n">Errores</th></tr></thead>
                <tbody>
                  @for (x of r.runs; track $index) {
                    <tr><td>{{ $index + 1 }}</td><td class="n">{{ d(x.p50Ms) }}</td><td class="n">{{ d(x.p95Ms) }}</td><td class="n">{{ d(x.p99Ms) }}</td><td class="n">{{ d(x.rps) }}</td><td class="n">{{ pct(x.errorRate) }}</td></tr>
                  }
                </tbody>
              </table>
            </div>
            @if (r.summary.byScenario.length) {
              <div class="table-wrap">
                <table>
                  <caption>Por escenario</caption>
                  <thead><tr><th scope="col">Escenario</th><th scope="col" class="n">Peticiones</th><th scope="col" class="n">p95</th><th scope="col" class="n">Errores</th><th scope="col">Respuestas</th></tr></thead>
                  <tbody>
                    @for (s of r.summary.byScenario; track s.name) {
                      <tr><td class="ellipsis">{{ s.name }}</td><td class="n">{{ num(s.requests) }}</td><td class="n">{{ d(s.p95Ms) }} ms</td><td class="n">{{ s.errors }}</td><td class="small nowrap">{{ codes(s.byStatus) }}</td></tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </div>

          @if (memory(r); as m) {
            <figure class="mem">
              <figcaption class="small">Memoria del servidor: {{ m.min }}–{{ m.max }} MB{{ r.memoryGrowthPct !== undefined ? ' · crecimiento ' + r.memoryGrowthPct + ' %' : '' }}</figcaption>
              <svg viewBox="0 0 300 60" preserveAspectRatio="none" role="img" [attr.aria-label]="'Memoria de ' + m.min + ' a ' + m.max + ' MB'"><polyline [attr.points]="m.points" /></svg>
            </figure>
          } @else if (r.source === 'guardian') {
            <p class="small muted">Para vigilar CPU y memoria del servidor (fugas), indica su proceso en <app-config-link path="benchmark.yaml" key="resources.pid" label="resources.pid de benchmark.yaml" />.</p>
          }

          @if (r.networkMode === 'real') {
            <p class="small muted">Red real: se midió desde tu computadora por internet. La petición más rápida tardó {{ r.summary.minMs !== undefined ? d(r.summary.minMs) + ' ms' : '?' }}: ese piso es tu conexión; lo que pase de ahí es el servidor. Para aislar al servidor, mide desde una máquina en la misma red que staging (k6) y súbelo con «Importar k6».</p>
          }
          <p class="small muted">Generador: {{ r.environment.cpus }} núcleos ({{ r.environment.cpuModel }}), {{ r.environment.memGb }} GB, Node {{ r.environment.node }} · carga al empezar {{ r.environment.loadBefore }} por núcleo.</p>
        </section>
      } @else if (o.config && !o.running) {
        <p class="empty card">Todavía no hay mediciones. Pulsa «Correr benchmark» (tarda unos {{ estimate(o) }}).</p>
      }

      @if (o.history.length > 1) {
        <section class="card table-wrap" aria-label="Historial">
          <table>
            <caption>Historial</caption>
            <thead><tr><th scope="col">Fecha</th><th scope="col">Fuente</th><th scope="col" class="n">p95</th><th scope="col" class="n">p99</th><th scope="col" class="n">req/s</th><th scope="col" class="n">Errores</th><th scope="col" class="n">Variación</th><th scope="col">Estado</th></tr></thead>
            <tbody>
              @for (h of o.history; track h.id) {
                <tr>
                  <td class="nowrap">{{ h.at | date: 'short' }}@if (o.baseline?.id === h.id) { <span class="pill pill--sm">base</span> }</td>
                  <td>{{ h.source }}</td>
                  <td class="n">{{ d(h.summary.p95Ms) }}</td>
                  <td class="n">{{ d(h.summary.p99Ms) }}</td>
                  <td class="n">{{ d(h.summary.rps) }}</td>
                  <td class="n">{{ pct(h.summary.errorRate) }}</td>
                  <td class="n">{{ d(h.variancePct) }} %</td>
                  <td><span [class]="'tag tag--' + (h.passed ? 'ok' : h.valid ? 'bad' : 'warn')">{{ h.passed ? 'Aprobada' : h.valid ? 'No cumple' : 'No confiable' }}</span></td>
                </tr>
              }
            </tbody>
          </table>
        </section>
      }
    }
  `,
  styles: `
    .engine { margin: 0; font-size: var(--font-sm); }
    :host { display: grid; gap: var(--space-4); }
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--space-4); flex-wrap: wrap; }
    .head h1 { margin: 0 0 var(--space-1); }
    .head .muted { margin: 0; max-width: 70ch; }
    .head__actions { display: flex; gap: var(--space-2); flex-wrap: wrap; }
    .file { position: relative; overflow: hidden; cursor: pointer; }
    .file input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
    .muted { color: var(--color-text-muted); }
    .small { font-size: var(--font-xs); }
    .mono, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-xs); }
    code { background: var(--color-surface-alt); padding: 0 var(--space-1); border-radius: var(--radius-sm); }
    .card { padding: var(--space-4); border-radius: var(--radius-xl); }
    h2 { margin: 0; font-size: var(--font-base); }

    .setup { display: grid; gap: var(--space-3); }
    .setup p { margin: 0; }
    .checks { margin: 0; padding-left: var(--space-4); display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .row { display: flex; gap: var(--space-3); align-items: flex-end; flex-wrap: wrap; }
    .field { display: grid; gap: var(--space-1); font-size: var(--font-xs); font-weight: 600; }
    .grow { flex: 1; min-width: 240px; }
    .field input { font: inherit; font-weight: 400; font-size: var(--font-sm); padding: var(--space-2); border-radius: var(--radius-md); border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); }

    .cfg { display: grid; gap: var(--space-2); }
    .chips { display: flex; gap: var(--space-2); flex-wrap: wrap; }
    .chip { font-size: var(--font-xs); padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--color-surface-alt); border: 1px solid var(--color-border); }
    .chip--warn { border-color: var(--color-warning); color: var(--color-warning); }
    details summary { cursor: pointer; color: var(--color-text-muted); }
    .mix { list-style: none; margin: var(--space-2) 0 0; padding: 0; display: grid; gap: var(--space-1); }
    .mix li { position: relative; display: flex; gap: var(--space-2); align-items: center; padding: var(--space-1) var(--space-2); border-radius: var(--radius-sm); overflow: hidden; }
    .bar { position: absolute; inset: 0 auto 0 0; background: var(--color-primary-soft); z-index: 0; }
    .mix li > :not(.bar) { position: relative; }

    .running { display: grid; gap: var(--space-2); }
    .probe { display: grid; gap: var(--space-3); }
    .probe p { margin: 0; }
    .probe__head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-2); flex-wrap: wrap; }
    .probe__forms { display: grid; gap: var(--space-3); }
    .warn-text { color: var(--color-warning); }
    .meter { height: 8px; border-radius: var(--radius-full); background: var(--color-surface-alt); overflow: hidden; }
    .meter__fill { display: block; height: 100%; background: var(--color-primary); transition: width var(--dur-base) var(--ease-standard); }

    .result { display: grid; gap: var(--space-4); }
    .verdict { display: flex; gap: var(--space-3); align-items: center; padding: var(--space-3) var(--space-4); border-radius: var(--radius-lg); flex-wrap: wrap; }
    .verdict > div { flex: 1; min-width: 200px; display: grid; gap: var(--space-1); }
    .verdict--ok { background: var(--color-success-soft); color: var(--color-success); }
    .verdict--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .verdict--warn { background: var(--color-warning-soft); color: var(--color-warning); }
    .pill { font-size: var(--font-xs); padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary-strong); font-weight: 600; }
    .pill--sm { padding: 0 var(--space-2); margin-left: var(--space-1); }

    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: var(--space-3); }
    .kpi { display: grid; gap: var(--space-1); padding: var(--space-3); border-radius: var(--radius-lg); background: var(--color-surface-alt); border: 1px solid var(--color-border); }
    .kpi__n { font-size: var(--font-xl); font-weight: 700; line-height: 1.1; font-variant-numeric: tabular-nums; }
    .kpi__l { font-size: var(--font-xs); color: var(--color-text-muted); }
    .kpi__h { font-size: var(--font-xs); color: var(--color-text-muted); }
    .kpi--bad { border-color: var(--color-danger); }
    .kpi--bad .kpi__n { color: var(--color-danger); }

    .issues { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .issue { padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); border-left: 3px solid var(--color-border); background: var(--color-surface-alt); font-size: var(--font-sm); }
    .issue--invalida { border-left-color: var(--color-warning); }
    .issue--falla { border-left-color: var(--color-danger); }
    .issue--aviso { border-left-color: var(--color-primary); }
    .issue__lvl { font-weight: 600; margin-right: var(--space-1); }

    .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: var(--space-4); }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: var(--font-sm); }
    caption { text-align: left; font-size: var(--font-xs); font-weight: 600; color: var(--color-text-muted); padding-bottom: var(--space-2); }
    th { text-align: left; font-size: var(--font-xs); font-weight: 600; color: var(--color-text-muted); padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--color-border); white-space: nowrap; }
    td { padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--color-border); }
    tbody tr:last-child td { border-bottom: 0; }
    .n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .nowrap { white-space: nowrap; }
    .ellipsis { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tag { font-size: var(--font-xs); padding: 0 var(--space-2); border-radius: var(--radius-full); white-space: nowrap; }
    .tag--ok { background: var(--color-success-soft); color: var(--color-success); }
    .tag--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .tag--warn { background: var(--color-warning-soft); color: var(--color-warning); }

    .mem { margin: 0; display: grid; gap: var(--space-1); }
    .mem svg { width: 100%; height: 60px; background: var(--color-surface-alt); border-radius: var(--radius-md); }
    .mem polyline { fill: none; stroke: var(--color-primary); stroke-width: 1.5; vector-effect: non-scaling-stroke; }
    .empty { text-align: center; color: var(--color-text-muted); margin: 0; }
  `,
})
export class Rendimiento {
  private readonly client = inject(GuardianClient);

  protected readonly data = safeResource({ loader: () => this.client.benchmark() });
  protected readonly loadError = computed(() => resourceError(this.data));
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly url = signal('');
  protected readonly urlEdit = signal<string | undefined>(undefined);
  protected readonly authValue = signal('');

  constructor() {
    // Mientras mide, se consulta el avance cada 2 s.
    let timer: ReturnType<typeof setInterval> | undefined;
    effect(() => {
      const running = !!this.data.value()?.running;
      if (running && !timer) timer = setInterval(() => this.data.reload(), 2000);
      if (!running && timer) {
        clearInterval(timer);
        timer = undefined;
      }
    });
    inject(DestroyRef).onDestroy(() => timer && clearInterval(timer));
  }

  private async act(fn: () => Promise<unknown>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await fn();
      this.data.reload();
    } catch (e) {
      this.error.set(resourceError({ error: () => e }));
    } finally {
      this.busy.set(false);
    }
  }

  protected start() {
    return this.act(() => this.client.benchmarkStart());
  }
  protected cancel() {
    return this.act(() => this.client.benchmarkCancel());
  }
  protected init() {
    return this.act(() => this.client.benchmarkInit({ url: this.url() || undefined }));
  }
  protected probe() {
    return this.act(() => this.client.benchmarkProbe());
  }
  protected saveUrl() {
    const u = this.urlEdit();
    if (!u) return;
    return this.act(async () => {
      await this.client.benchmarkUrl({ url: u });
      this.urlEdit.set(undefined);
      await this.client.benchmarkProbe();
    });
  }
  protected saveAuth() {
    const v = this.authValue().trim();
    if (!v) return;
    return this.act(async () => {
      await this.client.benchmarkAuth({ value: v });
      this.authValue.set('');
      await this.client.benchmarkProbe();
    });
  }
  protected isRemote(url: string): boolean {
    try {
      const h = new URL(url).hostname;
      return !(h === 'localhost' || h === '::1' || h === '[::1]' || h.startsWith('127.') || h.endsWith('.localhost'));
    } catch {
      return false;
    }
  }
  protected codes(by?: Record<string, number>): string {
    if (!by) return '';
    return Object.entries(by)
      .sort((a, b) => b[1] - a[1])
      .map(([c, n]) => `${c === 'sin-respuesta' ? 'sin resp.' : c} ×${this.num(n)}`)
      .join(' · ');
  }
  protected baseline(id: string) {
    return this.act(() => this.client.benchmarkBaseline(id));
  }
  protected async importK6(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 2_000_000) return this.error.set('El resumen de k6 es demasiado grande (máximo 2 MB).');
    const text = await file.text();
    await this.act(() => this.client.benchmarkImportK6(text));
  }

  protected verdict(r: BenchmarkResultDto): 'ok' | 'bad' | 'warn' {
    return r.passed ? 'ok' : r.valid ? 'bad' : 'warn';
  }
  protected verdictText(r: BenchmarkResultDto): string {
    if (r.passed) return 'Medición confiable y aprobada';
    if (r.valid) return 'Medición confiable, pero no cumple';
    return r.issues.some((i) => i.code === 'respuestas-error') ? 'Medición no válida: las respuestas fueron errores' : 'Medición no confiable: repítela';
  }
  protected level(l: BenchmarkIssueDto['level']): string {
    return LEVEL[l];
  }
  protected phase(p?: string): string {
    return (p && PHASE[p]) || 'Preparando';
  }
  protected network(n: string | { latencyMs: number }): string {
    return typeof n === 'string' ? n : `propia (${n.latencyMs} ms)`;
  }
  /** Número con decimales en español (82,3). */
  protected d(n: number): string {
    return n.toLocaleString('es', { maximumFractionDigits: 1 });
  }

  protected num(n: number): string {
    return n.toLocaleString('es');
  }
  protected pct(rate: number): string {
    return `${(rate * 100).toLocaleString('es', { maximumFractionDigits: 2 })} %`;
  }
  protected share(w: number, all: { weight: number }[]): number {
    const t = all.reduce((n, s) => n + s.weight, 0);
    return t ? Math.round((w / t) * 100) : 0;
  }

  protected estimate(o: BenchmarkOverviewDto): string {
    const c = o.config;
    if (!c) return '';
    const s = c.runs * (c.durationSeconds + c.warmupSeconds) + (c.runs - 1) * 2;
    return s >= 90 ? `${Math.round(s / 60)} min` : `${s} s`;
  }

  protected progressPct(o: BenchmarkOverviewDto): number {
    const c = o.config;
    const p = o.running?.progress;
    if (!c || !p) return 2;
    const per = c.durationSeconds + c.warmupSeconds;
    return Math.min(100, Math.round((((p.run - 1) * per + Math.min(per, p.elapsedS)) / (c.runs * per)) * 100));
  }

  protected kpis(r: BenchmarkResultDto): { label: string; value: string; hint?: string; bad?: boolean }[] {
    const s = r.summary;
    const t = r.config.thresholds;
    const b = r.baseline;
    const delta = (d?: number) => (d === undefined ? undefined : `${d >= 0 ? '+' : ''}${d.toLocaleString('es')} % vs base`);
    return [
      { label: 'p50', value: `${this.d(s.p50Ms)} ms` },
      { label: `p95 (máx. ${t.p95Ms} ms)`, value: `${this.d(s.p95Ms)} ms`, hint: delta(b?.deltaP95Pct), bad: s.p95Ms > t.p95Ms || (b ? b.deltaP95Pct > r.config.regressionPct : false) },
      { label: `p99 (máx. ${t.p99Ms} ms)`, value: `${this.d(s.p99Ms)} ms`, bad: s.p99Ms > t.p99Ms },
      { label: `req/s (mín. ${t.minRps})`, value: s.rps.toLocaleString('es'), hint: delta(b?.deltaRpsPct), bad: s.rps < t.minRps },
      { label: `Errores (máx. ${this.pct(t.maxErrorRate)})`, value: this.pct(s.errorRate), hint: `${this.num(s.requests)} peticiones`, bad: s.errorRate > t.maxErrorRate },
      { label: `Variación (máx. ${r.config.maxVariancePct} %)`, value: `${r.variancePct.toLocaleString('es')} %`, hint: `${r.runs.length} corrida(s)`, bad: r.runs.length > 1 && r.variancePct > r.config.maxVariancePct },
    ];
  }

  protected memory(r: BenchmarkResultDto): { min: number; max: number; points: string } | undefined {
    const pts = r.resources.filter((x) => typeof x.rssMb === 'number');
    if (pts.length < 3) return undefined;
    const ys = pts.map((x) => x.rssMb!);
    const min = Math.min(...ys);
    const max = Math.max(...ys);
    const span = max - min || 1;
    const points = pts.map((x, i) => `${Math.round((i / (pts.length - 1)) * 300)},${Math.round(56 - ((x.rssMb! - min) / span) * 52)}`).join(' ');
    return { min: Math.round(min), max: Math.round(max), points };
  }
}
