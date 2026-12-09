import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router } from '@angular/router';
import type { GitActionDto, GitBranchDto, GitCommitDetailDto, GitGraphDto, GitGraphRowDto, GitPullRequestDto, GitPullRequestsDto, GitStatusDto, PendingProposalDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

const ROW = 34;
const LANE = 16;

/** Paso del flujo de un pull request: hecho, en curso, bloqueado o pendiente. */
interface FlowStep {
  title: string;
  state: 'hecho' | 'actual' | 'bloqueado' | 'pendiente';
  detail: string;
}

function message(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

/**
 * Git al estilo GitKraken: ramas locales, remotas y pull requests a la izquierda; el gráfico de
 * todas las ramas en el centro (con tus cambios sin commit y lo que Guardian espera que apruebes
 * arriba); y el detalle a la derecha, con el flujo de aprobación de cada pull request paso a paso.
 */
@Component({
  selector: 'app-git-graph',
  imports: [Icon, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="gk">
      <!-- Ramas, remotos y pull requests -->
      <aside class="gk__side" aria-label="Ramas y pull requests">
        <label class="filter">
          <app-icon name="search" [size]="14" />
          <input type="search" [value]="filter()" (input)="filter.set($any($event.target).value)" placeholder="Filtrar ramas y pull requests" aria-label="Filtrar" />
        </label>

        <section class="sec">
          <button type="button" class="sec__head" (click)="toggle('local')" [attr.aria-expanded]="!closed().has('local')">
            <app-icon name="chevron" [size]="12" [class.rot]="!closed().has('local')" /> <app-icon name="monitor" [size]="14" /> Local <span class="sec__n">{{ locals().length }}</span>
          </button>
          @if (!closed().has('local')) {
            @for (b of locals(); track b.name) {
              <button type="button" class="item" [class.is-current]="b.current" [class.is-sel]="selHash() === b.hash" (click)="goTo(b.hash)" (dblclick)="checkout(b)" [title]="b.current ? 'Rama actual' : 'Doble clic para cambiar a esta rama'">
                @if (b.current) { <app-icon name="check" [size]="12" /> } @else { <span class="ico-sp"></span> }
                <span class="item__name">{{ b.name }}</span>
                @if (b.ahead) { <span class="ab ab--up" title="Commits sin subir">↑{{ b.ahead }}</span> }
                @if (b.behind) { <span class="ab ab--down" title="Commits del remoto que no tienes">↓{{ b.behind }}</span> }
              </button>
            }
          }
        </section>

        <section class="sec">
          <button type="button" class="sec__head" (click)="toggle('remote')" [attr.aria-expanded]="!closed().has('remote')">
            <app-icon name="chevron" [size]="12" [class.rot]="!closed().has('remote')" /> <app-icon name="globe" [size]="14" /> Remoto <span class="sec__n">{{ remoteCount() }}</span>
          </button>
          @if (!closed().has('remote')) {
            @for (g of remotes(); track g.remote) {
              <button type="button" class="item item--group" (click)="toggle('r:' + g.remote)"><app-icon name="chevron" [size]="11" [class.rot]="!closed().has('r:' + g.remote)" /> <span class="item__name">{{ g.remote }}</span> <span class="muted small">{{ g.items.length }}</span></button>
              @if (!closed().has('r:' + g.remote)) {
                @for (b of g.items; track b.name) {
                  <button type="button" class="item item--sub" [class.is-sel]="selHash() === b.hash" (click)="goTo(b.hash)" (dblclick)="checkout(b)" title="Doble clic: crear una rama local que la siga">
                    <app-icon name="git" [size]="12" /> <span class="item__name">{{ b.name.slice(g.remote.length + 1) }}</span>
                  </button>
                }
              }
            }
          }
        </section>

        <section class="sec">
          <button type="button" class="sec__head" (click)="toggle('prs')" [attr.aria-expanded]="!closed().has('prs')">
            <app-icon name="chevron" [size]="12" [class.rot]="!closed().has('prs')" /> <app-icon name="git" [size]="14" /> Pull requests <span class="sec__n">{{ prs()?.prs?.length ?? '…' }}</span>
          </button>
          @if (!closed().has('prs')) {
            @for (p of filteredPrs(); track p.remote + p.number) {
              <button type="button" class="pr" [class.is-sel]="selPr() === p" (click)="selectPr(p)">
                <span class="pr__dot pr__dot--{{ prTone(p) }}" aria-hidden="true"></span>
                <span class="pr__text">
                  <span class="pr__title">#{{ p.number }} {{ p.title }}</span>
                  <span class="muted small mono">{{ p.head }} → {{ p.base }} · {{ p.remote }}</span>
                </span>
              </button>
            } @empty {
              @if (prs() && !prs()!.errors.length) { <p class="muted small pad">No hay pull requests abiertos.</p> }
            }
            @for (er of prs()?.errors ?? []; track er.remote) { <p class="small pad warn">{{ er.remote }}: {{ er.message }}</p> }
          }
        </section>

        @if (pending().length) {
          <section class="sec">
            <button type="button" class="sec__head" (click)="toggle('guardian')" [attr.aria-expanded]="!closed().has('guardian')">
              <app-icon name="chevron" [size]="12" [class.rot]="!closed().has('guardian')" /> <app-icon name="shield" [size]="14" /> Esperan tu aprobación <span class="sec__n">{{ pending().length }}</span>
            </button>
            @if (!closed().has('guardian')) {
              @for (p of pending(); track p.taskId) {
                <button type="button" class="item" (click)="openProposal(p)"><app-icon name="alert" [size]="12" /> <span class="item__name">{{ titleOf(p) }}</span></button>
              }
            }
          </section>
        }
      </aside>

      <!-- Gráfico -->
      <section class="gk__graph" aria-label="Gráfico de commits">
        <div class="cols" role="row">
          <span class="c-ref">Rama / etiqueta</span>
          <span class="c-graph" [style.width.px]="graphWidth()">Gráfico</span>
          <span class="c-msg">Mensaje</span>
          <span class="c-author">Autor</span>
          <span class="c-date">Fecha</span>
        </div>
        @if (loadError()) { <p class="small pad warn">{{ loadError() }}</p> }
        <div class="rows" role="grid">
          @if (wip(); as n) {
            <div class="row row--wip" role="row" tabindex="0" (click)="openChanges.emit()" (keydown.enter)="openChanges.emit()" title="Tus cambios sin commit">
              <span class="c-ref"></span>
              <svg class="c-graph" [attr.width]="graphWidth()" [attr.height]="ROW" aria-hidden="true">
                <line [attr.x1]="x(headLane())" [attr.y1]="ROW / 2" [attr.x2]="x(headLane())" [attr.y2]="ROW" class="dash" />
                <circle [attr.cx]="x(headLane())" [attr.cy]="ROW / 2" r="7" class="node node--wip" />
              </svg>
              <span class="c-msg"><span class="wip">// WIP</span> <span class="chip chip--add">+{{ n }}</span> <span class="muted small">cambios sin commit: clic para revisarlos y hacer commit</span></span>
              <span class="c-author"></span><span class="c-date"></span>
            </div>
          }
          @for (p of pending(); track p.taskId) {
            <div class="row row--await" role="row" tabindex="0" (click)="openProposal(p)" (keydown.enter)="openProposal(p)">
              <span class="c-ref"></span>
              <svg class="c-graph" [attr.width]="graphWidth()" [attr.height]="ROW" aria-hidden="true">
                <line [attr.x1]="x(headLane())" y1="0" [attr.x2]="x(headLane())" [attr.y2]="ROW" class="dash" />
                <circle [attr.cx]="x(headLane())" [attr.cy]="ROW / 2" r="7" class="node node--await" />
              </svg>
              <span class="c-msg"><span class="await"><app-icon name="alert" [size]="12" /> Esperando tu aprobación</span> <span class="ellipsis">{{ titleOf(p) }}</span></span>
              <span class="c-author muted small">Guardian</span>
              <span class="c-date muted small">{{ p.createdAt | date: 'd MMM HH:mm' }}</span>
            </div>
          }
          @for (r of rows(); track r.hash) {
            <div class="row" role="row" tabindex="0" [class.is-sel]="selHash() === r.hash" [class.is-dim]="highlight().size && !highlight().has(r.hash)" (click)="selectCommit(r)" (keydown.enter)="selectCommit(r)" [attr.data-hash]="r.hash">
              <span class="c-ref">
                @for (ref of r.refs.slice(0, 2); track ref.name) {
                  <span class="ref ref--{{ ref.kind }}" [title]="ref.name">@if (ref.kind === 'head') { <app-icon name="check" [size]="11" /> } @else if (ref.kind === 'remote') { <app-icon name="globe" [size]="11" /> } @else if (ref.kind === 'tag') { <app-icon name="flag" [size]="11" /> }{{ ref.name }}</span>
                }
                @if (r.refs.length > 2) { <span class="ref ref--more" [title]="refNames(r)">+{{ r.refs.length - 2 }}</span> }
                @for (p of prsAt(r); track p.number) { <span class="ref ref--pr" [title]="p.title">PR #{{ p.number }}</span> }
              </span>
              <svg class="c-graph" [attr.width]="graphWidth()" [attr.height]="ROW" aria-hidden="true">
                @for (s of r.top; track $index) { <path [attr.d]="curve(s.from, 0, s.to, ROW / 2)" [class]="'ln lane-' + s.color" /> }
                @for (s of r.bottom; track $index) { <path [attr.d]="curve(s.from, ROW / 2, s.to, ROW)" [class]="'ln lane-' + s.color" /> }
                @if (r.parents.length > 1) {
                  <circle [attr.cx]="x(r.lane)" [attr.cy]="ROW / 2" r="4" [class]="'node node--merge lane-' + r.color" />
                } @else {
                  <circle [attr.cx]="x(r.lane)" [attr.cy]="ROW / 2" r="9" [class]="'node lane-' + r.color" />
                  <text [attr.x]="x(r.lane)" [attr.y]="ROW / 2 + 3" class="ini">{{ initials(r.author) }}</text>
                }
              </svg>
              <span class="c-msg">
                @if (r.guardian) { <span class="g-badge" title="Commit de Guardian">G</span> }
                <span class="ellipsis" [title]="r.subject">{{ r.subject }}</span>
              </span>
              <span class="c-author small ellipsis" [title]="r.email">{{ r.author }}</span>
              <span class="c-date small muted" [title]="r.date | date: 'medium'">{{ r.date | date: 'd MMM HH:mm' }}</span>
            </div>
          }
          @if (more()) { <button type="button" class="btn more" (click)="loadMore()">Cargar más commits</button> }
        </div>
      </section>

      <!-- Detalle -->
      <aside class="gk__detail" aria-live="polite">
        @if (selPr(); as p) {
          <header class="d-head">
            <span class="pr__dot pr__dot--{{ prTone(p) }}" aria-hidden="true"></span>
            <h2>#{{ p.number }} {{ p.title }}</h2>
          </header>
          <p class="mono small"><strong>{{ p.head }}</strong> → <strong>{{ p.base }}</strong> · {{ p.remote }} · por {{ p.author }}</p>
          <h3 class="d-sub">Flujo de aprobación</h3>
          <ol class="flow">
            @for (s of flow(p); track s.title; let i = $index) {
              <li class="flow__step is-{{ s.state }}">
                <span class="flow__n">{{ s.state === 'hecho' ? '✓' : i + 1 }}</span>
                <span><strong>{{ s.title }}</strong><span class="muted small">{{ s.detail }}</span></span>
              </li>
            }
          </ol>
          <div class="d-actions">
            <a class="btn btn-primary" [href]="p.url" target="_blank" rel="noopener"><app-icon name="external" [size]="14" /> Abrir en {{ p.provider === 'github' ? 'GitHub' : 'Gitea' }}</a>
            <button type="button" class="btn" (click)="showBranch(p)">Ver la rama en el gráfico</button>
            <button type="button" class="btn" [disabled]="busy()" (click)="checkoutPr(p)">Cambiar a esta rama</button>
          </div>
          <p class="muted small">La revisión y la fusión se hacen en {{ p.provider === 'github' ? 'GitHub' : 'Gitea' }}: Guardian te muestra en qué paso va y qué falta.</p>
        } @else if (detail(); as d) {
          <header class="d-head"><h2>{{ d.subject }}</h2></header>
          <p class="small"><span class="mono">{{ d.short }}</span> · {{ d.author }} · {{ d.date | date: 'medium' }}</p>
          @if (d.refs.length) { <p class="small">@for (ref of d.refs; track ref) { <span class="ref ref--local">{{ ref }}</span> }</p> }
          @if (d.body) { <pre class="body">{{ d.body }}</pre> }
          <h3 class="d-sub">{{ d.files.length }} archivo(s)</h3>
          <ul class="files">
            @for (f of d.files; track f.path) {
              <li><span class="st st--{{ f.status }}">{{ f.status }}</span> <span class="mono small ellipsis" [title]="f.path">{{ f.path }}</span> @if (f.added || f.removed) { <span class="small"><span class="plus">+{{ f.added ?? 0 }}</span> <span class="minus">−{{ f.removed ?? 0 }}</span></span> }</li>
            }
          </ul>
          <button type="button" class="btn" (click)="openHistory.emit(d.hash)">Ver el diff en Historial</button>
        } @else {
          <h2 class="d-title">Cómo llega un cambio a main</h2>
          <ol class="flow flow--legend">
            <li class="flow__step"><span class="flow__n">1</span><span><strong>Propuesta</strong><span class="muted small">La IA propone; Guardian la revisa con tus reglas. Arriba, en ámbar, lo que espera tu aprobación.</span></span></li>
            <li class="flow__step"><span class="flow__n">2</span><span><strong>Cambios y commit</strong><span class="muted small">Lo aplicado queda como «// WIP» hasta que haces commit.</span></span></li>
            <li class="flow__step"><span class="flow__n">3</span><span><strong>Rama y subida</strong><span class="muted small">Sube tu rama al remoto (↑ Subir).</span></span></li>
            <li class="flow__step"><span class="flow__n">4</span><span><strong>Pull request</strong><span class="muted small">Revisión de otra persona y comprobaciones (CI). Aquí ves en qué paso va cada uno.</span></span></li>
            <li class="flow__step"><span class="flow__n">5</span><span><strong>Fusión</strong><span class="muted small">Con revisión aprobada y comprobaciones en verde, se fusiona en main.</span></span></li>
          </ol>
          <p class="muted small">Elige un commit o un pull request para ver su detalle. Doble clic en una rama para cambiar a ella.</p>
        }
      </aside>
    </div>
  `,
  styles: `
    :host { display: block; min-height: 0; height: 100%; }
    .small { font-size: var(--font-xs); }
    .muted { color: var(--color-text-muted); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .gk { display: grid; grid-template-columns: 250px minmax(0, 1fr) 340px; height: 100%; min-height: 520px; border: 1px solid var(--color-border); border-radius: var(--radius-md); overflow: hidden; background: var(--color-surface); }
    @media (max-width: 1200px) { .gk { grid-template-columns: 220px minmax(0, 1fr); } .gk__detail { grid-column: 1 / -1; border-left: 0; border-top: 1px solid var(--color-border); max-height: 360px; } }
    .gk__side, .gk__detail { overflow: auto; min-height: 0; }
    .gk__side { border-right: 1px solid var(--color-border); background: var(--color-surface-alt); padding: var(--space-2); display: grid; align-content: start; gap: var(--space-1); }
    .gk__detail { border-left: 1px solid var(--color-border); padding: var(--space-3); display: grid; align-content: start; gap: var(--space-2); }
    .filter { display: flex; align-items: center; gap: var(--space-2); padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text-muted); }
    .filter input { flex: 1; min-width: 0; border: 0; background: none; color: var(--color-text); font: inherit; font-size: var(--font-sm); padding: var(--space-1) 0; outline: none; }
    .sec { display: grid; }
    .sec__head { display: flex; align-items: center; gap: var(--space-1); padding: var(--space-2) var(--space-1); border: 0; background: none; color: var(--color-text); font: inherit; font-size: var(--font-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; cursor: pointer; text-align: left; }
    .sec__n { margin-left: auto; color: var(--color-primary); font-weight: 600; }
    .rot { transform: rotate(90deg); }
    .item, .pr { display: flex; align-items: center; gap: var(--space-2); width: 100%; padding: var(--space-1) var(--space-2); border: 0; border-radius: var(--radius-sm); background: none; color: var(--color-text); font: inherit; font-size: var(--font-sm); text-align: left; cursor: pointer; min-width: 0; }
    .item:hover, .pr:hover { background: var(--color-surface); }
    .item.is-sel, .pr.is-sel { background: var(--color-primary-soft); }
    .item.is-current .item__name { font-weight: 700; }
    .item--group { font-weight: 600; }
    .item--sub { padding-left: var(--space-6); }
    .item__name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ico-sp { width: 12px; }
    .ab { font-size: var(--font-xs); padding: 0 var(--space-1); border-radius: var(--radius-full); }
    .ab--up { background: var(--color-success-soft); color: var(--color-success); }
    .ab--down { background: var(--color-warning-soft); color: var(--color-warning); }
    .pr { align-items: flex-start; }
    .pr__text { display: grid; min-width: 0; }
    .pr__title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pr__dot { width: 10px; height: 10px; border-radius: var(--radius-full); flex: none; margin-top: 5px; background: var(--color-text-muted); }
    .pr__dot--ok { background: var(--color-success); }
    .pr__dot--bad { background: var(--color-danger); }
    .pr__dot--wait { background: var(--color-warning); }
    .pr__dot--draft { background: var(--color-border); }
    .pad { padding: var(--space-1) var(--space-2); margin: 0; }
    .warn { color: var(--color-warning); }
    .gk__graph { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; min-width: 0; min-height: 0; }
    .cols, .row { display: grid; grid-template-columns: 160px auto minmax(0, 1fr) 120px 92px; align-items: center; gap: var(--space-2); padding: 0 var(--space-3); }
    .cols .c-graph { overflow: hidden; white-space: nowrap; }
    .cols { height: 30px; border-bottom: 1px solid var(--color-border); font-size: var(--font-xs); text-transform: uppercase; letter-spacing: 0.04em; color: var(--color-text-muted); }
    .rows { overflow: auto; min-height: 0; }
    .row { height: ${ROW}px; font-size: var(--font-sm); cursor: pointer; border-bottom: 1px solid var(--color-surface-alt); }
    .row:hover { background: var(--color-surface-alt); }
    .row.is-sel { background: var(--color-primary-soft); }
    .row.is-dim { opacity: 0.35; }
    .row:focus-visible { outline: 2px solid var(--color-primary); outline-offset: -2px; }
    .c-ref { display: flex; gap: var(--space-1); justify-content: flex-end; min-width: 0; overflow: hidden; }
    .c-msg { display: flex; align-items: center; gap: var(--space-2); min-width: 0; overflow: hidden; white-space: nowrap; }
    .c-msg > .muted { overflow: hidden; text-overflow: ellipsis; }
    .c-author, .c-date { min-width: 0; }
    .ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .ref { display: inline-flex; align-items: center; gap: 3px; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 1px var(--space-2); border-radius: var(--radius-sm); font-size: var(--font-xs); border: 1px solid var(--color-border); background: var(--color-surface-alt); }
    .ref--head { background: var(--color-primary); color: var(--color-primary-contrast); border-color: var(--color-primary); font-weight: 600; }
    .ref--local { background: var(--color-primary-soft); color: var(--color-primary-strong); border-color: var(--color-primary-soft); }
    .ref--remote { color: var(--color-info); }
    .ref--tag { background: var(--color-warning-soft); color: var(--color-warning); border-color: var(--color-warning-soft); }
    .ref--pr { background: var(--color-accent-soft); color: var(--color-accent); border-color: var(--color-accent-soft); }
    .ref--more { color: var(--color-text-muted); }
    .ln { fill: none; stroke-width: 2.5; }
    .node { stroke-width: 2.5; fill: var(--color-surface); }
    .node--merge { stroke-width: 2; }
    .node--wip { stroke: var(--color-text-muted); stroke-dasharray: 3 3; fill: none; }
    .node--await { stroke: var(--color-warning); fill: var(--color-warning-soft); }
    .dash { stroke: var(--color-text-muted); stroke-width: 2; stroke-dasharray: 3 3; }
    .ini { font-size: 8px; font-weight: 700; text-anchor: middle; fill: var(--color-text); pointer-events: none; }
    .lane-0 { stroke: var(--color-primary); }
    .lane-1 { stroke: var(--color-success); }
    .lane-2 { stroke: var(--color-warning); }
    .lane-3 { stroke: var(--color-accent); }
    .lane-4 { stroke: var(--color-info); }
    .lane-5 { stroke: var(--color-danger); }
    .lane-6 { stroke: var(--color-primary-strong); }
    .lane-7 { stroke: var(--color-text-muted); }
    .wip { font-family: var(--font-mono, monospace); color: var(--color-text-muted); }
    .chip { font-size: var(--font-xs); padding: 0 var(--space-2); border-radius: var(--radius-full); }
    .chip--add { background: var(--color-success-soft); color: var(--color-success); }
    .await { display: inline-flex; align-items: center; gap: var(--space-1); padding: 1px var(--space-2); border-radius: var(--radius-full); border: 1px solid var(--color-warning); color: var(--color-warning); font-size: var(--font-xs); white-space: nowrap; }
    .g-badge { font-size: var(--font-xs); padding: 0 var(--space-1); border-radius: 4px; background: var(--color-primary-soft); color: var(--color-primary); }
    .more { margin: var(--space-3) auto; display: block; }
    .d-head { display: flex; align-items: flex-start; gap: var(--space-2); }
    .d-head h2, .d-title { margin: 0; font-size: var(--font-base); line-height: 1.3; }
    .gk__detail .btn { font-size: var(--font-sm); }
    .d-sub { margin: var(--space-2) 0 0; font-size: var(--font-xs); text-transform: uppercase; letter-spacing: 0.04em; color: var(--color-text-muted); }
    .gk__detail p { margin: 0; }
    .d-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .flow { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .flow__step { display: flex; gap: var(--space-2); align-items: flex-start; font-size: var(--font-sm); }
    .flow__step > span:last-child { display: grid; gap: 2px; }
    .flow__n { display: grid; place-items: center; flex: none; width: 24px; height: 24px; border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); font-weight: 700; border: 2px solid var(--color-border); }
    .flow__step.is-hecho .flow__n { background: var(--color-success-soft); color: var(--color-success); border-color: var(--color-success); }
    .flow__step.is-actual .flow__n { background: var(--color-primary-soft); color: var(--color-primary); border-color: var(--color-primary); }
    .flow__step.is-bloqueado .flow__n { background: var(--color-warning-soft); color: var(--color-danger); border-color: var(--color-danger); }
    .body { margin: 0; padding: var(--space-2); border-radius: var(--radius-sm); background: var(--color-surface-alt); font-size: var(--font-xs); white-space: pre-wrap; }
    .files { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; max-height: 280px; overflow: auto; }
    .files li { display: flex; gap: var(--space-2); align-items: center; min-width: 0; }
    .st { font-size: var(--font-xs); font-weight: 700; width: 14px; text-align: center; }
    .st--A { color: var(--color-success); }
    .st--D { color: var(--color-danger); }
    .st--M, .st--R { color: var(--color-warning); }
    .plus { color: var(--color-success); }
    .minus { color: var(--color-danger); }
  `,
})
export class GitGraph {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  readonly status = input<GitStatusDto | undefined>(undefined);
  readonly busy = input(false);
  readonly act = output<GitActionDto>();
  readonly openChanges = output<void>();
  readonly openHistory = output<string>();

  protected readonly ROW = ROW;
  protected readonly graph = signal<GitGraphDto | undefined>(undefined);
  protected readonly prs = signal<GitPullRequestsDto | undefined>(undefined);
  protected readonly pending = signal<PendingProposalDto[]>([]);
  protected readonly loadError = signal('');
  protected readonly limit = signal(300);
  protected readonly filter = signal('');
  protected readonly closed = signal<Set<string>>(new Set());
  protected readonly selHash = signal<string | undefined>(undefined);
  protected readonly selPr = signal<GitPullRequestDto | undefined>(undefined);
  protected readonly detail = signal<GitCommitDetailDto | undefined>(undefined);
  /** Commits de la rama elegida (para atenuar el resto). */
  protected readonly highlight = signal<Set<string>>(new Set());

  protected readonly rows = computed(() => this.graph()?.rows ?? []);
  protected readonly more = computed(() => !!this.graph()?.more);
  protected readonly graphWidth = computed(() => Math.max(4, Math.min(14, Math.max(1, ...this.rows().map((r) => r.width))) + 1) * LANE);
  protected readonly headLane = computed(() => this.rows().find((r) => r.refs.some((x) => x.kind === 'head'))?.lane ?? 0);
  protected readonly wip = computed(() => new Set((this.status()?.changes ?? []).map((c) => c.path)).size);
  private readonly q = computed(() => this.filter().trim().toLowerCase());
  protected readonly locals = computed(() => (this.graph()?.branches ?? []).filter((b) => b.kind === 'local' && (!this.q() || b.name.toLowerCase().includes(this.q()))));
  protected readonly remotes = computed(() => {
    const by = new Map<string, GitBranchDto[]>();
    for (const b of this.graph()?.branches ?? []) {
      if (b.kind !== 'remote' || (this.q() && !b.name.toLowerCase().includes(this.q()))) continue;
      by.set(b.remote ?? '?', [...(by.get(b.remote ?? '?') ?? []), b]);
    }
    return [...by.entries()].map(([remote, items]) => ({ remote, items }));
  });
  protected readonly remoteCount = computed(() => this.remotes().reduce((n, g) => n + g.items.length, 0));
  protected readonly filteredPrs = computed(() => (this.prs()?.prs ?? []).filter((p) => !this.q() || `${p.number} ${p.title} ${p.head}`.toLowerCase().includes(this.q())));
  /** Pull requests cuya rama apunta a cada commit. */
  private readonly prByHash = computed(() => {
    const m = new Map<string, GitPullRequestDto[]>();
    for (const p of this.prs()?.prs ?? []) if (p.headSha) m.set(p.headSha, [...(m.get(p.headSha) ?? []), p]);
    return m;
  });

  constructor() {
    // Se recarga cuando cambia el estado de git (commit, push, cambio de rama…).
    effect(() => {
      this.status();
      this.limit();
      untracked(() => void this.load());
    });
    effect(() => {
      this.client.projectVersion();
      untracked(() => void this.loadPrs());
    });
  }

  private async load(): Promise<void> {
    try {
      const [g, pend] = await Promise.all([this.client.git.graph(this.limit()), this.client.listPending().catch(() => [])]);
      this.graph.set(g);
      this.pending.set(pend.filter((p) => p.status === 'pending'));
      this.loadError.set('');
    } catch (e) {
      this.loadError.set(`No se pudo leer el historial: ${message(e)}`);
    }
  }

  private async loadPrs(): Promise<void> {
    try {
      this.prs.set(await this.client.git.prs());
    } catch (e) {
      this.prs.set({ prs: [], errors: [{ remote: 'git', message: message(e) }] });
    }
  }

  protected loadMore(): void {
    this.limit.update((n) => Math.min(n + 300, 3000));
  }

  protected x(lane: number): number {
    return lane * LANE + LANE / 2 + 2;
  }
  protected curve(from: number, y1: number, to: number, y2: number): string {
    const x1 = this.x(from);
    const x2 = this.x(to);
    if (x1 === x2) return `M${x1} ${y1}L${x2} ${y2}`;
    const ym = (y1 + y2) / 2;
    return `M${x1} ${y1}C${x1} ${ym} ${x2} ${ym} ${x2} ${y2}`;
  }
  protected initials(name: string): string {
    const p = name.trim().split(/\s+/);
    return ((p[0]?.[0] ?? '?') + (p.length > 1 ? (p[p.length - 1]?.[0] ?? '') : '')).toUpperCase();
  }
  protected refNames(r: GitGraphRowDto): string {
    return r.refs.map((x) => x.name).join(', ');
  }
  protected prsAt(r: GitGraphRowDto): GitPullRequestDto[] {
    return this.prByHash().get(r.hash) ?? [];
  }
  protected titleOf(p: PendingProposalDto): string {
    return (p.proposal.plan.split('\n')[0] ?? p.task).slice(0, 120);
  }
  protected toggle(key: string): void {
    const next = new Set(this.closed());
    next.has(key) ? next.delete(key) : next.add(key);
    this.closed.set(next);
  }

  protected async selectCommit(r: GitGraphRowDto): Promise<void> {
    this.selPr.set(undefined);
    this.highlight.set(new Set());
    this.selHash.set(r.hash);
    this.detail.set(undefined);
    try {
      const d = await this.client.git.show(r.hash);
      if (this.selHash() === r.hash) this.detail.set(d);
    } catch {
      /* el detalle es opcional */
    }
  }

  protected goTo(hash: string): void {
    const r = this.rows().find((x) => x.hash === hash);
    if (!r) return;
    void this.selectCommit(r);
    queueMicrotask(() => document.querySelector(`.row[data-hash="${hash}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }

  protected selectPr(p: GitPullRequestDto): void {
    this.selPr.set(p);
    this.selHash.set(p.headSha);
    this.highlight.set(new Set());
  }

  /** Atenúa todo menos la historia de la rama del pull request (hasta su base). */
  protected showBranch(p: GitPullRequestDto): void {
    const rows = this.rows();
    const byHash = new Map(rows.map((r) => [r.hash, r]));
    const baseRef = rows.find((r) => r.refs.some((x) => x.name === p.base || x.name.endsWith(`/${p.base}`)));
    const stop = new Set<string>();
    // Lo que ya está en la base no es de la rama.
    const walk = (h: string | undefined, into: Set<string>, limit: number) => {
      const stack = h ? [h] : [];
      while (stack.length && into.size < limit) {
        const cur = stack.pop()!;
        if (into.has(cur) || !byHash.has(cur)) continue;
        into.add(cur);
        stack.push(...byHash.get(cur)!.parents);
      }
    };
    walk(baseRef?.hash, stop, 5000);
    const mine = new Set<string>();
    const stack = p.headSha ? [p.headSha] : [];
    while (stack.length) {
      const cur = stack.pop()!;
      if (mine.has(cur) || stop.has(cur) || !byHash.has(cur)) continue;
      mine.add(cur);
      stack.push(...byHash.get(cur)!.parents);
    }
    this.highlight.set(mine);
    if (p.headSha) queueMicrotask(() => document.querySelector(`.row[data-hash="${p.headSha}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }

  protected prTone(p: GitPullRequestDto): string {
    if (p.draft) return 'draft';
    if (p.review === 'cambios' || p.checks === 'mal' || p.mergeable === false) return 'bad';
    if (p.review === 'aprobada' && (p.checks === 'bien' || p.checks === 'ninguna')) return 'ok';
    return 'wait';
  }

  /** El camino de un pull request hasta main, con lo que falta en cada paso. */
  protected flow(p: GitPullRequestDto): FlowStep[] {
    const where = p.provider === 'github' ? 'GitHub' : 'Gitea';
    const reviewed = p.review === 'aprobada';
    const checksOk = p.checks === 'bien' || p.checks === 'ninguna';
    const ready = !p.draft && reviewed && checksOk && p.mergeable !== false;
    return [
      { title: 'Abierto', state: p.draft ? 'actual' : 'hecho', detail: p.draft ? 'Es un borrador: márcalo «listo para revisión» cuando termines.' : `${p.head} quiere entrar en ${p.base}.` },
      {
        title: 'Revisión',
        state: p.draft ? 'pendiente' : reviewed ? 'hecho' : p.review === 'cambios' ? 'bloqueado' : 'actual',
        detail: reviewed ? 'Aprobado por quien revisa.' : p.review === 'cambios' ? 'Pidieron cambios: corrige en la rama y vuelve a subir.' : 'Esperando que alguien lo revise y lo apruebe.',
      },
      {
        title: 'Comprobaciones (CI)',
        state: p.checks === 'bien' ? 'hecho' : p.checks === 'mal' ? 'bloqueado' : p.checks === 'en-curso' ? 'actual' : 'hecho',
        detail: p.checks === 'bien' ? 'Todas en verde.' : p.checks === 'mal' ? 'Alguna falló: ábrelo para ver cuál.' : p.checks === 'en-curso' ? 'Corriendo…' : 'Este repositorio no tiene comprobaciones.',
      },
      {
        title: 'Sin conflictos',
        state: p.mergeable === false ? 'bloqueado' : p.mergeable === true ? 'hecho' : 'pendiente',
        detail: p.mergeable === false ? `Choca con ${p.base}: trae ${p.base} a tu rama y resuelve los conflictos.` : p.mergeable === true ? `Se puede fusionar con ${p.base}.` : 'Aún no se sabe.',
      },
      { title: 'Fusionar', state: ready ? 'actual' : 'pendiente', detail: ready ? `Listo: fusiónalo en ${where}.` : 'Cuando los pasos anteriores estén en verde.' },
    ];
  }

  protected checkout(b: GitBranchDto): void {
    if (b.current) return;
    this.act.emit({ kind: 'checkout', branch: b.name, remote: b.kind === 'remote' });
  }
  protected checkoutPr(p: GitPullRequestDto): void {
    const local = this.graph()?.branches.find((b) => b.kind === 'local' && b.name === p.head);
    this.act.emit(local ? { kind: 'checkout', branch: p.head } : { kind: 'checkout', branch: `${p.remote}/${p.head}`, remote: true });
  }
  protected openProposal(p: PendingProposalDto): void {
    void this.router.navigate(['/propuestas', p.taskId]);
  }
}
