import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { resourceError, safeResource } from '../core/safe-resource';
import { ActivatedRoute, Router } from '@angular/router';
import type { SkillDto, SkillStatusDto, SkillStepStatusDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { SkillEditor, type SkillEditorResult } from '../shared/skill-editor';
import { AgentsPanel } from '../shared/agents-panel';

interface EditorState {
  mode: 'skill' | 'step';
  heading: string;
  skill?: SkillDto;
  stepId?: string;
  isNew?: boolean;
}

const STATUS: Record<SkillStepStatusDto['status'], string> = { hecho: 'Hecho', 'en-curso': 'En curso', pendiente: 'Pendiente' };

/**
 * Skills de desarrollo: funcionalidades completas (cuenta, pagos, comunicación, operación)
 * divididas en pasos por facción. Cada paso se construye con contexto acotado y Guardian
 * lo verifica en el código. Diseño según .guardian/design/dashboard/ (tarjetas y listas).
 */
@Component({
  selector: 'app-skills',
  imports: [Icon, SkillEditor, AgentsPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="tabs" role="tablist" aria-label="Skills y agentes">
      <button type="button" role="tab" class="tab" [class.tab--on]="tab() === 'skills'" [attr.aria-selected]="tab() === 'skills'" (click)="setTab('skills')"><app-icon name="layers" [size]="16" /> Skills</button>
      <button type="button" role="tab" class="tab" [class.tab--on]="tab() === 'agentes'" [attr.aria-selected]="tab() === 'agentes'" (click)="setTab('agentes')"><app-icon name="user" [size]="16" /> Agentes</button>
    </nav>
    @if (tab() === 'agentes') {
      <app-agents-panel />
    } @else {
    <header class="head">
      <div>
        <h1>Skills</h1>
        <p class="muted">Funcionalidades completas divididas en pasos pequeños. En cada paso la IA recibe solo lo necesario (endpoints, pantallas, datos, seguridad y pruebas) y Guardian rechaza lo que se salga del paso y verifica en el código lo que se construyó.</p>
      </div>
      <div class="actions">
        <button type="button" class="pill" [disabled]="busy()" (click)="newSkill()"><app-icon name="plus" [size]="16" /> Nuevo skill</button>
        <button type="button" class="pill pill--alt" [disabled]="busy()" (click)="aiOpen.set(!aiOpen())" [attr.aria-expanded]="aiOpen()"><app-icon name="spark" [size]="16" /> Crear con IA</button>
        <label class="pill pill--alt" [class.pill--off]="busy()"><app-icon name="up" [size]="16" /> Importar<input type="file" accept=".yaml,.yml,.json" hidden [disabled]="busy()" (change)="importFile($event)" /></label>
      </div>
    </header>

    @if (aiOpen()) {
      <section class="ai" aria-label="Crear un skill con IA">
        <label for="ai-desc"><strong>Describe la funcionalidad</strong> <span class="muted small">— Guardian propone el skill con sus pasos; lo revisas antes de guardarlo.</span></label>
        <textarea id="ai-desc" rows="3" [value]="aiText()" (input)="aiText.set(val($event))" placeholder="Reservas de citas: el cliente elige servicio, día y hora; el negocio define horarios y confirma; recordatorios por email 24 h antes."></textarea>
        <div class="row">
          <button type="button" class="pill" [disabled]="busy() || aiText().trim().length < 10" (click)="draft()"><app-icon name="spark" [size]="16" /> {{ drafting() ? 'La IA lo prepara…' : 'Proponer skill' }}</button>
          <label class="check small"><input type="checkbox" [checked]="importGlobal()" (change)="importGlobal.set(checked($event))" /> Al importar, guardar también en mis skills</label>
        </div>
      </section>
    }

    @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }
    @if (notice()) { <p class="badge badge-success" role="status">{{ notice() }}</p> }

    @if (ov(); as o) {
      @if (o.facciones.length) {
        <section class="facs" aria-label="Facciones">
          @for (f of o.facciones; track f.id) {
            <span class="fac"><strong>{{ f.title }}</strong><code>/api/{{ f.id }}</code>@if (f.web) { <code>{{ f.web }}</code> }</span>
          }
        </section>
      } @else {
        <p class="muted small">Este proyecto no está dividido en facciones: los pasos se construyen en su única web y API. Para separar clientes, negocios y administración, elige «Webs por facción + API» en Arquitectura.</p>
      }

      <div class="skills">
        @for (s of o.skills; track s.id) {
          <article class="skill" [class.skill--off]="!s.installed">
            <header class="skill__head">
              <span class="bubble"><app-icon [name]="s.icon" [size]="20" /></span>
              <div class="skill__t">
                <h2>{{ s.title }}
                  @if (s.origin === 'proyecto') { <span class="badge">Tuyo</span> }
                  @if (s.origin === 'global' || s.global) { <span class="badge">En mis skills</span> }
                  @if (s.custom) { <span class="badge">Editado por el equipo</span> }
                </h2>
                <p class="muted small">{{ s.summary }}</p>
              </div>
              @if (s.installed) {
                <span class="meter" [style.--p]="pct(s)" [attr.aria-label]="s.done + ' de ' + s.total + ' pasos'"><strong>{{ s.done }}/{{ s.total }}</strong></span>
              }
            </header>

            @if (s.installed) {
              <ol class="steps">
                @for (st of s.steps; track st.id; let i = $index) {
                  <li class="step" [class]="'step step--' + st.status">
                    <button type="button" class="step__row" (click)="toggle(s.id + '/' + st.id)" [attr.aria-expanded]="open() === s.id + '/' + st.id">
                      <span class="dot">@if (st.status === 'hecho') { <app-icon name="check" [size]="12" /> } @else { {{ i + 1 }} }</span>
                      <span class="step__t"><strong>{{ st.title }}</strong><span class="muted small">{{ st.summary }}</span></span>
                      <span class="chips">
                        @for (f of st.facciones; track f.id) { <span class="chip" [class.chip--ok]="f.done" [title]="f.done ? 'Verificado en el código' : 'Falta: ' + f.missing.join(', ')">{{ f.id === '_' ? 'API' : f.id }}</span> }
                      </span>
                      <span class="state">{{ label(st.status) }}</span>
                    </button>
                    @if (open() === s.id + '/' + st.id) {
                      <div class="step__body">
                        @for (f of st.facciones; track f.id) {
                          @if (!f.done) { <p class="small"><strong>{{ f.id === '_' ? 'API común' : f.id }}:</strong> falta {{ f.missing.join(' · ') }}</p> }
                        }
                        <p class="muted small">La IA solo puede tocar:</p>
                        <ul class="scope">@for (g of st.scope; track g) { <li><code>{{ g }}</code></li> }</ul>
                        <div class="row">
                          <button type="button" class="pill" (click)="build(st)" [disabled]="st.status === 'hecho'"><app-icon name="spark" [size]="16" /> {{ st.status === 'en-curso' ? 'Completar este paso' : 'Construir este paso' }}</button>
                          <button type="button" class="ghost" [disabled]="busy()" (click)="editStep(s, st.id)">Editar paso</button>
                          <button type="button" class="ghost" [disabled]="busy() || i === 0" (click)="moveStep(s, st.id, -1)" aria-label="Subir paso">↑</button>
                          <button type="button" class="ghost" [disabled]="busy() || i === s.steps.length - 1" (click)="moveStep(s, st.id, 1)" aria-label="Bajar paso">↓</button>
                          <button type="button" class="ghost ghost--danger" [disabled]="busy() || s.steps.length === 1" (click)="removeStep(s, st)">Quitar paso</button>
                        </div>
                      </div>
                    }
                  </li>
                }
              </ol>
              <footer class="skill__foot">
                @if (s.done < s.total) {
                  <button type="button" class="pill" [disabled]="busy()" (click)="automate(s)"><app-icon name="bolt" [size]="16" /> Automatizar los {{ s.total - s.done }} pasos que faltan</button>
                } @else { <span class="badge badge-success">Completo y verificado</span> }
                <span class="tools">
                  <button type="button" class="ghost" [disabled]="busy()" (click)="addStep(s)"><app-icon name="plus" [size]="14" /> Agregar paso</button>
                  <button type="button" class="ghost" [disabled]="busy()" (click)="editSkill(s)">Editar skill</button>
                  <button type="button" class="ghost" [disabled]="busy()" (click)="exportSkill(s)">Exportar</button>
                  <button type="button" class="ghost" [disabled]="busy()" (click)="share(s, !s.global)">{{ s.global ? 'Quitar de mis skills' : 'Guardar en mis skills' }}</button>
                  <button type="button" class="link small" [disabled]="busy()" (click)="remove(s)">Quitar del proyecto</button>
                </span>
              </footer>
            } @else {
              <ul class="preview">@for (st of s.steps; track st.id) { <li>{{ st.title }}</li> }</ul>
              <footer class="skill__foot">
                <button type="button" class="pill" [disabled]="busy() || !client.isDesktop && !client.connected()" (click)="install(s)"><app-icon name="plus" [size]="16" /> Agregar al proyecto</button>
                <span class="tools">
                  <button type="button" class="ghost" [disabled]="busy()" (click)="exportSkill(s)">Exportar</button>
                  @if (s.origin === 'global') { <button type="button" class="link small" [disabled]="busy()" (click)="share(s, false)">Quitar de mis skills</button> }
                </span>
              </footer>
            }
          </article>
        }
      </div>
    } @else if (overview.error()) {
      <p class="load-error" role="alert">
        <app-icon name="alert" [size]="16" /> No se pudo cargar los skills: {{ errorText(overview) }}
        <button type="button" class="load-error__retry" (click)="overview.reload()"><app-icon name="refresh" [size]="14" /> Reintentar</button>
      </p>
    } @else if (overview.isLoading()) {
      <p class="muted">Cargando los skills…</p>
    }

    @if (editor(); as ed) {
      <app-skill-editor [skill]="ed.skill" [mode]="ed.mode" [stepId]="ed.stepId" [heading]="ed.heading" [busy]="busy()" [error]="editorError()" (saved)="saveEditor(ed, $event)" (closed)="editor.set(undefined)" />
    }
    }
  `,
  styles: `
    .tabs { display: flex; gap: var(--space-2); margin-bottom: var(--space-4); border-bottom: 1px solid var(--color-border); }
    .tab { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border: 0; border-bottom: 2px solid transparent; background: none; color: var(--color-text-muted); font: inherit; font-weight: 600; cursor: pointer; }
    .tab--on { color: var(--color-text); border-bottom-color: var(--color-primary); }
    :host { display: grid; gap: var(--space-6); max-width: 1180px; margin: 0 auto; }
    .head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: var(--space-4); }
    .head h1 { margin-bottom: var(--space-1); }
    .actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .pill--alt { background: var(--color-surface); color: var(--color-text); border: 1px solid var(--color-border); }
    .pill--off { opacity: 0.6; pointer-events: none; }
    .ai { display: grid; gap: var(--space-3); padding: var(--space-4) var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    .ai textarea { width: 100%; box-sizing: border-box; padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface-alt); color: var(--color-text); font: inherit; font-size: var(--font-sm); resize: vertical; }
    .check { display: inline-flex; align-items: center; gap: var(--space-2); }
    .check input { flex: none; width: 18px; height: 18px; min-height: 0; margin: 0; padding: 0; accent-color: var(--color-primary); }
    .tools { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    .ghost { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 32px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: none; color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .ghost[disabled] { opacity: 0.4; cursor: default; }
    .ghost--danger { color: var(--color-danger); }
    .pill:focus-visible, .ghost:focus-visible, .link:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .head p { margin: 0; max-width: 820px; }
    .small { font-size: var(--font-xs); }
    .facs { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .fac { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-sm); }
    .fac code { font-size: var(--font-xs); color: var(--color-text-muted); }
    .skills { display: grid; gap: var(--space-4); }
    .skill { display: grid; gap: var(--space-3); padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    .skill--off { opacity: 0.9; }
    .skill__head { display: flex; gap: var(--space-3); align-items: center; }
    .skill__t { flex: 1; min-width: 0; }
    .skill__t h2 { margin: 0; font-size: var(--font-lg); font-weight: 500; display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; }
    .skill__t p { margin: var(--space-1) 0 0; }
    .bubble { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .meter { --p: 0; display: grid; place-items: center; flex: none; width: 52px; height: 52px; border-radius: var(--radius-full); background: conic-gradient(var(--color-success) calc(var(--p) * 1%), var(--color-surface-alt) 0); }
    .meter strong { display: grid; place-items: center; width: 40px; height: 40px; border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-xs); }
    .steps { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-1); }
    .step { border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .step__row { display: flex; align-items: center; gap: var(--space-3); width: 100%; padding: var(--space-2) var(--space-3); border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .step__row:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; border-radius: var(--radius-md); }
    .dot { display: grid; place-items: center; flex: none; width: 24px; height: 24px; border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-xs); }
    .step--hecho .dot { background: var(--color-success-soft); color: var(--color-success); }
    .step--en-curso .dot { background: var(--color-primary-soft); color: var(--color-primary); }
    .step__t { flex: 1; min-width: 0; display: grid; gap: 2px; font-size: var(--font-sm); }
    .chips { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .chip { padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text-muted); font-size: var(--font-xs); }
    .chip--ok { background: var(--color-success-soft); color: var(--color-success); }
    .state { flex: none; min-width: 72px; text-align: right; font-size: var(--font-xs); color: var(--color-text-muted); }
    .step__body { display: grid; gap: var(--space-2); padding: 0 var(--space-3) var(--space-3) calc(var(--space-3) * 2 + 24px); }
    .step__body p { margin: 0; }
    .step__body p { overflow-wrap: anywhere; }
    .scope { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .scope li { min-width: 0; max-width: 100%; }
    .scope code { display: inline-block; max-width: 100%; padding: 0 var(--space-2); border-radius: var(--radius-sm); background: var(--color-surface); font-size: var(--font-xs); overflow-wrap: anywhere; }
    .row, .skill__foot { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
    .skill__foot { justify-content: space-between; }
    .preview { margin: 0; padding-left: var(--space-6); columns: 2; font-size: var(--font-sm); color: var(--color-text-muted); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 40px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-full); background: var(--color-navy); color: var(--color-primary-contrast); font-size: var(--font-sm); cursor: pointer; }
    .pill[disabled] { opacity: 0.6; cursor: default; }
    .link { border: 0; background: none; color: var(--color-text-muted); text-decoration: underline; font: inherit; cursor: pointer; }
    @media (max-width: 720px) { .chips, .state { display: none; } .preview { columns: 1; } }
  `,
})
export class Skills {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  /** Pestaña: skills o agentes (?tab=agentes abre los agentes directamente). */
  protected readonly tab = signal<'skills' | 'agentes'>(this.route.snapshot.queryParamMap.get('tab') === 'agentes' ? 'agentes' : 'skills');
  protected setTab(t: 'skills' | 'agentes'): void {
    this.tab.set(t);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: t === 'agentes' ? 'agentes' : null, crear: null }, queryParamsHandling: 'merge', replaceUrl: true });
  }
  protected readonly overview = safeResource({ params: () => this.client.projectVersion(), loader: () => this.client.skillsOverview() });
  protected readonly ov = computed(() => this.overview.value());
  protected readonly errorText = resourceError;
  protected readonly open = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly notice = signal('');

  protected label(s: SkillStepStatusDto['status']): string {
    return STATUS[s];
  }
  protected pct(s: SkillStatusDto): number {
    return s.total ? Math.round((s.done / s.total) * 100) : 0;
  }
  protected toggle(key: string): void {
    this.open.update((o) => (o === key ? '' : key));
  }
  protected build(st: SkillStepStatusDto): void {
    void this.router.navigate(['/nueva'], { queryParams: { tarea: st.task } });
  }

  private async run(fn: () => Promise<unknown>, ok: string): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      await fn();
      this.notice.set(ok);
      this.overview.reload();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
  protected install(s: SkillStatusDto): Promise<void> {
    return this.run(() => this.client.skillInstall(s.id), `«${s.title}» agregado: sus pasos ya están en el plan de construcción.`);
  }
  protected remove(s: SkillStatusDto): Promise<void> {
    return this.run(() => this.client.skillRemove(s.id), `«${s.title}» quitado (se conserva una copia en .guardian/skills).`);
  }
  // ── Skills propios ──
  protected readonly editor = signal<EditorState | undefined>(undefined);
  protected readonly editorError = signal('');
  protected readonly aiOpen = signal(false);
  protected readonly aiText = signal('');
  protected readonly drafting = signal(false);
  protected readonly importGlobal = signal(false);

  protected val(e: Event): string {
    return (e.target as HTMLTextAreaElement).value;
  }
  protected checked(e: Event): boolean {
    return (e.target as HTMLInputElement).checked;
  }

  protected newSkill(): void {
    this.editorError.set('');
    this.editor.set({ mode: 'skill', heading: 'Nuevo skill', isNew: true });
  }
  private async withSkill(id: string, fn: (skill: SkillDto) => void): Promise<void> {
    this.error.set('');
    try {
      fn(await this.client.skillGet(id));
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }
  protected editSkill(s: SkillStatusDto): Promise<void> {
    this.editorError.set('');
    return this.withSkill(s.id, (skill) => this.editor.set({ mode: 'skill', heading: `Editar «${s.title}»`, skill }));
  }
  protected addStep(s: SkillStatusDto): Promise<void> {
    this.editorError.set('');
    return this.withSkill(s.id, (skill) => this.editor.set({ mode: 'step', heading: `Nuevo paso en «${s.title}»`, skill }));
  }
  protected editStep(s: SkillStatusDto, stepId: string): Promise<void> {
    this.editorError.set('');
    return this.withSkill(s.id, (skill) => this.editor.set({ mode: 'step', heading: 'Editar paso', skill, stepId }));
  }

  protected async saveEditor(ed: EditorState, r: SkillEditorResult): Promise<void> {
    this.busy.set(true);
    this.editorError.set('');
    try {
      if (ed.mode === 'step' && r.step) {
        await this.client.skillStepSave({ skillId: r.skill.id, step: r.step, previousId: r.previousStepId });
        this.notice.set(r.previousStepId ? `Paso «${r.step.title}» actualizado.` : `Paso «${r.step.title}» agregado a «${r.skill.title}».`);
      } else {
        await this.client.skillSave({ skill: r.skill, global: r.global, isNew: ed.isNew, previousId: ed.isNew ? undefined : ed.skill?.id });
        this.notice.set(`«${r.skill.title}» guardado en el proyecto${r.global ? ' y en tus skills' : ''}: sus pasos ya están en el plan de construcción.`);
      }
      this.editor.set(undefined);
      this.overview.reload();
    } catch (e) {
      this.editorError.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected removeStep(s: SkillStatusDto, st: SkillStepStatusDto): Promise<void> {
    return this.run(() => this.client.skillStepRemove({ skillId: s.id, stepId: st.id }), `Paso «${st.title}» quitado de «${s.title}».`);
  }
  protected moveStep(s: SkillStatusDto, stepId: string, delta: -1 | 1): Promise<void> {
    return this.run(() => this.client.skillStepMove({ skillId: s.id, stepId, delta }), 'Orden de los pasos actualizado.');
  }
  protected share(s: SkillStatusDto, global: boolean): Promise<void> {
    return this.run(
      () => this.client.skillShare({ id: s.id, global }),
      global ? `«${s.title}» guardado en tus skills: ya lo puedes agregar en tus otros proyectos.` : `«${s.title}» quitado de tus skills (los proyectos que lo tienen lo conservan).`,
    );
  }

  protected async exportSkill(s: SkillStatusDto): Promise<void> {
    this.error.set('');
    try {
      const r = await this.client.skillExport(s.id);
      const url = URL.createObjectURL(new Blob([r.yaml], { type: 'text/yaml' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = r.file;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.notice.set(`«${s.title}» exportado como ${r.file}.`);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected async importFile(e: Event): Promise<void> {
    const inputEl = e.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    inputEl.value = '';
    if (!file) return;
    if (file.size > 400_000) {
      this.error.set('El archivo es demasiado grande para un skill.');
      return;
    }
    const yaml = await file.text();
    await this.run(() => this.client.skillImport({ yaml, global: this.importGlobal() }), `Skill importado desde ${file.name}${this.importGlobal() ? ' (también en tus skills)' : ''}.`);
  }

  protected async draft(): Promise<void> {
    this.busy.set(true);
    this.drafting.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      const skill = await this.client.skillDraft(this.aiText());
      this.editorError.set('');
      // Propuesta: se revisa en el editor; el id lo decide Guardian al guardar.
      this.editor.set({ mode: 'skill', heading: 'Revisa el skill que propone la IA', skill, isNew: true });
    } catch (err) {
      this.error.set((err as Error).message);
    } finally {
      this.busy.set(false);
      this.drafting.set(false);
    }
  }

  protected automate(s: SkillStatusDto): Promise<void> {
    return this.run(() => this.client.automationCreate({ fromSkill: s.id }), `Automatización creada: Guardian prepara un paso de «${s.title}» a la vez y espera tu aprobación en cada uno.`);
  }
}
