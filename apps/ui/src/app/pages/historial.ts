import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { resourceError, safeResource } from '../core/safe-resource';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import type { HistoryActorDto, HistoryOutcomeDto, HistoryTaskDto, HistoryTimelineDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { usageLabel } from '../core/usage-format';
import { Icon } from '../shared/icon';
import { FileIcon } from '../shared/file-icon';

type Tab = 'tareas' | 'tu' | 'seguridad';
type Filter = 'todas' | 'decidir' | 'aplicadas' | 'rechazadas';

const OUTCOME: Record<HistoryOutcomeDto, { label: string; tone: string }> = {
  pending: { label: 'Para decidir', tone: 'info' },
  approved: { label: 'Aprobada · sin aplicar', tone: 'warn' },
  applied: { label: 'Aplicada', tone: 'ok' },
  rolled_back: { label: 'Revertida', tone: 'warn' },
  rejected_by_human: { label: 'Rechazada por ti', tone: 'bad' },
  rejected_by_guardian: { label: 'Rechazada por Guardian', tone: 'bad' },
};

const ACTOR: Record<HistoryActorDto, { label: string; icon: string }> = {
  tu: { label: 'Tú', icon: 'user' },
  ia: { label: 'IA', icon: 'spark' },
  guardian: { label: 'Guardian', icon: 'shield' },
};

const ACTION: Record<string, { label: string; sign: string }> = {
  create: { label: 'Crear', sign: '+' },
  modify: { label: 'Modificar', sign: '~' },
  delete: { label: 'Eliminar', sign: '−' },
};

const CONTROL_STATUS: Record<string, { label: string; tone: string; mark: string }> = {
  cumple: { label: 'Cumple', tone: 'ok', mark: '✓' },
  'riesgo-aceptado': { label: 'Riesgo aceptado', tone: 'warn', mark: '!' },
  'no-aplica': { label: 'No aplica', tone: 'muted', mark: '—' },
};

interface HumanItem {
  at: string;
  kind: 'decision' | 'archivo' | 'terminal';
  title: string;
  detail?: string;
  tone: string;
  taskId?: string;
  task?: string;
}

/**
 * Historial: quién hizo qué. Cada tarea muestra el contexto que vio la IA,
 * los archivos que propuso, lo que verificó Guardian y lo que decidiste tú.
 * Diseño: .guardian/design/dashboard/dashboard.md (tarjetas redondeadas,
 * listas con icono circular, contadores).
 */
@Component({
  selector: 'app-historial',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, Icon, FileIcon],
  template: `
    <header class="head">
      <div>
        <h1>Historial</h1>
        <p class="muted">Quién hizo cada cosa —tú, la IA o Guardian—, sobre qué archivos y con qué contexto.</p>
      </div>
      <button class="btn" type="button" (click)="exportMd()" [disabled]="exporting()">
        <app-icon name="external" [size]="16" /> Exportar .md
      </button>
    </header>
    @if (exportError()) { <p class="load-error" role="alert">No se pudo exportar: {{ exportError() }}</p> }

    @if (data.isLoading() && !data.value()) { <p class="muted">Cargando…</p> }
    @if (data.error()) { <p class="badge badge-danger">No se pudo cargar el historial.</p> }

    @if (data.value(); as h) {
      <section class="stats" aria-label="Resumen">
        <div class="stat"><span class="stat__n">{{ h.totals.tasks }}</span><span class="stat__l">Tareas a la IA</span></div>
        <div class="stat stat--ok"><span class="stat__n">{{ h.totals.applied }}</span><span class="stat__l">Aplicadas</span></div>
        <div class="stat stat--info"><span class="stat__n">{{ h.totals.pending + (h.totals.approved - h.totals.applied - h.totals.rolledBack) }}</span><span class="stat__l">Por decidir o aplicar</span></div>
        <div class="stat stat--bad"><span class="stat__n">{{ h.totals.rejectedByHuman }}</span><span class="stat__l">Rechazadas por ti</span></div>
        <div class="stat stat--bad"><span class="stat__n">{{ h.totals.rejectedByGuardian }}</span><span class="stat__l">Frenadas por Guardian</span></div>
      </section>

      <nav class="seg" role="tablist" aria-label="Vista del historial">
        <button role="tab" type="button" [attr.aria-selected]="tab() === 'tareas'" (click)="tab.set('tareas')">
          <app-icon name="spark" [size]="16" /> Tareas de la IA <span class="count">{{ h.tasks.length }}</span>
        </button>
        <button role="tab" type="button" [attr.aria-selected]="tab() === 'tu'" (click)="tab.set('tu')">
          <app-icon name="user" [size]="16" /> Hecho por ti <span class="count">{{ human().length }}</span>
        </button>
        <button role="tab" type="button" [attr.aria-selected]="tab() === 'seguridad'" (click)="tab.set('seguridad')">
          <app-icon name="shield" [size]="16" /> Seguridad y reglas
          @if (h.acceptedRisks.length) { <span class="count count--warn">{{ h.acceptedRisks.length }}</span> }
        </button>
      </nav>

      @switch (tab()) {
        @case ('tareas') {
          <div class="filters">
            <label class="search">
              <app-icon name="search" [size]="16" />
              <input type="search" placeholder="Buscar por archivo o texto de la tarea…" [value]="query()" (input)="query.set($any($event.target).value)" />
            </label>
            <div class="chips" role="group" aria-label="Filtrar por estado">
              @for (f of filters; track f.id) {
                <button type="button" class="chip" [class.chip--on]="filter() === f.id" (click)="filter.set(f.id)">{{ f.label }}</button>
              }
            </div>
          </div>

          @if (tasks().length === 0) {
            <div class="empty card">No hay tareas que coincidan.</div>
          }

          <ol class="tasks">
            @for (t of tasks(); track t.taskId) {
              @let open = expanded() === t.taskId;
              <li class="task card" [class.task--open]="open">
                <button type="button" class="task__head" (click)="toggle(t.taskId)" [attr.aria-expanded]="open">
                  <span class="dot" [class]="'dot dot--' + outcome(t).tone" aria-hidden="true"></span>
                  <span class="task__main">
                    <span class="task__title">{{ t.title }}</span>
                    <span class="task__meta">
                      <span class="badge" [class]="'badge tone--' + outcome(t).tone">{{ outcome(t).label }}</span>
                      <span>{{ t.at | date: 'd MMM, HH:mm' }}</span>
                      <span>· {{ t.attempts }} intento{{ t.attempts === 1 ? '' : 's' }}</span>
                      @if (t.aiMs) { <span>· IA {{ secs(t.aiMs) }}</span> }
                      @if (t.usage?.calls) { <span title="Tokens y costo de la IA en esta tarea (detalle en Consumo de IA)">· {{ usage(t.usage) }}</span> }
                    </span>
                    @if (t.files.length) {
                      <span class="files-inline">
                        @for (f of t.files.slice(0, 4); track f.file) {
                          <span class="fchip" [title]="f.file">
                            <span class="fchip__sign" [class]="'fchip__sign act--' + f.action">{{ action(f.action).sign }}</span>
                            <app-file-icon [path]="f.file" />{{ base(f.file) }}
                          </span>
                        }
                        @if (t.files.length > 4) { <span class="fchip fchip--more">+{{ t.files.length - 4 }}</span> }
                      </span>
                    }
                    <span class="quick">
                      @if (ctrlCount(t, 'cumple'); as n) { <span class="q q--ok">✓ {{ n }} control{{ n === 1 ? '' : 'es' }}</span> }
                      @if (ctrlCount(t, 'riesgo-aceptado'); as n) { <span class="q q--warn">! {{ n }} riesgo{{ n === 1 ? '' : 's' }} aceptado{{ n === 1 ? '' : 's' }}</span> }
                      @if (t.rejected.length) { <span class="q q--bad">Guardian frenó {{ t.rejected.length }} intento{{ t.rejected.length === 1 ? '' : 's' }}</span> }
                      @if (t.outOfRules.length) { <span class="q q--warn">{{ t.outOfRules.length }} fuera de reglas</span> }
                      @if (t.source === 'terminal') { <span class="q q--term" title="Hecho por una IA en la terminal de Guardian, fuera del flujo de propuestas">Terminal · IA</span> }
                      @if (t.findings?.length) { <span class="q q--bad">{{ t.findings!.length }} problema(s) en lo que cambió</span> }
                    </span>
                  </span>
                  <app-icon class="chev" name="chevron" [size]="18" />
                </button>

                @if (open) {
                  <div class="task__body">
                    @if (t.source === 'terminal') {
                      <p class="term-note">Esta tarea la hizo una IA desde la terminal de Guardian. Los cambios ya estaban en tus archivos cuando Guardian los revisó: no pasaron por una propuesta que aprobaras antes.</p>
                    }
                    <section class="panel panel--wide">
                      <h3>Quién hizo qué</h3>
                      <ol class="steps">
                        @for (s of t.steps; track $index) {
                          <li class="step">
                            <span class="avatar" [class]="'avatar avatar--' + s.actor" [title]="actor(s.actor).label">
                              <app-icon [name]="actor(s.actor).icon" [size]="14" />
                            </span>
                            <div class="step__text">
                              <p class="step__title">
                                <strong class="who" [class]="'who who--' + s.actor">{{ actor(s.actor).label }}</strong>
                                <span [class]="'tone-text--' + s.tone">{{ s.title }}</span>
                              </p>
                              @if (s.detail) { <p class="muted step__detail">{{ s.detail }}</p> }
                            </div>
                            <time class="muted step__time">{{ s.at | date: 'HH:mm:ss' }}</time>
                          </li>
                        }
                      </ol>
                    </section>

                    <div class="grid">
                      <section class="panel">
                        <h3><app-icon name="layers" [size]="16" /> Contexto que vio la IA</h3>
                        @if (!hasContext(t)) { <p class="muted">Sin archivos: solo el texto de la tarea.</p> }
                        @if (t.context.attached.length) {
                          <p class="label"><span class="who who--tu">Tú</span> adjuntaste</p>
                          <ul class="flist">@for (f of t.context.attached; track f) { <li><app-file-icon [path]="f" /><span class="path" [title]="f"><span class="path__dir">{{ dir(f) }}</span><span class="path__base">{{ base(f) }}</span></span></li> }</ul>
                        }
                        @if (t.context.autoAttached.length) {
                          <p class="label"><span class="who who--guardian">Guardian</span> añadió por relación</p>
                          <ul class="flist">@for (f of t.context.autoAttached; track f) { <li><app-file-icon [path]="f" /><span class="path" [title]="f"><span class="path__dir">{{ dir(f) }}</span><span class="path__base">{{ base(f) }}</span></span></li> }</ul>
                        }
                        @if (t.context.hidden.length) {
                          <p class="label">Ocultos a la IA</p>
                          <ul class="flist">@for (f of t.context.hidden; track f.path) { <li><app-icon name="eye" [size]="14" /><span class="path" [title]="f.path"><span class="path__dir">{{ dir(f.path) }}</span><span class="path__base">{{ base(f.path) }}</span></span><span class="muted">{{ f.reason }}</span></li> }</ul>
                        }
                        @if (t.context.skipped.length) {
                          <p class="label">Para una próxima entrega</p>
                          <ul class="flist">@for (f of t.context.skipped; track f) { <li><app-file-icon [path]="f" /><span class="path" [title]="f"><span class="path__dir">{{ dir(f) }}</span><span class="path__base">{{ base(f) }}</span></span></li> }</ul>
                        }
                        <p class="muted small">
                          @if (t.context.promptKb) { {{ t.context.promptKb }} KB enviados · }
                          {{ t.context.redactions }} secreto(s) tapado(s)
                          @if (t.context.designRefs.length) { · {{ t.context.designRefs.length }} referencia(s) de diseño }
                        </p>
                      </section>

                      <section class="panel">
                        <h3><app-icon name="code" [size]="16" /> Archivos que propuso la IA</h3>
                        @if (!t.files.length) { <p class="muted">La IA no llegó a una propuesta válida.</p> }
                        <ul class="changes">
                          @for (f of t.files; track f.file) {
                            <li class="change">
                              <div class="change__top">
                                <span class="act" [class]="'act act--' + f.action">{{ action(f.action).label }}</span>
                                <app-file-icon [path]="f.file" />
                                <span class="path" [title]="f.file"><span class="path__dir">{{ dir(f.file) }}</span><span class="path__base">{{ base(f.file) }}</span></span>
                                <span class="badge" [class]="f.applied ? 'badge tone--ok' : 'badge tone--muted'">{{ f.applied ? 'Aplicado' : 'Sin aplicar' }}</span>
                              </div>
                              @if (f.explanation) { <p class="muted small">{{ f.explanation }}</p> }
                            </li>
                          }
                        </ul>
                      </section>

                      @if (t.ai; as ai) {
                        <section class="panel">
                          <h3><app-icon name="spark" [size]="16" /> Lo que decidió la IA y por qué</h3>
                          <dl class="facts">
                            <dt>Plan</dt><dd>{{ ai.plan }}</dd>
                            <dt>Impacto</dt><dd>{{ ai.businessImpact }}</dd>
                          </dl>
                          @if (ai.risks.length) {
                            <p class="label">Riesgos y mitigación</p>
                            <ul class="risks">@for (r of ai.risks; track $index) { <li><span>{{ r.risk }}</span><app-icon name="arrow" [size]="14" /><span class="muted">{{ r.mitigation }}</span></li> }</ul>
                          }
                          @if (ai.followUps.length) {
                            <p class="label">Pasos que dejó pendientes</p>
                            <ul class="bullets">@for (f of ai.followUps; track $index) { <li>{{ f }}</li> }</ul>
                          }
                          <details class="more">
                            <summary>Razonamiento completo</summary>
                            <p class="pre">{{ ai.reasoning }}</p>
                          </details>
                        </section>
                      }

                      <section class="panel">
                        <h3><app-icon name="shield" [size]="16" /> Lo que verificó Guardian</h3>
                        @if (t.controls.length) {
                          <ul class="ctrls">
                            @for (c of t.controls; track c.id) {
                              <li class="ctrl" [class]="'ctrl ctrl--' + status(c.status).tone" [title]="c.evidence ?? ''">
                                <span class="ctrl__mark">{{ status(c.status).mark }}</span>
                                <span class="ctrl__id">{{ c.id }}</span>
                                <span class="ctrl__title">{{ c.title }}</span>
                                @if (c.evidence) { <span class="ctrl__ev muted">{{ c.evidence }}</span> }
                              </li>
                            }
                          </ul>
                        } @else { <p class="muted">Sin controles evaluados.</p> }
                        @if (t.rejected.length) {
                          <p class="label">Intentos frenados</p>
                          <ul class="bullets">
                            @for (r of t.rejected; track r.attempt) {
                              <li><strong>Intento {{ r.attempt }}:</strong>
                                @for (v of r.violations; track $index) { <code>{{ v.code }}</code>@if (v.file) { <span class="muted"> en {{ v.file }}</span> }@if (!$last) {, } }
                              </li>
                            }
                          </ul>
                        }
                        @if (t.rules.length) {
                          <p class="label">Reglas de negocio afectadas</p>
                          <div class="tags">@for (r of t.rules; track r.id) { <span class="tag" [title]="r.title">{{ r.id }} · {{ r.criticality }}</span> }</div>
                        }
                        @if (t.outOfRules.length) {
                          <p class="label">Fuera de las reglas de negocio</p>
                          <ul class="flist">@for (f of t.outOfRules; track f) { <li><app-file-icon [path]="f" /><span class="path" [title]="f"><span class="path__dir">{{ dir(f) }}</span><span class="path__base">{{ base(f) }}</span></span></li> }</ul>
                        }
                      </section>
                    </div>

                    <footer class="task__foot">
                      <details class="more">
                        <summary>Encargo completo</summary>
                        <p class="pre">{{ t.task }}</p>
                      </details>
                      @if (t.ai) {
                        <a class="btn" [routerLink]="['/propuestas', t.taskId]">Ver la propuesta <app-icon name="arrow" [size]="16" /></a>
                      }
                    </footer>
                  </div>
                }
              </li>
            }
          </ol>
        }

        @case ('tu') {
          <p class="muted intro">Decisiones sobre las propuestas, archivos que guardaste en el editor y comandos que autorizaste en la terminal.</p>
          @if (human().length === 0) { <div class="empty card">Todavía no hay acciones tuyas registradas.</div> }
          <ul class="feed card">
            @for (i of human(); track $index) {
              <li class="feed__item">
                <span class="circle" [class]="'circle circle--' + i.tone">
                  <app-icon [name]="i.kind === 'terminal' ? 'terminal' : i.kind === 'archivo' ? 'code' : 'check'" [size]="16" />
                </span>
                <div class="feed__text">
                  <p class="feed__title" [class.mono]="i.kind !== 'decision'">{{ i.title }}</p>
                  <p class="muted small">
                    {{ i.detail }}
                    @if (i.task) { · <button type="button" class="link" (click)="openTask(i.taskId!)">{{ i.task }}</button> }
                  </p>
                </div>
                <time class="muted small">{{ i.at | date: 'd MMM, HH:mm' }}</time>
              </li>
            }
          </ul>
        }

        @case ('seguridad') {
          <div class="grid">
            <section class="panel card">
              <h3><app-icon name="alert" [size]="16" /> Riesgos aceptados por resolver <span class="count count--warn">{{ h.acceptedRisks.length }}</span></h3>
              @if (!h.acceptedRisks.length) { <p class="muted">Ninguno.</p> }
              <ul class="feed">
                @for (r of h.acceptedRisks; track $index) {
                  <li class="feed__item">
                    <span class="circle circle--warn">!</span>
                    <div class="feed__text">
                      <p class="feed__title"><strong>{{ r.control }}</strong> <span class="muted">· {{ r.evidence }}</span></p>
                      <p class="small"><button type="button" class="link" (click)="openTask(r.taskId)">{{ r.task }}</button></p>
                    </div>
                  </li>
                }
              </ul>
            </section>

            <section class="panel card">
              <h3><app-icon name="shield" [size]="16" /> Controles que actuaron</h3>
              @if (!h.controls.length) { <p class="muted">Aún no se aplicó ningún control.</p> }
              <ul class="bars">
                @for (c of h.controls; track c.id) {
                  <li>
                    <div class="bars__top"><span class="bars__name"><strong>{{ c.id }}</strong><span class="muted">{{ c.title }}</span></span>
                      <span class="small">{{ c.cumple }}/{{ c.tasks }} cumple @if (c.bloqueos) { · <span class="tone-text--bad">{{ c.bloqueos }} bloqueo(s)</span> }</span></div>
                    <div class="bar"><span class="bar__ok" [style.width.%]="pct(c.cumple, c.tasks)"></span><span class="bar__warn" [style.width.%]="pct(c.riesgoAceptado, c.tasks)"></span></div>
                  </li>
                }
              </ul>
            </section>

            <section class="panel card">
              <h3><app-icon name="x" [size]="16" /> Verificaciones que más frenan a la IA</h3>
              @if (!h.topViolations.length) { <p class="muted">Ninguna todavía.</p> }
              <ul class="feed">
                @for (v of h.topViolations.slice(0, 8); track v.code) {
                  <li class="feed__item"><code>{{ v.code }}</code><span class="count">{{ v.count }}</span></li>
                }
              </ul>
            </section>

            <section class="panel card">
              <h3><app-icon name="folder" [size]="16" /> Zonas sin regla de negocio</h3>
              @if (!h.uncoveredZones.length) { <p class="muted">Todo lo cambiado está cubierto por alguna regla.</p> }
              <ul class="feed">
                @for (z of h.uncoveredZones; track z.folder) {
                  <li class="feed__item">
                    <span class="circle circle--info"><app-icon name="folder" [size]="14" /></span>
                    <div class="feed__text"><p class="feed__title mono">{{ z.folder }}/</p><p class="muted small">{{ z.tasks }} tarea(s) · {{ z.files.length }} archivo(s). Conviene una regla BR para esta zona.</p></div>
                  </li>
                }
              </ul>
            </section>
          </div>
        }
      }
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-4); }
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--space-4); flex-wrap: wrap; }
    .head h1 { margin: 0 0 var(--space-1); }
    .head .muted { margin: 0; }
    .small { font-size: var(--font-xs); }
    .mono, .path, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    code { font-size: var(--font-xs); background: var(--color-surface-alt); padding: 0 var(--space-1); border-radius: var(--radius-sm); }

    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--space-3); }
    .stat { display: grid; gap: var(--space-1); padding: var(--space-4); border-radius: var(--radius-xl); background: var(--color-surface); border: 1px solid var(--color-border); }
    .stat__n { font-size: var(--font-2xl); font-weight: 700; line-height: 1; }
    .stat__l { font-size: var(--font-xs); color: var(--color-text-muted); }
    .stat--ok .stat__n { color: var(--color-success); }
    .stat--info .stat__n { color: var(--color-info); }
    .stat--bad .stat__n { color: var(--color-danger); }

    .seg { display: flex; gap: var(--space-1); padding: var(--space-1); background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-full); width: fit-content; max-width: 100%; overflow-x: auto; }
    .seg button { display: inline-flex; align-items: center; gap: var(--space-2); border: 0; background: transparent; color: var(--color-text-muted); padding: var(--space-2) var(--space-4); border-radius: var(--radius-full); font: inherit; font-size: var(--font-sm); cursor: pointer; white-space: nowrap; transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard); }
    .seg button[aria-selected='true'] { background: var(--color-primary-soft); color: var(--color-primary-strong); font-weight: 600; }
    .count { display: inline-grid; place-items: center; min-width: 22px; padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); font-size: var(--font-xs); color: var(--color-text-muted); }
    .count--warn { background: var(--color-warning-soft); color: var(--color-warning); }

    .filters { display: flex; gap: var(--space-3); flex-wrap: wrap; align-items: center; }
    .search { flex: 1 1 280px; display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border-radius: var(--radius-full); border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text-muted); }
    .search input { flex: 1; border: 0; outline: 0; background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-sm); }
    .chips { display: flex; gap: var(--space-2); flex-wrap: wrap; }
    .chip { border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text-muted); border-radius: var(--radius-full); padding: var(--space-1) var(--space-3); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .chip--on { border-color: var(--color-primary); color: var(--color-primary-strong); background: var(--color-primary-soft); }

    .empty { padding: var(--space-6); text-align: center; color: var(--color-text-muted); }
    .tasks { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-3); }
    .task { padding: 0; border-radius: var(--radius-xl); overflow: hidden; }
    .task__head { width: 100%; display: flex; gap: var(--space-3); align-items: flex-start; text-align: left; border: 0; background: transparent; color: inherit; font: inherit; padding: var(--space-4); cursor: pointer; }
    .task__head:focus-visible { outline: 2px solid var(--color-primary); outline-offset: -2px; }
    .task__main { flex: 1; min-width: 0; display: grid; gap: var(--space-2); }
    .task__title { font-weight: 600; font-size: var(--font-base); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .task__meta { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; font-size: var(--font-xs); color: var(--color-text-muted); }
    .chev { color: var(--color-text-muted); transition: transform var(--dur-base) var(--ease-standard); margin-top: var(--space-1); }
    .task--open .chev { transform: rotate(90deg); }
    .dot { width: 10px; height: 10px; border-radius: var(--radius-full); margin-top: var(--space-2); flex: none; background: var(--color-text-muted); }
    .dot--ok { background: var(--color-success); } .dot--warn { background: var(--color-warning); } .dot--bad { background: var(--color-danger); } .dot--info { background: var(--color-info); }

    .tone--ok { background: var(--color-success-soft); color: var(--color-success); }
    .tone--warn { background: var(--color-warning-soft); color: var(--color-warning); }
    .tone--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .tone--info { background: var(--color-info-soft); color: var(--color-info); }
    .tone--muted { background: var(--color-surface-alt); color: var(--color-text-muted); }
    .tone-text--ok { color: var(--color-success); } .tone-text--warn { color: var(--color-warning); } .tone-text--bad { color: var(--color-danger); } .tone-text--info { color: var(--color-text); }

    .files-inline { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .fchip { display: inline-flex; align-items: center; gap: var(--space-1); padding: var(--space-1) var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); font-size: var(--font-xs); max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .fchip--more { color: var(--color-text-muted); }
    .fchip__sign { font-weight: 700; width: 12px; text-align: center; }
    .act--create { color: var(--color-success); } .act--modify { color: var(--color-info); } .act--delete { color: var(--color-danger); }
    .quick { display: flex; flex-wrap: wrap; gap: var(--space-3); font-size: var(--font-xs); }
    .q--ok { color: var(--color-success); } .q--warn { color: var(--color-warning); } .q--bad { color: var(--color-danger); }
    .q--term { color: var(--color-primary); border-color: var(--color-primary); }
    .term-note { margin: 0 0 var(--space-3); padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); font-size: var(--font-sm); color: var(--color-text-muted); }

    .task__body { display: grid; gap: var(--space-4); padding: 0 var(--space-4) var(--space-4); border-top: 1px solid var(--color-border); padding-top: var(--space-4); }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: var(--space-4); align-items: start; }
    .panel { display: grid; gap: var(--space-2); padding: var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface-alt); min-width: 0; }
    .panel.card { background: var(--color-surface); border-radius: var(--radius-xl); }
    .panel h3 { display: flex; align-items: center; gap: var(--space-2); margin: 0 0 var(--space-1); font-size: var(--font-sm); }
    .label { margin: var(--space-2) 0 0; font-size: var(--font-xs); font-weight: 600; color: var(--color-text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .panel p { margin: 0; }

    .steps { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-1); position: relative; }
    .step { display: grid; grid-template-columns: auto 1fr auto; gap: var(--space-3); align-items: start; padding: var(--space-2) 0; position: relative; }
    .step:not(:last-child)::after { content: ''; position: absolute; left: 13px; top: 36px; bottom: -6px; width: 2px; background: var(--color-border); }
    .avatar { width: 28px; height: 28px; border-radius: var(--radius-full); display: grid; place-items: center; }
    .avatar--tu { background: var(--color-primary-soft); color: var(--color-primary-strong); }
    .avatar--ia { background: var(--color-accent-soft); color: var(--color-accent); }
    .avatar--guardian { background: var(--color-info-soft); color: var(--color-info); }
    .step__title { margin: 0; font-size: var(--font-sm); display: flex; gap: var(--space-2); flex-wrap: wrap; }
    .step__detail { margin: var(--space-1) 0 0; font-size: var(--font-xs); }
    .step__time { font-size: var(--font-xs); white-space: nowrap; }
    .who { font-weight: 700; }
    .who--tu { color: var(--color-primary-strong); } .who--ia { color: var(--color-accent); } .who--guardian { color: var(--color-info); }

    .flist, .changes, .ctrls, .bullets, .risks, .feed, .bars { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .flist li { display: flex; align-items: center; gap: var(--space-2); font-size: var(--font-xs); min-width: 0; }
    .path { display: inline-flex; font-size: var(--font-xs); white-space: nowrap; min-width: 0; }
    .path__dir { overflow: hidden; text-overflow: ellipsis; color: var(--color-text-muted); min-width: 0; }
    .path__base { flex: none; font-weight: 600; }
    .change { padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-surface); display: grid; gap: var(--space-1); }
    .change__top { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
    .change__top .path { flex: 1; }
    .act { font-size: var(--font-xs); font-weight: 700; min-width: 64px; }
    .facts { display: grid; grid-template-columns: auto 1fr; gap: var(--space-2) var(--space-3); margin: 0; font-size: var(--font-sm); }
    .facts dt { color: var(--color-text-muted); font-size: var(--font-xs); font-weight: 600; padding-top: 2px; }
    .facts dd { margin: 0; }
    .risks li { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; font-size: var(--font-xs); }
    .bullets { padding-left: var(--space-4); list-style: disc; font-size: var(--font-xs); gap: var(--space-1); }
    .ctrl { display: grid; grid-template-columns: 20px auto 1fr; gap: var(--space-1) var(--space-2); align-items: baseline; font-size: var(--font-xs); padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-surface); }
    .ctrl__mark { font-weight: 700; text-align: center; }
    .ctrl__id { font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .ctrl__ev { grid-column: 2 / -1; }
    .ctrl--ok .ctrl__mark { color: var(--color-success); }
    .ctrl--warn { background: var(--color-warning-soft); } .ctrl--warn .ctrl__mark { color: var(--color-warning); }
    .ctrl--muted .ctrl__mark { color: var(--color-text-muted); }
    .tags { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .tag { font-size: var(--font-xs); padding: var(--space-1) var(--space-2); border-radius: var(--radius-full); background: var(--color-accent-soft); color: var(--color-accent); }
    .more summary { cursor: pointer; font-size: var(--font-xs); color: var(--color-primary); }
    .pre { white-space: pre-wrap; font-size: var(--font-xs); margin: var(--space-2) 0 0; max-height: 320px; overflow: auto; color: var(--color-text-muted); }
    .task__foot { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--space-3); flex-wrap: wrap; }
    .task__foot .more { flex: 1; min-width: 240px; }

    .intro { margin: 0; }
    .feed.card { padding: var(--space-2) var(--space-4); border-radius: var(--radius-xl); }
    .panel > *, .feed > li { min-width: 0; }
    .feed__item { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3) 0; border-bottom: 1px solid var(--color-border); }
    .feed__item:last-child { border-bottom: 0; }
    .feed__item > code + .count { margin-left: auto; }
    .bars__name { display: inline-flex; gap: var(--space-2); flex-wrap: wrap; }
    .feed__text { flex: 1; min-width: 0; }
    .feed__title { margin: 0; font-size: var(--font-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .feed__title.mono { font-size: var(--font-xs); }
    .feed__text .small { margin: var(--space-1) 0 0; }
    .link { border: 0; background: none; padding: 0; font: inherit; color: var(--color-primary); cursor: pointer; text-align: left; display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .circle { width: 32px; height: 32px; flex: none; border-radius: var(--radius-full); display: grid; place-items: center; font-weight: 700; }
    .circle--ok { background: var(--color-success-soft); color: var(--color-success); }
    .circle--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .circle--warn { background: var(--color-warning-soft); color: var(--color-warning); }
    .circle--info { background: var(--color-info-soft); color: var(--color-info); }
    .bars li { display: grid; gap: var(--space-1); font-size: var(--font-xs); }
    .bars__top { display: flex; justify-content: space-between; gap: var(--space-2); flex-wrap: wrap; }
    .bar { display: flex; height: 8px; border-radius: var(--radius-full); background: var(--color-surface-alt); overflow: hidden; }
    .bar__ok { background: var(--color-success); }
    .bar__warn { background: var(--color-warning); }

    @media (max-width: 640px) {
      .stats { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-2); }
      .stat { padding: var(--space-3); border-radius: var(--radius-lg); }
      .stat__n { font-size: var(--font-xl); }
      .task__head { padding: var(--space-3); }
      .task__title { white-space: normal; }
      .grid { grid-template-columns: 1fr; }
      .step { grid-template-columns: auto 1fr; }
      .step__time { grid-column: 2; }
    }
  `,
})
export class Historial {
  private readonly client = inject(GuardianClient);
  protected readonly data = safeResource({ loader: () => this.client.historyTimeline() });

