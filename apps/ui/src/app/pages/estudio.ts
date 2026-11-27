import { ChangeDetectionStrategy, Component, OnDestroy, computed, effect, inject, signal } from '@angular/core';
import { TaskRunner } from '../core/task-runner';
import { Router } from '@angular/router';
import type { DiagnosticDto, PolicySummaryDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { StudioDraft, type StudioFile } from '../core/studio-draft';
import { DEFAULTS, TEMPLATES } from '../core/templates.generated';
import { buildPrompt } from '../core/prompt-builder';
import { WorkContext } from '../core/work-context';
import { CodeEditor } from '../shared/code-editor';
import { FileIcon, MethodBadge } from '../shared/file-icon';
import { Icon } from '../shared/icon';

interface Analysis {
  diagnostics: DiagnosticDto[];
  endpoints: { method: string; path: string; line: number; protected: boolean }[];
}

interface Result {
  status: string;
  taskId: string;
  violations?: { code: string; message: string; file?: string }[];
}

const MAX_FILE_BYTES = 400_000;
const LANG: Record<string, string> = { ts: 'typescript', tsx: 'typescript', js: 'javascript', mjs: 'javascript', jsx: 'javascript', html: 'html', scss: 'css', css: 'css', json: 'json', md: 'markdown', yaml: 'yaml', yml: 'yaml', sql: 'sql' };

/**
 * Estudio de desarrollo (pantalla completa, tipo WebStorm): adjuntos a la izquierda
 * con su vista, el encargo en el centro y lo que Guardian revisará a la derecha.
 */
@Component({
  selector: 'app-estudio',
  imports: [CodeEditor, FileIcon, Icon, MethodBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="studio">
      <header class="top">
        <button type="button" class="icon-btn" (click)="back()" title="Volver" aria-label="Volver"><app-icon name="back" [size]="18" /></button>
        <strong>Estudio de desarrollo</strong>
        <span class="muted">· {{ client.project().name ?? '' }}</span>
        <span class="spacer"></span>
        <label class="select">
          <span class="sr-only">Plantilla de negocio</span>
          <select [value]="templateId()" (change)="useTemplate($any($event.target).value)">
            <option value="">Sin plantilla</option>
            @for (t of templates; track t.id) { <option [value]="t.id">{{ t.title }}</option> }
          </select>
        </label>
        <label class="select">
          <span class="sr-only">Plataforma</span>
          <select [value]="plataforma()" (change)="plataforma.set($any($event.target).value)">
            @for (p of plataformas; track p) { <option [value]="p">{{ p }}</option> }
          </select>
        </label>
        <button type="button" class="send" [disabled]="busy() || task().trim().length < 3" (click)="send()">
          <app-icon [name]="busy() ? 'spark' : 'up'" [size]="16" /> {{ busy() ? 'Validando…' : 'Enviar a la IA' }}
        </button>
      </header>

      <aside class="files" aria-label="Archivos adjuntos">
        <div class="files__head">
          <strong>Adjuntos</strong><span class="muted">{{ draft.files().length }}</span>
        </div>
        <div class="files__add">
          <label class="tool"><app-icon name="clip" [size]="14" /> Desde tu equipo
            <input class="sr-only" type="file" multiple (change)="fromDisk($event)" accept=".ts,.tsx,.js,.jsx,.mjs,.html,.scss,.css,.json,.md,.txt,.yaml,.yml,.sql,.php,.py" />
          </label>
          @if (client.isDesktop) {
            <label class="find">
              <app-icon name="search" [size]="14" />
              <input type="search" placeholder="Del proyecto…" aria-label="Buscar archivo del proyecto" [value]="query()" (input)="search($any($event.target).value)" />
            </label>
            @if (results().length) {
              <ul class="results" role="list">
                @for (r of results(); track r) {
                  <li><button type="button" (click)="fromProject(r)"><app-file-icon [path]="r" /><span>{{ r }}</span><app-icon name="plus" [size]="12" /></button></li>
                }
              </ul>
            }
          }
        </div>
        <ul class="list" role="listbox" aria-label="Adjuntos">
          @for (f of draft.files(); track f.path) {
            <li role="option" [attr.aria-selected]="selected() === f.path">
              <button type="button" class="file" [class.is-active]="selected() === f.path" (click)="selected.set(f.path)">
                <app-file-icon [path]="f.path" />
                <span class="file__name"><span>{{ name(f.path) }}</span><span class="muted">{{ f.source === 'proyecto' ? f.path : 'tu equipo' }} · {{ kb(f.content) }}</span></span>
                @if (count(f.path); as n) { <span class="badge">{{ n }}</span> }
              </button>
              <button type="button" class="x" [attr.aria-label]="'Quitar ' + name(f.path)" (click)="remove(f.path)"><app-icon name="x" [size]="12" /></button>
            </li>
          } @empty {
            <li class="muted pad">Adjunta archivos para que la IA los use como contexto. Guardian filtra secretos y rutas prohibidas antes de enviarlos.</li>
          }
        </ul>
      </aside>

      <main class="center">
        <div class="viewer">
          @if (current(); as f) {
            <div class="viewer__bar"><app-file-icon [path]="f.path" /> <span class="mono">{{ f.path }}</span><span class="muted">· editable: cambia solo la copia que se envía</span></div>
            <app-code-editor [docId]="f.path" [content]="f.content" [language]="lang(f.path)" [diagnostics]="analysis()[f.path]?.diagnostics ?? []" [minimap]="false" (changed)="edit(f.path, $event)" />
          } @else {
            <div class="viewer__empty muted"><app-icon name="files" [size]="28" /><p>Selecciona un adjunto para verlo aquí.</p></div>
          }
        </div>
        <div class="task">
          <div class="task__head"><app-icon name="spark" [size]="16" /> <strong>Encargo</strong><span class="muted">· mismo flujo profesional de las plantillas</span>
            <label class="prod"><input type="checkbox" [checked]="produccion()" (change)="produccion.set(!produccion())" /> Producción</label>
          </div>
          <textarea [value]="task()" (input)="task.set($any($event.target).value)" placeholder="Describe el cambio. Los adjuntos van como contexto." aria-label="Encargo para la IA"></textarea>
          @if (result(); as r) {
            <div class="result" [class.result--ok]="r.status === 'pending_approval'">
              @if (r.status === 'pending_approval') {
                <strong>La propuesta pasó todas las verificaciones.</strong>
                <button type="button" class="send" (click)="openProposal(r.taskId)">Revisar propuesta <app-icon name="arrow" [size]="14" /></button>
              } @else {
                <strong>Guardian rechazó la respuesta de la IA</strong>
                @for (v of r.violations ?? []; track $index) { <p class="muted">[{{ v.code }}] {{ v.file }} — {{ v.message }}</p> }
              }
            </div>
          }
          @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
        </div>
      </main>

      <aside class="guard" aria-label="Lo que Guardian revisará">
        <h3>Guardian revisará</h3>
        <div class="stats">
          <span><strong>{{ policy()?.securityControls?.length ?? '…' }}</strong> controles</span>
          <span><strong>{{ policy()?.rules?.length ?? '…' }}</strong> reglas</span>
          <span><strong>{{ totalEndpoints() }}</strong> endpoints</span>
        </div>
        <ul class="checks" role="list">
          <li><app-icon name="shield" [size]="14" /> Secretos y rutas prohibidas se filtran antes de enviar.</li>
          <li><app-icon name="test" [size]="14" /> Cada endpoint que toque necesita una prueba que lo llame (y 401/403 si es protegido).</li>
          <li><app-icon name="lock" [size]="14" /> Controles de seguridad respondidos uno por uno.</li>
          <li><app-icon name="layers" [size]="14" /> Diseño solo con tus tokens y referencias.</li>
        </ul>

        @if (current(); as f) {
          <h4>{{ name(f.path) }}</h4>
          @if (analysis()[f.path]; as a) {
            @for (e of a.endpoints; track e.method + e.path) {
              <p class="ep"><app-method [method]="e.method" /><span class="mono">{{ e.path }}</span>@if (e.protected) { <app-icon name="lock" [size]="12" /> }</p>
            }
            @for (d of a.diagnostics; track $index) {
              <p class="diag"><span class="mono muted">{{ d.code }}</span><br />{{ d.message }}@if (d.line) { <span class="muted"> · línea {{ d.line }}</span> }</p>
            } @empty { <p class="ok">Sin problemas en este archivo.</p> }
          } @else { <p class="muted">Analizando…</p> }
        }

        @if (policy()?.rules?.length) {
          <h4>Reglas de negocio</h4>
          @for (r of policy()!.rules; track r.id) { <p class="rule"><span class="mono">{{ r.id }}</span> {{ r.title }}</p> }
        }
      </aside>
    </section>
  `,
  styles: `
    :host { display: block; height: 100dvh; background: var(--color-surface-alt); }
    .studio { display: grid; grid-template-columns: 300px minmax(0, 1fr) 340px; grid-template-rows: auto minmax(0, 1fr); height: 100%; }
    .top { grid-column: 1 / -1; display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border-bottom: 1px solid var(--color-border); background: var(--color-surface); }
    .spacer { flex: 1; }
    .muted { color: var(--color-text-muted); font-size: var(--font-xs); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-xs); }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    .pad { padding: var(--space-3); }
    .icon-btn { display: inline-grid; place-items: center; width: 34px; height: 34px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .icon-btn:hover { background: var(--color-surface-alt); color: var(--color-text); }
    .select select { min-height: 34px; padding: 0 var(--space-6) 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font-size: var(--font-sm); }
    .send { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 34px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-sm); background: var(--color-primary); color: var(--color-primary-contrast); font-size: var(--font-sm); font-weight: 600; cursor: pointer; }
    .send[disabled] { opacity: 0.45; cursor: default; }
    .files { display: grid; grid-template-rows: auto auto 1fr; min-height: 0; border-right: 1px solid var(--color-border); background: var(--color-surface-alt); }
    .files__head { display: flex; align-items: center; justify-content: space-between; padding: var(--space-3) var(--space-4) var(--space-2); }
    .files__add { display: grid; gap: var(--space-2); padding: 0 var(--space-3) var(--space-3); }
    .tool { position: relative; display: inline-flex; align-items: center; justify-content: center; gap: var(--space-2); min-height: 34px; border: 1px dashed var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font-size: var(--font-sm); cursor: pointer; }
    .tool:hover { border-color: var(--color-primary); }
    .find { display: flex; align-items: center; gap: var(--space-2); padding: 0 var(--space-3); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text-muted); }
    .find input { flex: 1; min-height: 32px; border: 0; background: transparent; color: var(--color-text); font-size: var(--font-sm); }
    .find input:focus-visible { outline: none; }
    .results { max-height: 200px; margin: 0; padding: var(--space-1); overflow: auto; list-style: none; border-radius: var(--radius-sm); background: var(--color-surface); }
    .results button { display: flex; align-items: center; gap: var(--space-2); width: 100%; min-height: 30px; padding: 0 var(--space-2); border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text); font-size: var(--font-xs); text-align: left; cursor: pointer; }
    .results button span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .results button:hover { background: var(--color-surface-alt); }
    .list { margin: 0; padding: 0 var(--space-2) var(--space-3); overflow: auto; list-style: none; }
    .list li { display: flex; align-items: center; }
    .file { display: flex; align-items: center; gap: var(--space-2); flex: 1; min-width: 0; min-height: 44px; padding: 0 var(--space-2); border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-sm); text-align: left; cursor: pointer; }
    .file:hover { background: var(--color-surface); }
    .file.is-active { background: var(--color-primary-soft); }
    .file__name { display: grid; flex: 1; min-width: 0; }
    .file__name span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .badge { padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-warning-soft); color: var(--color-danger); font-size: var(--font-xs); }
    .x { display: grid; place-items: center; width: 26px; height: 26px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .x:hover { background: var(--color-surface); }
    .center { display: grid; grid-template-rows: minmax(0, 1fr) auto; min-width: 0; min-height: 0; background: var(--color-surface); }
    .viewer { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; }
    .viewer__bar { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border-bottom: 1px solid var(--color-border); }
    .viewer__empty { grid-row: 1 / -1; display: grid; place-items: center; align-content: center; gap: var(--space-2); }
    .task { display: grid; gap: var(--space-2); padding: var(--space-3) var(--space-4) var(--space-4); border-top: 1px solid var(--color-border); }
    .task__head { display: flex; align-items: center; gap: var(--space-2); }
    .prod { display: inline-flex; align-items: center; gap: var(--space-1); margin-left: auto; font-size: var(--font-xs); }
    .prod input { accent-color: var(--color-primary); }
    textarea { min-height: 180px; max-height: 40dvh; padding: var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface-alt); color: var(--color-text); font: var(--font-sm) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace; resize: vertical; }
    textarea:focus-visible { outline: none; border-color: var(--color-primary); }
    .result { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-warning-soft); }
    .result--ok { background: var(--color-success-soft); }
    .result p { flex-basis: 100%; margin: 0; }
    .error { margin: 0; color: var(--color-danger); font-size: var(--font-sm); }
    .guard { display: grid; align-content: start; gap: var(--space-2); padding: var(--space-4); overflow: auto; border-left: 1px solid var(--color-border); background: var(--color-surface); font-size: var(--font-sm); }
    .guard h3 { margin: 0; font-size: var(--font-base); }
    .guard h4 { margin: var(--space-3) 0 0; font-size: var(--font-sm); }
    .stats { display: flex; gap: var(--space-2); }
    .stats span { flex: 1; padding: var(--space-2); border-radius: var(--radius-sm); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); text-align: center; }
    .stats strong { display: block; color: var(--color-text); font-size: var(--font-lg); }
    .checks { display: grid; gap: var(--space-2); margin: var(--space-2) 0 0; padding: 0; list-style: none; color: var(--color-text-muted); font-size: var(--font-xs); }
    .checks li { display: flex; gap: var(--space-2); align-items: flex-start; }
    .ep { display: flex; align-items: center; gap: var(--space-2); margin: 0; }
    .diag { margin: 0; padding: var(--space-2); border-radius: var(--radius-sm); background: var(--color-warning-soft); font-size: var(--font-xs); }
    .ok { margin: 0; color: var(--color-success); font-size: var(--font-xs); }
    .rule { margin: 0; font-size: var(--font-xs); }
    @media (max-width: 1199px) {
      .studio { grid-template-columns: 260px minmax(0, 1fr); }
      .guard { display: none; }
    }
    @media (max-width: 767px) {
      .studio { grid-template-columns: 1fr; grid-template-rows: auto auto minmax(0, 1fr); }
      .files { max-height: 30dvh; }
    }
  `,
})
export class Estudio implements OnDestroy {
  protected readonly client = inject(GuardianClient);
  protected readonly draft = inject(StudioDraft);
  private readonly router = inject(Router);
  private readonly runner = inject(TaskRunner);
  private readonly work = inject(WorkContext);

  protected readonly templates = TEMPLATES;
  protected readonly plataformas = DEFAULTS.parameters.plataforma;
  protected readonly templateId = signal('');
  protected readonly plataforma = signal<string>(DEFAULTS.parameters.plataforma[0]);
  protected readonly produccion = signal(false);
  protected readonly task = signal(this.draft.task());
  protected readonly selected = signal(this.draft.files()[0]?.path ?? '');
  protected readonly query = signal('');
  protected readonly results = signal<string[]>([]);
  protected readonly analysis = signal<Record<string, Analysis>>({});
  protected readonly policy = signal<PolicySummaryDto | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly result = signal<Result | undefined>(undefined);

  protected readonly current = computed(() => this.draft.files().find((f) => f.path === this.selected()));
  protected readonly totalEndpoints = computed(() => Object.values(this.analysis()).reduce((n, a) => n + a.endpoints.length, 0));
  private searchTimer?: ReturnType<typeof setTimeout>;
  private analyzeTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    void this.client.policy().then((p) => this.policy.set(p)).catch(() => undefined);
    for (const f of this.draft.files()) void this.analyze(f);
    effect(() => this.draft.task.set(this.task()));
    effect(() => {
      const f = this.current();
      this.work.set({ file: f?.path, note: this.task().slice(0, 1500) || undefined, snippet: f?.content.slice(0, 4000), line: undefined, endpoint: undefined });
    });
  }

  ngOnDestroy(): void {
    clearTimeout(this.searchTimer);
    clearTimeout(this.analyzeTimer);
    this.work.clear(['file', 'line', 'snippet', 'endpoint', 'note']);
  }

  protected name(path: string): string {
    return path.split('/').pop() ?? path;
  }

  protected kb(content: string): string {
    return `${Math.max(1, Math.round(content.length / 1024))} KB`;
  }

  protected lang(path: string): string {
    return LANG[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'text';
  }

  protected count(path: string): number {
    return this.analysis()[path]?.diagnostics.length ?? 0;
  }

  private async analyze(f: StudioFile): Promise<void> {
    if (!this.client.isDesktop) return;
    try {
      const a = await this.client.workspace.diagnose(f.path, f.content);
      this.analysis.update((m) => ({ ...m, [f.path]: a }));
    } catch {
      /* análisis informativo */
    }
  }

  protected async fromDisk(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    for (const file of files) {
      if (file.size > MAX_FILE_BYTES) {
        this.error.set(`${file.name} supera 400 KB.`);
        continue;
      }
      const f: StudioFile = { path: file.name, content: await file.text(), source: 'equipo' };
      this.draft.add(f);
      this.selected.set(f.path);
      void this.analyze(f);
    }
  }

  protected search(q: string): void {
    this.query.set(q);
    clearTimeout(this.searchTimer);
    if (!q.trim()) return this.results.set([]);
    this.searchTimer = setTimeout(async () => {
      try {
        this.results.set((await this.client.workspace.find(q)).slice(0, 20));
      } catch {
        this.results.set([]); // sin proyecto o sin acceso: sin resultados, sin romper la pantalla
      }
    }, 200);
  }

  protected async fromProject(path: string): Promise<void> {
    try {
      const r = await this.client.workspace.read(path);
      if (r.readOnly) {
        this.error.set(`${r.path} pesa ${(r.size / 1_000_000).toFixed(1)} MB: es demasiado grande para dárselo completo a la IA. Ábrelo en Archivos (solo lectura) o adjunta solo la parte que importa.`);
        return;
      }
      const f: StudioFile = { path: r.path, content: r.content, source: 'proyecto' };
      this.draft.add(f);
      this.selected.set(f.path);
      this.analysis.update((m) => ({ ...m, [f.path]: { diagnostics: r.diagnostics, endpoints: r.endpoints } }));
      this.query.set('');
      this.results.set([]);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected remove(path: string): void {
    this.draft.remove(path);
    if (this.selected() === path) this.selected.set(this.draft.files()[0]?.path ?? '');
  }

  protected edit(path: string, content: string): void {
    this.draft.files.update((list) => list.map((f) => (f.path === path ? { ...f, content } : f)));
    clearTimeout(this.analyzeTimer);
    this.analyzeTimer = setTimeout(() => {
      const f = this.draft.files().find((x) => x.path === path);
      if (f) void this.analyze(f);
    }, 500);
  }

  protected useTemplate(id: string): void {
    this.templateId.set(id);
    const t = TEMPLATES.find((x) => x.id === id);
    if (t) {
      const alcance = DEFAULTS.parameters.alcance[this.produccion() ? 1 : 0] ?? '';
      this.task.set(buildPrompt(t, { plataforma: this.plataforma(), alcance, notas: this.task() }));
    }
  }

  protected async send(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    this.result.set(undefined);
    try {
      const files = this.draft.files().map(({ path, content }) => ({ path, content }));
      // En segundo plano: el progreso (contexto, controles, intentos) se ve en Nueva.
      const job = await this.runner.start({ task: this.task(), files });
      this.draft.reset();
      void this.router.navigate(['/nueva'], { queryParams: { trabajo: job.id } });
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected openProposal(id: string): void {
    this.draft.reset();
    void this.router.navigate(['/propuestas', id]);
  }

  protected back(): void {
    void this.router.navigate(['/nueva']);
  }
}
