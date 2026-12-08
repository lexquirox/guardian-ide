import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { GuardianClient } from '../core/guardian-client';
import { StudioDraft } from '../core/studio-draft';
import { buildPrompt, productionSection } from '../core/prompt-builder';
import { DEFAULTS, TEMPLATES, type BusinessTemplate } from '../core/templates.generated';
import { Icon } from '../shared/icon';
import { ConfigLink } from '../shared/config-link';
import { Mascot } from '../shared/mascot';
import { TaskProgress } from '../shared/task-progress';
import { TaskRunner } from '../core/task-runner';
import { AgentPick, withAgent } from '../shared/agent-pick';
import { ChatBubble } from '../shared/chat-bubble';
import { WorkContext } from '../core/work-context';

interface Result {
  status: string;
  taskId: string;
  violations?: { code: string; message: string; file?: string }[];
}

const MAX_FILE_BYTES = 400_000;

/**
 * Nueva tarea con estilo "composer".
 * Referencias: .guardian/design/composer/composer-ia.jpg y composer.md
 * Plantillas: .guardian/templates/negocios.yaml (mismo flujo profesional para todos los negocios).
 */
@Component({
  selector: 'app-nueva',
  imports: [FormsModule, Icon, Mascot, TaskProgress, ConfigLink, ChatBubble, AgentPick],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <button type="button" class="mascot-btn" (click)="mascot.bark()" title="Guardian" aria-label="Guardian (ladra)">
        <app-mascot #mascot [size]="48" [glow]="true" [busy]="busy()" />
      </button>
      <div class="head__text">
        <h1 class="greet">{{ greeting() }}, ¿qué vamos a construir <span class="accent">hoy</span>?</h1>
        <p class="muted">Pregunta o pide un cambio: es la misma conversación del chat, con las tareas y sus propuestas en un solo lugar.</p>
      </div>
      <div class="head__tools">
        <button type="button" class="ghost" [class.is-on]="showTpl() || !!template()" (click)="toggleTpl()" [attr.aria-expanded]="showTpl() || !!template()"><app-icon name="layers" [size]="14" /> Plantillas de negocio</button>
        <button type="button" class="ghost" (click)="openStudio()"><app-icon name="expand" [size]="14" /> Estudio</button>
      </div>
    </header>

    @if (job(); as j) {
      <app-task-progress [job]="j" [task]="runner.taskOf(j.id)" (close)="newTask()" (retry)="retryEdit(j.id)" (cancel)="runner.cancel(j.id)" />
      @if (otherRunning().length) {
        <p class="muted others">En la cola de la IA (de a una): @for (o of otherRunning(); track o.id) { <button type="button" class="link" (click)="runner.open(o.id)">{{ o.status === 'running' ? '▶ ' : (o.position ? o.position + '. ' : '') }}{{ o.title }}</button> }</p>
      }
    }
    @if (showTpl() || template()) {
    <form class="composer" (submit)="$event.preventDefault(); send()">
      @if (template(); as t) {
        <div class="composer__chips">
          <span class="chip chip--tpl"><app-icon [name]="t.icon" [size]="14" /> {{ t.title }}
            <button type="button" class="chip__x" aria-label="Quitar plantilla" (click)="clearTemplate()"><app-icon name="x" [size]="12" /></button>
          </span>
          <label class="tool tool--text">
            <span class="tool__label">Recurso</span>
            <input
              type="text"
              name="recurso"
              maxlength="60"
              [ngModel]="recurso()"
              (ngModelChange)="recurso.set($event)"
              [placeholder]="t.recurso ?? 'Pedido'"
              aria-label="Recurso principal del negocio"
            />
          </label>
          @if (edited()) {
            <button type="button" class="link" (click)="resetPrompt()">Restablecer plantilla</button>
          }
        </div>
      }
      <div class="composer__input">
        <app-icon name="spark" [size]="18" />
        <textarea
          [ngModel]="task()"
          (ngModelChange)="onType($event)"
          name="task"
          [rows]="template() ? 12 : 4"
          placeholder="Describe el cambio o elige una plantilla de negocio abajo…"
          aria-label="Tarea para la IA"
        ></textarea>
      </div>
      <div class="composer__chips"><app-agent-pick [task]="task()" [(selected)]="agentId" /></div>

      @if (fileName()) {
        <div class="composer__chips">
          <span class="chip"><app-icon name="clip" [size]="14" /> {{ fileName() }}
            <button type="button" class="chip__x" aria-label="Quitar archivo" (click)="clearFile()"><app-icon name="x" [size]="12" /></button>
          </span>
        </div>
      }

      <div class="composer__bar">
        <input #fileInput class="sr-only" type="file" multiple (change)="attach($event)" accept=".ts,.tsx,.js,.jsx,.mjs,.html,.scss,.css,.json,.md,.txt,.yaml,.yml,.sql,.php,.py" tabindex="-1" aria-hidden="true" />
        <label class="pick pick--menu" title="Más opciones">
          <app-icon name="plus" [size]="16" />
          <span class="sr-only">Más opciones</span>
          <select [value]="''" (change)="onMenu($any($event.target))" name="menu" aria-label="Más opciones">
            <option value="" disabled>Opciones</option>
            <option value="adjuntar">Adjuntar archivos…</option>
            <option value="estudio">Abrir el Estudio (pantalla completa)</option>
            <optgroup label="Plataforma">
              @for (p of plataformas; track p) { <option [value]="'plat:' + p">{{ p === plataforma() ? '✓ ' : '' }}{{ p }}</option> }
            </optgroup>
          </select>
        </label>
        <label class="pick pick--grow">
          <app-icon [name]="template()?.icon ?? 'layers'" [size]="16" />
          <span class="sr-only">Tipo de negocio</span>
          <select [ngModel]="template()?.id ?? ''" (ngModelChange)="pick($event)" name="tpl" aria-label="Tipo de negocio">
            <option value="">Tipo de negocio</option>
            @for (t of templates; track t.id) { <option [value]="t.id">{{ t.title }}</option> }
          </select>
        </label>
        <span class="plat muted" [title]="'Plataforma: ' + plataforma()">{{ plataformaCorta() }}</span>

        <span class="spacer"></span>

        <label class="switch">
          <input type="checkbox" role="switch" [ngModel]="produccion()" (ngModelChange)="produccion.set($event)" name="produccion" />
          <span class="switch__track" aria-hidden="true"></span>
          <span class="switch__label">Producción</span>
        </label>
        <button class="send" type="submit" [disabled]="busy() || task().trim().length < 3" [attr.aria-label]="busy() ? 'Verificando' : 'Enviar a la IA'" title="Enviar a la IA">
          <app-icon [name]="busy() ? 'spark' : 'up'" [size]="18" />
        </button>
      </div>
    </form>

    @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }

    <section class="examples">
      <h2 class="eyebrow">Empieza con un negocio de ejemplo</h2>
      <div class="examples__grid">
        @for (t of templates; track t.id) {
          <button type="button" class="example" [class.is-active]="template()?.id === t.id" (click)="pick(t.id)">
            <span class="example__text"><strong>{{ t.title }}</strong><span>{{ t.summary }}</span></span>
            <app-icon [name]="t.icon" [size]="18" />
          </button>
        }
      </div>
      <p class="muted hint">Todas las plantillas siguen el mismo flujo: objetivo, usuarios, reglas, datos, máquina de estados, seguridad, perímetro web/móvil, secretos, auditoría, diseño, entregables, pruebas de endpoints y aceptación. Edítalas en <app-config-link path=".guardian/templates/negocios.yaml" />.</p>
    </section>
    }
    <app-chat-bubble class="conv" [page]="true" [startInTaskMode]="true" />
  `,
  styles: `
    :host { position: relative; isolation: isolate; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto auto 1fr; gap: var(--space-4); max-width: 960px; min-height: calc(100dvh - 6 * var(--space-4)); margin: 0 auto; }
    .head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
    .head__text { flex: 1; min-width: 240px; }
    .head__text .muted { margin: var(--space-1) 0 0; font-size: var(--font-sm); }
    .head__tools { display: flex; gap: var(--space-2); }
    .ghost { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 34px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .ghost.is-on { border-color: var(--color-primary); color: var(--color-primary); }
    .ghost:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .conv { display: flex; min-height: 520px; border: 1px solid var(--color-border); border-radius: var(--radius-lg); overflow: hidden; background: var(--color-surface); }
    /* Ningún hijo puede ensanchar la página (textos largos en tareas recientes o en el encargo). */
    :host > * { min-width: 0; }
    .hero { display: grid; justify-items: center; gap: var(--space-4); text-align: center; }
    .mascot-btn { display: grid; place-items: center; padding: 0; border: 0; border-radius: var(--radius-full); background: transparent; cursor: pointer; }
    .mascot-btn:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 4px; }
    .others { margin: 0; text-align: center; }
    .link { padding: 0 var(--space-1); border: 0; background: none; color: var(--color-primary); font: inherit; cursor: pointer; }
    .recent { display: grid; gap: var(--space-2); }
    .recent__item { display: flex; align-items: center; gap: var(--space-2); min-width: 0; max-width: 100%; min-height: 40px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); text-align: left; cursor: pointer; }
    .recent__item span:first-of-type { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .recent__item:hover { border-color: var(--color-primary); }
    .greet { font-size: var(--font-lg); font-weight: 500; line-height: 1.25; margin: 0; }
    .accent { color: var(--color-accent); }

    .composer {
      display: grid;
      gap: var(--space-3);
      padding: var(--space-3) var(--space-3) var(--space-3) var(--space-4);
      border: 1px solid var(--color-border);
      border-radius: var(--radius-lg);
      background: var(--color-surface);
      box-shadow: 0 8px 24px var(--color-shadow-soft);
      transition: box-shadow var(--dur-base) var(--ease-standard), border-color var(--dur-base) var(--ease-standard);
    }
    .composer:focus-within { border-color: var(--color-primary); box-shadow: 0 8px 32px var(--color-shadow-primary); }
    .composer__input { display: flex; gap: var(--space-3); align-items: flex-start; padding-top: var(--space-2); color: var(--color-accent); }
    .composer__input textarea {
      flex: 1;
      min-height: 96px;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--color-text);
      resize: vertical;
      outline: none;
      line-height: 1.5;
    }
    .composer__input textarea::placeholder { color: var(--color-text-muted); }

    .composer__chips { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: var(--space-2);
      min-height: 32px;
      padding: 0 var(--space-2) 0 var(--space-3);
      border-radius: var(--radius-full);
      background: var(--color-surface-alt);
      font-size: var(--font-sm);
    }
    .chip--tpl { background: var(--color-accent-soft); color: var(--color-accent); }
    .chip__x { display: grid; place-items: center; width: 24px; height: 24px; border: 0; border-radius: var(--radius-full); background: transparent; color: inherit; cursor: pointer; }
    .link { border: 0; background: none; color: var(--color-primary); font-size: var(--font-sm); cursor: pointer; }

    .composer__bar { display: flex; flex-wrap: nowrap; align-items: center; gap: var(--space-2); min-width: 0; padding-top: var(--space-3); border-top: 1px solid var(--color-border); }
    .composer__bar .switch, .composer__bar .send { flex: none; }
    .pick { position: relative; display: inline-flex; align-items: center; gap: var(--space-2); flex: none; min-width: 0; height: 40px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font-size: var(--font-sm); cursor: pointer; }
    .pick:hover { background: var(--color-surface-alt); }
    .pick:focus-within { border-color: var(--color-primary); }
    .pick select { min-width: 0; max-width: 220px; height: 38px; padding: 0 var(--space-4) 0 0; border: 0; background: transparent; color: inherit; font-size: var(--font-sm); cursor: pointer; text-overflow: ellipsis; }
    .pick select:focus-visible { outline: none; }
    .pick--menu { width: 40px; justify-content: center; padding: 0; }
    .pick--menu select { position: absolute; inset: 0; max-width: none; opacity: 0; }
    .pick--grow { flex: 0 1 auto; }
    .plat { flex: 0 1 auto; min-width: 0; overflow: hidden; font-size: var(--font-xs); text-overflow: ellipsis; white-space: nowrap; }
    @media (max-width: 560px) { .plat, .switch__label { display: none; } }
    .spacer { flex: 1; }
    .tool {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: var(--space-2);
      min-height: 40px;
      padding: 0 var(--space-3);
      border: 1px solid var(--color-border);
      border-radius: var(--radius-sm);
      background: var(--color-surface);
      font-size: var(--font-sm);
      cursor: pointer;
      transition: background var(--dur-fast) var(--ease-standard);
    }
    .tool:hover { background: var(--color-surface-alt); }
    .tool--select { padding: 0; }
    .tool select {
      min-height: 38px;
      width: auto;
      max-width: 180px;
      padding: 0 var(--space-6) 0 var(--space-3);
      border: 0;
      background: transparent;
      font-size: var(--font-sm);
      cursor: pointer;
    }
    .tool--text { cursor: text; padding-right: 0; min-height: 32px; border-radius: var(--radius-full); }
    .tool__label { color: var(--color-text-muted); }
    .tool--text input {
      min-height: 30px;
      width: 150px;
      padding: 0 var(--space-3) 0 0;
      border: 0;
      background: transparent;
      font-size: var(--font-sm);
    }
    .tool--text input:focus-visible { outline: none; }
    .tool--text:focus-within { border-color: var(--color-primary); }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

    .switch { display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--font-sm); cursor: pointer; }
    .switch input { position: absolute; opacity: 0; width: 1px; height: 1px; }
    .switch__track {
      position: relative;
      width: 36px;
      height: 20px;
      border-radius: var(--radius-full);
      background: var(--color-border);
      transition: background var(--dur-fast) var(--ease-standard);
    }
    .switch__track::after {
      content: '';
      position: absolute;
      top: 3px;
      left: 3px;
      width: 14px;
      height: 14px;
      border-radius: var(--radius-full);
      background: var(--color-surface);
      transition: transform var(--dur-fast) var(--ease-standard);
    }
    .switch input:checked + .switch__track { background: var(--color-accent); }
    .switch input:checked + .switch__track::after { transform: translateX(16px); }
    .switch input:focus-visible + .switch__track { outline: 2px solid var(--color-primary); outline-offset: 2px; }

    .send {
      display: grid;
      place-items: center;
      width: 40px;
      height: 40px;
      border: 0;
      border-radius: var(--radius-sm);
      background: var(--color-navy);
      color: var(--color-primary-contrast);
      cursor: pointer;
      transition: transform var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard);
    }
    .send:hover:not([disabled]) { background: var(--color-primary); }
    .send:active:not([disabled]) { transform: scale(0.94); }
    .send[disabled] { opacity: 0.4; cursor: not-allowed; }
    .send:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }

    .status { text-align: center; }
    .result { display: grid; gap: var(--space-3); justify-items: start; padding: var(--space-6); border-radius: var(--radius-lg); background: var(--color-surface); border: 1px solid var(--color-danger); }
    .result--ok { border-color: var(--color-success); }

    .eyebrow { font-size: var(--font-xs); font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--color-text-muted); margin: 0 0 var(--space-3); }
    .examples__grid { display: grid; gap: var(--space-3); grid-template-columns: repeat(2, 1fr); }
    .example {
      display: grid;
      align-content: space-between;
      gap: var(--space-4);
      min-height: 112px;
      padding: var(--space-3);
      border: 1px solid transparent;
      border-radius: var(--radius-sm);
      background: var(--color-surface);
      color: var(--color-text);
      font: inherit;
      text-align: left;
      cursor: pointer;
      transition: transform var(--dur-base) var(--ease-standard), border-color var(--dur-base) var(--ease-standard);
    }
    .example:hover { transform: translateY(-4px); }
    .example:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .example.is-active { border-color: var(--color-accent); background: var(--color-accent-soft); }
    .example__text { display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .example__text span { color: var(--color-text-muted); }
    .hint { margin-top: var(--space-3); }
    code { font-size: var(--font-xs); }

    @media (min-width: 720px) {
      :host { padding-top: var(--space-8); }
      .greet { font-size: var(--font-2xl); }
      .examples__grid { grid-template-columns: repeat(3, 1fr); }
    }
    @media (prefers-reduced-motion: reduce) {
      .example:hover { transform: none; }
    }
  `,
})
export class Nueva {
  private readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  private readonly draft = inject(StudioDraft);

  /** Parámetros de la URL: /nueva?plantilla=barberia o ?tarea=… (desde el dashboard). */
  readonly plantilla = input<string>('');
  readonly tarea = input<string>('');

  protected readonly templates = TEMPLATES;
  protected readonly plataformas = DEFAULTS.parameters.plataforma;
  protected readonly template = signal<BusinessTemplate | undefined>(undefined);
  protected readonly plataforma = signal<string>(DEFAULTS.parameters.plataforma[0]);
  protected readonly produccion = signal(false);
  /** Entidad concreta del negocio (reemplaza {recurso} en la plantilla). */
  protected readonly recurso = signal('');
  protected readonly task = signal('');
  /** Agente que hace la tarea (sugerido o elegido). */
  protected readonly agentId = signal<string | undefined>(undefined);
  protected readonly edited = signal(false);
  protected readonly fileName = signal('');
  private readonly fileContent = signal('');
  protected readonly busy = signal(false);
  protected readonly result = signal<Result | undefined>(undefined);
  protected readonly runner = inject(TaskRunner);
  protected readonly job = this.runner.currentJob;
  protected readonly otherRunning = computed(() => this.runner.active().filter((j) => j.id !== this.runner.current()));
  /** El encargo detallado (plantillas de negocio, plataforma, producción) se abre a pedido. */
  protected readonly showTpl = signal(false);
  private readonly work = inject(WorkContext);
  readonly trabajo = input<string>('');
  protected readonly error = signal('');

  protected readonly greeting = computed(() => {
    const h = new Date().getHours();
    return h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches';
  });

  private readonly built = computed(() => {
    const t = this.template();
    if (!t) return '';
    const alcance = DEFAULTS.parameters.alcance[this.produccion() ? 1 : 0] ?? '';
    return buildPrompt(t, { plataforma: this.plataforma(), alcance, recurso: this.recurso() });
  });

  constructor() {
    // Plantilla o tarea recibidas por la URL (una sola vez).
    effect(() => {
      const id = this.plantilla();
      if (id && !this.template()) this.pick(id);
      // Otras pantallas mandan una tarea lista: se deja en la conversación, en «Pedir un cambio».
      const t = this.tarea();
      if (t && !this.task()) {
        this.task.set(t);
        untracked(() => {
          this.runner.clearCurrent();
          this.work.askChat(t);
        });
      }
      const w = this.trabajo();
      if (w) untracked(() => this.runner.open(w));
    });
    // Si el usuario no editó el texto, se regenera al cambiar plantilla o parámetros.
    effect(() => {
      const b = this.built();
      if (b && !this.edited()) this.task.set(b);
    });
  }

  pick(id: string): void {
    const t = TEMPLATES.find((x) => x.id === id);
    this.template.set(t);
    this.edited.set(false);
    if (!t) this.task.set('');
  }

  protected toggleTpl(): void {
    if (this.template()) {
      this.clearTemplate();
      this.showTpl.set(false);
    } else this.showTpl.update((v) => !v);
  }

  clearTemplate(): void {
    this.pick('');
  }

  resetPrompt(): void {
    this.edited.set(false);
    this.task.set(this.built());
  }

  onType(v: string): void {
    this.task.set(v);
    if (this.template()) this.edited.set(v !== this.built());
  }

  /** Con archivos adjuntos la tarea se abre en el Estudio (pantalla completa, tipo WebStorm). */
  async attach(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    const big = files.find((f) => f.size > MAX_FILE_BYTES);
    if (big) {
      this.error.set(`${big.name} supera 400 KB.`);
      return;
    }
    this.error.set('');
    for (const f of files) this.draft.add({ path: f.name, content: await f.text(), source: 'equipo' });
    this.draft.task.set(this.task());
    await this.router.navigate(['/estudio']);
  }

  private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');
  private readonly mascot = viewChild<Mascot>('mascot');

  protected plataformaCorta(): string {
    return this.plataforma().replace(/\s*\(.*\)\s*$/, '');
  }

  /** Menú de opciones (select): adjuntar, Estudio y plataforma en un solo lugar. */
  protected onMenu(el: HTMLSelectElement): void {
    const v = el.value;
    el.value = '';
    if (v === 'adjuntar') this.fileInput()?.nativeElement.click();
    else if (v === 'estudio') this.openStudio();
    else if (v.startsWith('plat:')) this.plataforma.set(v.slice(5));
  }

  openStudio(): void {
    this.draft.task.set(this.task());
    void this.router.navigate(['/estudio']);
  }

  clearFile(): void {
    this.fileName.set('');
    this.fileContent.set('');
  }

  async send(): Promise<void> {
    this.mascot()?.bark(false);
    this.busy.set(true);
    this.error.set('');
    this.result.set(undefined);
    try {
      const files = this.fileName() ? [{ path: this.fileName(), content: this.fileContent() }] : [];
      // Encargo libre con "Producción" activado: se añaden los requisitos de pase a producción.
      let task = this.task();
      if (this.produccion() && !this.template() && !task.includes('Pase a producción')) task = `${task.trim()}\n\n${productionSection()}`;
      // En segundo plano: si cambias de sección, la tarea sigue y su progreso se ve aquí.
      await this.runner.start({ task: withAgent(task, this.agentId()), files });
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected newTask(): void {
    this.runner.clearCurrent();
  }

  protected retryEdit(id: string): void {
    const t = this.runner.taskOf(id);
    if (t) this.task.set(t);
    this.runner.clearCurrent();
  }

  open(id: string): void {
    void this.router.navigate(['/propuestas', id]);
  }
}