  protected readonly tab = signal<Tab>('tareas');
  protected readonly filter = signal<Filter>('todas');
  protected readonly query = signal('');
  protected readonly expanded = signal<string | null>(null);
  protected readonly exporting = signal(false);
  protected readonly exportError = signal('');
  protected readonly usage = usageLabel;

  protected readonly filters: { id: Filter; label: string }[] = [
    { id: 'todas', label: 'Todas' },
    { id: 'decidir', label: 'Por decidir o aplicar' },
    { id: 'aplicadas', label: 'Aplicadas' },
    { id: 'rechazadas', label: 'Rechazadas' },
  ];

  protected readonly tasks = computed<HistoryTaskDto[]>(() => {
    const h = this.data.value();
    if (!h) return [];
    const q = this.query().trim().toLowerCase();
    const f = this.filter();
    return h.tasks.filter((t) => {
      if (f === 'decidir' && !['pending', 'approved'].includes(t.outcome)) return false;
      if (f === 'aplicadas' && t.outcome !== 'applied') return false;
      if (f === 'rechazadas' && !['rejected_by_human', 'rejected_by_guardian', 'rolled_back'].includes(t.outcome)) return false;
      if (!q) return true;
      return t.task.toLowerCase().includes(q) || t.files.some((x) => x.file.toLowerCase().includes(q)) || t.context.attached.some((x) => x.toLowerCase().includes(q));
    });
  });

