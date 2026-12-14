import { WorkState } from './work-state';
import { GuardianClient } from '../core/guardian-client';
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router } from '@angular/router';
import type { DataModelDto, DataTableDto, DbFindingDto } from '@guardian/contracts';
import { ErDiagram, type ErTable } from './er-diagram';
import { Icon } from './icon';

type Section = 'diagrama' | 'tablas' | 'vistas' | 'funciones' | 'seguridad' | 'rendimiento';

const AREA: Record<DbFindingDto['area'], string> = { rendimiento: 'Rendimiento', integridad: 'Integridad', seguridad: 'Seguridad', mantenimiento: 'Mantenimiento' };

/**
 * Modelo de datos completo, leído del código (Drizzle + migraciones SQL): diagrama, tablas con
 * índices/CHECK/RLS/triggers, vistas, funciones y procedimientos, seguridad y la revisión de
 * rendimiento y arquitectura con encargos para la IA.
 */
@Component({
  selector: 'app-db-model-view',
  imports: [ErDiagram, Icon, NgTemplateOutlet, WorkState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let m = model();
    <div class="summary">
      <div class="stats">
        <span><strong>{{ m.tables.length }}</strong> tablas</span>
        <span><strong>{{ m.relations.length }}</strong> relaciones</span>
        <span><strong>{{ indexCount() }}</strong> índices</span>
        <span><strong>{{ m.views?.length ?? 0 }}</strong> vistas</span>
        <span><strong>{{ m.routines?.length ?? 0 }}</strong> funciones</span>
        <span><strong>{{ m.triggers?.length ?? 0 }}</strong> triggers</span>
        <span><strong>{{ m.policies?.length ?? 0 }}</strong> políticas RLS</span>
        @if (m.migrations?.length) { <span><strong>{{ m.migrations!.length }}</strong> migraciones</span> }
      </div>
      @if (m.health; as h) {
        <button type="button" class="score" [attr.data-tone]="tone(h.score)" (click)="section.set('rendimiento')" title="Revisión de rendimiento y arquitectura">
          <strong>{{ h.score }}</strong><span>/100</span>
          <em>{{ h.findings.length ? h.findings.length + ' hallazgo(s)' : 'sin hallazgos' }}</em>
        </button>
      }
    </div>
    <p class="muted src">Leído de {{ m.files.length }} archivo(s) de Drizzle{{ m.migrations?.length ? ' y ' + m.migrations!.length + ' migración(es) SQL' : '' }}, sin conectarse a la base.</p>

    <nav class="seg" role="tablist" aria-label="Modelo de datos">
      @for (s of sections(); track s.id) {
        <button type="button" role="tab" [class.is-on]="section() === s.id" [attr.aria-selected]="section() === s.id" (click)="section.set(s.id)">
          <app-icon [name]="s.icon" [size]="14" /> {{ s.label }}@if (s.count !== undefined) { <span class="n" [class.n--warn]="s.id === 'rendimiento' && s.count > 0">{{ s.count }}</span> }
        </button>
      }
    </nav>

    @switch (section()) {
      @case ('diagrama') {
        <div class="find">
          <app-icon name="search" [size]="14" />
          <input type="search" list="db-tables" placeholder="Buscar tabla…" [value]="query()" (input)="query.set($any($event.target).value)" (change)="jump($any($event.target).value)" aria-label="Buscar tabla" />
          <datalist id="db-tables">@for (t of m.tables; track t.name) { <option [value]="t.name"></option> }</datalist>
          <span class="muted">Clic en una tabla para ver su detalle.</span>
        </div>
        <div class="split" [class.has-detail]="!!current()">
          <app-er-diagram [tables]="er()" [selected]="selected()" (select)="selected.set($event)" (open)="openSource.emit($event.source ?? '')" />
          @if (current(); as t) {
            <aside class="detail" aria-label="Detalle de la tabla">
              <button type="button" class="close" (click)="selected.set('')" aria-label="Cerrar detalle"><app-icon name="x" [size]="14" /></button>
              <ng-container *ngTemplateOutlet="tableDetail; context: { $implicit: t }" />
            </aside>
          }
        </div>
      }

      @case ('tablas') {
        <div class="find">
          <app-icon name="search" [size]="14" />
          <input type="search" placeholder="Filtrar tablas o columnas…" [value]="query()" (input)="query.set($any($event.target).value)" aria-label="Filtrar tablas" />
        </div>
        <div class="list">
          @for (t of filteredTables(); track t.name) {
            <details class="card" [open]="filteredTables().length === 1">
              <summary>
                <strong>{{ t.name }}</strong>
                <span class="muted">{{ t.columns.length }} columnas · {{ t.indexes.length }} índices</span>
                @for (b of badges(t); track b.label) { <span class="badge" [attr.data-tone]="b.tone">{{ b.label }}</span> }
              </summary>
              <ng-container *ngTemplateOutlet="tableDetail; context: { $implicit: t }" />
            </details>
          } @empty { <p class="muted">Ninguna tabla coincide.</p> }
        </div>
        @if (m.enums.length) {
          <h3>Enums</h3>
          <div class="list">
            @for (e of m.enums; track e.name) { <p class="chips card"><strong class="mono">{{ e.name }}</strong>@for (v of e.values; track v) { <code>{{ v }}</code> }</p> }
          </div>
        }
      }

      @case ('vistas') {
        @if (m.views?.length) {
          <div class="list">
            @for (v of m.views!; track v.name) {
              <article class="card card--open">
                <header class="row">
                  <strong class="mono">{{ v.name }}</strong>
                  <span class="badge" [attr.data-tone]="v.materialized ? 'ok' : 'info'">{{ v.materialized ? 'Materializada' : 'Vista' }}</span>
                  <span class="badge">{{ v.defined === 'sql' ? 'Migración' : 'Drizzle' }}</span>
                  <button type="button" class="link" (click)="openSource.emit(v.file + ':' + v.line)">{{ short(v.file) }}:{{ v.line }}</button>
                </header>
                @if (v.columns.length) { <p class="chips"><span class="muted">Columnas</span>@for (c of v.columns; track c) { <code>{{ c }}</code> }</p> }
                @if (v.dependsOn.length) {
                  <p class="chips"><span class="muted">Lee de</span>@for (d of v.dependsOn; track d) { <button type="button" class="chip" (click)="show(d)">{{ d }}</button> }</p>
                }
                @if (v.materialized) { <p class="hint">Se refresca con <code>REFRESH MATERIALIZED VIEW CONCURRENTLY {{ v.name }}</code> (requiere un índice único).</p> }
                <details><summary>SQL</summary><pre>{{ v.sql }}</pre></details>
              </article>
            }
          </div>
        } @else {
          <div class="empty">
            <app-icon name="layers" [size]="28" />
            <p><strong>No hay vistas todavía.</strong></p>
            <p class="muted">Las vistas (<code>v_*</code>) y las vistas materializadas (<code>mv_*</code>) sirven los reportes sin recalcular todo en cada consulta.</p>
            <button type="button" class="btn" (click)="ask(viewsTask)"><app-icon name="spark" [size]="14" /> Encargar vistas de reportes a la IA</button>
          </div>
        }
      }

      @case ('funciones') {
        @if (m.routines?.length) {
          <div class="list">
            @for (r of m.routines!; track r.name + r.args) {
              <article class="card card--open">
                <header class="row">
                  <span class="badge">{{ r.kind === 'procedure' ? 'Procedimiento' : 'Función' }}</span>
                  <strong class="mono">{{ r.name }}<span class="muted">({{ r.args }})</span></strong>
                  <button type="button" class="link" (click)="openSource.emit(r.file + ':' + r.line)">{{ short(r.file) }}:{{ r.line }}</button>
                </header>
                <p class="chips">
                  @if (r.returns) { <span class="muted">Devuelve</span><code>{{ r.returns }}</code> }
                  @if (r.language) { <span class="badge">{{ r.language }}</span> }
                  @if (r.volatility) { <span class="badge" [title]="volatilityHelp[r.volatility]">{{ r.volatility }}</span> }
                  @if (r.security === 'definer') {
                    <span class="badge" [attr.data-tone]="r.searchPath ? 'warn' : 'bad'" [title]="r.searchPath ? 'Se ejecuta con los permisos de su dueño; fija search_path = ' + r.searchPath : 'SECURITY DEFINER sin search_path: riesgo de suplantación de objetos'">SECURITY DEFINER{{ r.searchPath ? '' : ' sin search_path' }}</span>
                  }
                </p>
                @if (r.usedBy.length) { <p class="chips"><span class="muted">La ejecutan</span>@for (u of r.usedBy; track u) { <button type="button" class="chip" (click)="show(u.split('.')[0]!)">{{ u }}</button> }</p> }
                <details><summary>Cuerpo</summary><pre>{{ r.body || '(sin cuerpo legible)' }}</pre></details>
              </article>
            }
          </div>
        } @else {
          <div class="empty">
            <app-icon name="code" [size]="28" />
            <p><strong>No hay funciones ni procedimientos.</strong></p>
            <p class="muted">Guardian los lee de las migraciones SQL: funciones de triggers (<code>set_updated_at</code>), cálculos en la base y procedimientos de mantenimiento.</p>
          </div>
        }
      }

      @case ('seguridad') {
        <div class="grid2">
          <section class="card card--open">
            <h3>Row Level Security por tabla</h3>
            <table class="tbl">
              <thead><tr><th>Tabla</th><th>RLS</th><th>Políticas</th><th>tenant_id</th></tr></thead>
              <tbody>
                @for (t of m.tables; track t.name) {
                  <tr>
                    <td><button type="button" class="link mono" (click)="show(t.name)">{{ t.name }}</button></td>
                    <td><span class="badge" [attr.data-tone]="t.rls?.enabled ? (t.rls?.forced ? 'ok' : 'warn') : hasTenant(t) ? 'bad' : 'info'">{{ t.rls?.enabled ? (t.rls?.forced ? 'Activo + FORCE' : 'Activo sin FORCE') : 'No' }}</span></td>
                    <td>{{ t.policies?.length ?? 0 }}</td>
                    <td>{{ hasTenant(t) ? 'Sí' : '—' }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </section>
          <section class="card card--open">
            <h3>Roles de la base</h3>
            @if (m.roles?.length) {
              <ul class="plain">
                @for (r of m.roles!; track r.name) {
                  <li><code>{{ r.name }}</code>
                    <span class="badge" [attr.data-tone]="r.login ? 'info' : 'ok'">{{ r.login ? 'Con login' : 'Sin login' }}</span>
                    @if (r.bypassRls) { <span class="badge" data-tone="bad">BYPASSRLS</span> }
                    @if (r.superuser) { <span class="badge" data-tone="bad">SUPERUSER</span> }
                  </li>
                }
              </ul>
            } @else { <p class="muted">Las migraciones no crean roles.</p> }
            @if (m.extensions?.length) { <h3>Extensiones</h3><p class="chips">@for (e of m.extensions!; track e) { <code>{{ e }}</code> }</p> }
          </section>
        </div>
        <section class="card card--open">
          <h3>Políticas</h3>
          @if (m.policies?.length) {
            <table class="tbl">
              <thead><tr><th>Tabla</th><th>Política</th><th>Para</th><th>Roles</th><th>USING / WITH CHECK</th></tr></thead>
              <tbody>
                @for (p of m.policies!; track p.table + p.name) {
                  <tr>
                    <td><button type="button" class="link mono" (click)="show(p.table)">{{ p.table }}</button></td>
                    <td class="mono">{{ p.name }}@if (!p.permissive) { <span class="badge">restrictiva</span> }</td>
                    <td>{{ p.command }}</td>
                    <td class="mono">{{ p.roles ?? 'todos' }}</td>
                    <td class="mono small">{{ p.using }}@if (p.withCheck && p.withCheck !== p.using) { <br /><span class="muted">CHECK</span> {{ p.withCheck }} }</td>
                  </tr>
                }
              </tbody>
            </table>
          } @else { <p class="muted">No hay políticas de Row Level Security.</p> }
        </section>
      }

      @case ('rendimiento') {
        @if (m.health; as h) {
          <div class="health">
            <div class="score score--big" [attr.data-tone]="tone(h.score)"><strong>{{ h.score }}</strong><span>/100</span></div>
            <div>
              <p><strong>Revisión de rendimiento y arquitectura</strong></p>
              <p class="muted">Guardian revisa el esquema y las migraciones con su estándar de base de datos. La IA recibe estos hallazgos cuando una tarea toca la base, y cada corrección pasa por los controles y tu aprobación.</p>
              @if (high().length > 1) { <button type="button" class="btn" (click)="askMany(high())"><app-icon name="spark" [size]="14" /> Encargar los {{ high().length }} de prioridad alta</button> }
            </div>
          </div>
          @if (h.strengths.length) {
            <section class="card card--open good">
              <h3><app-icon name="check" [size]="16" /> Ya cumple</h3>
              <ul class="plain">@for (s of h.strengths; track s) { <li>{{ s }}</li> }</ul>
            </section>
          }
          @for (g of grouped(); track g.area) {
            <h3 class="area">{{ g.label }} <span class="muted">{{ g.items.length }}</span></h3>
            <div class="list">
              @for (f of g.items; track f.id) {
                <article class="finding" [attr.data-level]="f.level">
                  <header class="row">
                    <span class="lvl" [attr.data-level]="f.level">{{ f.level === 'alta' ? 'Alta' : f.level === 'media' ? 'Media' : 'Baja' }}</span>
                    <strong>{{ f.title }}</strong>
                    <app-work-state [status]="f.status" />
                  </header>
                  <p>{{ f.detail }}</p>
                  @if (f.status?.state === 'aplicada' || f.status?.state === 'ya-cumplida') {
                    <p class="muted">La propuesta se aplicó, pero al volver a leer las migraciones el problema sigue. El encargo ya describe lo que queda; encárgalo de nuevo.</p>
                  }
                  <p class="chips">
                    @for (o of f.objects.slice(0, 8); track o) {
                      @if (isTable(o)) { <button type="button" class="chip" (click)="show(o)">{{ o }}</button> } @else { <code>{{ short(o) }}</code> }
                    }
                  </p>
                  <div class="row">
                    @if (f.status?.state === 'por-aprobar' && f.status.taskId) {
                      <button type="button" class="btn btn--sm" (click)="openProposal(f.status.taskId)"><app-icon name="check" [size]="14" /> Revisar la propuesta</button>
                    } @else if (f.status?.state !== 'en-curso') {
                      <button type="button" class="btn btn--sm" (click)="ask(f.task)"><app-icon name="spark" [size]="14" /> {{ f.status ? 'Encargar de nuevo' : 'Encargar a la IA' }}</button>
                    }
                    <details class="task"><summary>Ver el encargo</summary><p>{{ f.task }}</p></details>
                    <button type="button" class="link dismiss" (click)="dismiss(f)" title="No aplica o no se corrige así: deja de mostrarse y de encargarse">Descartar</button>
                  </div>
                </article>
              }
            </div>
          } @empty {
            <p class="muted">Sin hallazgos: el esquema cumple el estándar de base de datos de Guardian.</p>
          }
          @if (h.ignored?.length) {
            <details class="ignored">
              <summary>{{ h.ignored!.length }} hallazgo(s) descartado(s)</summary>
              <ul class="plain">
                @for (x of h.ignored!; track x.id) {
                  <li>{{ x.title }} <span class="muted">· {{ x.at.slice(0, 10) }}{{ x.reason ? ' · ' + x.reason : '' }}</span> <button type="button" class="link" (click)="restore(x.id)">Restaurar</button></li>
                }
              </ul>
            </details>
          }
        }
      }
    }

    <ng-template #tableDetail let-t>
      <div class="td">
        <header class="td__head">
          <h3 class="mono">{{ t.name }}</h3>
          <p class="chips">
            @for (b of badges(t); track b.label) { <span class="badge" [attr.data-tone]="b.tone">{{ b.label }}</span> }
          </p>
          @if (t.comment) { <p class="muted">{{ t.comment }}</p> }
          <p class="chips">
            @if (t.symbol) { <button type="button" class="link" (click)="openSource.emit(t.file + ':' + t.line)">Drizzle · {{ short(t.file) }}:{{ t.line }}</button> }
            @if (t.sqlSource) { <button type="button" class="link" (click)="openSource.emit(t.sqlSource)">Migración · {{ short(t.sqlSource) }}</button> }
          </p>
        </header>
        @for (f of findingsFor(t.name); track f.id) {
          <p class="alert" [attr.data-level]="f.level"><strong>{{ f.title }}</strong> {{ f.detail }} <button type="button" class="link" (click)="ask(f.task)">Encargar</button></p>
        }
        <table class="tbl cols">
          <thead><tr><th></th><th>Columna</th><th>Tipo</th><th>Nulo</th><th>Por defecto</th></tr></thead>
          <tbody>
            @for (c of t.columns; track c.name) {
              <tr>
                <td class="key">{{ c.pk ? 'PK' : fkSet(t).has(c.name) ? 'FK' : c.unique ? 'UQ' : '' }}</td>
                <td class="mono">{{ c.name }}</td>
                <td class="mono">{{ c.type }}</td>
                <td>{{ c.notNull || c.pk ? 'no' : 'sí' }}</td>
                <td class="mono small">{{ c.default ?? '' }}</td>
              </tr>
            }
          </tbody>
        </table>
        @if (t.indexes.length) {
          <h4>Índices</h4>
          <ul class="plain">
            @for (i of t.indexes; track i.name) {
              <li><code>{{ i.name }}</code> ({{ i.columns.join(', ') }})
                @if (i.unique) { <span class="badge" data-tone="ok">único</span> }
                @if (i.method) { <span class="badge">{{ i.method }}</span> }
                @if (i.where) { <span class="muted"> · parcial: WHERE {{ i.where }}</span> }
              </li>
            }
          </ul>
        }
        @if (outgoing(t).length || incoming(t.name).length) {
          <h4>Relaciones</h4>
          <ul class="plain">
            @for (r of outgoing(t); track r.key) { <li>→ <button type="button" class="link mono" (click)="show(r.table)">{{ r.table }}</button> ({{ r.cols }})@if (r.onDelete) { <span class="muted"> · al borrar: {{ r.onDelete }}</span> }</li> }
            @for (r of incoming(t.name); track r.key) { <li>← <button type="button" class="link mono" (click)="show(r.table)">{{ r.table }}</button> ({{ r.cols }})</li> }
          </ul>
        }
        @if (t.checks?.length) {
          <h4>Restricciones CHECK</h4>
          <ul class="plain">@for (c of t.checks; track $index) { <li>@if (c.name) { <code>{{ c.name }}</code> } <span class="mono small">{{ c.expr }}</span></li> }</ul>
        }
        @if (t.policies?.length) {
          <h4>Políticas RLS</h4>
          <ul class="plain">@for (p of t.policies; track p.name) { <li><code>{{ p.name }}</code> {{ p.command }} · {{ p.roles ?? 'todos' }} <span class="mono small muted">USING {{ p.using }}</span></li> }</ul>
        }
        @if (t.triggers?.length) {
          <h4>Triggers</h4>
          <ul class="plain">@for (g of t.triggers; track g.name) { <li><code>{{ g.name }}</code> {{ g.timing }} {{ g.events.join(' / ') }} → <span class="mono">{{ g.fn }}()</span></li> }</ul>
        }
        @if (t.partitions?.length) {
          <h4>Particiones · {{ t.partitionBy }}</h4>
          <p class="chips">@for (p of t.partitions; track p) { <code>{{ p }}</code> }</p>
        }
      </div>
    </ng-template>
  `,
  styles: `
    .dismiss { margin-left: auto; font-size: var(--font-xs); color: var(--color-text-muted); }
    .ignored { margin-top: var(--space-3); font-size: var(--font-sm); color: var(--color-text-muted); }
    :host { display: grid; gap: var(--space-3); }
    .summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-3); }
    .stats { display: flex; flex-wrap: wrap; gap: var(--space-4); font-size: var(--font-sm); }
    .src { margin: 0; font-size: var(--font-xs); }
    .muted { color: var(--color-text-muted); }
    .mono, code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    code { font-size: var(--font-xs); padding: 0 var(--space-1); border-radius: var(--radius-sm); background: var(--color-surface-alt); }
    .small { font-size: var(--font-xs); }
    .score { display: inline-flex; align-items: baseline; gap: 2px; padding: var(--space-1) var(--space-3); border: 0; border-radius: var(--radius-full); background: var(--color-success-soft); color: var(--color-success); font: inherit; cursor: pointer; }
    .score strong { font-size: var(--font-lg); }
    .score span { font-size: var(--font-xs); }
    .score em { margin-left: var(--space-2); font-style: normal; font-size: var(--font-xs); color: var(--color-text); }
    .score[data-tone='warn'] { background: var(--color-warning-soft); color: var(--color-warning); }
    .score[data-tone='bad'] { background: var(--color-accent-soft); color: var(--color-danger); }
    .score--big { cursor: default; padding: var(--space-3) var(--space-4); border-radius: var(--radius-lg); }
    .score--big strong { font-size: var(--font-2xl); }
    .seg { display: flex; flex-wrap: wrap; gap: var(--space-1); padding: var(--space-1); border-radius: var(--radius-full); background: var(--color-surface-alt); width: fit-content; max-width: 100%; }
    .seg button { display: inline-flex; align-items: center; gap: var(--space-1); padding: var(--space-1) var(--space-3); border: 0; border-radius: var(--radius-full); background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .seg button.is-on { background: var(--color-surface); color: var(--color-text); box-shadow: 0 1px 2px var(--color-shadow-soft); }
    .seg button:focus-visible { outline: 2px solid var(--color-primary); }
    .n { padding: 0 var(--space-1); border-radius: var(--radius-full); background: var(--color-surface-alt); font-size: var(--font-xs); }
    .n--warn { background: var(--color-warning-soft); color: var(--color-warning); }
    .find { display: flex; align-items: center; gap: var(--space-2); font-size: var(--font-sm); }
    .find input { width: min(320px, 60vw); min-height: 32px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-text); font: inherit; }
    .find .muted { font-size: var(--font-xs); }
    .split { display: grid; gap: var(--space-3); grid-template-columns: minmax(0, 1fr); align-items: start; }
    .split.has-detail { grid-template-columns: minmax(0, 1fr) minmax(360px, 460px); }
    @media (max-width: 1100px) { .split.has-detail { grid-template-columns: minmax(0, 1fr); } }
    .detail { position: relative; min-width: 0; max-height: 82vh; overflow-y: auto; overflow-x: hidden; padding: var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface); border: 1px solid var(--color-border); }
    .close { position: absolute; top: var(--space-2); right: var(--space-2); border: 0; background: none; color: var(--color-text-muted); cursor: pointer; padding: var(--space-1); }
    .list { display: grid; gap: var(--space-2); }
    .card { padding: var(--space-3) var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface-alt); }
    .card > summary { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); cursor: pointer; }
    .card[open] > summary { margin-bottom: var(--space-3); }
    .card--open { display: grid; gap: var(--space-2); }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    .row .link:last-child { margin-left: auto; }
    .chips { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); margin: 0; font-size: var(--font-xs); }
    .chip { padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .chip:hover { border-color: var(--color-primary); color: var(--color-primary); }
    .badge { padding: 0 var(--space-2); border-radius: var(--radius-full); font-size: var(--font-xs); font-weight: 600; background: var(--color-info-soft); color: var(--color-info); white-space: nowrap; }
    .badge[data-tone='ok'] { background: var(--color-success-soft); color: var(--color-success); }
    .badge[data-tone='warn'] { background: var(--color-warning-soft); color: var(--color-warning); }
    .badge[data-tone='bad'] { background: var(--color-accent-soft); color: var(--color-danger); }
    .link { border: 0; background: none; padding: 0; color: var(--color-primary); font: inherit; font-size: var(--font-xs); cursor: pointer; text-align: left; }
    .link:hover { text-decoration: underline; }
    pre { margin: var(--space-2) 0 0; padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-surface); font-size: var(--font-xs); white-space: pre-wrap; word-break: break-word; max-height: 360px; overflow: auto; }
    details > summary { cursor: pointer; font-size: var(--font-sm); color: var(--color-text-muted); }
    .hint { margin: 0; font-size: var(--font-xs); color: var(--color-text-muted); }
    .empty { display: grid; justify-items: center; gap: var(--space-2); padding: var(--space-6); text-align: center; border-radius: var(--radius-lg); background: var(--color-surface-alt); }
    .empty p { margin: 0; max-width: 560px; }
    .btn { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border: 0; border-radius: var(--radius-full); background: var(--color-primary); color: var(--color-primary-contrast); font: inherit; font-size: var(--font-sm); font-weight: 600; cursor: pointer; }
    .btn--sm { padding: var(--space-1) var(--space-3); font-size: var(--font-xs); }
    .grid2 { display: grid; gap: var(--space-3); grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); }
    h3 { margin: 0 0 var(--space-2); font-size: var(--font-base); display: flex; align-items: center; gap: var(--space-2); }
    h4 { margin: var(--space-3) 0 var(--space-1); font-size: var(--font-sm); }
    .tbl { width: 100%; border-collapse: collapse; font-size: var(--font-xs); table-layout: fixed; }
    .tbl td { overflow-wrap: anywhere; }
    .cols th:nth-child(1) { width: 32px; }
    .cols th:nth-child(2) { width: 36%; }
    .cols th:nth-child(3) { width: 26%; }
    .cols th:nth-child(4) { width: 44px; }
    .cols td { overflow-wrap: normal; word-break: normal; }
    .cols td:nth-child(2), .cols td:nth-child(5) { overflow-wrap: anywhere; }
    .tbl th { text-align: left; font-weight: 600; color: var(--color-text-muted); padding: var(--space-1) var(--space-2); border-bottom: 1px solid var(--color-border); }
    .tbl td { padding: var(--space-1) var(--space-2); border-bottom: 1px solid var(--color-surface-alt); vertical-align: top; }
    .tbl .key { color: var(--color-primary); font-weight: 700; white-space: nowrap; }
    .plain { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-1); font-size: var(--font-xs); }
    .td { display: grid; gap: var(--space-1); min-width: 0; overflow-wrap: anywhere; }
    .td__head h3 { font-size: var(--font-lg); margin: 0 var(--space-6) var(--space-1) 0; }
    .td__head p { margin: 0 0 var(--space-1); }
    .alert { overflow-wrap: anywhere; margin: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-warning-soft); font-size: var(--font-xs); }
    .alert[data-level='alta'] { background: var(--color-accent-soft); }
    .health { display: flex; flex-wrap: wrap; gap: var(--space-4); align-items: flex-start; }
    .health > div:last-child { flex: 1; min-width: 280px; display: grid; gap: var(--space-2); justify-items: start; }
    .health p { margin: 0; }
    .good h3 { color: var(--color-success); }
    .area { margin-top: var(--space-2); }
    .finding { display: grid; gap: var(--space-2); padding: var(--space-3) var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface-alt); border-left: 3px solid var(--color-border); }
    .finding[data-level='alta'] { border-left-color: var(--color-danger); }
    .finding[data-level='media'] { border-left-color: var(--color-warning); }
    .finding p { margin: 0; font-size: var(--font-sm); }
    .lvl { padding: 0 var(--space-2); border-radius: var(--radius-full); font-size: var(--font-xs); font-weight: 700; background: var(--color-info-soft); color: var(--color-info); }
    .lvl[data-level='alta'] { background: var(--color-accent-soft); color: var(--color-danger); }
    .lvl[data-level='media'] { background: var(--color-warning-soft); color: var(--color-warning); }
    .task { font-size: var(--font-xs); }
    .st { padding: 0 var(--space-2); border-radius: var(--radius-full); font-size: var(--font-xs); font-weight: 600; }
    .st--wait { background: var(--color-info-soft); color: var(--color-info); }
    .st--open { background: var(--color-warning-soft); color: var(--color-warning); }
    .task p { margin: var(--space-1) 0 0; color: var(--color-text-muted); }
  `,
})
export class DbModelView {
  readonly model = input.required<DataModelDto>();
  readonly openSource = output<string>();
  /** Se descartó o restauró un hallazgo: la pantalla vuelve a leer el modelo. */
  readonly changed = output<void>();
  private readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  private readonly diagram = viewChild(ErDiagram);

  protected readonly section = signal<Section>('diagrama');
  protected readonly selected = signal('');
  protected readonly query = signal('');
  protected readonly volatilityHelp: Record<string, string> = {
    immutable: 'Mismo resultado con los mismos argumentos: se puede usar en índices.',
    stable: 'No modifica datos; el resultado no cambia dentro de una misma consulta.',
    volatile: 'Puede cambiar en cada llamada o modificar datos.',
  };
  protected readonly viewsTask =
    'Crea las vistas de reportes del negocio en una migración SQL versionada: vistas v_* para consultas en vivo y vistas materializadas mv_* (con índice único y REFRESH MATERIALIZED VIEW CONCURRENTLY programado) para los totales pesados. Respeta RLS (security_invoker en las vistas) y documenta qué pantalla usa cada una.';

  protected readonly sections = computed(() => {
    const m = this.model();
    return [
      { id: 'diagrama' as const, label: 'Diagrama', icon: 'layers', count: undefined },
      { id: 'tablas' as const, label: 'Tablas', icon: 'server', count: m.tables.length },
      { id: 'vistas' as const, label: 'Vistas', icon: 'eye', count: m.views?.length ?? 0 },
      { id: 'funciones' as const, label: 'Funciones y procedimientos', icon: 'code', count: m.routines?.length ?? 0 },
      { id: 'seguridad' as const, label: 'Seguridad (RLS)', icon: 'lock', count: m.policies?.length ?? 0 },
      { id: 'rendimiento' as const, label: 'Rendimiento', icon: 'spark', count: m.health?.findings.length ?? 0 },
    ];
  });

  protected readonly indexCount = computed(() => this.model().tables.reduce((n, t) => n + t.indexes.length, 0));
  private readonly findingsByTable = computed(() => {
    const m = new Map<string, DbFindingDto[]>();
    for (const f of this.model().health?.findings ?? []) for (const o of f.objects) m.set(o, [...(m.get(o) ?? []), f]);
    return m;
  });

  protected readonly er = computed<ErTable[]>(() =>
    this.model().tables.map((t) => ({
      name: t.name,
      source: t.symbol ? `${t.file}:${t.line}` : t.sqlSource,
      columns: t.columns.map((c) => ({ name: c.name, type: c.type, pk: c.pk, notNull: c.notNull, unique: c.unique, ref: c.references })),
      links: t.foreignKeys?.length ? t.foreignKeys.map((f) => ({ columns: f.columns, table: f.table, toColumns: f.toColumns, onDelete: f.onDelete })) : undefined,
      badges: this.badges(t).filter((b) => b.short).map((b) => ({ label: b.short!, tone: b.tone })),
      warn: (this.findingsByTable().get(t.name) ?? []).some((f) => f.level !== 'baja'),
    })),
  );

  protected readonly current = computed(() => this.model().tables.find((t) => t.name === this.selected()));

  protected readonly filteredTables = computed(() => {
    const q = this.query().trim().toLowerCase();
    const list = this.model().tables;
    if (!q) return list;
    return list.filter((t) => t.name.toLowerCase().includes(q) || t.columns.some((c) => c.name.toLowerCase().includes(q)));
  });

  protected readonly high = computed(() => (this.model().health?.findings ?? []).filter((f) => f.level === 'alta'));
  protected readonly grouped = computed(() => {
    const out = new Map<DbFindingDto['area'], DbFindingDto[]>();
    for (const f of this.model().health?.findings ?? []) out.set(f.area, [...(out.get(f.area) ?? []), f]);
    return [...out].map(([area, items]) => ({ area, label: AREA[area], items }));
  });

  protected badges(t: DataTableDto): { label: string; short?: string; tone: 'ok' | 'warn' | 'bad' | 'info' }[] {
    const out: { label: string; short?: string; tone: 'ok' | 'warn' | 'bad' | 'info' }[] = [];
    if (t.rls?.enabled) out.push({ label: t.rls.forced ? 'RLS + FORCE' : 'RLS sin FORCE', short: 'RLS', tone: t.rls.forced ? 'ok' : 'warn' });
    else if (this.hasTenant(t) && t.defined?.includes('sql')) out.push({ label: 'Sin RLS', short: 'sin RLS', tone: 'bad' });
    if (t.partitionBy) out.push({ label: `Particionada · ${t.partitions?.length ?? 0}`, short: 'PART', tone: 'info' });
    if (t.duplicates?.length) out.push({ label: `Definida ${t.duplicates.length + 1} veces`, short: '×' + (t.duplicates.length + 1), tone: 'bad' });
    if (t.defined && !t.defined.includes('sql') && this.model().migrations?.length) out.push({ label: 'Sin migración', short: 'sin SQL', tone: 'bad' });
    if (t.defined && !t.defined.includes('drizzle')) out.push({ label: 'Solo en SQL', tone: 'info' });
    return out;
  }

  protected hasTenant(t: DataTableDto): boolean {
    return t.columns.some((c) => /^tenant_?id$/i.test(c.name));
  }

  protected fkSet(t: DataTableDto): Set<string> {
    return new Set([...(t.foreignKeys ?? []).flatMap((f) => f.columns), ...t.columns.filter((c) => c.references).map((c) => c.name)]);
  }

  protected outgoing(t: DataTableDto): { key: string; table: string; cols: string; onDelete?: string }[] {
    return this.model()
      .relations.filter((r) => r.from === t.name)
      .map((r) => ({ key: `${r.to}:${(r.columns ?? [r.column]).join()}`, table: r.to, cols: `${(r.columns ?? [r.column]).join(', ')} → ${(r.toColumns ?? [r.toColumn]).join(', ')}`, onDelete: r.onDelete }));
  }

  protected incoming(name: string): { key: string; table: string; cols: string }[] {
    return this.model()
      .relations.filter((r) => r.to === name && r.from !== name)
      .map((r) => ({ key: `${r.from}:${(r.columns ?? [r.column]).join()}`, table: r.from, cols: (r.columns ?? [r.column]).join(', ') }));
  }

  protected findingsFor(name: string): DbFindingDto[] {
    return this.findingsByTable().get(name) ?? [];
  }

  protected isTable(name: string): boolean {
    return this.model().tables.some((t) => t.name === name);
  }

  /** Abre una tabla en el diagrama con su detalle. */
  protected show(name: string): void {
    if (!this.isTable(name)) return;
    this.section.set('diagrama');
    this.selected.set(name);
    setTimeout(() => this.diagram()?.focusTable(name), 60);
  }

  protected jump(name: string): void {
    if (this.isTable(name)) this.show(name);
  }

  protected async dismiss(f: DbFindingDto): Promise<void> {
    // Sin diálogos del sistema (Electron no muestra prompt): se descarta y se puede restaurar abajo.
    await this.client.dbFindingIgnore(f.id, f.title);
    this.changed.emit();
  }

  protected async restore(id: string): Promise<void> {
    await this.client.dbFindingRestore(id);
    this.changed.emit();
  }

  protected openProposal(id: string): void {
    void this.router.navigate(['/propuestas', id]);
  }

  protected ask(task: string): void {
    void this.router.navigate(['/nueva'], { queryParams: { tarea: task } });
  }

  protected askMany(list: DbFindingDto[]): void {
    this.ask(`Corrige estos hallazgos de la base de datos, cada uno con su migración SQL versionada y el esquema de Drizzle al día:\n${list.map((f, i) => `${i + 1}. ${f.task}`).join('\n')}`);
  }

  protected tone(score: number): 'ok' | 'warn' | 'bad' {
    return score >= 85 ? 'ok' : score >= 60 ? 'warn' : 'bad';
  }

  protected short(src: string): string {
    return src.split('/').pop() ?? src;
  }
}
