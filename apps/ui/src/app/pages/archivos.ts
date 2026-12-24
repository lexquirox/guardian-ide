import { BranchMenu } from '../shared/branch-menu';
import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { DiagnosticDto, EndpointIndexDto, FileInspectionDto, GuardianFileGroupDto, TreeEntryDto } from '@guardian/contracts';
import { GuardianClient, type ExternalEditor } from '../core/guardian-client';
import { WorkContext } from '../core/work-context';
import { CodeEditor, type EditorSelection } from '../shared/code-editor';
import { FileIcon, MethodBadge } from '../shared/file-icon';
import { Icon } from '../shared/icon';
import { Inspector } from '../shared/inspector';
import { ContextMenu, type MenuItem } from '../shared/context-menu';
import { Terminal } from '../shared/terminal';
import { TerminalSession } from '../core/terminal-session';

interface Tab {
  path: string;
  language: string;
  /** Contenido en el editor. */
  content: string;
  /** Último contenido guardado (para saber si hay cambios). */
  saved: string;
  hash: string;
  diagnostics: DiagnosticDto[];
  inspection?: FileInspectionDto;
  /** Archivo grande: se muestra por partes en solo lectura. */
  readOnly?: boolean;
  range?: { start: number; end: number; total: number };
  /** Fijada: va primero y no se cierra con «Cerrar otras / todas». */
  pinned?: boolean;
}

interface Row {
  entry: TreeEntryDto;
  depth: number;
  open: boolean;
}

const BLOCKING = new Set(['secreto-detectado', 'ruta-prohibida']);
const LANG_LABEL: Record<string, string> = {
  typescript: 'TypeScript', javascript: 'JavaScript', html: 'HTML', css: 'CSS / SCSS', json: 'JSON',
  markdown: 'Markdown', yaml: 'YAML', sql: 'SQL', text: 'Texto', dart: 'Dart', kotlin: 'Kotlin', java: 'Java', swift: 'Swift',
  python: 'Python', go: 'Go', ruby: 'Ruby', rust: 'Rust', shell: 'Shell', xml: 'XML', toml: 'TOML', dockerfile: 'Dockerfile', c: 'C', cpp: 'C++', csharp: 'C#', php: 'PHP',
};

/**
 * Explorador + editor + inspector (referencia: .guardian/design/editor/).
 * Cada línea pasa por Guardian: diagnósticos en vivo, rutas prohibidas bloqueadas,
 * guardado auditado; a la derecha, qué recibe y emite cada endpoint y qué hizo la IA.
 */
const EXPLORER_KEY = 'guardian.explorer';
interface ExplorerLayout {
  endpoints: boolean;
  files: boolean;
  guardian: boolean;
  details: boolean;
  tree: boolean;
  width: number;
  endpointsHeight: number;
}

function readExplorerLayout(): ExplorerLayout {
  const d: ExplorerLayout = { endpoints: true, files: true, guardian: true, details: false, tree: true, width: 260, endpointsHeight: 260 };
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(EXPLORER_KEY) ?? 'null') as Partial<ExplorerLayout> | null;
    if (!raw || typeof raw !== 'object') return d;
    const num = (v: unknown, def: number, min: number, max: number) => (typeof v === 'number' && v >= min && v <= max ? v : def);
    return {
      endpoints: raw.endpoints !== false,
      files: raw.files !== false,
      guardian: raw.guardian !== false,
      details: raw.details === true,
      tree: raw.tree !== false,
      width: num(raw.width, d.width, 180, 640),
      endpointsHeight: num(raw.endpointsHeight, d.endpointsHeight, 80, 2000),
    };
  } catch {
    return d;
  }
}

/** Selección con número de línea (máx. 6000 caracteres, lo que acepta el chat). */
function numbered(sel: EditorSelection): string {
  const text = sel.text.split('\n').map((l, i) => `${sel.startLine + i}| ${l}`).join('\n');
  return text.length > 6000 ? `${text.slice(0, 5950)}\n… (selección recortada)` : text;
}

