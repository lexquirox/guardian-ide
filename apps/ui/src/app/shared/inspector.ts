import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import type { DiagnosticDto, EndpointDetailDto, FileInspectionDto } from '@guardian/contracts';
import { MethodBadge } from './file-icon';
import { Icon } from './icon';
import { JsonView } from './json-view';

type Section = 'api' | 'ia' | 'guardian';
type ReqTab = 'params' | 'headers' | 'auth' | 'body' | 'respuesta' | 'pruebas';

const BLOCKING = new Set(['secreto-detectado', 'ruta-prohibida']);

/**
 * Panel derecho del editor (referencia .guardian/design/editor/):
 * - API: contrato de cada endpoint (qué recibe, qué emite, errores, pruebas).
 * - IA: qué hizo la IA con este archivo y por qué.
 * - Guardian: problemas y controles que aplican.
 */
@Component({
  selector: 'app-inspector',
  imports: [MethodBadge, Icon, JsonView, RouterLink, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="pills" aria-label="Secciones del inspector">
      <button type="button" [class.is-active]="section() === 'api'" (click)="section.set('api')">API @if (data()?.endpoints?.length) { <span class="dot"></span> }</button>
      <button type="button" [class.is-active]="section() === 'ia'" (click)="section.set('ia')">IA @if (data()?.aiChanges?.length) { <span class="count">{{ data()!.aiChanges.length }}</span> }</button>
      <button type="button" [class.is-active]="section() === 'guardian'" (click)="section.set('guardian')">
        Guardian @if (diagnostics().length) { <span class="count" [class.count--bad]="blocking()">{{ diagnostics().length }}</span> }
      </button>
    </nav>

    <div class="body">
      @switch (section()) {
        @case ('api') {
          @if (data()?.endpoints?.length) {
            <div class="eplist" role="listbox" aria-label="Endpoints del archivo">
              @for (e of data()!.endpoints; track e.method + e.path) {
                <button type="button" class="eprow" role="option" [attr.aria-selected]="selected() === $index" [class.is-active]="selected() === $index" (click)="pick($index)">
                  <app-method [method]="e.method" /><span class="mono path">{{ e.path }}</span>
                  @if (e.protected) { <app-icon name="lock" [size]="12" /> }
                </button>
              }
            </div>

            @if (endpoint(); as e) {
              <div class="reqbar">
                <app-method [method]="e.method" />
                <span class="mono">{{ e.path }}</span>
              </div>
              <p class="meta">
                @if (e.handler) { <button type="button" class="link mono" (click)="goTo.emit(e.line)">{{ e.handler }}()</button> · }
                línea {{ e.line }} · responde <strong>{{ e.response.status }}</strong>
              </p>
              <div class="tags">
                <span class="tag" [class.tag--ok]="e.protected">{{ e.protected ? 'Protegido' : 'Público' }}</span>
                @if (e.rateLimited) { <span class="tag tag--ok">Rate limit</span> }
                @if (e.idempotent) { <span class="tag tag--ok">Idempotente</span> }
                <span class="tag" [class.tag--ok]="e.tests.length" [class.tag--bad]="!e.tests.length">{{ e.tests.length ? e.tests.length + ' prueba(s)' : 'Sin prueba' }}</span>
              </div>

              <nav class="pills pills--sm" aria-label="Detalle de la petición">
                @for (t of reqTabs; track t.id) {
                  <button type="button" [class.is-active]="tab() === t.id" (click)="tab.set(t.id)">{{ t.label }} @if (hasContent(e, t.id)) { <span class="dot"></span> }</button>
                }
              </nav>

              @switch (tab()) {
                @case ('params') {
                  @if (paramsOf(e, 'path').length || paramsOf(e, 'query').length) {
                    <table class="grid">
                      <thead><tr><th>Nombre</th><th>En</th><th>Tipo</th></tr></thead>
                      <tbody>
                        @for (p of e.params; track p.in + p.name) { @if (p.in !== 'header') { <tr><td class="mono">{{ p.name }}</td><td>{{ p.in === 'path' ? 'ruta' : 'query' }}</td><td class="mono muted">{{ p.type ?? '—' }}</td></tr> } }
                      </tbody>
                    </table>
                  } @else { <p class="empty">Sin parámetros.</p> }
                }
                @case ('headers') {
                  <table class="grid">
                    <thead><tr><th>Header</th><th>Valor</th></tr></thead>
                    <tbody>
                      @if (e.protected) { <tr><td class="mono">Authorization</td><td class="mono muted">Bearer &lt;token&gt;</td></tr> }
                      @if (e.body) { <tr><td class="mono">Content-Type</td><td class="mono muted">application/json</td></tr> }
                      @if (e.idempotent) { <tr><td class="mono">Idempotency-Key</td><td class="mono muted">&lt;uuid por operación&gt;</td></tr> }
                      @for (p of paramsOf(e, 'header'); track p.name) { <tr><td class="mono">{{ p.name }}</td><td class="muted">requerido por el handler</td></tr> }
                    </tbody>
                  </table>
                }
                @case ('auth') {
                  @if (e.protected) {
                    <p>Requiere credenciales. Sin token responde <strong>401</strong>; sin permiso, <strong>403</strong>.</p>
                    @if (e.guards.length) { <p class="muted">Guards / middleware: <span class="mono">{{ e.guards.join(', ') }}</span></p> }
                    <p [class.ok]="authTested(e)" [class.bad]="!authTested(e)">{{ authTested(e) ? 'Hay una prueba que verifica el 401/403.' : 'Falta una prueba sin credenciales (401/403): Guardian la exigirá.' }}</p>
                  } @else {
                    <p>Endpoint público: no exige credenciales.</p>
                    <p class="muted">Si debería estar protegido, agrega un guard; Guardian pedirá entonces la prueba 401/403.</p>
                  }
                }
                @case ('body') {
                  @if (e.body; as b) {
                    <p class="meta">Envía <span class="mono">{{ b.name }}</span>
                      @if (b.file) { · <a class="link mono" [routerLink]="['/archivos']" [queryParams]="{ ruta: b.file }">{{ b.file }}</a> }
                    </p>
                    <app-json-view [value]="b.example" label="Ejemplo del cuerpo JSON" />
                    @if (b.fields.length) {
                      <table class="grid">
                        <thead><tr><th>Campo</th><th>Tipo</th><th>Reglas</th></tr></thead>
                        <tbody>
                          @for (f of b.fields; track f.name) {
                            <tr><td class="mono">{{ f.name }}@if (!f.required) {<span class="muted">?</span>}</td><td class="mono muted">{{ f.type }}</td><td class="muted small">{{ f.rules.join(' · ') || '—' }}</td></tr>
                          }
                        </tbody>
                      </table>
                    }
                  } @else { <p class="empty">{{ e.method === 'GET' || e.method === 'DELETE' ? 'Este método no envía cuerpo.' : 'No se encontró un DTO o schema para el cuerpo.' }}</p> }
                }
                @case ('respuesta') {
                  <p class="meta"><span class="status status--ok">{{ e.response.status }}</span> @if (e.response.type) { <span class="mono muted">{{ e.response.type }}</span> }</p>
                  @if (e.response.schema; as r) { <app-json-view [value]="r.example" label="Ejemplo de la respuesta" /> }
                  <h4>Errores que emite</h4>
                  <ul class="errs">
                    @if (e.protected) { <li><span class="status status--bad">401</span> Sin credenciales</li> }
                    @if (e.body) { <li><span class="status status--bad">400</span> Datos inválidos (validación del DTO)</li> }
                    @for (x of e.errors; track $index) { <li><span class="status status--bad">{{ x.status }}</span> {{ x.reason }}</li> }
                    @if (e.rateLimited) { <li><span class="status status--bad">429</span> Demasiadas peticiones</li> }
                  </ul>
                }
                @case ('pruebas') {
                  @if (e.tests.length) {
                    <ul class="tests">
                      @for (t of e.tests; track t.file) {
                        <li>
                          <a class="link mono" [routerLink]="['/archivos']" [queryParams]="{ ruta: t.file }">{{ t.file }}</a>
                          @if (e.protected) { <span class="tag" [class.tag--ok]="t.authTested" [class.tag--bad]="!t.authTested">{{ t.authTested ? '401/403 ✓' : 'sin 401/403' }}</span> }
                        </li>
                      }
                    </ul>
                  } @else {
                    <p class="bad">Ninguna prueba llama a {{ e.method }} {{ e.path }}. Guardian rechazará cualquier propuesta que lo cambie sin agregarla.</p>
                  }
                }
              }
            }
          } @else {
            <p class="empty">Este archivo no declara endpoints.</p>
          }
        }

        @case ('ia') {
          @for (c of data()?.aiChanges ?? []; track c.taskId) {
            <article class="change">
              <header class="change__head">
                <span class="tag" [class.tag--ok]="c.status === 'aplicada' || c.status === 'aprobada'" [class.tag--bad]="c.status === 'rechazada' || c.status === 'revertida'">{{ c.status }}</span>
                <span class="muted small">{{ c.at | date: 'd MMM, HH:mm' }} · {{ c.action }}</span>
                @if (c.guardianVersion) { <span class="muted small">· Guardian v{{ c.guardianVersion }}</span> }
              </header>
              <h4>{{ c.plan }}</h4>
              <dl>
                <dt>En este archivo</dt><dd>{{ c.explanation }}</dd>
                <dt>Por qué</dt><dd>{{ c.reasoning }}</dd>
                <dt>Impacto en el negocio</dt><dd>{{ c.businessImpact }}</dd>
                @if (c.rulesAffected.length) { <dt>Reglas</dt><dd class="mono">{{ c.rulesAffected.join(', ') }}</dd> }
              </dl>
              @if (c.controls.length) {
                <div class="tags">
                  @for (k of c.controls; track k.id) { <span class="tag" [class.tag--ok]="k.status === 'cumple'" [class.tag--bad]="k.status === 'riesgo-aceptado'" [title]="k.evidence ?? ''">{{ k.id }}</span> }
                </div>
              }
              @for (r of c.risks; track $index) { <p class="small"><app-icon name="alert" [size]="12" /> {{ r.risk }} → <span class="muted">{{ r.mitigation }}</span></p> }
              @if (c.note) { <p class="small muted">Nota de aprobación: {{ c.note }}</p> }
              <a class="link small" [routerLink]="['/propuestas', c.taskId]">Ver propuesta completa</a>
            </article>
          } @empty {
            <p class="empty">La IA todavía no ha cambiado este archivo con Guardian.</p>
          }
          @if (data()?.humanEdits?.length) {
            <h4>Ediciones manuales</h4>
            <ul class="edits">
              @for (h of data()!.humanEdits; track h.at) {
                <li><span class="muted small">{{ h.at | date: 'd MMM, HH:mm' }}</span> {{ h.saved ? 'Guardado' : 'Bloqueado' }} @if (h.warnings.length) { <span class="muted small">· {{ h.warnings.join(', ') }}</span> }</li>
              }
            </ul>
          }
        }

        @case ('guardian') {
          <h4>Problemas</h4>
          <ul class="probs">
            @for (d of diagnostics(); track $index) {
              <li>
                <button type="button" class="prob" (click)="goTo.emit(d.line ?? 1)">
                  <span class="status" [class.status--bad]="isBlocking(d.code)" [class.status--warn]="!isBlocking(d.code)">{{ d.line ?? '·' }}</span>
                  <span><span class="mono small muted">{{ d.code }}</span><br />{{ d.message }}</span>
                </button>
              </li>
            } @empty { <li class="ok">Este archivo pasa todas las verificaciones de Guardian.</li> }
          </ul>
          <h4>Controles que aplican</h4>
          <div class="tags">
            @for (c of data()?.controls ?? []; track c.id) { <span class="tag" [title]="c.title + ' · ' + c.reason">{{ c.id }}</span> } @empty { <span class="muted small">Ninguno.</span> }
          </div>
        }
      }
    </div>
  `,
  styles: `
    :host { display: grid; grid-template-rows: auto 1fr; grid-template-columns: minmax(0, 1fr); min-width: 0; min-height: 0; overflow: hidden; background: var(--color-surface); border-left: 1px solid var(--color-border); }
    .body { grid-template-columns: minmax(0, 1fr); overflow: auto; padding: var(--space-3) var(--space-4) var(--space-6); display: grid; align-content: start; gap: var(--space-3); font-size: var(--font-sm); }
    .pills { display: flex; gap: var(--space-1); padding: var(--space-3) var(--space-3) var(--space-2); border-bottom: 1px solid var(--color-border); }
    .pills button {
      display: inline-flex; align-items: center; gap: var(--space-1);
      min-height: 32px; padding: 0 var(--space-3);
      border: 0; border-radius: var(--radius-sm);
      background: transparent; color: var(--color-text-muted);
      font: inherit; font-size: var(--font-sm); cursor: pointer;
    }
    .pills button:hover { color: var(--color-text); }
    .pills button.is-active { background: var(--color-surface-alt); color: var(--color-text); }
    .pills--sm { padding: 0; border: 0; flex-wrap: wrap; }
    .pills--sm button { min-height: 28px; font-size: var(--font-xs); }
    .dot { width: 6px; height: 6px; border-radius: var(--radius-full); background: var(--color-success); }
    .count { min-width: 18px; padding: 0 var(--space-1); border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary-strong); font-size: var(--font-xs); text-align: center; }
    .count--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .muted { color: var(--color-text-muted); }
    .small { font-size: var(--font-xs); }
    .empty { color: var(--color-text-muted); }
    .ok { color: var(--color-success); }
    .bad { color: var(--color-danger); }
    .link { padding: 0; border: 0; background: none; color: var(--color-primary); font: inherit; text-decoration: none; cursor: pointer; }
    .link:hover { text-decoration: underline; }
    .eplist { display: grid; gap: 2px; }
    .eprow { display: flex; align-items: center; gap: var(--space-2); min-height: 32px; padding: 0 var(--space-2); border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text); font: inherit; text-align: left; cursor: pointer; }
    .eprow:hover { background: var(--color-surface-alt); }
    .eprow.is-active { background: var(--color-primary-soft); }
    .path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--font-xs); }
    .reqbar { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-4); border-radius: var(--radius-md); background: var(--color-surface-alt); font-size: var(--font-sm); }
    .reqbar .mono { color: var(--color-info); overflow-wrap: anywhere; }
    .meta { margin: 0; color: var(--color-text-muted); }
    .tags { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .tag { padding: 2px var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); }
    .tag--ok { background: var(--color-success-soft); color: var(--color-success); }
    .tag--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .grid { width: 100%; border-collapse: collapse; font-size: var(--font-xs); }
    .grid th { padding: var(--space-1) var(--space-2); color: var(--color-text-muted); font-weight: 500; text-align: left; border-bottom: 1px solid var(--color-border); }
    .grid .mono { font-size: var(--font-xs); }
    .grid td.small { white-space: normal; overflow-wrap: anywhere; }
    .grid { display: block; overflow-x: auto; }
    .grid td { padding: var(--space-2); white-space: nowrap; border-bottom: 1px solid var(--color-border); vertical-align: top; }
    h4 { margin: var(--space-2) 0 0; font-size: var(--font-sm); }
    .status { display: inline-grid; place-items: center; min-width: 36px; padding: 1px var(--space-1); border-radius: var(--radius-sm); font: 600 var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; }
    .status--ok { background: var(--color-success-soft); color: var(--color-success); }
    .status--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .status--warn { background: var(--color-warning-soft); color: var(--color-warning); }
    .errs, .tests, .probs, .edits { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
    .errs li, .tests li { display: flex; align-items: center; gap: var(--space-2); }
    .prob { display: flex; gap: var(--space-2); width: 100%; padding: var(--space-2); border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-sm); text-align: left; cursor: pointer; }
    .prob:hover { background: var(--color-surface-alt); }
    .change { display: grid; gap: var(--space-2); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .change__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    .change h4 { margin: 0; }
    dl { display: grid; gap: var(--space-1); margin: 0; }
    dt { color: var(--color-text-muted); font-size: var(--font-xs); }
    dd { margin: 0 0 var(--space-1); }
  `,
})
export class Inspector {
  readonly data = input<FileInspectionDto | undefined>();
  readonly diagnostics = input<DiagnosticDto[]>([]);
  /** Endpoint a enfocar (línea), p. ej. al hacer clic en el árbol. */
  readonly focusLine = input<number | undefined>();
  readonly goTo = output<number>();

  protected readonly section = signal<Section>('api');
  protected readonly tab = signal<ReqTab>('body');
  protected readonly selected = signal(0);
  protected readonly reqTabs: { id: ReqTab; label: string }[] = [
    { id: 'params', label: 'Params' },
    { id: 'headers', label: 'Headers' },
    { id: 'auth', label: 'Auth' },
    { id: 'body', label: 'Body' },
    { id: 'respuesta', label: 'Respuesta' },
    { id: 'pruebas', label: 'Pruebas' },
  ];

  protected readonly endpoint = computed(() => this.data()?.endpoints[this.selected()] ?? this.data()?.endpoints[0]);
  protected readonly blocking = computed(() => this.diagnostics().some((d) => BLOCKING.has(d.code)));

  constructor() {
    effect(() => {
      const line = this.focusLine();
      const eps = this.data()?.endpoints ?? [];
      const i = line ? eps.findIndex((e) => e.line === line) : -1;
      if (i >= 0) {
        this.selected.set(i);
        this.section.set('api');
      } else if (this.selected() >= eps.length) this.selected.set(0);
    });
  }

  protected pick(i: number): void {
    this.selected.set(i);
    const e = this.data()?.endpoints[i];
    if (e) this.goTo.emit(e.line);
  }

  protected paramsOf(e: EndpointDetailDto, where: 'path' | 'query' | 'header') {
    return e.params.filter((p) => p.in === where);
  }

  protected authTested(e: EndpointDetailDto): boolean {
    return e.tests.some((t) => t.authTested);
  }

  protected hasContent(e: EndpointDetailDto, t: ReqTab): boolean {
    switch (t) {
      case 'params':
        return e.params.some((p) => p.in !== 'header');
      case 'headers':
        return e.protected || !!e.body || e.idempotent || e.params.some((p) => p.in === 'header');
      case 'auth':
        return e.protected;
      case 'body':
        return !!e.body;
      case 'respuesta':
        return true;
      case 'pruebas':
        return e.tests.length > 0;
    }
  }

  protected isBlocking(code: string): boolean {
    return BLOCKING.has(code);
  }
}
