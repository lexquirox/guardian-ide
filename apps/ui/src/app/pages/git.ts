import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import type { DiagnosticDto, GitActionDto, GitActionResultDto, GitCommitDetailDto, GitCommitDto, GitDiffDto, GitDiffLineDto, GitFileChangeDto, GitStatusDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { TerminalSession } from '../core/terminal-session';
import { Router } from '@angular/router';
import { Icon } from '../shared/icon';
import { FileIcon } from '../shared/file-icon';
import { GitGraph } from '../shared/git-graph';

type Tab = 'cambios' | 'historial';
type View = 'unificado' | 'lado';

const STATUS: Record<GitFileChangeDto['status'], { label: string; tone: string }> = {
  A: { label: 'Agregado', tone: 'add' },
  M: { label: 'Modificado', tone: 'mod' },
  D: { label: 'Eliminado', tone: 'del' },
  R: { label: 'Renombrado', tone: 'mod' },
  U: { label: 'En conflicto', tone: 'del' },
  '?': { label: 'Nuevo sin seguimiento', tone: 'add' },
};

/** Fila del diff lado a lado: izquierda (antes) y derecha (después). */
interface SplitRow {
  left?: GitDiffLineDto;
  right?: GitDiffLineDto;
}

function message(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

/** Clave única de un cambio (el mismo archivo puede estar preparado y sin preparar). */
const keyOf = (c: GitFileChangeDto) => `${c.staged ? 'S' : 'W'}:${c.path}`;

/**
 * Git del proyecto, como el panel de Git de WebStorm: cambios locales con su diff,
 * historial con el detalle de cada commit y la revisión de Guardian de cada archivo.
 * Leer no cambia nada; commit, push, pull y conectar GitHub piden tu permiso.
 */
@Component({
  selector: 'app-git',
  imports: [Icon, FileIcon, DatePipe, GitGraph],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!client.isDesktop) {
      <section class="card empty">
        <app-icon name="git" [size]="28" />
        <h1>Git</h1>
        <p class="muted">Ver cambios, commits y diffs está disponible en la app de escritorio.</p>
      </section>
    } @else if (elsewhere() && !detached()) {
      <section class="card empty">
        <app-icon name="git" [size]="28" />
        <h1>Git está en otra ventana</h1>
        <p class="muted">Lo desacoplaste para revisarlo aparte. Al cerrar esa ventana, vuelve aquí.</p>
        <div class="row-center">
          <button type="button" class="btn btn-primary" (click)="client.detachWindow('git')">Ir a la ventana</button>
          <button type="button" class="btn" (click)="dock()">Traer de vuelta</button>
        </div>
      </section>
    } @else {
      <section class="git" [class.is-window]="detached()">
        <header class="top">
          <span class="branch" title="Rama actual">
            <app-icon name="git" [size]="16" />
            <strong>{{ st()?.branch ?? (st()?.repo ? 'sin rama' : 'sin repositorio') }}</strong>
            @if (st()?.upstream) { <span class="muted mono small">→ {{ st()!.upstream }}</span> }
          </span>
          @if (st()?.ahead) { <span class="pill pill--up" title="Commits tuyos sin subir">↑ {{ st()!.ahead }}</span> }
          @if (st()?.behind) { <span class="pill pill--down" title="Commits del remoto que no tienes">↓ {{ st()!.behind }}</span> }
          @if (github(); as gh) {
            <a class="remote" [href]="'https://github.com/' + gh" target="_blank" rel="noopener" title="Abrir en GitHub"><app-icon name="external" [size]="12" /> {{ gh }}</a>
          } @else if (st()?.remotes?.length) {
            <span class="remote muted">{{ st()!.remotes[0]!.url }}</span>
          }
          <span class="spacer"></span>
          @if (st()?.repo) {
            <div class="seg" role="group" aria-label="Vista de Git">
              <button type="button" [class.is-on]="mode() === 'grafico'" (click)="mode.set('grafico')" title="Ramas, gráfico de commits y pull requests">Gráfico</button>
              <button type="button" [class.is-on]="mode() === 'lista'" (click)="mode.set('lista')" title="Cambios para el commit e historial con diff">Cambios @if (files().length) { <span class="count">{{ files().length }}</span> }</button>
            </div>
            <button type="button" class="tool" [disabled]="busy()" (click)="act({ kind: 'fetch' })" title="Buscar cambios en el remoto (git fetch)"><app-icon name="refresh" [size]="14" /> Buscar</button>
            <button type="button" class="tool" [disabled]="busy() || !st()?.remotes?.length" (click)="act({ kind: 'pull' })" title="Traer cambios (git pull --ff-only)">↓ Traer</button>
            @if (pushChoices().length) {
              <span class="pushwrap">
                <button type="button" class="tool tool--primary" [disabled]="busy()" (click)="pushMenu.set(!pushMenu())" [attr.aria-expanded]="pushMenu()" title="Elige a dónde subir">↑ Subir… </button>
                @if (pushMenu()) {
                  <div class="pushmenu" role="menu">
                    @if (!st()?.upstream) { <p class="muted small">Esta rama no sigue a ningún remoto: elige a dónde va.</p> }
                    @for (c of pushChoices(); track c.label) {
                      <button type="button" role="menuitem" (click)="act(c.action)"><strong>{{ c.label }}</strong><span class="muted small mono">{{ c.hint }}</span></button>
                    }
                    @if (st()?.upstream) { <button type="button" role="menuitem" (click)="act({ kind: 'push' })"><strong>Subir {{ st()?.branch }}</strong><span class="muted small mono">git push → {{ st()?.upstream }}</span></button> }
                  </div>
                }
              </span>
            } @else {
              <button type="button" class="tool tool--primary" [disabled]="busy() || !st()?.remotes?.length" (click)="act({ kind: 'push' })" title="Subir tus commits (git push)">↑ Subir @if (st()?.ahead) { ({{ st()!.ahead }}) }</button>
            }
          }
          <button type="button" class="icon-btn" (click)="refresh()" title="Recargar" aria-label="Recargar"><app-icon name="refresh" [size]="16" /></button>
          @if (detached()) {
            <button type="button" class="icon-btn" (click)="dock()" title="Acoplar a la ventana principal" aria-label="Acoplar"><app-icon name="collapse" [size]="16" /></button>
          } @else {
            <button type="button" class="icon-btn" (click)="detach()" title="Desacoplar: ver Git en su propia ventana" aria-label="Desacoplar Git"><app-icon name="detach" [size]="16" /></button>
          }
        </header>

        @if (notice(); as n) {
          <p class="notice" [class.notice--bad]="!n.ok" role="status">
            <app-icon [name]="n.ok ? 'check' : 'alert'" [size]="14" />
            <span class="notice__text">{{ n.text }}</span>
            @if (n.login) { <button type="button" class="link" (click)="openLogin()">Iniciar sesión en GitHub</button> }
            @if (n.fix; as f) {
              <span class="notice__fix">
                <span class="muted">{{ f.detail }}</span>
                <button type="button" class="btn btn-primary btn-sm" [disabled]="busy()" (click)="act(f.action)">{{ f.label }}</button>
              </span>
            }
            <button type="button" class="link" (click)="notice.set(undefined)" aria-label="Cerrar aviso">✕</button>
          </p>
        }

        @if (st() && !st()!.repo) {
          <section class="card empty">
            <app-icon name="git" [size]="28" />
            <h1>Este proyecto todavía no usa git</h1>
            <p class="muted">Con git tienes el historial de cada cambio y puedes subirlo a GitHub. Guardian crea el repositorio con tu permiso (git init).</p>
            <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="act({ kind: 'init' })">Crear repositorio</button>
          </section>
        } @else if (st()) {
          @if (!st()!.remotes.length) {
            <form class="connect" (submit)="$event.preventDefault(); connect()">
              <app-icon name="globe" [size]="16" />
              <div class="connect__text">
                <strong>Conecta GitHub</strong>
                <span class="muted small">Crea el repositorio en <a href="https://github.com/new" target="_blank" rel="noopener">github.com/new</a> (sin README) y pega aquí su URL. Para subir, inicia sesión una vez con <button type="button" class="link" (click)="openLogin()">gh auth login</button>.</span>
              </div>
              <input class="input mono" [value]="remoteUrl()" (input)="remoteUrl.set($any($event.target).value)" placeholder="https://github.com/usuario/repositorio.git" aria-label="URL del repositorio de GitHub" />
              <button type="submit" class="btn btn-primary" [disabled]="busy() || !remoteUrl().trim()">Conectar</button>
            </form>
          }

          @if (mode() === 'grafico') {
            <div class="graphwrap">
              <app-git-graph [status]="st()" [busy]="busy()" (act)="act($event)" (openChanges)="mode.set('lista'); tab.set('cambios')" (openHistory)="openCommit($event)" />
            </div>
          } @else {
          <div class="body">
            <aside class="side">
              <div class="tabs" role="tablist">
                <button type="button" role="tab" [attr.aria-selected]="tab() === 'cambios'" [class.is-on]="tab() === 'cambios'" (click)="tab.set('cambios')">Cambios <span class="count">{{ files().length }}</span></button>
                <button type="button" role="tab" [attr.aria-selected]="tab() === 'historial'" [class.is-on]="tab() === 'historial'" (click)="openHistory()">Historial</button>
              </div>

              @if (tab() === 'cambios') {
                @if (st()?.guardian; as gd) {
                  @if (gd.tracked.length) {
                    <div class="gd" role="status">
                      <span><strong>.guardian está en git.</strong> Son datos de Guardian (auditoría, cadenas, respaldos): no deberían ir en tus commits.</span>
                      <button type="button" class="gd__btn" [disabled]="busy()" (click)="act({ kind: 'untrack-guardian' })">Sacarla de git</button>
                    </div>
                  } @else if (gd.hidden) {
                    <p class="muted small pad">{{ gd.hidden }} cambio(s) de .guardian ocultos: los datos de Guardian no van en git.</p>
                  }
                }
                @if (prefix()) {
                  <div class="seg scope" role="group" aria-label="Qué cambios ver">
                    <button type="button" [class.is-on]="scope() === 'proyecto'" (click)="scope.set('proyecto')" [title]="prefix()">Este proyecto</button>
                    <button type="button" [class.is-on]="scope() === 'todo'" (click)="scope.set('todo')">Todo el repositorio @if (outside()) { <span class="count">+{{ outside() }}</span> }</button>
                  </div>
                  @if (scope() === 'proyecto') { <p class="muted small pad">Viendo <span class="mono">{{ prefix() }}</span>. El repositorio es más grande: {{ outside() }} cambio(s) fuera de esta carpeta.</p> }
                }
                @if (st()?.generated?.length) {
                  <div class="gd" role="status">
                    <span><strong>Carpetas generadas sin ignorar:</strong> @for (g of st()!.generated!.slice(0, 4); track g.dir) { <span class="mono small">{{ g.dir }} ({{ g.files }})</span> } No van en git y no se marcan para el commit.</span>
                    <button type="button" class="gd__btn" [disabled]="busy()" (click)="act({ kind: 'ignore', dirs: st()!.generated!.map((g) => g.dir) })">Ignorarlas</button>
                  </div>
                }
                @if (st()?.applied?.length) {
                  <div class="gd gd--info" role="status">
                    <span><strong>Guardian aplicó {{ st()!.applied!.length }} propuesta(s) sin commit</strong> ({{ appliedBy().size }} archivo(s), marcados con «G»).</span>
                    <button type="button" class="gd__btn" [disabled]="busy()" (click)="pickApplied()">Elegir solo esos</button>
                  </div>
                }
                @if (!files().length) {
                  <p class="muted pad">No hay cambios{{ scope() === 'proyecto' && prefix() ? ' en este proyecto' : '' }}: todo está en el último commit.</p>
                } @else {
                  <label class="all">
                    <input type="checkbox" [checked]="allChecked()" [indeterminate]="someChecked() && !allChecked()" (change)="checkAll($any($event.target).checked)" />
                    <span>{{ checkedCount() }} de {{ files().length }} para el commit @if (hiddenChecked()) { <span class="muted">(+{{ hiddenChecked() }} fuera de la vista)</span> }</span>
                  </label>
                  <ul class="list" role="listbox" aria-label="Archivos cambiados">
                    @for (g of groups(); track g.dir) {
                      <li class="grp">
                        <div class="grp__head">
                          <input type="checkbox" [checked]="groupChecked(g.items) === g.items.length" [indeterminate]="groupChecked(g.items) > 0 && groupChecked(g.items) < g.items.length" (change)="toggleGroup(g.items, $any($event.target).checked)" [attr.aria-label]="'Incluir la carpeta ' + g.dir" />
                          <button type="button" class="grp__name" (click)="toggleCollapse(g.items.length > 150 ? '+' + g.dir : g.dir)" [attr.aria-expanded]="isOpen(g)">
                            <app-icon name="folder" [size]="13" /> {{ g.dir }} <span class="muted small">{{ groupChecked(g.items) }}/{{ g.items.length }}</span>
                            @if (g.generated) { <span class="tag tag--warn">generada</span> }
                          </button>
                        </div>
                      </li>
                      @if (isOpen(g)) {
                        @for (c of g.items; track key(c)) {
                          <li>
                            <div class="file" [class.is-sel]="selKey() === key(c)" (click)="selectChange(c)">
                              <input type="checkbox" [checked]="checked().has(c.path)" (click)="$event.stopPropagation()" (change)="toggle(c.path, $any($event.target).checked)" [attr.aria-label]="'Incluir ' + c.path" />
                              <app-file-icon [path]="c.path" />
                              <span class="file__name" [title]="c.path">{{ base(c.path) }}<span class="muted small"> {{ dir(c.path) }}</span></span>
                              @if (appliedBy().get(c.path); as t) { <span class="tag tag--guardian" [title]="'Aplicado por Guardian sin commit: ' + t">G</span> }
                              <span class="st st--{{ tone(c) }}" [title]="label(c) + (c.staged ? ' · preparado' : '')">{{ c.status === '?' ? 'N' : c.status }}</span>
                              @if (c.added || c.removed) { <span class="nums"><span class="plus">+{{ c.added ?? 0 }}</span> <span class="minus">−{{ c.removed ?? 0 }}</span></span> }
                            </div>
                          </li>
                        }
                      } @else if (g.items.length > 150) {
                        <li><button type="button" class="link pad small" (click)="toggleCollapse('+' + g.dir)">Mostrar {{ g.items.length }} archivos</button></li>
                      }
                    }
                  </ul>
                  <form class="commit" (submit)="$event.preventDefault(); commit(false)">
                    <textarea class="input" rows="3" [value]="msg()" (input)="msg.set($any($event.target).value)" placeholder="Mensaje del commit: qué cambia y por qué" aria-label="Mensaje del commit"></textarea>
                    <div class="row">
                      <button type="submit" class="btn btn-primary" [disabled]="busy() || !msg().trim() || !checkedCount()">Commit</button>
                      <button type="button" class="btn" [disabled]="busy() || !msg().trim() || !checkedCount() || !st()!.remotes.length" (click)="commit(true)">Commit y subir</button>
                    </div>
                  </form>
                }
              } @else {
                <input class="input search" [value]="search()" (input)="onSearch($any($event.target).value)" placeholder="Buscar en los mensajes…" aria-label="Buscar commits" />
                <ul class="list" aria-label="Commits">
                  @for (c of commits(); track c.hash) {
                    <li>
                      <button type="button" class="commit-row" [class.is-sel]="commit_()?.hash === c.hash" (click)="selectCommit(c)">
                        <span class="commit-row__subject">
                          @if (c.guardian) { <span class="tag tag--guardian" title="Cambio aplicado con Guardian">Guardian</span> }
                          {{ c.subject }}
                        </span>
                        <span class="muted small">{{ c.author }} · {{ c.date | date: 'd MMM y, HH:mm' }} · <span class="mono">{{ c.short }}</span></span>
                        @if (c.refs.length) { <span class="refs">@for (r of c.refs; track r) { <span class="ref">{{ r }}</span> }</span> }
                      </button>
                    </li>
                  } @empty {
                    <li class="muted pad">{{ loadingLog() ? 'Cargando…' : 'Sin commits.' }}</li>
                  }
                  @if (moreCommits()) { <li><button type="button" class="link pad" (click)="loadMore()">Ver más</button></li> }
                </ul>
              }
            </aside>

            <section class="main">
              @if (tab() === 'historial' && commit_(); as d) {
                <header class="detail">
                  <h2>{{ d.subject }}</h2>
                  @if (d.body) { <pre class="body-text">{{ d.body }}</pre> }
                  <p class="muted small">
                    {{ d.author }} &lt;{{ d.email }}&gt; · {{ d.date | date: 'd MMM y, HH:mm' }} ·
                    <button type="button" class="link mono" (click)="copy(d.hash)" title="Copiar el hash completo">{{ d.short }}</button>
                    @if (github(); as gh) { · <a [href]="'https://github.com/' + gh + '/commit/' + d.hash" target="_blank" rel="noopener">Ver en GitHub</a> }
                  </p>
                  <div class="chips">
                    @for (f of d.files; track f.path) {
                      <button type="button" class="chip" [class.is-sel]="diffPath() === f.path" (click)="selectCommitFile(d, f)" [title]="f.from ? f.from + ' → ' + f.path : f.path">
                        <span class="st st--{{ tone(f) }}">{{ f.status }}</span> {{ base(f.path) }}
                        @if (f.added || f.removed) { <span class="nums"><span class="plus">+{{ f.added ?? 0 }}</span> <span class="minus">−{{ f.removed ?? 0 }}</span></span> }
                      </button>
                    }
                  </div>
                </header>
              }

              @if (diff(); as df) {
                <div class="diffbar">
                  <app-file-icon [path]="df.path" />
                  <span class="mono small path">{{ df.from ? df.from + ' → ' : '' }}{{ df.path }}</span>
                  <span class="nums"><span class="plus">+{{ df.added }}</span> <span class="minus">−{{ df.removed }}</span></span>
                  <span class="spacer"></span>
                  @if (canOpen()) { <button type="button" class="tool" (click)="openInEditor()" title="Abrir el archivo en el editor de Guardian"><app-icon name="files" [size]="14" /> Abrir</button> }
                  <div class="seg" role="group" aria-label="Vista del diff">
                    <button type="button" [class.is-on]="view() === 'unificado'" (click)="view.set('unificado')">Unificado</button>
                    <button type="button" [class.is-on]="view() === 'lado'" (click)="view.set('lado')">Lado a lado</button>
                  </div>
                </div>

                <div class="review" [class.review--bad]="review()?.length" role="status">
                  @if (review() === undefined) {
                    <span class="muted small">Guardian revisando el archivo…</span>
                  } @else if (review() === null) {
                    <span class="muted small">Sin revisión de Guardian (archivo eliminado, binario o fuera del proyecto).</span>
                  } @else if (!review()!.length) {
                    <span class="ok small"><app-icon name="check" [size]="13" /> Guardian: sin problemas en este archivo.</span>
                  } @else {
                    <strong class="small"><app-icon name="shield" [size]="13" /> Guardian encontró {{ review()!.length }} {{ review()!.length === 1 ? 'aviso' : 'avisos' }}:</strong>
                    <ul>
                      @for (d of review(); track $index) { <li class="small">{{ d.message }}@if (d.line) { <span class="muted"> · línea {{ d.line }}</span> }</li> }
                    </ul>
                  }
                </div>

                @if (df.binary) {
                  <p class="muted pad">Archivo binario: no se muestra el diff.</p>
                } @else if (!df.hunks.length) {
                  <p class="muted pad">Sin diferencias de contenido (puede ser solo un cambio de permisos o de nombre).</p>
                } @else if (view() === 'unificado') {
                  <div class="diff" role="table" aria-label="Diff unificado">
                    @for (h of df.hunks; track $index) {
                      <div class="hunk mono">{{ h.header }}</div>
                      @for (l of h.lines; track $index) {
                        <div class="ln ln--{{ l.kind }} mono" role="row">
                          <span class="no">{{ l.oldNo ?? '' }}</span><span class="no">{{ l.newNo ?? '' }}</span><span class="mark">{{ l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' ' }}</span><span class="code">{{ l.text }}</span>
                        </div>
                      }
                    }
                  </div>
                } @else {
                  <div class="diff diff--split" role="table" aria-label="Diff lado a lado">
                    @for (h of splitHunks(); track $index) {
                      <div class="hunk mono span2">{{ h.header }}</div>
                      @for (r of h.rows; track $index) {
                        <div class="ln mono" [class]="'ln mono ln--' + (r.left?.kind === 'del' ? 'del' : r.left ? 'ctx' : 'empty')"><span class="no">{{ r.left?.oldNo ?? '' }}</span><span class="code">{{ r.left?.text ?? '' }}</span></div>
                        <div class="ln mono" [class]="'ln mono ln--' + (r.right?.kind === 'add' ? 'add' : r.right ? 'ctx' : 'empty')"><span class="no">{{ r.right?.newNo ?? '' }}</span><span class="code">{{ r.right?.text ?? '' }}</span></div>
                      }
                    }
                  </div>
                }
                @if (df.truncated) { <p class="muted small pad">El diff es muy grande: se muestran las primeras líneas. Ábrelo en el editor para verlo completo.</p> }
              } @else if (loadingDiff()) {
                <p class="muted pad">Cargando diff…</p>
              } @else {
                <div class="placeholder">
                  <app-icon name="git" [size]="32" />
                  <p><strong>{{ tab() === 'cambios' ? 'Elige un archivo para ver qué cambió' : 'Elige un commit para ver su detalle' }}</strong></p>
                  <p class="muted small">Verás el diff línea por línea y la revisión de Guardian (secretos, rutas protegidas, diseño y endpoints sin prueba).</p>
                </div>
              }
            </section>
          </div>
          }
        } @else {
          <p class="muted pad">{{ loadError() || 'Cargando git…' }}</p>
        }
      </section>
    }
  `,
  styles: `
    .scope { margin: var(--space-2) var(--space-3) 0; }
    .gd--info { border-color: var(--color-primary); background: var(--color-primary-soft); }
    .grp__head { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-1) var(--space-3); background: var(--color-surface-alt); position: sticky; top: 0; z-index: 1; }
    .grp__name { display: inline-flex; align-items: center; gap: var(--space-1); border: 0; background: none; color: var(--color-text); font: inherit; font-size: var(--font-xs); font-weight: 600; cursor: pointer; padding: 0; min-width: 0; }
    .tag--warn { background: var(--color-warning-soft); color: var(--color-warning); }
    .pushwrap { position: relative; }
    .pushmenu { position: absolute; right: 0; top: calc(100% + var(--space-1)); z-index: 20; display: grid; gap: var(--space-1); min-width: 300px; padding: var(--space-2); border-radius: var(--radius-md); border: 1px solid var(--color-border); background: var(--color-surface); box-shadow: var(--shadow-lg); }
    .pushmenu p { margin: 0 var(--space-2) var(--space-1); }
    .pushmenu button { display: grid; gap: 2px; text-align: left; padding: var(--space-2); border: 0; border-radius: var(--radius-sm); background: none; color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .pushmenu button:hover { background: var(--color-surface-alt); }
    .gd { display: grid; gap: var(--space-2); margin: var(--space-2); padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-warning-soft); font-size: var(--font-xs); }
    .gd__btn { justify-self: start; min-height: 28px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    :host { display: block; flex: 1; height: 100%; min-height: 0; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .small { font-size: var(--font-xs); }
    .pad { padding: var(--space-4); }
    .spacer { flex: 1; }
    .row, .row-center { display: flex; gap: var(--space-2); flex-wrap: wrap; }
    .row-center { justify-content: center; }
    .empty { max-width: 34rem; margin: var(--space-8) auto; display: grid; gap: var(--space-3); justify-items: center; text-align: center; }
    .git { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--color-surface); }
    .git.is-window { height: 100dvh; }
    .top { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; padding: var(--space-2) var(--space-4); border-bottom: 1px solid var(--color-border); }
    .branch { display: inline-flex; align-items: center; gap: var(--space-2); }
    .pill { font-size: var(--font-xs); padding: 2px var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); }
    .pill--up { color: var(--color-primary); background: var(--color-primary-soft); }
    .pill--down { color: var(--color-warning); background: var(--color-warning-soft); }
    .remote { display: inline-flex; align-items: center; gap: var(--space-1); font-size: var(--font-sm); color: var(--color-primary); text-decoration: none; }
    .tool { display: inline-flex; align-items: center; gap: var(--space-1); padding: var(--space-1) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .tool:disabled { opacity: 0.5; cursor: default; }
    .tool--primary { background: var(--color-primary); border-color: var(--color-primary); color: var(--color-primary-contrast); }
    .icon-btn { display: inline-grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: var(--radius-sm); background: none; color: var(--color-text-muted); cursor: pointer; }
    .icon-btn:hover { background: var(--color-surface-alt); color: var(--color-text); }
    .link { border: 0; background: none; padding: 0; color: var(--color-primary); font: inherit; cursor: pointer; }
    .notice { display: flex; align-items: center; gap: var(--space-2); margin: 0; padding: var(--space-2) var(--space-4); background: var(--color-success-soft); color: var(--color-text); font-size: var(--font-sm); }
    .notice--bad { background: var(--color-warning-soft); }
    .notice__text { flex: 1; white-space: pre-wrap; max-height: 30vh; overflow: auto; }
    .notice:has(.notice__fix) { flex-wrap: wrap; }
    .notice__fix { flex-basis: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); padding-top: var(--space-2); border-top: 1px solid var(--color-border); }
    .notice__fix .muted { flex: 1; min-width: 240px; }
    .connect { display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap; padding: var(--space-3) var(--space-4); border-bottom: 1px solid var(--color-border); background: var(--color-info-soft); }
    .connect__text { display: grid; gap: 2px; flex: 1 1 18rem; }
    .connect .input { flex: 1 1 20rem; }
    .input { padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); }
    textarea.input { resize: vertical; min-height: 64px; width: 100%; box-sizing: border-box; }
    .graphwrap { flex: 1; min-height: 0; padding: var(--space-2); }
    .body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(260px, 340px) 1fr; }
    .side { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--color-border); background: var(--color-surface-alt); }
    .tabs { display: flex; gap: var(--space-1); padding: var(--space-2); border-bottom: 1px solid var(--color-border); }
    .tabs button { flex: 1; padding: var(--space-2); border: 0; border-radius: var(--radius-sm); background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .tabs button.is-on { background: var(--color-surface); color: var(--color-text); font-weight: 600; }
    .count { margin-left: var(--space-1); color: var(--color-text-muted); }
    .all { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); font-size: var(--font-xs); color: var(--color-text-muted); }
    .list { list-style: none; margin: 0; padding: 0 var(--space-1); overflow: auto; flex: 1; min-height: 0; }
    .file { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-1) var(--space-2); border-radius: var(--radius-sm); cursor: pointer; font-size: var(--font-sm); }
    .file:hover { background: var(--color-surface); }
    input[type='checkbox'] { flex: none; width: 16px; height: 16px; min-height: 0; margin: 0; padding: 0; accent-color: var(--color-primary); }
    .file.is-sel { background: var(--color-primary-soft); }
    .file__name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .st { display: inline-grid; place-items: center; min-width: 18px; height: 18px; border-radius: 4px; font-size: var(--font-xs); font-weight: 700; }
    .st--add { color: var(--color-success); background: var(--color-success-soft); }
    .st--mod { color: var(--color-info); background: var(--color-info-soft); }
    .st--del { color: var(--color-danger); background: color-mix(in srgb, var(--color-danger) 14%, transparent); }
    .nums { font-size: var(--font-xs); white-space: nowrap; }
    .plus { color: var(--color-success); }
    .minus { color: var(--color-danger); }
    .commit { display: grid; gap: var(--space-2); padding: var(--space-3); border-top: 1px solid var(--color-border); }
    .search { margin: var(--space-2); }
    .commit-row { display: grid; gap: 2px; width: 100%; text-align: left; padding: var(--space-2); border: 0; border-radius: var(--radius-sm); background: none; color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .commit-row:hover { background: var(--color-surface); }
    .commit-row.is-sel { background: var(--color-primary-soft); }
    .commit-row__subject { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tag--guardian { font-size: var(--font-xs); padding: 0 var(--space-1); border-radius: 4px; background: var(--color-primary-soft); color: var(--color-primary); margin-right: var(--space-1); }
    .refs { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .ref { font-size: var(--font-xs); padding: 0 var(--space-1); border-radius: 4px; background: var(--color-warning-soft); color: var(--color-warning); }
    .main { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: auto; }
    .detail { padding: var(--space-3) var(--space-4); border-bottom: 1px solid var(--color-border); display: grid; gap: var(--space-2); }
    .detail h2 { margin: 0; font-size: var(--font-lg); }
    .body-text { margin: 0; white-space: pre-wrap; font: inherit; font-size: var(--font-sm); color: var(--color-text-muted); }
    .chips { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .chip { display: inline-flex; align-items: center; gap: var(--space-1); padding: 2px var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .chip.is-sel { border-color: var(--color-primary); background: var(--color-primary-soft); }
    .diffbar { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border-bottom: 1px solid var(--color-border); background: var(--color-surface); }
    .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .seg { display: inline-flex; border: 1px solid var(--color-border); border-radius: var(--radius-sm); overflow: hidden; }
    .seg button { padding: var(--space-1) var(--space-2); border: 0; background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .seg button.is-on { background: var(--color-primary-soft); color: var(--color-primary); }
    .review { padding: var(--space-2) var(--space-4); border-bottom: 1px solid var(--color-border); background: var(--color-surface-alt); }
    .review--bad { background: var(--color-warning-soft); }
    .review ul { margin: var(--space-1) 0 0; padding-left: var(--space-6); }
    .ok { color: var(--color-success); display: inline-flex; align-items: center; gap: var(--space-1); }
    .diff { font-size: var(--font-xs); line-height: 1.55; }
    .diff--split { display: grid; grid-template-columns: 1fr 1fr; }
    .span2 { grid-column: 1 / -1; }
    .hunk { padding: var(--space-1) var(--space-4); background: var(--color-info-soft); color: var(--color-info); }
    .ln { display: flex; min-width: 0; }
    .ln .no { flex: none; width: 3.5em; padding-right: var(--space-2); text-align: right; color: var(--color-text-muted); user-select: none; }
    .ln .mark { flex: none; width: 1.5em; text-align: center; user-select: none; }
    .ln .code { flex: 1; min-width: 0; white-space: pre-wrap; word-break: break-all; padding-right: var(--space-2); }
    .ln--add { background: var(--color-success-soft); }
    .ln--add .mark { color: var(--color-success); }
    .ln--del { background: color-mix(in srgb, var(--color-danger) 12%, transparent); }
    .ln--del .mark { color: var(--color-danger); }
    .ln--empty { background: var(--color-surface-alt); }
    .diff--split .ln:nth-child(even of .ln) { border-left: 1px solid var(--color-border); }
    .placeholder { margin: auto; display: grid; gap: var(--space-2); justify-items: center; text-align: center; color: var(--color-text-muted); padding: var(--space-8); max-width: 30rem; }
    @media (max-width: 860px) { .body { grid-template-columns: 1fr; } .side { max-height: 45vh; } .diff--split { grid-template-columns: 1fr; } }
  `,
})
export class Git {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  private readonly term = inject(TerminalSession);
  /** /git?ventana=1: Git en su propia ventana. */
  readonly ventana = input<string>('');
  protected readonly detached = computed(() => this.ventana() === '1');
  protected readonly elsewhere = signal(false);
  private readonly channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('guardian.git');

  protected readonly st = signal<GitStatusDto | undefined>(undefined);
  protected readonly loadError = signal('');
  protected readonly tab = signal<Tab>('cambios');
  protected readonly view = signal<View>(readView());
  /** grafico: estilo GitKraken (ramas, gráfico, pull requests) · lista: cambios e historial. */
  protected readonly mode = signal<'grafico' | 'lista'>(readMode());
  protected readonly busy = signal(false);
  protected readonly notice = signal<{ ok: boolean; text: string; login?: boolean; fix?: GitActionResultDto['fix'] } | undefined>(undefined);
  protected readonly remoteUrl = signal('');
  protected readonly msg = signal('');
  /** Archivos marcados para el commit (por ruta). */
  protected readonly checked = signal<Set<string>>(new Set());
  protected readonly selKey = signal('');
  protected readonly diff = signal<GitDiffDto | undefined>(undefined);
  protected readonly diffPath = signal('');
  protected readonly loadingDiff = signal(false);
  /** undefined = revisando · null = no aplica · [] = sin problemas. */
  protected readonly review = signal<DiagnosticDto[] | null | undefined>(undefined);
  protected readonly commits = signal<GitCommitDto[]>([]);
  protected readonly moreCommits = signal(false);
  protected readonly loadingLog = signal(false);
  protected readonly search = signal('');
  protected readonly commit_ = signal<GitCommitDetailDto | undefined>(undefined);
  private searchTimer?: ReturnType<typeof setTimeout>;
  private reqId = 0;

  /** Un archivo puede aparecer preparado y sin preparar: se lista una vez (lo no preparado manda). */
  /** proyecto: solo la carpeta del proyecto abierto · todo: el repositorio entero. */
  protected readonly scope = signal<'proyecto' | 'todo'>('proyecto');
  protected readonly prefix = computed(() => this.st()?.prefix ?? '');
  /** Archivos dentro de carpetas generadas (cachés, compilados): nunca se marcan solos. */
  private readonly generatedSet = computed(() => (this.st()?.generated ?? []).map((g) => `${g.dir}/`));
  protected isGenerated(path: string): boolean {
    return this.generatedSet().some((d) => path.startsWith(d));
  }
  private readonly allFiles = computed(() => {
    const map = new Map<string, GitFileChangeDto>();
    for (const c of this.st()?.changes ?? []) if (!map.has(c.path) || !c.staged) map.set(c.path, c);
    return [...map.values()].sort((a, b) => a.path.localeCompare(b.path));
  });
  protected readonly outside = computed(() => (this.prefix() ? this.allFiles().filter((f) => !f.path.startsWith(this.prefix())).length : 0));
  protected readonly files = computed(() => {
    const all = this.allFiles();
    const pre = this.prefix();
    return pre && this.scope() === 'proyecto' ? all.filter((f) => f.path.startsWith(pre)) : all;
  });
  /** Qué propuesta de Guardian dejó cada archivo sin commit. */
  protected readonly appliedBy = computed(() => {
    const m = new Map<string, string>();
    for (const a of this.st()?.applied ?? []) for (const f of a.files) m.set(f, a.title);
    return m;
  });
  /** Archivos agrupados por carpeta (dos niveles bajo la carpeta del proyecto). */
  protected readonly groups = computed(() => {
    const pre = this.scope() === 'proyecto' ? this.prefix() : '';
    const by = new Map<string, GitFileChangeDto[]>();
    for (const f of this.files()) {
      const rest = f.path.slice(pre.length).split('/');
      const dir = rest.length > 1 ? rest.slice(0, Math.min(2, rest.length - 1)).join('/') : '(raíz)';
      by.set(dir, [...(by.get(dir) ?? []), f]);
    }
    return [...by.entries()].map(([dir, items]) => ({ dir, items, generated: items.every((i) => this.isGenerated(i.path)) }));
  });
  protected readonly collapsed = signal<Set<string>>(new Set());
  protected groupChecked(items: GitFileChangeDto[]): number {
    const c = this.checked();
    return items.filter((i) => c.has(i.path)).length;
  }
  protected toggleGroup(items: GitFileChangeDto[], on: boolean): void {
    const next = new Set(this.checked());
    for (const i of items) on ? next.add(i.path) : next.delete(i.path);
    this.checked.set(next);
  }
  protected isOpen(g: { dir: string; items: unknown[] }): boolean {
    return g.items.length > 150 ? this.collapsed().has(`+${g.dir}`) : !this.collapsed().has(g.dir);
  }
  protected toggleCollapse(dir: string): void {
    const next = new Set(this.collapsed());
    next.has(dir) ? next.delete(dir) : next.add(dir);
    this.collapsed.set(next);
  }
  /** Marca solo lo que aplicó Guardian y propone el mensaje con sus títulos. */
  protected pickApplied(): void {
    const a = this.st()?.applied ?? [];
    this.checked.set(new Set(a.flatMap((x) => x.files)));
    if (!this.msg().trim()) this.msg.set(a.length === 1 ? `guardian: ${a[0]!.title}` : `Cambios aplicados con Guardian\n\n${a.map((x) => `- ${x.title}`).join('\n')}`);
  }
  /** Publicación que corresponde a este proyecto (monorepo con subtree). */
  protected readonly mySplit = computed(() => {
    const pre = this.prefix().replace(/\/$/, '');
    return this.st()?.splits?.find((x) => x.prefix && (x.prefix === pre || pre.startsWith(`${x.prefix}/`)));
  });
  /** Sin rama remota y con varios remotos (o un monorepo publicado por carpetas): elegir a dónde subir. */
  protected readonly pushChoices = computed(() => {
    const st = this.st();
    if (!st?.remotes.length) return [];
    if (st.upstream && !this.mySplit()) return [];
    const out: { label: string; hint: string; action: GitActionDto }[] = [];
    const sp = this.mySplit();
    if (sp?.prefix) out.push({ label: `Publicar ${sp.prefix.split('/').pop()} → ${sp.remote}`, hint: `git subtree split de ${sp.prefix} y push a ${sp.remote}/${sp.remoteBranch}`, action: { kind: 'publish', prefix: sp.prefix, remote: sp.remote, branch: sp.branch, remoteBranch: sp.remoteBranch } });
    for (const x of st.splits ?? []) if (x.prefix && x !== sp) out.push({ label: `Publicar ${x.prefix.split('/').pop()} → ${x.remote}`, hint: `git subtree split de ${x.prefix}`, action: { kind: 'publish', prefix: x.prefix, remote: x.remote, branch: x.branch, remoteBranch: x.remoteBranch } });
    if (!st.upstream && !(st.splits ?? []).length) for (const r of st.remotes) out.push({ label: `Subir ${st.branch ?? 'la rama'} a ${r.name}`, hint: r.url, action: { kind: 'push', remote: r.name } });
    return out;
  });
  protected readonly pushMenu = signal(false);
  protected readonly checkedCount = computed(() => this.files().filter((f) => this.checked().has(f.path)).length);
  /** Marcados fuera de la vista (en otra carpeta del repositorio): también irían en el commit. */
  protected readonly hiddenChecked = computed(() => [...this.checked()].filter((p) => !this.files().some((f) => f.path === p)).length);
  protected readonly allChecked = computed(() => !!this.files().length && this.checkedCount() === this.files().length);
  protected readonly someChecked = computed(() => this.checkedCount() > 0);
  protected readonly github = computed(() => this.st()?.remotes.find((r) => r.github)?.github);
  protected readonly canOpen = computed(() => this.tab() === 'cambios' && !!this.projectPath(this.diffPath()) && this.files().find((f) => f.path === this.diffPath())?.status !== 'D');

  /** Filas lado a lado: las líneas eliminadas y agregadas consecutivas se emparejan. */
  protected readonly splitHunks = computed(() =>
    (this.diff()?.hunks ?? []).map((h) => {
      const rows: SplitRow[] = [];
      let dels: GitDiffLineDto[] = [];
      let adds: GitDiffLineDto[] = [];
      const flush = () => {
        for (let i = 0; i < Math.max(dels.length, adds.length); i++) rows.push({ left: dels[i], right: adds[i] });
        dels = [];
        adds = [];
      };
      for (const l of h.lines) {
        if (l.kind === 'del') {
          if (adds.length) flush();
          dels.push(l);
        } else if (l.kind === 'add') adds.push(l);
        else {
          flush();
          rows.push({ left: l, right: l });
        }
      }
      flush();
      return { header: h.header, rows };
    }),
  );

  constructor() {
    effect(() => {
      this.client.projectVersion();
      if (this.client.isDesktop) untracked(() => void this.refresh(true));
    });
    effect(() => {
      try {
        localStorage.setItem('guardian.git.mode', this.mode());
      } catch {
        /* sin almacenamiento */
      }
    });
    effect(() => {
      try {
        localStorage.setItem('guardian.git.view', this.view());
      } catch {
        /* sin almacenamiento */
      }
    });
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.searchTimer);
      if (this.detached()) this.channel?.postMessage('cerrado');
      window.removeEventListener('pagehide', this.onPageHide);
      this.channel?.close();
    });
    if (this.client.isDesktop) queueMicrotask(() => this.listenWindows());
  }

  protected key = keyOf;
  protected base(p: string): string {
    return p.split('/').pop() ?? p;
  }
  protected dir(p: string): string {
    const i = p.lastIndexOf('/');
    return i > 0 ? p.slice(0, i) : '';
  }
  protected tone(c: GitFileChangeDto): string {
    return STATUS[c.status].tone;
  }
  protected label(c: GitFileChangeDto): string {
    return STATUS[c.status].label;
  }

  /** Ruta del repositorio → ruta del proyecto (si el proyecto es una subcarpeta del repo). */
  private projectPath(repoPath: string): string | undefined {
    const prefix = this.st()?.prefix ?? '';
    if (!repoPath) return undefined;
    if (!prefix) return repoPath;
    return repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : undefined;
  }

  protected async refresh(first = false): Promise<void> {
    try {
      const st = await this.client.git.status();
      this.st.set(st);
      this.loadError.set('');
      // Nuevos archivos cambiados entran marcados; los que ya no existen salen.
      const paths = new Set(this.files().map((f) => f.path));
      const prev = this.checked();
      const known = this.knownPaths;
      const next = new Set([...prev].filter((p) => paths.has(p)));
      for (const p of paths) if ((first || !known.has(p)) && !this.isGenerated(p)) next.add(p);
      this.knownPaths = paths;
      this.checked.set(next);
      const sel = this.files().find((c) => keyOf(c) === this.selKey());
      if (this.tab() === 'cambios' && sel) void this.selectChange(sel);
      else if (this.tab() === 'cambios' && this.selKey() && !sel) this.clearDiff();
      if (this.tab() === 'historial') void this.loadLog(true);
    } catch (e) {
      this.loadError.set(`No se pudo leer git: ${message(e)}`);
    }
  }
  private knownPaths = new Set<string>();

  protected toggle(path: string, on: boolean): void {
    const next = new Set(this.checked());
    if (on) next.add(path);
    else next.delete(path);
    this.checked.set(next);
  }
  protected checkAll(on: boolean): void {
    const next = new Set([...this.checked()].filter((p) => !this.files().some((f) => f.path === p)));
    if (on) for (const f of this.files()) next.add(f.path);
    this.checked.set(next);
  }

  private clearDiff(): void {
    this.diff.set(undefined);
    this.diffPath.set('');
    this.selKey.set('');
    this.review.set(undefined);
  }

  protected async selectChange(c: GitFileChangeDto): Promise<void> {
    const id = ++this.reqId;
    this.selKey.set(keyOf(c));
    this.diffPath.set(c.path);
    this.loadingDiff.set(true);
    this.review.set(undefined);
    try {
      const d = await this.client.git.diff({ path: c.path, staged: c.staged && c.status !== '?', untracked: c.status === '?' });
      if (id !== this.reqId) return;
      this.diff.set(d);
    } catch (e) {
      if (id === this.reqId) this.notice.set({ ok: false, text: message(e) });
    } finally {
      if (id === this.reqId) this.loadingDiff.set(false);
    }
    // Revisión de Guardian sobre el archivo como está ahora en tu equipo.
    const rel = this.projectPath(c.path);
    if (c.status === 'D' || !rel) return this.review.set(null);
    try {
      const f = await this.client.workspace.read(rel);
      if (id === this.reqId) this.review.set(f.diagnostics);
    } catch {
      if (id === this.reqId) this.review.set(null);
    }
  }

  /** Desde el gráfico: abre el commit en Historial con su diff. */
  protected async openCommit(hash: string): Promise<void> {
    this.mode.set('lista');
    this.tab.set('historial');
    if (!this.commits().length) await this.loadLog(true);
    const c = this.commits().find((x) => x.hash === hash) ?? ({ hash } as GitCommitDto);
    void this.selectCommit(c);
  }

  protected openHistory(): void {
    this.tab.set('historial');
    this.clearDiff();
    if (!this.commits().length) void this.loadLog(true);
  }

  protected onSearch(q: string): void {
    this.search.set(q);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.loadLog(true), 300);
  }

  protected async loadLog(reset: boolean): Promise<void> {
    this.loadingLog.set(true);
    try {
      const page = 80;
      const list = await this.client.git.log({ limit: page, skip: reset ? 0 : this.commits().length, search: this.search().trim() || undefined });
      this.commits.set(reset ? list : [...this.commits(), ...list]);
      this.moreCommits.set(list.length === page);
    } catch (e) {
      this.notice.set({ ok: false, text: message(e) });
    } finally {
      this.loadingLog.set(false);
    }
  }
  protected loadMore(): void {
    void this.loadLog(false);
  }

  protected async selectCommit(c: GitCommitDto): Promise<void> {
    const id = ++this.reqId;
    this.diff.set(undefined);
    this.diffPath.set('');
    try {
      const d = await this.client.git.show(c.hash);
      if (id !== this.reqId) return;
      this.commit_.set(d);
      const first = d.files[0];
      if (first) void this.selectCommitFile(d, first);
    } catch (e) {
      this.notice.set({ ok: false, text: message(e) });
    }
  }

  protected async selectCommitFile(d: GitCommitDetailDto, f: GitFileChangeDto): Promise<void> {
    const id = ++this.reqId;
    this.diffPath.set(f.path);
    this.loadingDiff.set(true);
    this.review.set(undefined);
    try {
      const df = await this.client.git.diff({ path: f.path, hash: d.hash });
      if (id === this.reqId) this.diff.set(df);
    } catch (e) {
      if (id === this.reqId) this.notice.set({ ok: false, text: message(e) });
    } finally {
      if (id === this.reqId) this.loadingDiff.set(false);
    }
    // Revisión de Guardian sobre el archivo tal como quedó en ese commit.
    const rel = this.projectPath(f.path);
    if (f.status === 'D' || f.binary || !rel) return this.review.set(null);
    try {
      const content = await this.client.git.fileAt(d.hash, f.path);
      const r = await this.client.workspace.diagnose(rel, content);
      if (id === this.reqId) this.review.set(r.diagnostics);
    } catch {
      if (id === this.reqId) this.review.set(null);
    }
  }

  protected async act(action: GitActionDto): Promise<void> {
    this.busy.set(true);
    this.notice.set(undefined);
    try {
      const r = await this.client.git.action(action);
      this.st.set(r.status);
      this.pushMenu.set(false);
      const login = !r.ok && /gh auth login/i.test(r.output) && !!this.github();
      const done: Record<GitActionDto['kind'], string> = {
        'new-branch': 'Rama creada.',
        'checkout-rev': 'Ahora estás en esa etiqueta o commit.',
        commit: 'Commit hecho.',
        push: 'Cambios subidos.',
        pull: 'Cambios traídos.',
        fetch: 'Remoto revisado.',
        remote: 'Repositorio de GitHub conectado.',
        init: 'Repositorio creado.',
        'untrack-guardian': 'La carpeta .guardian ya no está en git (sigue en tu disco y quedó en .gitignore).',
        publish: 'Carpeta publicada en su repositorio.',
        'publish-join': 'Historias unidas (sin cambiar archivos) y carpeta publicada.',
        ignore: 'Listo: git ya no ve esas carpetas.',
        checkout: 'Cambiaste de rama.',
      };
      this.notice.set(r.ok ? { ok: true, text: [done[action.kind], r.output].filter(Boolean).join('\n').slice(0, 800) } : r.output === 'Permiso denegado.' ? undefined : { ok: false, text: r.output, login, fix: r.fix });
      if (r.ok && action.kind === 'commit') {
        this.msg.set('');
        this.clearDiff();
      }
      if (r.ok && action.kind === 'remote') this.remoteUrl.set('');
      await this.refresh();
    } catch (e) {
      this.notice.set({ ok: false, text: message(e) });
    } finally {
      this.busy.set(false);
    }
  }

  protected commit(push: boolean): void {
    // Solo lo que ves marcado. Un renombre necesita la ruta nueva y la antigua para quedar completo.
    const files = this.files()
      .filter((f) => this.checked().has(f.path))
      .flatMap((f) => (f.from ? [f.path, f.from] : [f.path]));
    void this.act({ kind: 'commit', message: this.msg(), files, push });
  }

  protected connect(): void {
    void this.act({ kind: 'remote', url: this.remoteUrl().trim() });
  }

  /** Inicia sesión en GitHub desde la terminal del IDE (con permiso de Guardian). */
  protected openLogin(): void {
    this.term.suggest('gh auth login');
    if (!this.detached()) void this.router.navigate(['/archivos']);
  }

  protected openInEditor(): void {
    const rel = this.projectPath(this.diffPath());
    if (rel) void this.router.navigate(['/archivos'], { queryParams: { ruta: rel } });
  }

  protected copy(text: string): void {
    void navigator.clipboard?.writeText(text);
    this.notice.set({ ok: true, text: `Hash copiado: ${text}` });
  }

  // ── Ventana desacoplada ──
  private readonly onPageHide = () => {
    if (this.detached()) this.channel?.postMessage('cerrado');
  };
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
      if (ev.data === 'cerrado') {
        this.elsewhere.set(false);
        void this.refresh();
      }
    };
    ch.postMessage(this.detached() ? 'abierto' : 'quien');
  }
  protected detach(): void {
    this.elsewhere.set(true);
    void this.client.detachWindow('git');
  }
  protected dock(): void {
    if (this.detached()) window.close();
    else this.channel?.postMessage('acoplar');
  }
}

function readMode(): 'grafico' | 'lista' {
  try {
    return localStorage.getItem('guardian.git.mode') === 'lista' ? 'lista' : 'grafico';
  } catch {
    return 'grafico';
  }
}

function readView(): View {
  try {
    return localStorage.getItem('guardian.git.view') === 'lado' ? 'lado' : 'unificado';
  } catch {
    return 'unificado';
  }
}