@Component({
  selector: 'app-archivos',
  imports: [CodeEditor, ContextMenu, FileIcon, Icon, Inspector, MethodBadge, RouterLink, Terminal, BranchMenu],
  host: { '(window:keydown)': 'onGlobalKey($event)' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!client.isDesktop) {
      <section class="card empty">
        <app-icon name="monitor" [size]="28" />
        <h1>Explorador de archivos</h1>
        <p class="muted">Abrir y editar archivos del proyecto está disponible en la app de escritorio, donde Guardian accede a tu carpeta sin exponerla por la red.</p>
      </section>
    } @else if (elsewhere() && !detached()) {
      <section class="card empty">
        <app-icon name="external" [size]="28" />
        <h1>El editor está en otra ventana</h1>
        <p class="muted">Lo desacoplaste para trabajar más cómodo. Tus pestañas te esperan allí; al cerrarla, vuelven aquí.</p>
        <div class="empty__cta">
          <button type="button" class="btn-save" (click)="client.detachWindow('archivos')"><app-icon name="external" [size]="14" /> Ir a la ventana</button>
          <button type="button" class="tool" (click)="dock()">Traer de vuelta</button>
        </div>
      </section>
    } @else {
      <section class="ws" [class.is-window]="detached()" [class.no-inspector]="!showInspector()" [class.no-tree]="!showTree()" [style.--tree-w.px]="treeWidth()">
        @if (showTree()) {
        <aside class="tree" aria-label="Explorador del proyecto" (contextmenu)="openRootMenu($event)">
          <header class="tree__head">
            <strong class="tree__title" [title]="client.project().path ?? ''">{{ client.project().name ?? 'Proyecto' }}</strong>
            <span class="tree__actions">
              <button type="button" class="icon-btn" title="Nuevo archivo" aria-label="Nuevo archivo" (click)="startCreate('file')"><app-icon name="file" [size]="15" /></button>
              <button type="button" class="icon-btn" title="Nueva carpeta" aria-label="Nueva carpeta" (click)="startCreate('dir')"><app-icon name="folder" [size]="15" /></button>
              <button type="button" class="icon-btn" title="Actualizar" aria-label="Actualizar árbol" (click)="refresh()"><app-icon name="refresh" [size]="15" /></button>
              <button type="button" class="icon-btn" title="Abrir otro proyecto (⌘O)" aria-label="Abrir otro proyecto" (click)="openProject()"><app-icon name="external" [size]="15" /></button>
            </span>
          </header>
          @if (creating(); as kind) {
            <form class="create" (submit)="$event.preventDefault(); commitCreate($any(nameInput).value)">
              <app-icon [name]="kind === 'dir' ? 'folder' : 'file'" [size]="14" />
              <span class="create__dir muted">{{ targetDir() ? targetDir() + '/' : '' }}</span>
              <input #nameInput [placeholder]="kind === 'dir' ? 'nombre-carpeta' : 'archivo.ts'" aria-label="Nombre" (keydown.escape)="creating.set(undefined)" (blur)="!$any(nameInput).value && creating.set(undefined)" />
            </form>
          }
          <label class="find">
            <app-icon name="search" [size]="14" />
            <input type="search" placeholder="Ir a archivo…" aria-label="Buscar archivo por nombre" [value]="query()" (input)="search($any($event.target).value)" />
          </label>

          <div class="panes" #panes>
            @if (query()) {
              <div class="pane__body">
              <ul class="list" role="list">
                @for (p of results(); track p) {
                  <li><button type="button" class="node" (click)="open(p)" (contextmenu)="openTreeMenu($event, { name: name(p), path: p, type: 'file' })"><app-file-icon [path]="p" /><span class="node__name">{{ p }}</span></button></li>
                } @empty { <li class="muted pad">Sin resultados.</li> }
              </ul>
              </div>
            } @else {
              @if (endpointFiles().length) {
                <section class="pane" [class.is-open]="showEndpoints()" [class.is-sized]="showEndpoints() && showFiles()" [style.--pane-h.px]="endpointsHeight()">
                  <h2 class="pane__head">
                    <button type="button" class="section" (click)="togglePane('endpoints')" [attr.aria-expanded]="showEndpoints()" aria-controls="pane-endpoints">
                      <app-icon name="chevron" [size]="12" class="caret" [class.is-open]="showEndpoints()" /> Endpoints <span class="count">{{ endpointCount() }}</span>
                    </button>
                  </h2>
                  @if (showEndpoints()) {
                  <div class="pane__body" id="pane-endpoints">
                  <ul class="list" role="list">
                    @for (g of endpointFiles(); track g.file) {
                      <li class="group" [title]="g.file"><app-file-icon [path]="g.file" /> {{ name(g.file) }}</li>
                      @for (e of g.endpoints; track e.method + e.path) {
                        <li>
                          <button type="button" class="node node--ep" [class.is-active]="active() === g.file && focusLine() === e.line" (click)="openAt(g.file, e.line)">
                            <app-method [method]="e.method" /><span class="node__name mono">{{ e.path }}</span>
                            @if (e.protected) { <app-icon name="lock" [size]="12" /> }
                          </button>
                        </li>
                      }
                    }
                  </ul>
                  </div>
                  }
                </section>
                @if (showEndpoints() && showFiles()) {
                  <div class="pane-split" role="separator" aria-orientation="horizontal" aria-label="Repartir el espacio entre Endpoints y Archivos" tabindex="0"
                    [attr.aria-valuenow]="endpointsHeight()" (pointerdown)="startPaneResize($event)" (dblclick)="setEndpointsHeight(0)"
                    (keydown.arrowup)="setEndpointsHeight(endpointsHeight() - 24)" (keydown.arrowdown)="setEndpointsHeight(endpointsHeight() + 24)"></div>
                }
              }
              <section class="pane pane--files" [class.is-open]="showFiles()">
                  <h2 class="pane__head">
                    <button type="button" class="section" (click)="togglePane('files')" [attr.aria-expanded]="showFiles()" aria-controls="pane-files">
                      <app-icon name="chevron" [size]="12" class="caret" [class.is-open]="showFiles()" /> Archivos
                    </button>
                    <button type="button" class="icon-btn pane__act" title="Contraer carpetas" aria-label="Contraer todas las carpetas" (click)="collapseFolders()"><app-icon name="collapse" [size]="14" /></button>
                  </h2>
                @if (showFiles()) {
                <div class="pane__body" id="pane-files">
              <ul class="list" role="tree">
                @for (r of rows(); track r.entry.path) {
                  <li role="treeitem" [attr.aria-expanded]="r.entry.type === 'dir' ? r.open : null">
                    @if (renaming() === r.entry.path) {
                      <form class="rename" [style.padding-left.px]="10 + r.depth * 14" (submit)="$event.preventDefault(); commitRename(r.entry, $any(renameInput).value)">
                        <app-icon [name]="r.entry.type === 'dir' ? 'folder' : 'file'" [size]="14" />
                        <input #renameInput [value]="r.entry.name" aria-label="Nuevo nombre" spellcheck="false"
                          (keydown.escape)="renaming.set(undefined)" (blur)="commitRename(r.entry, $any(renameInput).value)" />
                      </form>
                    } @else {
                    <button
                      type="button"
                      class="node"
                      [class.is-active]="active() === r.entry.path"
                      [attr.data-path]="r.entry.path"
                      [class.is-locked]="r.entry.locked"
                      [style.padding-left.px]="10 + r.depth * 14"
                      [title]="r.entry.locked ? 'Protegido por la política de Guardian' : r.entry.path"
                      (click)="r.entry.type === 'dir' ? toggle(r.entry.path) : open(r.entry.path)"
                      (contextmenu)="openTreeMenu($event, r.entry)"
                      (keydown.f2)="$event.preventDefault(); startRename(r.entry)"
                      (keydown.delete)="$event.preventDefault(); trash(r.entry)"
                      (keydown.meta.backspace)="$event.preventDefault(); trash(r.entry)"
                      [attr.aria-haspopup]="'menu'"
                    >
                      @if (r.entry.type === 'dir') {
                        <app-icon name="chevron" [size]="12" class="caret" [class.is-open]="r.open" />
                        <app-icon name="folder" [size]="15" class="folder" />
                      } @else {
                        <span class="caret-space"></span>
                        @if (r.entry.locked) { <app-icon name="lock" [size]="14" /> } @else { <app-file-icon [path]="r.entry.path" /> }
                      }
                      <span class="node__name">{{ r.entry.name }}</span>
                      @if (dirty(r.entry.path)) { <span class="dot" aria-label="Sin guardar"></span> }
                    </button>
                    }
                  </li>
                }
              </ul>
                </div>
                }
              </section>
              <section class="pane pane--details" [class.is-open]="showDetails()">
                <h2 class="pane__head">
                  <button type="button" class="section" (click)="togglePane('details')" [attr.aria-expanded]="showDetails()" aria-controls="pane-details" title="API, IA y Guardian del archivo abierto">
                    <app-icon name="chevron" [size]="12" class="caret" [class.is-open]="showDetails()" /> Detalles
                    <span class="count">API · IA · Guardian</span>
                  </button>
                </h2>
                @if (showDetails()) {
                  <div class="pane__body pane__body--details" id="pane-details">
                    @if (current()) {
                      <app-inspector class="inspector inspector--pane" [data]="current()?.inspection" [diagnostics]="current()?.diagnostics ?? []" [focusLine]="focusLine()" (goTo)="goTo($event)" />
                    } @else {
                      <p class="muted pad">Abre un archivo para ver su API, lo que hizo la IA y lo que revisa Guardian.</p>
                    }
                  </div>
                }
              </section>
              <section class="pane pane--guardian" [class.is-open]="showGuardian()">
                <h2 class="pane__head">
                  <button type="button" class="section" (click)="togglePane('guardian')" [attr.aria-expanded]="showGuardian()" aria-controls="pane-guardian">
                    <app-icon name="chevron" [size]="12" class="caret" [class.is-open]="showGuardian()" /> Guardian <span class="count">{{ ruleCount() }} reglas</span>
                  </button>
                </h2>
                @if (showGuardian()) {
                  <div class="pane__body" id="pane-guardian">
                    @for (g of guardianGroups(); track g.id) {
                      <div class="gsub">
                        <span>{{ g.label }}</span>
                        @if (g.id === 'reglas') {
                          <button type="button" class="icon-btn gsub__add" title="Nueva regla de negocio" aria-label="Nueva regla de negocio" (click)="ruleForm.set(!ruleForm())"><app-icon name="plus" [size]="14" /></button>
                        }
                      </div>
                      @if (g.id === 'reglas' && ruleForm()) {
                        <form class="rule-new" (submit)="$event.preventDefault(); createRule()">
                          <input type="text" placeholder="Título de la regla (p. ej. Límite de crédito)" [value]="ruleTitle()" (input)="ruleTitle.set($any($event.target).value)" aria-label="Título de la regla" />
                          <div class="rule-new__row">
                            <input type="text" class="rule-new__id" placeholder="Nº (opcional)" [value]="ruleId()" (input)="ruleId.set($any($event.target).value)" aria-label="Número de la regla, opcional" />
                            <select (change)="ruleCrit.set($any($event.target).value)" aria-label="Criticidad">
                              <option value="low">Baja</option><option value="medium" selected>Media</option><option value="high">Alta</option><option value="critical">Crítica</option>
                            </select>
                            <button type="submit" class="btn btn--sm btn--primary" [disabled]="ruleTitle().trim().length < 3">Crear</button>
                          </div>
                          @if (ruleError()) { <p class="rule-new__err" role="alert">{{ ruleError() }}</p> }
                        </form>
                      }
                      <ul class="list" role="list">
                        @for (f of g.files; track f.path) {
                          <li>
                            <button type="button" class="node node--cfg" [class.is-active]="active() === f.path" (click)="open(f.path)" [title]="f.hint ? f.hint + ' · ' + f.path : f.path">
                              <app-file-icon [path]="f.path" />
                              @if (f.id && g.id === 'reglas') { <span class="mono cfg-id">{{ shortId(f.id) }}</span> }
                              <span class="node__name">{{ f.label }}</span>
                            </button>
                          </li>
                        } @empty {
                          <li class="muted pad small">{{ g.id === 'reglas' ? 'Sin reglas todavía: créalas con +.' : 'Ninguno.' }}</li>
                        }
                      </ul>
                    }
                  </div>
                }
              </section>
            }
          </div>
          <div class="tree-split" role="separator" aria-orientation="vertical" aria-label="Cambiar el ancho del explorador" tabindex="0"
            [attr.aria-valuenow]="treeWidth()" (pointerdown)="startTreeResize($event)" (dblclick)="setTreeWidth(260)"
            (keydown.arrowleft)="setTreeWidth(treeWidth() - 24)" (keydown.arrowright)="setTreeWidth(treeWidth() + 24)"></div>
        </aside>
        }

        <div class="main" [class.has-term]="term.open()" [class.term-max]="term.open() && term.maximized()" [style.--term-h.px]="termHeight()">
          <div class="tabs" role="tablist">
            <button type="button" class="icon-btn tabs__tree" [class.is-on]="showTree()" (click)="toggleTree()" [title]="(showTree() ? 'Ocultar' : 'Mostrar') + ' el explorador (⌘B / Ctrl+B)'" [attr.aria-label]="showTree() ? 'Ocultar el explorador' : 'Mostrar el explorador'" [attr.aria-pressed]="showTree()">
              <app-icon name="sidebar" [size]="16" />
            </button>
            @for (t of tabs(); track t.path) {
              <div class="tab" role="tab" [class.is-active]="t.path === active()" [class.is-pinned]="t.pinned" [attr.aria-selected]="t.path === active()"
                (contextmenu)="openTabMenu($event, t.path)" (auxclick)="$event.button === 1 && close(t.path)">
                <button type="button" class="tab__name" (click)="active.set(t.path)" [title]="t.path + ' · clic derecho para más opciones'">
                  @if (t.pinned) { <app-icon name="flag" [size]="11" class="pin" /> }
                  <app-file-icon [path]="t.path" /> {{ name(t.path) }}
                  @if (t.content !== t.saved) { <span class="dot" aria-label="Sin guardar"></span> }
                </button>
                <button type="button" class="tab__x" [attr.aria-label]="'Cerrar ' + name(t.path)" (click)="close(t.path)"><app-icon name="x" [size]="12" /></button>
              </div>
            }
            <span class="spacer"></span>
            @if (detached()) {
              <button type="button" class="icon-btn" (click)="dock()" title="Acoplar: volver a la ventana principal" aria-label="Acoplar el editor a la ventana principal">
                <app-icon name="collapse" [size]="16" />
              </button>
            } @else {
              <button type="button" class="icon-btn" (click)="detach()" [disabled]="hasUnsaved()" [title]="hasUnsaved() ? 'Guarda los cambios antes de desacoplar el editor' : 'Desacoplar: abrir el editor en su propia ventana'" aria-label="Desacoplar el editor en otra ventana">
                <app-icon name="detach" [size]="16" />
              </button>
            }
            <button type="button" class="icon-btn" [class.is-on]="term.open()" (click)="term.toggle()" title="Terminal (Ctrl+\`)" aria-label="Mostrar u ocultar la terminal">
              <app-icon name="terminal" [size]="16" />
            </button>
          </div>

          @if (current(); as t) {
            <div class="toolbar">
              <app-branch-menu />
              <nav class="crumbs" aria-label="Ruta del archivo">
                @for (seg of crumbs(); track $index; let last = $last) {
                  <span [class.crumb--last]="last">{{ seg }}</span>
                  @if (!last) { <app-icon name="chevron" [size]="10" /> }
                }
              </nav>
              <span class="spacer"></span>
              @if (t.readOnly) { <span class="ro-badge" title="Archivo grande: se abre por partes, solo lectura">Solo lectura</span> }
              <button type="button" class="btn-save" [disabled]="t.readOnly || saving() || t.content === t.saved" (click)="saveActive()" title="Guardar (⌘S)">
                <app-icon name="save" [size]="14" /> Guardar
              </button>
              <a class="tool tool--run" routerLink="/ejecutar" title="Ejecutar el proyecto y ver la vista previa">
                <app-icon [name]="client.run().running ? 'stop' : 'play'" [size]="12" /> {{ client.run().running ? 'En ejecución' : 'Ejecutar' }}
              </a>
              <span class="sep" aria-hidden="true"></span>
              <button type="button" class="icon-btn" (click)="external('finder', t.path)" title="Mostrar en la carpeta" aria-label="Mostrar en la carpeta"><app-icon name="folder" [size]="14" /></button>
            </div>
            @if (message(); as m) { <p class="notice" [class.notice--bad]="m.bad" role="status">{{ m.text }} <button type="button" class="x" aria-label="Cerrar aviso" (click)="message.set(undefined)"><app-icon name="x" [size]="12" /></button></p> }

            @if (t.readOnly && t.range; as r) {
              <div class="bigfile" role="status">
                <app-icon name="layers" [size]="14" />
                <span><strong>{{ name(t.path) }}</strong> pesa {{ mb(r.total) }}. Lo abrimos por partes en solo lectura para no bloquear el IDE: mostrando {{ mb(r.start) }}–{{ mb(r.end) }} ({{ pct(t) }} %).</span>
                <span class="bigfile__bar" aria-hidden="true"><span [style.left.%]="(r.start / r.total) * 100" [style.width.%]="((r.end - r.start) / r.total) * 100"></span></span>
                <span class="bigfile__actions">
                  <button type="button" class="tool" [disabled]="loadingPart() || r.start === 0" (click)="page(t, 0)">Inicio</button>
                  <button type="button" class="tool" [disabled]="loadingPart() || r.start === 0" (click)="page(t, -1)">‹ Anterior</button>
                  <button type="button" class="tool" [disabled]="loadingPart() || r.end >= r.total" (click)="page(t, 1)">Siguiente ›</button>
                </span>
              </div>
            }

            <div class="editor">
              <app-code-editor
                [docId]="t.readOnly && t.range ? t.path + '#' + t.range.start : t.path"
                [readOnly]="!!t.readOnly"
                [content]="t.content"
                [language]="t.language"
                [diagnostics]="t.diagnostics"
                (changed)="onEdit(t.path, $event)"
                [canAnalyze]="true"
                (cursor)="cursor.set($event)"
                (analyze)="analyzeSelection(t.path, $event)"
                (save)="saveActive()"
              />
            </div>
          } @else {
            <div class="welcome">
              <app-icon name="files" [size]="32" />
              <h1>Archivos del proyecto</h1>
              <p class="muted">Abre un archivo o un endpoint del panel izquierdo. A la derecha verás qué recibe y emite cada endpoint, qué hizo la IA con el archivo y lo que revisa Guardian.</p>
            </div>
          }
          @if (term.open()) {
            <div class="term-split" role="separator" aria-orientation="horizontal" aria-label="Cambiar el alto de la terminal" tabindex="0" (pointerdown)="startResize($event)" (keydown.arrowup)="nudge(24)" (keydown.arrowdown)="nudge(-24)"></div>
            <app-terminal class="term-panel" />
          }
        </div>



        <footer class="statusbar">
          <button type="button" class="sb sb--btn" [class.is-on]="term.open()" (click)="term.toggle()" title="Terminal (Ctrl+\`)">
            <app-icon name="terminal" [size]="12" /> Terminal
            @if (term.running()) { <span class="sb__count">{{ term.running() }}</span> }
          </button>
          @if (current(); as t) {
            <span class="sb" [class.sb--bad]="blocking() > 0" [class.sb--ok]="!t.diagnostics.length">
              <app-icon [name]="blocking() ? 'alert' : 'shield'" [size]="12" />
              {{ blocking() ? 'Guardian: bloqueado' : t.diagnostics.length ? 'Guardian: ' + t.diagnostics.length + ' aviso(s)' : 'Guardian: sin problemas' }}
            </span>
            @if (t.inspection?.endpoints?.length) { <span class="sb">{{ t.inspection!.endpoints.length }} endpoint(s)</span> }
            <span class="spacer"></span>
            <span class="sb">Ln {{ cursor().line }}, Col {{ cursor().col }}@if (cursor().selected) { ({{ cursor().selected }} sel.) }</span>
            @if (cursor().selection; as s) {
              <button type="button" class="sb sb--btn" [disabled]="analyzing()" (click)="analyzeSelection(current()!.path, s)" title="Guardian explica qué hace, con qué se relaciona en el proyecto y qué impacta">
                {{ analyzing() ? 'Buscando relaciones…' : 'Analizar selección con Guardian' }}
              </button>
            }
            <span class="sb">Espacios: 2</span>
            <span class="sb">UTF-8</span>
            <span class="sb">LF</span>
            <span class="sb">{{ langLabel(t.language) }}</span>
          } @else {
            <span class="sb">Guardian · {{ client.project().name ?? '' }}</span>
            <span class="spacer"></span>
          }
        </footer>
      </section>
      @if (menu(); as m) {
        <app-context-menu [items]="m.items" [x]="m.x" [y]="m.y" [label]="m.label" (pick)="onMenu($event)" (closed)="menu.set(undefined)" />
      }
    }
  `,
  styles: `
    :host { display: block; flex: 1; height: 100%; min-height: 0; }
    .ws.is-window { height: 100dvh; }
    .empty__cta { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-2); }
    .empty, .welcome { display: grid; justify-items: center; gap: var(--space-3); max-width: 520px; margin: var(--space-8) auto; text-align: center; }
    .ws {
      display: grid;
      grid-template-columns: var(--tree-w, 260px) minmax(0, 1fr) 380px;
      grid-template-rows: minmax(0, 1fr) auto;
      height: 100%;
      min-height: 0;
      background: var(--color-surface);
      overflow: hidden;
    }
    .ws.no-inspector { grid-template-columns: var(--tree-w, 260px) minmax(0, 1fr); }
    .ws.no-tree { grid-template-columns: minmax(0, 1fr) 380px; }
    .ws.no-tree.no-inspector { grid-template-columns: minmax(0, 1fr); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .spacer { flex: 1; }

    .tree { position: relative; display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--color-surface-alt); border-right: 1px solid var(--color-border); }
    .tree > * { flex: none; }
    /* Acordeón como el explorador de VS Code: cada sección con su encabezado fijo y su propio scroll. */
    .tree > .panes { flex: 1 1 auto; display: flex; flex-direction: column; min-height: 0; }
    .pane { display: flex; flex-direction: column; min-height: 0; flex: none; border-top: 1px solid var(--color-border); }
    .pane:first-child { border-top: 0; }
    .pane.is-open { flex: 1 1 0; }
    .pane.is-sized { flex: 0 0 var(--pane-h); }
    .pane__head { position: relative; display: flex; align-items: center; margin: 0; background: var(--color-surface-alt); font: inherit; }
    .pane__head .section { padding: var(--space-2) var(--space-4); }
    .pane__act { position: absolute; right: var(--space-2); width: 24px; height: 24px; opacity: 0; transition: opacity var(--dur-fast) var(--ease-standard); }
    .pane__head:hover .pane__act, .pane__act:focus-visible { opacity: 1; }
    .pane__body, .panes > .pane__body { flex: 1 1 auto; min-height: 0; overflow: auto; padding-bottom: var(--space-2); }
    .pane-split { flex: none; height: 6px; margin: -3px 0; position: relative; z-index: 1; cursor: row-resize; background: transparent; transition: background var(--dur-fast) var(--ease-standard); }
    .tree-split { position: absolute; top: 0; right: -3px; bottom: 0; width: 6px; z-index: 2; cursor: col-resize; background: transparent; transition: background var(--dur-fast) var(--ease-standard); }
    .pane-split:hover, .pane-split:focus-visible, .tree-split:hover, .tree-split:focus-visible { background: var(--color-primary-soft); outline: none; }
    .tabs__tree { flex: none; margin-right: var(--space-1); }
    /* Guardian: tamaño natural, como mucho 45 % del alto, para no tapar los archivos. */
    .pane--guardian.is-open { flex: 0 1 auto; max-height: 45%; }
    .pane--details.is-open { flex: 0 1 auto; height: 40%; min-height: 200px; }
    .pane__body--details { display: flex; padding-bottom: 0; overflow: hidden; }
    .inspector--pane { flex: 1; min-height: 0; border-left: 0; }
    .gsub { display: flex; align-items: center; justify-content: space-between; padding: var(--space-2) var(--space-4) 2px; color: var(--color-text-muted); font-size: var(--font-xs); font-weight: 600; }
    .gsub__add { width: 22px; height: 22px; }
    .node--cfg { padding-left: var(--space-3); }
    .cfg-id { flex: none; color: var(--color-primary-strong); font-size: var(--font-xs); }
    .rule-new { display: grid; gap: var(--space-2); margin: var(--space-1) var(--space-3) var(--space-2); padding: var(--space-2); border-radius: var(--radius-sm); background: var(--color-surface); box-shadow: 0 0 0 1px var(--color-primary); }
    .rule-new input, .rule-new select { min-width: 0; min-height: 28px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface-alt); color: var(--color-text); font: inherit; font-size: var(--font-xs); }
    .rule-new__row { display: flex; gap: var(--space-2); }
    .rule-new__id { width: 90px; flex: none; }
    .rule-new select { flex: 1; }
    .rule-new__err { margin: 0; color: var(--color-danger); font-size: var(--font-xs); }
    .small { font-size: var(--font-xs); }
    .tree__head { display: flex; align-items: center; justify-content: space-between; padding: var(--space-3) var(--space-2) var(--space-2) var(--space-4); }
    .tree-msg { margin: 0 var(--space-3) var(--space-2); padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--color-success-soft); font-size: var(--font-xs); }
    .tree-msg--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .tree__title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tree__actions { display: inline-flex; flex: none; }
    .tree__actions .icon-btn { width: 26px; height: 26px; }
    .create { display: flex; align-items: center; gap: var(--space-1); margin: 0 var(--space-3) var(--space-2); padding: 0 var(--space-2); border-radius: var(--radius-sm); background: var(--color-surface); box-shadow: 0 0 0 1px var(--color-primary); color: var(--color-text-muted); }
    .create__dir { max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--font-xs); }
    .create input { flex: 1; min-width: 0; min-height: 30px; border: 0; background: transparent; color: var(--color-text); font-size: var(--font-sm); }
    .create input:focus-visible { outline: none; }
    .find { display: flex; align-items: center; gap: var(--space-2); margin: 0 var(--space-3) var(--space-2); padding: 0 var(--space-3); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text-muted); }
    .find:focus-within { box-shadow: 0 0 0 1px var(--color-primary); }
    .find input { flex: 1; min-height: 32px; border: 0; background: transparent; font-size: var(--font-sm); color: var(--color-text); }
    .find input:focus-visible { outline: none; }
    .section { display: flex; align-items: center; gap: var(--space-2); width: 100%; padding: var(--space-3) var(--space-4) var(--space-1); border: 0; background: none; color: var(--color-text-muted); font-size: var(--font-xs); font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; cursor: pointer; }
    .section--static { cursor: default; }
    .count { margin-left: auto; color: var(--color-text-muted); font-weight: 500; }
    .list { margin: 0; padding: 0 var(--space-2); list-style: none; }
    .group { display: flex; align-items: center; gap: var(--space-1); padding: var(--space-2) var(--space-2) 2px; color: var(--color-text-muted); font-size: var(--font-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .node {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      width: 100%;
      min-height: 30px;
      padding-right: var(--space-2);
      border: 0;
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--color-text);
      font-size: var(--font-sm);
      text-align: left;
      cursor: pointer;
    }
    .node--ep { padding-left: var(--space-6); font-size: var(--font-xs); }
    .node:hover { background: var(--color-surface); }
    .node.is-active { background: var(--color-primary-soft); }
    .node.is-locked { color: var(--color-text-muted); }
    .node__name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .folder { color: var(--color-text-muted); }
    .caret { color: var(--color-text-muted); transition: transform var(--dur-fast) var(--ease-standard); }
    .caret.is-open { transform: rotate(90deg); }
    .caret-space { width: 12px; flex: none; }
    .dot { flex: none; width: 7px; height: 7px; border-radius: var(--radius-full); background: var(--color-primary); }
    .pad { padding: var(--space-3) var(--space-4); }

    .main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    .main > * { flex: none; }
    .main > .editor, .main > .welcome { flex: 1 1 0; min-height: 80px; }
    .main > .welcome { overflow: auto; align-content: center; margin: 0 auto; padding: var(--space-6); }
    .main > .term-panel { flex: 0 0 var(--term-h, 300px); min-height: 120px; }
    .main.term-max > :not(.term-panel):not(.tabs) { display: none; }
    .main.term-max > .term-panel { flex: 1 1 0; }
    .term-split { height: 6px; margin-top: -3px; cursor: row-resize; background: transparent; transition: background var(--dur-fast) var(--ease-standard); }
    .term-split:hover, .term-split:focus-visible { background: var(--color-primary-soft); outline: none; }
    .term-panel { min-height: 0; }
    .sb--btn { min-height: 22px; padding: 0 var(--space-2); border: 0; border-radius: var(--radius-sm); background: transparent; color: inherit; font: inherit; cursor: pointer; }
    .sb--btn:hover, .sb--btn.is-on { background: var(--color-surface); color: var(--color-text); }
    .sb__count { padding: 0 var(--space-1); border-radius: var(--radius-full); background: var(--color-success-soft); color: var(--color-success); }
    .ro-badge { font-size: var(--font-xs); padding: 2px var(--space-2); border-radius: var(--radius-full); background: var(--color-warning-soft); color: var(--color-warning); white-space: nowrap; }
    .bigfile { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); padding: var(--space-2) var(--space-3); font-size: var(--font-xs); background: var(--color-info-soft); color: var(--color-text); border-bottom: 1px solid var(--color-border); }
    .bigfile > span:nth-child(2) { flex: 1 1 320px; }
    .bigfile__bar { position: relative; flex: 0 0 120px; height: 6px; border-radius: var(--radius-full); background: var(--color-surface); overflow: hidden; }
    .bigfile__bar span { position: absolute; top: 0; bottom: 0; min-width: 3px; background: var(--color-info); border-radius: var(--radius-full); }
    .bigfile__actions { display: flex; gap: var(--space-1); flex-wrap: wrap; }
    .tabs { display: flex; align-items: center; gap: var(--space-1); padding: var(--space-2) var(--space-2) 0; overflow-x: auto; background: var(--color-surface-alt); }
    .tab { display: flex; align-items: center; border-radius: var(--radius-sm) var(--radius-sm) 0 0; color: var(--color-text-muted); }
    .tab:hover { color: var(--color-text); }
    .tab.is-active { background: var(--color-surface); color: var(--color-text); }
    .tab__name { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 36px; padding: 0 var(--space-1) 0 var(--space-3); border: 0; background: transparent; color: inherit; font-size: var(--font-sm); white-space: nowrap; cursor: pointer; }
    .tab__x { display: inline-grid; place-items: center; width: 24px; height: 24px; margin-right: var(--space-1); border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .tab.is-pinned .tab__name { padding-left: var(--space-2); }
    .pin { color: var(--color-primary); }
    .rename { display: flex; align-items: center; gap: var(--space-2); padding-right: var(--space-2); min-height: 28px; color: var(--color-text-muted); }
    .rename input { flex: 1; min-width: 0; min-height: 24px; padding: 0 var(--space-1); border: 0; border-radius: var(--radius-sm); background: var(--color-surface); box-shadow: 0 0 0 1px var(--color-primary); color: var(--color-text); font-size: var(--font-sm); }
    .rename input:focus-visible { outline: none; }
    .tab__x:hover { background: var(--color-surface-alt); color: var(--color-text); }

    .toolbar { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--color-border); }
    .crumbs { display: flex; align-items: center; gap: var(--space-1); min-width: 0; overflow: hidden; color: var(--color-text-muted); font-size: var(--font-xs); white-space: nowrap; }
    .crumb--last { color: var(--color-text); }
    .sep { width: 1px; height: 20px; background: var(--color-border); }
    .btn-save { display: inline-flex; flex: none; white-space: nowrap; align-items: center; gap: var(--space-1); min-height: 30px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-sm); background: var(--color-primary); color: var(--color-primary-contrast); font-size: var(--font-xs); cursor: pointer; }
    .btn-save[disabled] { opacity: 0.45; cursor: default; }
    .tool { flex: none; white-space: nowrap; min-height: 30px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-sm); background: var(--color-surface-alt); color: var(--color-text); font-size: var(--font-xs); cursor: pointer; }
    .tool:hover { background: var(--color-primary-soft); }
    .tool--run { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-success); text-decoration: none; }
    .icon-btn { display: inline-grid; place-items: center; width: 30px; height: 30px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .icon-btn:hover, .icon-btn.is-on { background: var(--color-surface); color: var(--color-text); }
    .notice { display: flex; align-items: center; gap: var(--space-2); margin: 0; padding: var(--space-2) var(--space-4); background: var(--color-success-soft); font-size: var(--font-sm); }
    .notice--bad { background: var(--color-warning-soft); }
    .notice .x { margin-left: auto; border: 0; background: none; color: inherit; cursor: pointer; }
    .editor { min-height: 0; overflow: hidden; }
    .welcome__actions { display: flex; flex-wrap: wrap; gap: var(--space-2); justify-content: center; }

    .inspector { min-height: 0; }
    .statusbar { grid-column: 1 / -1; display: flex; align-items: center; gap: var(--space-4); min-height: 26px; padding: 0 var(--space-4); border-top: 1px solid var(--color-border); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); }
    .sb { display: inline-flex; align-items: center; gap: var(--space-1); white-space: nowrap; }
    .sb--ok { color: var(--color-success); }
    .sb--bad { color: var(--color-danger); }

    @media (max-width: 1279px) {
      .ws, .ws.no-inspector { grid-template-columns: var(--tree-w, 240px) minmax(0, 1fr); }
      .ws.no-tree, .ws.no-tree.no-inspector { grid-template-columns: minmax(0, 1fr); }
      .inspector { grid-column: 1 / -1; max-height: 45dvh; border-left: 0; border-top: 1px solid var(--color-border); }
      .ws { height: auto; }
      .editor { height: 60dvh; }
    }
    @media (max-width: 767px) {
      .ws, .ws.no-inspector { grid-template-columns: 1fr; }
      .tree { max-height: 40dvh; border-right: 0; border-bottom: 1px solid var(--color-border); }
      .tree-split { display: none; }
    }
    @media (prefers-reduced-motion: reduce) {
      .caret { transition: none; }
    }
  `,
})
export class Archivos implements OnDestroy {
  protected readonly client = inject(GuardianClient);
  protected readonly term = inject(TerminalSession);
  protected readonly termHeight = signal(this.readTermHeight());
  private readonly work = inject(WorkContext);
  /** /archivos?ruta=src/app.ts abre ese archivo directamente. */
  readonly ruta = input<string>('');

  private readonly children = signal<ReadonlyMap<string, TreeEntryDto[]>>(new Map());
  private readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected readonly endpointFiles = signal<EndpointIndexDto[]>([]);
  /** Explorador estilo VS Code: secciones plegables, reparto de alto entre ellas y ancho (se recuerdan). */
  private readonly layout = readExplorerLayout();
  protected readonly showEndpoints = signal(this.layout.endpoints);
  protected readonly showFiles = signal(this.layout.files);
  protected readonly showGuardian = signal(this.layout.guardian);
  /** Detalles del archivo (API, IA y Guardian): sección plegable del explorador, cerrada al empezar. */
  protected readonly showDetails = signal(this.layout.details);
  /** Reglas de negocio, políticas, configuración y skills de Guardian (editables por ti). */
  protected readonly guardianGroups = signal<GuardianFileGroupDto[]>([]);
  protected readonly ruleCount = computed(() => this.guardianGroups().find((g) => g.id === 'reglas')?.files.length ?? 0);
  protected readonly ruleForm = signal(false);
  protected readonly ruleTitle = signal('');
  protected readonly ruleId = signal('');
  protected readonly ruleCrit = signal<'low' | 'medium' | 'high' | 'critical'>('medium');
  protected readonly ruleError = signal('');
  /** /archivos?ruta=.guardian/benchmark.yaml&clave=resources.pid abre el archivo en esa clave. */
  readonly clave = input<string>('');
  /** /archivos?ventana=1: el editor desacoplado en su propia ventana. */
  readonly ventana = input<string>('');
  protected readonly detached = computed(() => this.ventana() === '1');
  /** El editor está abierto en otra ventana (visto desde la principal). */
  protected readonly elsewhere = signal(false);
  protected readonly hasUnsaved = computed(() => this.tabs().some((t) => t.content !== t.saved));
  /** Avisos entre la ventana principal y la desacoplada (mismo origen). */
  private readonly channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('guardian.editor');
  protected readonly showTree = signal(this.layout.tree);
  protected readonly treeWidth = signal(this.layout.width);
  protected readonly endpointsHeight = signal(this.layout.endpointsHeight);
  private readonly panes = viewChild<ElementRef<HTMLElement>>('panes');
  /** El inspector ya no es una columna: vive en «Detalles del archivo» del explorador. */
  protected readonly showInspector = signal(false);
  protected readonly loadingPart = signal(false);
  protected readonly tabs = signal<Tab[]>([]);
  protected readonly active = signal<string>('');
  protected readonly focusLine = signal<number | undefined>(undefined);
  /** Creación en línea de archivo/carpeta y carpeta destino (la última abierta o la del archivo activo). */
  protected readonly creating = signal<'file' | 'dir' | undefined>(undefined);
  protected readonly targetDir = signal('');
  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');
  /** Menú de clic derecho abierto (árbol, zona vacía del árbol o pestaña). */
  protected readonly menu = signal<{ x: number; y: number; label: string; items: MenuItem[] } | undefined>(undefined);
  private menuTarget?: { kind: 'tree'; entry: TreeEntryDto } | { kind: 'root' } | { kind: 'tab'; path: string };
  /** Archivo/carpeta que se está renombrando en línea. */
  protected readonly renaming = signal<string | undefined>(undefined);
  private readonly renameInput = viewChild<ElementRef<HTMLInputElement>>('renameInput');
  protected readonly query = signal('');
  protected readonly results = signal<string[]>([]);
  protected readonly saving = signal(false);
  protected readonly cursor = signal<{ line: number; col: number; selected: number; selection?: EditorSelection }>({ line: 1, col: 1, selected: 0 });
  protected readonly analyzing = signal(false);
  protected readonly message = signal<{ text: string; bad: boolean } | undefined>(undefined);
  protected readonly editor = viewChild(CodeEditor);

  protected readonly current = computed(() => this.tabs().find((t) => t.path === this.active()));
  protected readonly blocking = computed(() => this.current()?.diagnostics.filter((d) => BLOCKING.has(d.code)).length ?? 0);
  protected readonly crumbs = computed(() => [this.client.project().name ?? '', ...(this.active() ? this.active().split('/') : [])].filter(Boolean));
  protected readonly endpointCount = computed(() => this.endpointFiles().reduce((n, g) => n + g.endpoints.length, 0));

  protected readonly rows = computed<Row[]>(() => {
    const out: Row[] = [];
    const kids = this.children();
    const open = this.expanded();
    const walk = (dir: string, depth: number) => {
      for (const entry of kids.get(dir) ?? []) {
        const isOpen = entry.type === 'dir' && open.has(entry.path);
        out.push({ entry, depth, open: isOpen });
        if (isOpen) walk(entry.path, depth + 1);
      }
    };
    walk('', 0);
    return out;
  });

  private liveTimer?: ReturnType<typeof setTimeout>;
  private searchTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    if (this.client.isDesktop) {
      void this.load('');
      void this.loadEndpoints();
      void this.loadGuardianFiles();
      void this.restoreTabs();
      this.listenWindows();
    }
    // Recuerda las pestañas abiertas de cada proyecto para retomarlo donde lo dejaste.
    effect(() => {
      const key = this.tabsKey();
      const state = { tabs: this.tabs().map((t) => t.path), pinned: this.tabs().filter((t) => t.pinned).map((t) => t.path), active: this.active() };
      if (!key || this.restoring) return;
      try {
        localStorage.setItem(key, JSON.stringify(state));
      } catch {
        /* sin almacenamiento */
      }
    });
    effect(() => this.nameInput()?.nativeElement.focus());
    // Al renombrar se selecciona el nombre sin la extensión, como en WebStorm.
    effect(() => {
      const el = this.renameInput()?.nativeElement;
      if (!el) return;
      el.focus();
      const dot = el.value.lastIndexOf('.');
      el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
    });
    // El chat recibe lo que estás mirando: archivo, línea, fragmento y endpoint.
    effect(() => {
      const t = this.current();
      const c = this.cursor();
      if (!t) return this.work.clear(['file', 'line', 'snippet', 'endpoint']);
      const lines = t.content.split('\n');
      const from = Math.max(0, c.line - 13);
      // Con texto seleccionado, el chat recibe la selección; si no, las líneas alrededor del cursor.
      const snippet = c.selection ? numbered(c.selection) : lines.slice(from, c.line + 12).map((l, i) => `${from + i + 1}| ${l}`).join('\n');
      const eps = t.inspection?.endpoints ?? [];
      const focus = this.focusLine();
      const ep = eps.find((e) => e.line === focus) ?? [...eps].reverse().find((e) => e.line <= c.line);
      this.work.set({ file: t.path, line: c.line, snippet, endpoint: ep ? `${ep.method} ${ep.path}` : undefined });
    });
    effect(() => {
      const r = this.ruta();
      const key = this.clave();
      if (!r || !this.client.isDesktop) return;
      if (!key) return void this.open(r);
      // Abre el archivo en la clave pedida (p. ej. resources.pid), aunque esté comentada.
      void this.client.workspace
        .keyLine(r, key)
        .then((line) => (line ? this.openAt(r, line) : this.open(r)))
        .catch(() => this.open(r));
    });
  }

  /**
   * «Analizar con Guardian»: Guardian busca en el proyecto (sin IA) dónde se usa lo seleccionado,
   * qué usa, quién importa el archivo, endpoints y pruebas; luego lo envía al chat como pregunta
   * con la selección como contexto. La IA explica qué hace, sus relaciones y el impacto de cambiarlo.
   */
  protected async analyzeSelection(path: string, sel: EditorSelection): Promise<void> {
    if (this.analyzing()) return;
    this.analyzing.set(true);
    try {
      const r = await this.client.workspace.relations(path, sel.text, sel.startLine);
      this.work.askChat(r.prompt, { send: true, context: { file: path, line: sel.startLine, snippet: numbered(sel) } });
    } catch (e) {
      this.message.set({ text: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), bad: true });
    } finally {
      this.analyzing.set(false);
    }
  }

  private restoring = true;

  private tabsKey(): string | undefined {
    const p = this.client.project().path;
    return p ? `guardian.tabs.${p}` : undefined;
  }

  private async restoreTabs(): Promise<void> {
    try {
      const key = this.tabsKey();
      const raw = key ? localStorage.getItem(key) : null;
      const saved = raw ? (JSON.parse(raw) as { tabs?: string[]; pinned?: string[]; active?: string }) : undefined;
      if (!this.ruta()) {
        for (const p of (saved?.tabs ?? []).slice(0, 12)) await this.open(p, true);
        const pinned = new Set(saved?.pinned ?? []);
        if (pinned.size) this.tabs.update((list) => list.map((t) => (pinned.has(t.path) ? { ...t, pinned: true } : t)));
        if (saved?.active && this.tabs().some((t) => t.path === saved.active)) this.active.set(saved.active);
      }
    } catch {
      /* pestañas guardadas inválidas: se ignoran */
    } finally {
      this.restoring = false;
    }
  }

  ngOnDestroy(): void {
    this.work.clear(['file', 'line', 'snippet', 'endpoint']);
    if (this.detached()) this.channel?.postMessage('cerrado');
    window.removeEventListener('pagehide', this.onPageHide);
    this.channel?.close();
  }

  private readonly onPageHide = () => {
    if (this.detached()) this.channel?.postMessage('cerrado');
  };

  /** Ventana principal ↔ desacoplada: quién tiene el editor y cuándo vuelve. */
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
      if (ev.data === 'cerrado' && this.elsewhere()) {
        // Vuelve con las pestañas que dejaste en la otra ventana.
        this.elsewhere.set(false);
        this.restoring = true;
        this.tabs.set([]);
        this.active.set('');
        void this.restoreTabs();
      }
    };
    if (this.detached()) ch.postMessage('abierto');
    else ch.postMessage('quien');
  }

  /** Abre el editor en su propia ventana; aquí queda un aviso para traerlo de vuelta. */
  protected detach(): void {
    if (this.hasUnsaved()) return;
    this.elsewhere.set(true);
    void this.client.detachWindow('archivos');
  }

  /** Vuelve el editor a la ventana principal (cierra la desacoplada). */
  protected dock(): void {
    if (this.detached()) {
      if (this.hasUnsaved() && !confirm('Hay cambios sin guardar. ¿Cerrar la ventana del editor de todos modos?')) return;
      window.close();
      return;
    }
    this.channel?.postMessage('acoplar');
  }

  protected name(path: string): string {
    return path.split('/').pop() ?? path;
  }

  protected langLabel(lang: string): string {
    return LANG_LABEL[lang] ?? lang;
  }

  protected dirty(path: string): boolean {
    const t = this.tabs().find((x) => x.path === path);
    return !!t && t.content !== t.saved;
  }

  private async load(dir: string): Promise<void> {
    try {
      const list = await this.client.workspace.tree(dir);
      this.children.update((m) => new Map(m).set(dir, list));
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    }
  }

  private async loadEndpoints(): Promise<void> {
    try {
      this.endpointFiles.set(await this.client.workspace.endpoints());
    } catch {
      /* el índice es una ayuda; el árbol funciona igual */
    }
  }

  protected startCreate(kind: 'file' | 'dir', dir?: string): void {
    this.query.set('');
    if (dir !== undefined) {
      this.targetDir.set(dir);
      if (dir && !this.expanded().has(dir)) void this.toggle(dir);
    }
    this.creating.set(kind);
  }

  protected async commitCreate(raw: string): Promise<void> {
    const kind = this.creating();
    const name = raw.trim().replace(/^\/+/, '');
    if (!kind || !name) return;
    const dir = this.targetDir();
    const path = dir ? `${dir}/${name}` : name;
    try {
      const entry = await this.client.workspace.create(path, kind);
      this.creating.set(undefined);
      // Recarga y expande las carpetas hasta el nuevo elemento.
      const parts = entry.path.split('/');
      const open = new Set(this.expanded());
      for (let i = 1; i < parts.length; i++) open.add(parts.slice(0, i).join('/'));
      for (const d of ['', ...open]) if (entry.path.startsWith(d)) await this.load(d);
      this.expanded.set(open);
      if (kind === 'file') await this.open(entry.path);
      else this.targetDir.set(entry.path);
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    }
  }

  protected async refresh(): Promise<void> {
    const dirs = ['', ...this.expanded()];
    for (const d of dirs) await this.load(d);
    await this.loadEndpoints();
  }

  protected async openProject(): Promise<void> {
    try {
      await this.client.openProject();
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    }
  }

  protected async toggle(dir: string): Promise<void> {
    this.targetDir.set(dir);
    const open = new Set(this.expanded());
    if (open.has(dir)) open.delete(dir);
    else {
      open.add(dir);
      if (!this.children().has(dir)) await this.load(dir);
    }
    this.expanded.set(open);
  }

  protected search(q: string): void {
    this.query.set(q);
    clearTimeout(this.searchTimer);
    if (!q.trim()) return this.results.set([]);
    this.searchTimer = setTimeout(async () => this.results.set(await this.client.workspace.find(q)), 200);
  }

  protected async open(path: string, quiet = false): Promise<void> {
    this.message.set(undefined);
    if (this.tabs().some((t) => t.path === path)) return this.active.set(path);
    try {
      const f = await this.client.workspace.read(path);
      this.tabs.update((list) => [...list, { path: f.path, language: f.language, content: f.content, saved: f.content, hash: f.hash, diagnostics: f.diagnostics, readOnly: f.readOnly, range: f.range }]);
      this.active.set(f.path);
      this.targetDir.set(f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '');
      if (!f.readOnly) void this.inspect(f.path, f.content);
    } catch (e) {
      if (!quiet) this.message.set({ text: (e as Error).message, bad: true });
    }
  }

  /** Archivo grande: carga otra parte (anterior o siguiente) en la misma pestaña. */
  protected async page(t: Tab, dir: 1 | -1 | 0): Promise<void> {
    if (!t.range) return;
    const size = t.range.end - t.range.start || 1;
    const offset = dir === 0 ? 0 : dir === 1 ? t.range.end : Math.max(0, t.range.start - size);
    this.loadingPart.set(true);
    try {
      const f = await this.client.workspace.read(t.path, offset);
      this.patch(t.path, { content: f.content, saved: f.content, range: f.range });
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    } finally {
      this.loadingPart.set(false);
    }
  }

  protected mb(bytes: number): string {
    return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.round(bytes / 1000)} KB`;
  }

  protected pct(t: Tab): number {
    return t.range ? Math.round((t.range.end / t.range.total) * 100) : 100;
  }

  /** Abre el archivo y lleva el cursor al endpoint (como seleccionar una petición en la colección). */
  protected async openAt(path: string, line: number): Promise<void> {
    await this.open(path);
    this.focusLine.set(line);
    setTimeout(() => this.editor()?.goTo(line), 50);
  }

  protected goTo(line: number): void {
    this.focusLine.set(line);
    this.editor()?.goTo(line);
  }

  private async inspect(path: string, content: string): Promise<void> {
    try {
      const inspection = await this.client.workspace.inspect(path, content);
      this.patch(path, { inspection });
    } catch {
      /* el inspector es informativo */
    }
  }

  protected close(path: string): void {
    this.closeMany([path]);
  }

  /** Cierra varias pestañas con una sola confirmación si alguna tiene cambios sin guardar. */
  protected closeMany(paths: string[]): void {
    const set = new Set(paths);
    const dirty = this.tabs().filter((t) => set.has(t.path) && t.content !== t.saved);
    if (dirty.length) {
      const what = dirty.length === 1 ? `${this.name(dirty[0].path)} tiene` : `${dirty.length} archivos tienen`;
      if (!confirm(`${what} cambios sin guardar. ¿Cerrar de todos modos?`)) return;
    }
    const before = this.tabs();
    const rest = before.filter((x) => !set.has(x.path));
    this.tabs.set(rest);
    if (set.has(this.active())) {
      // Como en los IDE: se activa la vecina de la pestaña activa, no la última.
      const idx = before.findIndex((t) => t.path === this.active());
      const near = before.slice(idx + 1).find((t) => !set.has(t.path)) ?? [...before.slice(0, idx)].reverse().find((t) => !set.has(t.path));
      this.active.set(near?.path ?? '');
    }
  }

  // ── Menús de clic derecho ───────────────────────────────────────────────
  private showMenu(ev: MouseEvent, label: string, items: MenuItem[]): void {
    ev.preventDefault();
    ev.stopPropagation();
    // Con la tecla de menú (sin puntero) se abre junto al elemento enfocado.
    let { clientX: x, clientY: y } = ev;
    if (!x && !y && ev.target instanceof HTMLElement) {
      const r = ev.target.getBoundingClientRect();
      x = r.left + 16;
      y = r.bottom;
    }
    this.menu.set({ x, y, label, items });
  }

  protected openTreeMenu(ev: MouseEvent, entry: TreeEntryDto): void {
    this.menuTarget = { kind: 'tree', entry };
    const isDir = entry.type === 'dir';
    const locked = !!entry.locked;
    const items: MenuItem[] = [
      ...(isDir
        ? [{ id: 'toggle', label: this.expanded().has(entry.path) ? 'Contraer' : 'Expandir', icon: 'chevron' }]
        : [{ id: 'open', label: 'Abrir', icon: 'file', disabled: locked }]),
      { id: 'new-file', label: 'Nuevo archivo…', icon: 'plus', sep: true },
      { id: 'new-dir', label: 'Nueva carpeta…', icon: 'folder' },
      { id: 'rename', label: 'Renombrar…', icon: 'code', hint: 'F2', disabled: locked, sep: true },
      { id: 'duplicate', label: 'Duplicar', icon: 'copy', disabled: locked },
      { id: 'trash', label: 'Eliminar', icon: 'trash', hint: '⌘⌫', danger: true, disabled: locked },
      { id: 'copy-rel', label: 'Copiar ruta relativa', icon: 'clip', sep: true },
      { id: 'copy-abs', label: 'Copiar ruta absoluta', icon: 'clip' },
      { id: 'copy-name', label: 'Copiar nombre', icon: 'clip' },
      { id: 'finder', label: 'Mostrar en Finder', icon: 'external', sep: true },
      { id: 'refresh', label: 'Actualizar', icon: 'refresh', sep: true },
    ];
    this.showMenu(ev, `Opciones de ${entry.name}`, items);
  }

  protected openRootMenu(ev: MouseEvent): void {
    this.menuTarget = { kind: 'root' };
    this.showMenu(ev, 'Opciones del proyecto', [
      { id: 'new-file', label: 'Nuevo archivo…', icon: 'plus' },
      { id: 'new-dir', label: 'Nueva carpeta…', icon: 'folder' },
      { id: 'copy-abs', label: 'Copiar ruta del proyecto', icon: 'clip', sep: true },
      { id: 'finder', label: 'Mostrar en Finder', icon: 'external' },
      { id: 'collapse', label: 'Contraer todo', icon: 'chevron', sep: true },
      { id: 'refresh', label: 'Actualizar', icon: 'refresh' },
    ]);
  }

  protected openTabMenu(ev: MouseEvent, path: string): void {
    this.menuTarget = { kind: 'tab', path };
    const list = this.tabs();
    const i = list.findIndex((t) => t.path === path);
    const t = list[i];
    const closable = (arr: Tab[]) => arr.some((x) => !x.pinned);
    this.showMenu(ev, `Opciones de ${this.name(path)}`, [
      { id: 'close', label: 'Cerrar', icon: 'x' },
      { id: 'close-others', label: 'Cerrar otras pestañas', disabled: !closable(list.filter((x) => x.path !== path)) },
      { id: 'close-all', label: 'Cerrar todas las pestañas', disabled: !closable(list) },
      { id: 'close-left', label: 'Cerrar pestañas a la izquierda', disabled: !closable(list.slice(0, i)) },
      { id: 'close-right', label: 'Cerrar pestañas a la derecha', disabled: !closable(list.slice(i + 1)) },
      { id: 'close-saved', label: 'Cerrar las que no tienen cambios', disabled: !list.some((x) => !x.pinned && x.content === x.saved) },
      { id: 'pin', label: t?.pinned ? 'Desfijar pestaña' : 'Fijar pestaña', icon: 'flag', sep: true },
      { id: 'save', label: 'Guardar', icon: 'save', hint: '⌘S', disabled: !t || t.readOnly || t.content === t.saved },
      { id: 'copy-rel', label: 'Copiar ruta relativa', icon: 'clip', sep: true },
      { id: 'copy-abs', label: 'Copiar ruta absoluta', icon: 'clip' },
      { id: 'reveal', label: 'Mostrar en el árbol', icon: 'files', sep: true },
      { id: 'rename', label: 'Renombrar archivo…', icon: 'code' },
      { id: 'finder', label: 'Mostrar en Finder', icon: 'external' },
    ]);
  }

  protected async onMenu(id: string): Promise<void> {
    const target = this.menuTarget;
    if (!target) return;
    const path = target.kind === 'tree' ? target.entry.path : target.kind === 'tab' ? target.path : '';
    const isDir = target.kind === 'tree' ? target.entry.type === 'dir' : target.kind === 'root';
    const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
    const list = this.tabs();
    const i = list.findIndex((t) => t.path === path);
    const unpinned = (arr: Tab[]) => arr.filter((x) => !x.pinned).map((x) => x.path);
    switch (id) {
      case 'open': return this.open(path);
      case 'toggle': return this.toggle(path);
      case 'new-file':
      case 'new-dir':
        return this.startCreate(id === 'new-dir' ? 'dir' : 'file', isDir ? path : dirOf(path));
      case 'rename': {
        const entry = target.kind === 'tree' ? target.entry : { name: this.name(path), path, type: 'file' as const };
        await this.reveal(entry.path);
        return this.startRename(entry);
      }
      case 'duplicate': return target.kind === 'tree' ? this.duplicate(target.entry) : undefined;
      case 'trash': return target.kind === 'tree' ? this.trash(target.entry) : undefined;
      case 'copy-rel': return this.copy(path || '.', 'Ruta relativa copiada.');
      case 'copy-abs': return this.copy(this.absolute(path), 'Ruta absoluta copiada.');
      case 'copy-name': return this.copy(this.name(path), 'Nombre copiado.');
      case 'finder': return this.external('finder', path || undefined);
      case 'refresh': return this.refresh();
      case 'collapse': return this.expanded.set(new Set());
      case 'close': return this.close(path);
      case 'close-others': return this.closeMany(unpinned(list.filter((x) => x.path !== path)));
      case 'close-all': return this.closeMany(unpinned(list));
      case 'close-left': return this.closeMany(unpinned(list.slice(0, i)));
      case 'close-right': return this.closeMany(unpinned(list.slice(i + 1)));
      case 'close-saved': return this.closeMany(unpinned(list.filter((x) => x.content === x.saved)));
      case 'pin': return this.togglePin(path);
      case 'save':
        this.active.set(path);
        return this.saveActive();
      case 'reveal': return this.reveal(path);
    }
  }

  private absolute(rel: string): string {
    const root = (this.client.project().path ?? '').replace(/\/+$/, '');
    return rel ? `${root}/${rel}` : root;
  }

  private async copy(text: string, ok: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.message.set({ text: `${ok} · ${text}`, bad: false });
    } catch {
      this.message.set({ text: 'No se pudo copiar al portapapeles.', bad: true });
    }
  }

  /** Fijar: la pestaña pasa al grupo de fijadas (al inicio); desfijar la deja tras ellas. */
  private togglePin(path: string): void {
    const list = this.tabs();
    const t = list.find((x) => x.path === path);
    if (!t) return;
    const moved = { ...t, pinned: !t.pinned };
    const rest = list.filter((x) => x.path !== path);
    const at = rest.filter((x) => x.pinned).length;
    this.tabs.set([...rest.slice(0, at), moved, ...rest.slice(at)]);
  }

  /** Abre las carpetas hasta la ruta para verla en el árbol. */
  private async reveal(path: string): Promise<void> {
    this.query.set('');
    const parts = path.split('/');
    const open = new Set(this.expanded());
    for (let n = 1; n < parts.length; n++) {
      const d = parts.slice(0, n).join('/');
      if (!this.children().has(d)) await this.load(d);
      open.add(d);
    }
    this.expanded.set(open);
    setTimeout(() => document.querySelector(`.tree [data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'nearest' }), 30);
  }

  protected startRename(entry: TreeEntryDto): void {
    if (entry.locked) return;
    this.creating.set(undefined);
    this.renaming.set(entry.path);
  }

  /** Renombra (o mueve, si el nombre lleva «carpeta/») y actualiza pestañas y carpetas abiertas. */
  protected async commitRename(entry: TreeEntryDto, raw: string): Promise<void> {
    if (this.renaming() !== entry.path) return;
    this.renaming.set(undefined);
    const name = raw.trim().replace(/^\/+|\/+$/g, '');
    if (!name || name === entry.name) return;
    const dir = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
    const to = dir ? `${dir}/${name}` : name;
    const dirtyHere = this.tabs().some((t) => (t.path === entry.path || t.path.startsWith(`${entry.path}/`)) && t.content !== t.saved);
    if (dirtyHere && !confirm('Hay cambios sin guardar en lo que vas a renombrar. Se conservan en el editor con la ruta nueva. ¿Continuar?')) return;
    try {
      const moved = await this.client.workspace.rename(entry.path, to);
      const swap = (p: string) => (p === entry.path ? moved.path : p.startsWith(`${entry.path}/`) ? moved.path + p.slice(entry.path.length) : p);
      this.tabs.update((list) => list.map((t) => ({ ...t, path: swap(t.path) })));
      this.active.set(swap(this.active()));
      this.expanded.set(new Set([...this.expanded()].map(swap)));
      this.children.update((m) => new Map([...m].filter(([k]) => k !== entry.path && !k.startsWith(`${entry.path}/`))));
      const newDir = moved.path.includes('/') ? moved.path.slice(0, moved.path.lastIndexOf('/')) : '';
      await this.load(dir);
      if (newDir !== dir) await this.reveal(moved.path);
      this.message.set({ text: `Renombrado: ${entry.path} → ${moved.path} (queda en la auditoría).`, bad: false });
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    }
  }

  protected async duplicate(entry: TreeEntryDto): Promise<void> {
    if (entry.locked) return;
    try {
      const copy = await this.client.workspace.duplicate(entry.path);
      const dir = copy.path.includes('/') ? copy.path.slice(0, copy.path.lastIndexOf('/')) : '';
      await this.load(dir);
      if (copy.type === 'file') await this.open(copy.path);
      this.startRename(copy);
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    }
  }

  /** «Eliminar» = mover a la papelera de Guardian; se puede recuperar desde .guardian/papelera. */
  protected async trash(entry: TreeEntryDto): Promise<void> {
    if (entry.locked) return;
    const inside = (p: string) => p === entry.path || p.startsWith(`${entry.path}/`);
    const dirty = this.tabs().some((t) => inside(t.path) && t.content !== t.saved);
    const what = entry.type === 'dir' ? `la carpeta «${entry.name}» y todo su contenido` : `«${entry.name}»`;
    if (!confirm(`¿Eliminar ${what}?${dirty ? '\n\nHay cambios sin guardar que se perderán.' : ''}\n\nSe mueve a la papelera de Guardian (.guardian/papelera) y se puede recuperar.`)) return;
    try {
      const r = await this.client.workspace.trash(entry.path);
      const affected = this.tabs().filter((t) => inside(t.path)).map((t) => t.path);
      if (affected.length) {
        const rest = this.tabs().filter((t) => !inside(t.path));
        this.tabs.set(rest);
        if (inside(this.active())) this.active.set(rest.at(-1)?.path ?? '');
      }
      this.expanded.set(new Set([...this.expanded()].filter((p) => !inside(p))));
      const dir = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
      await this.load(dir);
      void this.loadEndpoints();
      this.message.set({ text: `Movido a la papelera: ${r.trashedTo}`, bad: false });
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    }
  }

  private patch(path: string, change: Partial<Tab>): void {
    this.tabs.update((list) => list.map((t) => (t.path === path ? { ...t, ...change } : t)));
  }

  protected onEdit(path: string, content: string): void {
    this.patch(path, { content });
    clearTimeout(this.liveTimer);
    this.liveTimer = setTimeout(async () => {
      try {
        const d = await this.client.workspace.diagnose(path, content);
        this.patch(path, { diagnostics: d.diagnostics });
        await this.inspect(path, content);
      } catch {
        /* el diagnóstico en vivo es opcional; al guardar se verifica igual */
      }
    }, 450);
  }

  protected async saveActive(): Promise<void> {
    const t = this.current();
    if (!t || t.readOnly || t.content === t.saved || this.saving()) return;
    this.saving.set(true);
    try {
      const r = await this.client.workspace.write(t.path, t.content, t.hash);
      if (r.saved) {
        this.patch(t.path, { saved: t.content, hash: r.hash ?? t.hash, diagnostics: r.diagnostics });
        this.message.set({ text: r.diagnostics.length ? `Guardado con ${r.diagnostics.length} aviso(s) registrados en la auditoría.` : 'Guardado. Pasa todas las verificaciones.', bad: r.diagnostics.length > 0 });
        void this.inspect(t.path, t.content);
        void this.loadEndpoints();
        if (t.path.startsWith('.guardian/')) {
          // Reglas, política o configuración: Guardian las validó y ya aplican.
          void this.loadGuardianFiles();
          this.message.set({ text: 'Guardado y validado: la configuración de Guardian ya aplica (queda en la auditoría).', bad: false });
        }
      } else {
        this.patch(t.path, { diagnostics: r.diagnostics.length ? r.diagnostics : t.diagnostics });
        this.message.set({ text: r.blocked ?? 'Guardian no permitió guardar.', bad: true });
      }
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    } finally {
      this.saving.set(false);
    }
  }

  protected async external(editor: ExternalEditor, path?: string): Promise<void> {
    try {
      await this.client.workspace.openExternal(editor, path, path ? this.cursor().line : undefined);
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    }
  }

  // ── Explorador (acordeón y tamaños) ─────────────────────────────────────
  private saveLayout(): void {
    try {
      globalThis.localStorage?.setItem(
        EXPLORER_KEY,
        JSON.stringify({ endpoints: this.showEndpoints(), files: this.showFiles(), guardian: this.showGuardian(), details: this.showDetails(), tree: this.showTree(), width: this.treeWidth(), endpointsHeight: this.endpointsHeight() }),
      );
    } catch {
      /* sin almacenamiento */
    }
  }

  /** Abre o pliega una sección. Si quedan las dos plegadas no pasa nada: se ven solo los encabezados. */
  protected togglePane(which: 'endpoints' | 'files' | 'guardian' | 'details'): void {
    const s = which === 'endpoints' ? this.showEndpoints : which === 'files' ? this.showFiles : which === 'details' ? this.showDetails : this.showGuardian;
    s.set(!s());
    this.saveLayout();
  }

  protected shortId(id: string): string {
    return id.match(/^BR-\d+/)?.[0] ?? id;
  }

  private async loadGuardianFiles(): Promise<void> {
    try {
      this.guardianGroups.set(await this.client.workspace.guardianFiles());
    } catch {
      this.guardianGroups.set([]);
    }
  }

  protected async createRule(): Promise<void> {
    this.ruleError.set('');
    try {
      const r = await this.client.workspace.createRule({ title: this.ruleTitle(), id: this.ruleId() || undefined, criticality: this.ruleCrit() });
      this.ruleForm.set(false);
      this.ruleTitle.set('');
      this.ruleId.set('');
      await this.loadGuardianFiles();
      await this.open(r.path);
    } catch (e) {
      this.ruleError.set(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
    }
  }

  protected toggleTree(): void {
    this.showTree.set(!this.showTree());
    this.saveLayout();
  }

  protected collapseFolders(): void {
    this.expanded.set(new Set());
  }

  protected setTreeWidth(w: number): void {
    this.treeWidth.set(Math.round(Math.min(Math.max(w, 180), Math.min(640, globalThis.innerWidth * 0.5))));
    this.saveLayout();
  }

  /** Alto de Endpoints cuando Archivos también está abierto (0 = mitad del espacio). */
  protected setEndpointsHeight(h: number): void {
    const total = this.panes()?.nativeElement.clientHeight ?? 600;
    const v = h <= 0 ? Math.round(total / 2) : h;
    this.endpointsHeight.set(Math.round(Math.min(Math.max(v, 80), Math.max(120, total - 120))));
    this.saveLayout();
  }

  private drag(ev: PointerEvent, axis: 'x' | 'y', start: number, apply: (v: number) => void): void {
    ev.preventDefault();
    const origin = axis === 'x' ? ev.clientX : ev.clientY;
    document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
    const move = (e: PointerEvent) => apply(start + ((axis === 'x' ? e.clientX : e.clientY) - origin));
    const up = () => {
      document.body.style.cursor = '';
      globalThis.removeEventListener('pointermove', move);
      globalThis.removeEventListener('pointerup', up);
    };
    globalThis.addEventListener('pointermove', move);
    globalThis.addEventListener('pointerup', up);
  }

  protected startTreeResize(ev: PointerEvent): void {
    this.drag(ev, 'x', this.treeWidth(), (v) => this.setTreeWidth(v));
  }

  protected startPaneResize(ev: PointerEvent): void {
    this.drag(ev, 'y', this.endpointsHeight(), (v) => this.setEndpointsHeight(v));
  }

  // ── Terminal ─────────────────────────────────────────────────────────────
  protected onGlobalKey(ev: KeyboardEvent): void {
    if (ev.ctrlKey && (ev.key === '`' || ev.code === 'Backquote')) {
      ev.preventDefault();
      this.term.toggle();
    }
    // ⌘B / Ctrl+B: mostrar u ocultar el explorador, como en VS Code.
    if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'b') {
      ev.preventDefault();
      this.toggleTree();
    }
  }

  private readTermHeight(): number {
    try {
      const v = Number(globalThis.localStorage?.getItem('guardian.term.height'));
      return v >= 120 && v <= 2000 ? v : 300;
    } catch {
      return 300;
    }
  }

  private setTermHeight(h: number): void {
    const v = Math.round(Math.min(Math.max(h, 120), globalThis.innerHeight * 0.8));
    this.termHeight.set(v);
    try {
      globalThis.localStorage?.setItem('guardian.term.height', String(v));
    } catch {
      /* sin almacenamiento */
    }
  }

  protected nudge(delta: number): void {
    this.setTermHeight(this.termHeight() + delta);
  }

  protected startResize(ev: PointerEvent): void {
    ev.preventDefault();
    const startY = ev.clientY;
    const startH = this.termHeight();
    const move = (e: PointerEvent) => this.setTermHeight(startH + (startY - e.clientY));
    const up = () => {
      globalThis.removeEventListener('pointermove', move);
      globalThis.removeEventListener('pointerup', up);
    };
    globalThis.addEventListener('pointermove', move);
    globalThis.addEventListener('pointerup', up);
  }

}