  /** Todo lo que hiciste tú: decisiones sobre propuestas + editor + terminal. */
  protected readonly human = computed<HumanItem[]>(() => {
    const h: HistoryTimelineDto | undefined = this.data.value();
    if (!h) return [];
    const items: HumanItem[] = [];
    for (const t of h.tasks)
      for (const s of t.steps)
        if (s.actor === 'tu' && s.title !== 'Pediste la tarea')
          items.push({ at: s.at, kind: 'decision', title: s.title, detail: s.detail, tone: s.tone, taskId: t.taskId, task: t.title });
    for (const m of h.manual) items.push({ at: m.at, kind: m.kind, title: m.title, detail: m.detail, tone: m.ok ? 'ok' : 'bad' });
    return items.sort((a, b) => b.at.localeCompare(a.at));
  });

  protected outcome(t: HistoryTaskDto) {
    return OUTCOME[t.outcome];
  }
  protected actor(a: HistoryActorDto) {
    return ACTOR[a];
  }
  protected action(a: string) {
    return ACTION[a] ?? { label: a, sign: '·' };
  }
  protected status(s?: string) {
    return CONTROL_STATUS[s ?? ''] ?? { label: 'Sin evaluar', tone: 'muted', mark: '?' };
  }
  protected ctrlCount(t: HistoryTaskDto, s: string): number {
    return t.controls.filter((c) => c.status === s).length;
  }
  protected hasContext(t: HistoryTaskDto): boolean {
    const c = t.context;
    return c.attached.length + c.autoAttached.length + c.hidden.length + c.skipped.length > 0;
  }
  protected base(p: string): string {
    return p.slice(p.lastIndexOf('/') + 1);
  }
  protected dir(p: string): string {
    return p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';
  }
  protected secs(ms: number): string {
    return ms >= 60_000 ? `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s` : `${Math.round(ms / 1000)} s`;
  }
  protected pct(n: number, total: number): number {
    return total ? Math.round((n / total) * 100) : 0;
  }
  protected toggle(id: string): void {
    this.expanded.update((x) => (x === id ? null : id));
  }
  protected openTask(id: string): void {
    this.tab.set('tareas');
    this.filter.set('todas');
    this.query.set('');
    this.expanded.set(id);
  }

  /** El reporte en Markdown se mantiene como exportación para compartir. */
  protected async exportMd(): Promise<void> {
    this.exporting.set(true);
    this.exportError.set('');
    try {
      const md = await this.client.historyMarkdown();
      const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `historial-guardian-${new Date().toISOString().slice(0, 10)}.md`;
      a.click();
      // Safari (iPhone) lee el archivo después del clic: liberarlo al instante deja la descarga vacía.
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      this.exportError.set(resourceError({ error: () => e }));
    } finally {
      this.exporting.set(false);
    }
  }
}
