import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { DatePipe } from '@angular/common';
import type { BenchmarkIssueDto, BenchmarkOverviewDto, BenchmarkResultDto, BenchmarkSettingsDto, WorkStatusDto } from '@guardian/contracts';
import { WorkState, workBusy } from '../shared/work-state';
import { CodeChanges } from '../core/code-changes';
import { resourceError, safeResource } from '../core/safe-resource';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { ConfigLink, LinkedText } from '../shared/config-link';

const LEVEL: Record<BenchmarkIssueDto['level'], string> = { invalida: 'Invalida la medición', falla: 'No cumple', aviso: 'Aviso' };
type Tab = 'preparar' | 'api' | 'configurar' | 'sesion' | 'resultados';
type Verdict = 'ok' | 'lento' | 'error' | 'sesion' | 'no-existe' | 'rechazado';
interface ScenRow { method: string; path: string; weight: number; bodyText: string }
interface Form { url: string; environment: 'local' | 'staging'; engine: 'auto' | 'k6' | 'guardian'; network: 'ninguna' | 'wifi' | '4g' | '3g'; users: number; durationSeconds: number; warmupSeconds: number; runs: number; datasetRecords: number; p95Ms: number; p99Ms: number; minRps: number; scenarios: ScenRow[] }
const PHASE: Record<string, string> = { calentamiento: 'Calentando (no se mide)', midiendo: 'Midiendo', pausa: 'Pausa entre corridas' };

/**
 * Rendimiento: benchmark que Guardian valida antes de creerle. Una medición solo cuenta si la
 * máquina estaba libre, hubo calentamiento y 3 corridas sin ruido; luego se compara con los
 * umbrales y con la línea base. El resultado alimenta el pase a producción (PROD-BENCHMARK).
 */
@Component({
  selector: 'app-rendimiento',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, Icon, ConfigLink, LinkedText, WorkState],
  template: `
    <header class="head">
      <div>
        <h1>Rendimiento</h1>
        <p class="muted">Benchmark contra staging que Guardian valida antes de creerle: entorno, datos, calentamiento, percentiles, errores, memoria y repetibilidad.</p>
      </div>
      @if (data.value()?.config) {
        <div class="head__actions">
          <button class="btn" type="button" (click)="probe()" [disabled]="busy() || !!data.value()?.running" title="Una petición por escenario, sin carga: comprueba en segundos que cada uno responde bien."><app-icon name="test" [size]="16" /> {{ data.value()?.probing ? 'Probando…' : 'Probar escenarios' }}</button>
          @if (data.value()?.running) {
            <button class="btn" type="button" (click)="cancel()" [disabled]="busy()"><app-icon name="stop" [size]="16" /> Detener</button>
          } @else {
            <button class="btn btn--primary" type="button" (click)="start()" [disabled]="busy() || blocked()" [title]="blocked() ? 'Antes resuelve lo marcado en «Antes de medir»' : ''"><app-icon name="play" [size]="16" /> Correr benchmark</button>
          }
        </div>
      }
    </header>

    <nav class="tabs" role="tablist" aria-label="Secciones de rendimiento">
      @for (t of tabs; track t.id) {
        <button type="button" role="tab" class="tab" [class.tab--on]="tab() === t.id" [attr.aria-selected]="tab() === t.id" (click)="tab.set(t.id)">{{ t.label }}@if (t.id === 'preparar' && pending()) { <span class="dot">{{ pending() }}</span> }</button>
      }
    </nav>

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
        @if (tab() === 'preparar') {
          <section class="card prep" aria-labelledby="prep-title">
            <h2 id="prep-title">Antes de medir, en este orden</h2>
            <p class="small muted">Si algo de esto falla, la medición no dice nada de tu app (por ejemplo, con el rate-limit activo solo mides lo rápido que la API responde «demasiadas peticiones»). Lo que se arregla en el código lo puede hacer Guardian.</p>
            <ol class="steps">
              @for (it of o.readiness ?? []; track it.id) {
                <li [class]="'step step--' + stepState(it.ok)">
                  <span class="step__icon"><app-icon [name]="it.ok === true ? 'check' : 'alert'" [size]="14" /></span>
                  <div class="step__body">
                    <strong>{{ it.title }}</strong>
                    <span class="small">{{ it.detail }}</span>
                    <div class="step__actions">
                      @if (it.task) {
                        <app-work-state [status]="work()[it.task]" />
                        @if (!workBusy(work()[it.task])) { <button type="button" class="mini mini--primary" (click)="resolve(it.task)"><app-icon name="spark" [size]="12" /> {{ work()[it.task] ? 'Encargar de nuevo' : 'Resolver con Guardian' }}</button> }
                      }
                      @if (it.id === 'sesion' && it.ok !== true) { <button type="button" class="mini" (click)="tab.set('sesion')">Ir a Sesión de prueba</button> }
                      @if (it.id === 'escenarios' && it.ok !== true) { <button type="button" class="mini" (click)="probe()" [disabled]="busy()">Probar escenarios</button> }
                      @if (it.id === 'datos' && it.ok !== true) { <button type="button" class="mini" (click)="tab.set('configurar')">Declarar volumen</button> }
                      @if (it.id === 'rate-limit' && it.ok === false) { <button type="button" class="mini" (click)="lowerUsers()" [disabled]="busy()">Bajar a 1 usuario (sin tocar código)</button> }
                      @if (it.id === 'motor') { <button type="button" class="mini" (click)="tab.set('configurar')">Cambiar motor</button> }
                    </div>
                  </div>
                </li>
              }
            </ol>
          </section>

          <section class="card probe" aria-labelledby="probe-title">
            <header class="probe__head">
              <h2 id="probe-title">Prueba de escenarios (sin carga)</h2>
              @if (o.probe; as pr) { <span class="small muted">Probado {{ pr.at | date: 'short' }}{{ pr.auth ? ' · con sesión' : ' · sin sesión' }}</span> }
            </header>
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
          </section>
        }

        @if (tab() === 'api') {
          <section class="card form" aria-labelledby="api-title">
            <header class="probe__head">
              <h2 id="api-title">Revisar toda la API, endpoint por endpoint</h2>
              @if (o.sweep?.running; as sr) {
                <button type="button" class="btn" (click)="sweepCancel()" [disabled]="busy()">Detener</button>
              } @else {
                <button type="button" class="btn btn--primary" (click)="sweep()" [disabled]="busy() || !!o.running"><app-icon name="test" [size]="16" /> {{ o.sweep?.last ? 'Revisar de nuevo' : 'Revisar toda la API' }}</button>
              }
            </header>
            <p class="small muted">Guardian pide cada endpoint de lectura (GET) unas pocas veces, sin carga, y los ordena del peor al mejor. Para las rutas con parámetros (:schoolId, :id…) busca solo los ids en las respuestas de tu API. No toca las escrituras, respeta el rate-limit y usa la sesión de prueba si la guardaste.</p>
            @if (o.sweep?.last?.params; as pp) {
              @if (pp.found.length) {
                <p class="small muted">Ids encontrados solos en tu API: @for (x of pp.found; track x.name) { <span class="mono" [title]="'de ' + x.from">:{{ x.name }} = {{ x.value }}</span>{{ $last ? '' : ' · ' }} }</p>
              }
              @if (pp.missing.length) {
                <details class="params">
                  <summary class="small">{{ pp.missing.length }} parámetro(s) sin id: sus rutas no se revisaron · completar a mano (opcional)</summary>
                  <p class="small muted">Guardian no encontró una lista en tu API que devuelva estos ids. Si quieres revisar esas rutas, copia un id real de staging (por ejemplo desde la base de datos o la respuesta de otra ruta).</p>
                  <div class="grid">
                    @for (n of pp.missing; track n) {
                      <label class="field"><span class="mono">:{{ n }}</span><input [value]="paramVal(n, o.sweep!.values)" (input)="setParam(n, val($event))" placeholder="id real" /></label>
                    }
                  </div>
                  <div class="row end"><button type="button" class="btn" (click)="saveParams()" [disabled]="busy() || !paramsDirty()">Guardar y revisar de nuevo</button></div>
                </details>
              }
            }
            @if (o.sweep?.running; as sr) {
              <div role="status" class="running">
                <strong>Revisando {{ sr.done }} de {{ sr.total }} endpoints…</strong>
                <div class="meter"><span class="meter__fill" [style.width.%]="sr.total ? (sr.done / sr.total) * 100 : 2"></span></div>
              </div>
            }
            @if (o.sweep?.error) { <p class="load-error" role="alert">{{ o.sweep?.error }}</p> }
            @if (o.sweep?.last?.unreachable; as un) { <p class="load-error" role="alert"><strong>La API no responde.</strong> {{ un }}</p> }
            @if (o.sweep?.last; as sw) {
              <div class="chips">
                <span class="small muted">Revisado {{ sw.at | date: 'short' }} · {{ sw.rows.length }} medidos de {{ sw.total }} · {{ sw.auth ? 'con sesión' : 'sin sesión' }}{{ sw.paceMs ? ' · espaciado ' + sw.paceMs + ' ms por el rate-limit' : '' }}</span>
                @for (v of verdicts; track v.id) { @if (count(sw.rows, v.id)) { <span [class]="'tag tag--' + v.tone">{{ count(sw.rows, v.id) }} {{ v.label }}</span> } }
              </div>
              @if (sw.tasks.length) {
                <h3>Lo que Guardian puede mejorar</h3>
                <ul class="steps">
                  @for (t of sw.tasks; track t.id) {
                    <li class="step step--bad"><div class="step__body"><strong>{{ t.title }}</strong>
                      <div class="step__actions">
                        <app-work-state [status]="work()[t.task]" />
                        @if (!workBusy(work()[t.task])) { <button type="button" class="mini mini--primary" (click)="resolve(t.task)"><app-icon name="spark" [size]="12" /> {{ work()[t.task] ? 'Encargar de nuevo' : 'Resolver con Guardian' }}</button> }
                        @if (work()[t.task]?.state === 'aplicada') { <span class="small muted">Aplicado: revisa de nuevo para confirmarlo.</span> }
                      </div></div></li>
                  }
                </ul>
              } @else if (sw.rows.length) {
                <p class="small">Ningún endpoint pasa de {{ c.thresholds.p95Ms }} ms ni da error 5xx.</p>
              }
              <div class="table-wrap">
                <table>
                  <thead><tr><th scope="col">Endpoint</th><th scope="col" class="n">Respuesta</th><th scope="col" class="n">p50</th><th scope="col" class="n">p95</th><th scope="col">Resultado</th></tr></thead>
                  <tbody>
                    @for (r of sw.rows; track r.method + r.path) {
                      <tr>
                        <td class="mono ellipsis" [title]="r.file ?? ''">{{ r.method }} {{ r.path }}</td>
                        <td class="n"><span [class]="'tag tag--' + (r.status >= 200 && r.status < 400 ? 'ok' : 'bad')" [title]="r.error ?? ''">{{ r.status || (r.error ?? 'sin respuesta') }}</span></td>
                        <td class="n">{{ r.samples ? d(r.p50Ms) + ' ms' : '—' }}</td>
                        <td class="n">{{ r.samples ? d(r.p95Ms) + ' ms' : '—' }}</td>
                        <td class="small"><span [class]="'tag tag--' + tone(r.verdict)">{{ verdictLabel(r.verdict) }}</span></td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
              <div class="row end">
                <span class="small muted">Para la prueba de carga, usa los endpoints que más importan:</span>
                <button type="button" class="btn" (click)="useSweep(sw.rows, o.sweep!.values)" [disabled]="busy() || !measurable(sw.rows).length">Usar los {{ measurable(sw.rows).length }} más lentos como escenarios</button>
              </div>
              @if (sw.skipped.length) {
                <details>
                  <summary class="small">{{ sw.skipped.length }} endpoint(s) sin revisar y por qué</summary>
                  <ul class="small skipped">@for (x of sw.skipped; track x.method + x.path) { <li><span class="mono">{{ x.method }} {{ x.path }}</span> · {{ x.reason }}</li> }</ul>
                </details>
              }
            } @else if (!o.sweep?.running) {
              <p class="small">Aún no se revisó. {{ (o.endpoints ?? []).length }} endpoints detectados en tu API.</p>
            }
          </section>
        }

        @if (tab() === 'configurar') {
          <section class="card form" aria-labelledby="cfg-title">
            <h2 id="cfg-title">Dónde y cuánto se mide</h2>
            <div class="grid">
              <label class="field span2"><span>URL base de la API</span>
                <input type="url" [value]="f().url" (input)="patch({ url: val($event) })" />
              </label>
              <label class="field"><span>Entorno</span>
                <select [value]="f().environment" (change)="patch({ environment: $any(val($event)) })"><option value="local">Local (esta computadora)</option><option value="staging">Staging</option></select>
              </label>
              <label class="field"><span>Motor de carga</span>
                <select [value]="f().engine" (change)="patch({ engine: $any(val($event)) })">
                  <option value="auto">Automático</option>
                  <option value="k6" [disabled]="!o.k6">k6 {{ o.k6 ? '' : '(no instalado)' }}</option>
                  <option value="guardian">Guardian (simula red)</option>
                </select>
              </label>
              <label class="field"><span>Red simulada (solo local)</span>
                <select [value]="f().network" (change)="patch({ network: $any(val($event)) })"><option value="ninguna">Ninguna</option><option value="wifi">WiFi</option><option value="4g">4G</option><option value="3g">3G</option></select>
              </label>
              <label class="field"><span>Usuarios a la vez</span><input type="number" min="1" max="500" [value]="f().users" (input)="patch({ users: +val($event) })" /></label>
              <label class="field"><span>Duración medida (s)</span><input type="number" min="5" max="600" [value]="f().durationSeconds" (input)="patch({ durationSeconds: +val($event) })" /></label>
              <label class="field"><span>Calentamiento (s, no cuenta)</span><input type="number" min="0" max="300" [value]="f().warmupSeconds" (input)="patch({ warmupSeconds: +val($event) })" /></label>
              <label class="field"><span>Corridas</span><input type="number" min="1" max="10" [value]="f().runs" (input)="patch({ runs: +val($event) })" /></label>
              <label class="field"><span>Registros en la base (aprox.)</span><input type="number" min="0" [value]="f().datasetRecords" (input)="patch({ datasetRecords: +val($event) })" /></label>
              <label class="field"><span>p95 máximo (ms)</span><input type="number" min="1" [value]="f().p95Ms" (input)="patch({ p95Ms: +val($event) })" /></label>
              <label class="field"><span>p99 máximo (ms)</span><input type="number" min="1" [value]="f().p99Ms" (input)="patch({ p99Ms: +val($event) })" /></label>
              <label class="field"><span>req/s mínimas</span><input type="number" min="0" [value]="f().minRps" (input)="patch({ minRps: +val($event) })" /></label>
            </div>
            @if (o.engine; as e) { <p class="small muted">Próxima corrida: <strong>{{ e.use === 'k6' ? 'k6' : 'Guardian' }}</strong>. {{ e.reason }}</p> }

            <h3>Escenarios (qué se pide y en qué proporción)</h3>
            <p class="small muted">Cada usuario elige un escenario al azar según su peso. Mezcla lecturas y escrituras como en el uso real. Para elegirlos con datos, usa «Toda la API»: revisa cada endpoint y te deja usar los más lentos aquí.</p>
            <div class="table-wrap">
              <table class="scen">
                <thead><tr><th scope="col">Método</th><th scope="col">Ruta</th><th scope="col" class="n">Peso</th><th scope="col" class="n">%</th><th scope="col">Body (JSON)</th><th scope="col"><span class="sr-only">Quitar</span></th></tr></thead>
                <tbody>
                  @for (sc of f().scenarios; track $index; let i = $index) {
                    <tr>
                      <td><select [value]="sc.method" (change)="setScen(i, { method: val($event) })">@for (m of methods; track m) { <option [value]="m">{{ m }}</option> }</select></td>
                      <td><input class="mono" [value]="sc.path" (input)="setScen(i, { path: val($event) })" /></td>
                      <td class="n"><input class="w" type="number" min="0" max="1000" [value]="sc.weight" (input)="setScen(i, { weight: +val($event) })" /></td>
                      <td class="n small">{{ share(sc.weight, f().scenarios) }} %</td>
                      <td>@if (sc.method !== 'GET') { <input class="mono" [value]="sc.bodyText" placeholder="{}" (input)="setScen(i, { bodyText: val($event) })" /> }</td>
                      <td><button type="button" class="mini" (click)="removeScen(i)" [attr.aria-label]="'Quitar ' + sc.path">Quitar</button></td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            <div class="row">
              <label class="field grow"><span>Agregar desde los endpoints detectados</span>
                <select (change)="addEndpoint(val($event)); $any($event.target).value = ''">
                  <option value="">Elige un endpoint…</option>
                  @for (e of o.endpoints ?? []; track e.method + e.path) { <option [value]="e.method + ' ' + e.path">{{ e.method }} {{ e.path }}{{ e.protected ? ' · con sesión' : '' }}</option> }
                </select>
              </label>
              <button type="button" class="btn" (click)="addScen()">Agregar ruta a mano</button>
            </div>
            <div class="row end">
              @if (dirty()) { <span class="small warn-text">Cambios sin guardar</span> }
              <button type="button" class="btn" (click)="resetForm()" [disabled]="!dirty() || busy()">Descartar</button>
              <button type="button" class="btn btn--primary" (click)="saveForm()" [disabled]="!dirty() || busy()">Guardar y probar escenarios</button>
            </div>
          </section>

          <section class="card form" aria-labelledby="k6-title">
            <h2 id="k6-title">k6 (opcional)</h2>
            <p class="small muted">
              @if (o.k6) { k6 está instalado. Sin script propio, Guardian genera uno desde tus escenarios en cada corrida (no queda archivo). Si quieres verlo o editarlo, expórtalo; si lo editas, impórtalo y Guardian usará el tuyo. }
              @else { k6 no está instalado: Guardian mide con su propio motor. Instálalo con <code>brew install k6</code> para más usuarios. }
            </p>
            @if (c.k6Script) { <p class="small">Usando tu script: <app-config-link [path]="c.k6Script" /> · <button type="button" class="link" (click)="clearK6()" [disabled]="busy()">Quitar y volver al generado</button></p> }
            <div class="row">
              <button type="button" class="btn" (click)="exportK6()" [disabled]="busy()"><app-icon name="file" [size]="16" /> Exportar script k6</button>
              <label class="btn file"><app-icon name="file" [size]="16" /> Importar script k6 (.js)<input type="file" accept=".js,text/javascript" (change)="importScript($event)" [disabled]="busy()" /></label>
              <label class="btn btn--ghost file"><app-icon name="file" [size]="16" /> Importar resultado k6 (.json)<input type="file" accept="application/json,.json" (change)="importK6($event)" [disabled]="busy()" /></label>
            </div>
            @if (exported(); as ex) { <p class="small">Guardado en <app-config-link [path]="ex.path" />. Para correrlo tú: <code>{{ ex.command }}</code> (agrega <code>GUARDIAN_HEADERS='{{ '{' }}"authorization":"Bearer …"{{ '}' }}'</code> si las rutas piden sesión).</p> }
            @if (warnings().length) { <ul class="small warn-text">@for (w of warnings(); track w) { <li>{{ w }}</li> }</ul> }
            <p class="small muted">«Resultado .json» es el resumen de una corrida hecha fuera: <code>k6 run --summary-export resumen.json script.js</code>.</p>
          </section>
        }

        @if (tab() === 'sesion') {
          <section class="card form" aria-labelledby="ses-title">
            <h2 id="ses-title">Sesión de prueba</h2>
            <p class="small">Solo hace falta si los escenarios piden iniciar sesión (responden 401 o 403). Es la credencial de un <strong>usuario de prueba</strong> de staging o local, nunca la tuya de producción.</p>
            <ol class="small howto">
              <li>Inicia sesión en tu app (local o staging) con un usuario de prueba.</li>
              <li>Abre las herramientas del navegador → Red, elige una petición a la API y copia el valor de <code>Authorization</code> (sin «Bearer» o con él) o de <code>Cookie</code>.</li>
              <li>Pégalo aquí. Formatos válidos: el token solo, <code>Bearer eyJ…</code>, <code>Cookie: sid=…</code> o <code>X-Api-Key: …</code>.</li>
              <li>Guardian lo guarda cifrado en el llavero de esta computadora y prueba los escenarios. En el proyecto solo queda el nombre {{ c.target.authEnv || 'GUARDIAN_BENCH_AUTH' }}.</li>
            </ol>
            <p class="small"><strong>Estado:</strong>
              @if (o.auth?.ready) { <span class="tag tag--ok">guardada en el {{ o.auth?.source === 'entorno' ? 'entorno' : 'llavero' }}</span> } @else { <span class="tag tag--warn">sin guardar</span> }
              @if (o.auth?.error && !o.auth?.ready) { <span class="warn-text"> {{ o.auth?.error }}</span> }
            </p>
            <form class="row" (submit)="$event.preventDefault(); saveAuth()">
              <label class="field grow"><span>{{ o.auth?.ready ? 'Reemplazar sesión (si venció)' : 'Sesión' }}</span>
                <input type="password" autocomplete="off" [value]="authValue()" (input)="authValue.set($any($event.target).value)" placeholder="Bearer eyJ…  ·  Cookie: sid=…  ·  X-Api-Key: …" />
              </label>
              <button class="btn btn--primary" type="submit" [disabled]="busy() || !authValue().trim()">Guardar y probar</button>
            </form>
            <p class="small muted">Los tokens vencen: si la prueba de escenarios vuelve a dar 401, pega uno nuevo.</p>
          </section>
        }
      }

      @if (o.running; as run) {
        <section class="card running" role="status">
          <strong>Corrida {{ run.progress?.run ?? 1 }} de {{ run.progress?.of ?? o.config?.runs }} · {{ phase(run.progress?.phase) }}</strong>
          <div class="meter"><span class="meter__fill" [style.width.%]="progressPct(o)"></span></div>
          <span class="small muted">Empezó {{ run.startedAt | date: 'shortTime' }}. No uses la máquina para otras tareas pesadas mientras mide.</span>
        </section>
      }

      @if (tab() === 'resultados') {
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
                <li [class]="'issue issue--' + i.level">
                  <span class="issue__lvl">{{ level(i.level) }}</span> <app-linked-text [text]="i.message" />
                  @if (i.task) {
                    <div class="step__actions">
                      <app-work-state [status]="work()[i.task]" />
                      @if (!workBusy(work()[i.task])) { <button type="button" class="mini mini--primary" (click)="resolve(i.task)"><app-icon name="spark" [size]="12" /> {{ work()[i.task] ? 'Encargar de nuevo' : 'Resolver con Guardian' }}</button> }
                      @if (work()[i.task]?.state === 'aplicada') { <span class="small muted">Aplicado: vuelve a correr el benchmark para confirmarlo.</span> }
                    </div>
                  }
                </li>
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
            <p class="small muted">Red real: se midió desde tu computadora por internet. La petición más rápida tardó {{ r.summary.minMs !== undefined ? d(r.summary.minMs) + ' ms' : '?' }}: ese piso es tu conexión; lo que pase de ahí es el servidor. Para aislar al servidor, mide desde una máquina en la misma red que staging (k6) y súbelo en Configuración → k6.</p>
          }
          <p class="small muted">Generador: {{ r.environment.cpus }} núcleos ({{ r.environment.cpuModel }}), {{ r.environment.memGb }} GB, Node {{ r.environment.node }} · carga al empezar {{ r.environment.loadBefore }} por núcleo.</p>
        </section>
      } @else if (o.config && !o.running) {
        <p class="empty card">Todavía no hay mediciones. Revisa «Antes de medir» y pulsa «Correr benchmark» (tarda unos {{ estimate(o) }}).</p>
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
    }
  `,
  styles: `
    .tabs { display: flex; gap: var(--space-1); border-bottom: 1px solid var(--color-border); flex-wrap: wrap; }
    .tab { font: inherit; font-size: var(--font-sm); padding: var(--space-2) var(--space-3); background: none; border: 0; border-bottom: 2px solid transparent; color: var(--color-text-muted); cursor: pointer; display: inline-flex; gap: var(--space-2); align-items: center; }
    .tab--on { color: var(--color-text); border-bottom-color: var(--color-primary); font-weight: 600; }
    .dot { font-size: var(--font-xs); min-width: 18px; padding: 0 var(--space-1); border-radius: var(--radius-full); background: var(--color-danger); color: var(--color-surface); text-align: center; }
    .prep, .form { display: grid; gap: var(--space-3); }
    .prep p, .form p { margin: 0; }
    h3 { margin: var(--space-2) 0 0; font-size: var(--font-sm); }
    .steps { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .step { display: flex; gap: var(--space-3); padding: var(--space-3); border-radius: var(--radius-lg); background: var(--color-surface-alt); border-left: 3px solid var(--color-border); }
    .step--ok { border-left-color: var(--color-success); }
    .step--warn { border-left-color: var(--color-warning); }
    .step--bad { border-left-color: var(--color-danger); }
    .step__icon { display: grid; place-items: center; width: 22px; height: 22px; border-radius: var(--radius-full); background: var(--color-surface); flex: none; }
    .step--ok .step__icon { color: var(--color-success); }
    .step--warn .step__icon { color: var(--color-warning); }
    .step--bad .step__icon { color: var(--color-danger); }
    .step__body { display: grid; gap: var(--space-1); flex: 1; }
    .step__actions { display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; margin-top: var(--space-1); }
    .mini { font: inherit; font-size: var(--font-xs); padding: var(--space-1) var(--space-2); border-radius: var(--radius-md); border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); cursor: pointer; display: inline-flex; gap: var(--space-1); align-items: center; }
    .mini--primary { background: var(--color-primary); border-color: var(--color-primary); color: var(--color-on-primary, var(--color-surface)); }
    .link { font: inherit; background: none; border: 0; padding: 0; color: var(--color-primary); cursor: pointer; text-decoration: underline; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: var(--space-3); }
    .span2 { grid-column: span 2; }
    .field select, .scen input, .scen select { font: inherit; font-weight: 400; font-size: var(--font-sm); padding: var(--space-2); border-radius: var(--radius-md); border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); width: 100%; box-sizing: border-box; }
    .scen .w { width: 80px; }
    .end { justify-content: flex-end; align-items: center; }
    .howto { margin: 0; padding-left: var(--space-4); display: grid; gap: var(--space-1); }
    .params { display: grid; gap: var(--space-2); padding: var(--space-3); border-radius: var(--radius-lg); background: var(--color-surface-alt); }
    .skipped { margin: var(--space-2) 0 0; padding-left: var(--space-4); display: grid; gap: var(--space-1); }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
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

  private readonly router = inject(Router);
  // Se recarga cuando cambia el proyecto o se aplica código (p. ej. el arreglo del rate-limit).
  protected readonly data = safeResource({ params: () => ({ p: this.client.projectVersion(), v: this.client.codeVersion() }), loader: () => this.client.benchmark() });
  protected readonly tabs: { id: Tab; label: string }[] = [
    { id: 'preparar', label: '1 · Antes de medir' },
    { id: 'api', label: '2 · Toda la API' },
    { id: 'configurar', label: '3 · Prueba de carga' },
    { id: 'sesion', label: '4 · Sesión de prueba' },
    { id: 'resultados', label: '5 · Resultados' },
  ];
  protected readonly tab = signal<Tab>('preparar');
  protected readonly methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
  protected readonly workBusy = workBusy;
  protected readonly pending = computed(() => (this.data.value()?.readiness ?? []).filter((i) => i.ok === false).length);
  protected readonly blocked = computed(() => (this.data.value()?.readiness ?? []).some((i) => i.ok === false && (i.id === 'escenarios' || i.id === 'rate-limit')));
  private readonly tasks = computed(() => {
    const o = this.data.value();
    return [...(o?.readiness ?? []).map((i) => i.task), ...(o?.latest?.issues ?? []).map((i) => i.task), ...(o?.sweep?.last?.tasks ?? []).map((t) => t.task)].filter((t): t is string => !!t);
  });
  private readonly workRes = safeResource({ params: () => ({ tasks: this.tasks(), v: this.client.codeVersion() }), loader: ({ params }) => (params.tasks.length ? this.client.workStatus(params.tasks) : Promise.resolve({})) });
  protected readonly work = computed<Record<string, WorkStatusDto | null>>(() => this.workRes.value() ?? {});
  protected readonly f = signal<Form>(this.emptyForm());
  protected readonly dirty = signal(false);
  protected readonly exported = signal<{ path: string; command: string } | undefined>(undefined);
  protected readonly warnings = signal<string[]>([]);
  protected readonly loadError = computed(() => resourceError(this.data));
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly url = signal('');
  protected readonly urlEdit = signal<string | undefined>(undefined);
  protected readonly authValue = signal('');

  constructor() {
    inject(CodeChanges).watch(inject(DestroyRef));
    // El formulario sigue a la configuración guardada mientras no haya cambios sin guardar.
    effect(() => {
      const c = this.data.value()?.config;
      if (c && !untracked(() => this.dirty())) untracked(() => this.f.set(this.toForm(c)));
    });
    // Al abrir: si ya está todo listo y hay resultados, mostrar los resultados.
    let first = true;
    effect(() => {
      const o = this.data.value();
      if (!o || !first) return;
      first = false;
      if (o.latest && !(o.readiness ?? []).some((i) => i.ok === false)) untracked(() => this.tab.set('resultados'));
    });
    // Mientras mide, se consulta el avance cada 2 s.
    let timer: ReturnType<typeof setInterval> | undefined;
    effect(() => {
      const running = !!this.data.value()?.running || !!this.data.value()?.sweep?.running;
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
    this.tab.set('resultados');
    return this.act(() => this.client.benchmarkStart());
  }

  // ── Formulario de configuración ──
  private emptyForm(): Form {
    return { url: '', environment: 'local', engine: 'auto', network: '4g', users: 50, durationSeconds: 30, warmupSeconds: 10, runs: 3, datasetRecords: 0, p95Ms: 300, p99Ms: 800, minRps: 50, scenarios: [] };
  }
  private toForm(c: NonNullable<BenchmarkOverviewDto['config']>): Form {
    return {
      url: c.target.url,
      environment: c.target.environment === 'staging' ? 'staging' : 'local',
      engine: c.engine ?? 'auto',
      network: typeof c.network === 'string' ? (c.network as Form['network']) : 'ninguna',
      users: c.users,
      durationSeconds: c.durationSeconds,
      warmupSeconds: c.warmupSeconds,
      runs: c.runs,
      datasetRecords: c.dataset?.records ?? 0,
      p95Ms: c.thresholds.p95Ms,
      p99Ms: c.thresholds.p99Ms,
      minRps: c.thresholds.minRps,
      scenarios: c.scenarios.map((x) => ({ method: x.method, path: x.path, weight: x.weight, bodyText: x.body !== undefined ? JSON.stringify(x.body) : '' })),
    };
  }
  protected val(ev: Event): string {
    return (ev.target as HTMLInputElement).value;
  }
  protected patch(p: Partial<Form>) {
    this.f.update((x) => ({ ...x, ...p }));
    this.dirty.set(true);
  }
  protected setScen(i: number, p: Partial<ScenRow>) {
    this.patch({ scenarios: this.f().scenarios.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  }
  protected removeScen(i: number) {
    this.patch({ scenarios: this.f().scenarios.filter((_, j) => j !== i) });
  }
  protected addScen() {
    this.patch({ scenarios: [...this.f().scenarios, { method: 'GET', path: '/', weight: 10, bodyText: '' }] });
  }
  protected addEndpoint(v: string) {
    if (!v) return;
    const [method, path] = v.split(' ');
    this.patch({ scenarios: [...this.f().scenarios, { method: method!, path: path!, weight: 10, bodyText: method === 'GET' ? '' : '{}' }] });
  }
  protected resetForm() {
    const c = this.data.value()?.config;
    if (c) this.f.set(this.toForm(c));
    this.dirty.set(false);
  }
  protected saveForm() {
    const x = this.f();
    let scenarios: NonNullable<BenchmarkSettingsDto['scenarios']>;
    try {
      scenarios = x.scenarios.map((s) => ({ method: s.method, path: s.path.trim(), weight: s.weight, ...(s.method !== 'GET' && s.bodyText.trim() ? { body: JSON.parse(s.bodyText) } : {}) }));
    } catch {
      return this.error.set('Un body no es JSON válido (ejemplo: {"nombre":"Prueba"}).');
    }
    const input: BenchmarkSettingsDto = { url: x.url, environment: x.environment, engine: x.engine, network: x.network, users: x.users, durationSeconds: x.durationSeconds, warmupSeconds: x.warmupSeconds, runs: x.runs, datasetRecords: x.datasetRecords, thresholds: { p95Ms: x.p95Ms, p99Ms: x.p99Ms, minRps: x.minRps }, scenarios };
    return this.act(async () => {
      await this.client.benchmarkSettings(input);
      this.dirty.set(false);
      await this.client.benchmarkProbe();
      this.tab.set('preparar');
    });
  }
  protected lowerUsers() {
    return this.act(() => this.client.benchmarkSettings({ users: 1 }));
  }
  protected resolve(task: string) {
    void this.router.navigate(['/nueva'], { queryParams: { tarea: task } });
  }
  protected stepState(ok: boolean | 'aviso'): string {
    return ok === true ? 'ok' : ok === 'aviso' ? 'warn' : 'bad';
  }

  // ── Toda la API ──
  protected readonly verdicts: { id: Verdict; label: string; tone: string }[] = [
    { id: 'error', label: 'con error', tone: 'bad' },
    { id: 'lento', label: 'lentos', tone: 'bad' },
    { id: 'rechazado', label: 'rechazados', tone: 'warn' },
    { id: 'sesion', label: 'piden sesión', tone: 'warn' },
    { id: 'no-existe', label: 'no existen (404)', tone: 'warn' },
    { id: 'ok', label: 'bien', tone: 'ok' },
  ];
  private readonly params = signal<Record<string, string> | undefined>(undefined);
  protected readonly paramsDirty = computed(() => !!this.params());
  protected paramVal(n: string, saved: Record<string, string>): string {
    return this.params()?.[n] ?? saved[n] ?? '';
  }
  protected setParam(n: string, v: string) {
    this.params.set({ ...(this.data.value()?.sweep?.values ?? {}), ...(this.params() ?? {}), [n]: v });
  }
  protected saveParams() {
    const p = this.params();
    if (!p) return;
    return this.act(async () => {
      await this.client.benchmarkParams(p);
      this.params.set(undefined);
      await this.client.benchmarkSweep();
    });
  }
  protected sweep() {
    return this.act(async () => {
      if (this.params()) {
        await this.client.benchmarkParams(this.params()!);
        this.params.set(undefined);
      }
      await this.client.benchmarkSweep();
    });
  }
  protected sweepCancel() {
    return this.act(() => this.client.benchmarkSweepCancel());
  }
  protected count(rows: { verdict: Verdict }[], v: Verdict): number {
    return rows.filter((r) => r.verdict === v).length;
  }
  protected tone(v: Verdict): string {
    return this.verdicts.find((x) => x.id === v)?.tone ?? 'warn';
  }
  protected verdictLabel(v: Verdict): string {
    return { ok: 'Bien', lento: 'Lento', error: 'Error', sesion: 'Pide sesión', 'no-existe': 'No existe', rechazado: 'Rechazado' }[v];
  }
  protected measurable<T extends { verdict: Verdict }>(rows: T[]): T[] {
    return rows.filter((r) => r.verdict === 'ok' || r.verdict === 'lento').slice(0, 12);
  }
  /** Escenarios de carga con los endpoints más lentos que responden bien (peso igual; los parámetros con sus valores). */
  protected useSweep(rows: { method: string; path: string; verdict: Verdict; p95Ms: number }[], values: Record<string, string>) {
    const list = this.measurable(rows).map((r) => ({ method: r.method, path: r.path.replace(/[:{](\w+)\}?/g, (_, n: string) => values[n] ?? n), weight: 10 }));
    return this.act(async () => {
      await this.client.benchmarkSettings({ scenarios: list });
      this.dirty.set(false);
      await this.client.benchmarkProbe();
      this.tab.set('configurar');
    });
  }

  // ── k6 ──
  protected exportK6() {
    return this.act(async () => this.exported.set(await this.client.benchmarkK6Export()));
  }
  protected async importScript(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 500_000) return this.error.set('El script es demasiado grande (máximo 500 KB).');
    const text = await file.text();
    await this.act(async () => this.warnings.set((await this.client.benchmarkK6Script(text)).warnings));
  }
  protected clearK6() {
    return this.act(() => this.client.benchmarkK6Clear());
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
    if (!text.trim().startsWith('{')) return this.error.set('Eso no es un resumen .json de k6. Si es un script (.js), usa «Importar script k6».');
    await this.act(() => this.client.benchmarkImportK6(text));
    this.tab.set('resultados');
  }

  protected verdict(r: BenchmarkResultDto): 'ok' | 'bad' | 'warn' {
    return r.passed ? 'ok' : r.valid ? 'bad' : 'warn';
  }
  protected verdictText(r: BenchmarkResultDto): string {
    if (r.passed) return 'Medición confiable y aprobada';
    if (r.valid) return 'Medición confiable, pero no cumple';
    if (r.issues.some((i) => i.code === 'rate-limit')) return 'Medición no válida: el rate-limit de la API cortó la prueba (429)';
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
