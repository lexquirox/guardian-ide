import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import type { SkillDto, SkillEndpointDto, SkillScreenDto, SkillStepDto } from '@guardian/contracts';
import { Icon } from './icon';

/** Iconos que puede llevar un skill (los mismos del menú). */
const ICONS = ['layers', 'user', 'globe', 'cart', 'bag', 'chat', 'shield', 'lock', 'key', 'chart', 'book', 'clock', 'bolt', 'rocket', 'server', 'phone', 'heart', 'file', 'flag', 'spark'];

/** Un paso en formato de formulario: listas como texto, una línea por elemento. */
interface StepForm {
  original?: SkillStepDto;
  id?: string;
  title: string;
  summary: string;
  module: string;
  facciones: string;
  endpoints: string;
  screens: string;
  tables: string;
  security: string;
  tests: string;
  acceptance: string;
  files: string;
}

const facs = (list: string[] | undefined) => (!list?.length || (list.length === 1 && list[0] === '*') ? '' : list.join(', '));
const splitLines = (v: string) => v.split('\n').map((x) => x.trim()).filter(Boolean);
const splitCsv = (v: string) => v.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

/** «POST cuenta/login @cliente,negocio publico — Inicia sesión» */
export function endpointLine(e: SkillEndpointDto): string {
  const f = facs(e.facciones);
  return `${e.method} ${e.path}${f ? ` @${f.replace(/\s/g, '')}` : ''} ${e.auth}${e.summary ? ` — ${e.summary}` : ''}`;
}
export function parseEndpoint(line: string): SkillEndpointDto | string {
  const m = /^(GET|POST|PUT|PATCH|DELETE)\s+(\S+)(?:\s+@(\S+))?(?:\s+(publico|público|sesion|sesión|rol))?(?:\s+[—–-]\s*(.*))?$/i.exec(line.trim());
  if (!m) return `No entiendo el endpoint «${line}». Usa: POST ruta/del/endpoint publico — qué hace`;
  const auth = (m[4] ?? 'sesion').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '') as SkillEndpointDto['auth'];
  return { method: m[1]!.toUpperCase() as SkillEndpointDto['method'], path: m[2]!.replace(/^\/+/, '').replace(/^api\//, ''), facciones: m[3] ? m[3].split(',').filter(Boolean) : ['*'], auth, summary: (m[5] ?? '').trim() };
}
/** «perfil/eliminar — Eliminar cuenta — Confirma con la contraseña» */
export function screenLine(s: SkillScreenDto): string {
  const f = facs(s.facciones);
  return `${s.route}${f ? ` @${f.replace(/\s/g, '')}` : ''} — ${s.title}${s.summary ? ` — ${s.summary}` : ''}`;
}
export function parseScreen(line: string): SkillScreenDto | string {
  const parts = line.split(/\s+[—–]\s+|\s+-\s+/);
  const head = /^(\S+)(?:\s+@(\S+))?$/.exec((parts[0] ?? '').trim());
  if (!head) return `No entiendo la pantalla «${line}». Usa: ruta/de/la/pantalla — Título — qué muestra`;
  return { route: head[1]!.replace(/^\/+/, ''), facciones: head[2] ? head[2].split(',').filter(Boolean) : ['*'], title: (parts[1] ?? head[1]!).trim(), summary: (parts.slice(2).join(' — ') ?? '').trim() };
}

function toForm(st: SkillStepDto | undefined, module: string): StepForm {
  return {
    original: st,
    id: st?.id,
    title: st?.title ?? '',
    summary: st?.summary ?? '',
    module: st?.module ?? module,
    facciones: facs(st?.facciones),
    endpoints: (st?.endpoints ?? []).map(endpointLine).join('\n'),
    screens: (st?.screens ?? []).map(screenLine).join('\n'),
    tables: (st?.tables ?? []).join(', '),
    security: (st?.security ?? []).join('\n'),
    tests: (st?.tests ?? []).join('\n'),
    acceptance: (st?.acceptance ?? []).join('\n'),
    files: (st?.files ?? []).join('\n'),
  };
}

function fromForm(f: StepForm): SkillStepDto | string {
  if (f.title.trim().length < 3) return 'Cada paso necesita un título.';
  const endpoints: SkillEndpointDto[] = [];
  for (const l of splitLines(f.endpoints)) {
    const e = parseEndpoint(l);
    if (typeof e === 'string') return e;
    endpoints.push(e);
  }
  const screens: SkillScreenDto[] = [];
  for (const l of splitLines(f.screens)) {
    const s = parseScreen(l);
    if (typeof s === 'string') return s;
    screens.push(s);
  }
  const module = f.module.trim().toLowerCase();
  if (module && !/^[a-z][a-z0-9-]{1,40}$/.test(module)) return `El módulo «${f.module}» solo puede tener minúsculas, números y guiones.`;
  const files = splitLines(f.files);
  return {
    ...(f.original ?? {}),
    id: f.id ?? '',
    title: f.title.trim(),
    summary: f.summary.trim(),
    module,
    facciones: splitCsv(f.facciones).length ? splitCsv(f.facciones) : ['*'],
    endpoints,
    screens,
    tables: splitCsv(f.tables),
    security: splitLines(f.security),
    tests: splitLines(f.tests),
    acceptance: splitLines(f.acceptance),
    ...(files.length ? { files } : { files: undefined }),
  } as SkillStepDto;
}

export interface SkillEditorResult {
  skill: SkillDto;
  /** Solo en modo paso: el paso editado (y su id anterior). */
  step?: SkillStepDto;
  previousStepId?: string;
  global: boolean;
}

/**
 * Editor de skills: un skill completo (nuevo, editado o propuesto por la IA) o un solo paso
 * dentro de un skill existente. Las listas se escriben una por línea; Guardian valida al guardar.
 */
@Component({
  selector: 'app-skill-editor',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'closed.emit()' },
  template: `
    <div class="scrim" (click)="closed.emit()"></div>
    <section class="panel" role="dialog" aria-modal="true" [attr.aria-label]="heading()">
      <header class="panel__head">
        <h2>{{ heading() }}</h2>
        <button type="button" class="x" (click)="closed.emit()" aria-label="Cerrar"><app-icon name="x" [size]="18" /></button>
      </header>

      <div class="panel__body">
        @if (mode() === 'skill') {
          <label class="field"><span>Título</span><input [value]="title()" (input)="title.set(val($event))" maxlength="80" placeholder="Reservas y citas" /></label>
          <label class="field"><span>Resumen</span><textarea rows="2" [value]="summary()" (input)="summary.set(val($event))" placeholder="Qué resuelve esta funcionalidad completa."></textarea></label>
          <div class="field">
            <span>Icono</span>
            <div class="icons" role="radiogroup" aria-label="Icono">
              @for (i of icons; track i) {
                <button type="button" class="ic" role="radio" [attr.aria-checked]="icon() === i" [class.ic--on]="icon() === i" (click)="icon.set(i)" [title]="i"><app-icon [name]="i" [size]="16" /></button>
              }
            </div>
          </div>
          <label class="field"><span>Reglas para todos los pasos <em>(una por línea)</em></span><textarea rows="3" [value]="rules()" (input)="rules.set(val($event))" placeholder="Toda reserva queda en la auditoría…"></textarea></label>
          <label class="check"><input type="checkbox" [checked]="global()" (change)="global.set(checked($event))" /> Guardar también en mis skills (para todos mis proyectos)</label>
          <h3>Pasos</h3>
        }

        @for (f of steps(); track $index; let i = $index) {
          @if (mode() === 'skill' || i === 0) {
            <fieldset class="step">
              @if (mode() === 'skill') {
                <legend>
                  <span>Paso {{ i + 1 }}</span>
                  <span class="step__tools">
                    <button type="button" class="tool" [disabled]="i === 0" (click)="move(i, -1)" aria-label="Subir">↑</button>
                    <button type="button" class="tool" [disabled]="i === steps().length - 1" (click)="move(i, 1)" aria-label="Bajar">↓</button>
                    <button type="button" class="tool" [disabled]="steps().length === 1" (click)="removeStep(i)" aria-label="Quitar paso"><app-icon name="trash" [size]="14" /></button>
                  </span>
                </legend>
              }
              <label class="field"><span>Título del paso</span><input [value]="f.title" (input)="patch(i, 'title', $event)" maxlength="100" placeholder="Agenda de citas" /></label>
              <label class="field"><span>Qué entrega</span><textarea rows="2" [value]="f.summary" (input)="patch(i, 'summary', $event)"></textarea></label>
              <div class="grid2">
                <label class="field"><span>Módulo <em>(carpeta)</em></span><input [value]="f.module" (input)="patch(i, 'module', $event)" placeholder="reservas" /></label>
                <label class="field"><span>Facciones <em>(vacío = todas)</em></span><input [value]="f.facciones" (input)="patch(i, 'facciones', $event)" placeholder="cliente, negocio" /></label>
              </div>
              <label class="field"><span>Endpoints <em>— POST ruta @facciones publico|sesion|rol — qué hace</em></span><textarea rows="3" class="mono" [value]="f.endpoints" (input)="patch(i, 'endpoints', $event)" placeholder="POST reservas sesion — Crea una reserva"></textarea></label>
              <label class="field"><span>Pantallas <em>— ruta — Título — qué muestra</em></span><textarea rows="2" class="mono" [value]="f.screens" (input)="patch(i, 'screens', $event)" placeholder="reservas/nueva — Nueva reserva — Calendario con horarios libres"></textarea></label>
              <label class="field"><span>Tablas <em>(separadas por coma)</em></span><input [value]="f.tables" (input)="patch(i, 'tables', $event)" placeholder="reservas, horarios" /></label>
              <details class="more">
                <summary>Seguridad, pruebas, aceptación y archivos</summary>
                <label class="field"><span>Seguridad <em>(una por línea)</em></span><textarea rows="2" [value]="f.security" (input)="patch(i, 'security', $event)"></textarea></label>
                <label class="field"><span>Pruebas <em>(una por línea)</em></span><textarea rows="2" [value]="f.tests" (input)="patch(i, 'tests', $event)"></textarea></label>
                <label class="field"><span>Criterios de aceptación <em>(uno por línea)</em></span><textarea rows="2" [value]="f.acceptance" (input)="patch(i, 'acceptance', $event)"></textarea></label>
                <label class="field"><span>Archivos que deben existir <em>(relativos a la API, si el paso no tiene endpoints)</em></span><textarea rows="2" class="mono" [value]="f.files" (input)="patch(i, 'files', $event)"></textarea></label>
              </details>
            </fieldset>
          }
        }
        @if (mode() === 'skill') {
          <button type="button" class="add" (click)="addStep()"><app-icon name="plus" [size]="14" /> Agregar otro paso</button>
        }
      </div>

      <footer class="panel__foot">
        @if (shownError()) { <p class="err" role="alert">{{ shownError() }}</p> }
        <button type="button" class="link" (click)="closed.emit()">Cancelar</button>
        <button type="button" class="pill" [disabled]="busy()" (click)="save()"><app-icon name="save" [size]="16" /> {{ mode() === 'step' ? 'Guardar paso' : 'Guardar skill' }}</button>
      </footer>
    </section>
  `,
  styles: `
    :host { position: fixed; inset: 0; z-index: 1000; display: block; }
    .scrim { position: absolute; inset: 0; background: var(--color-shadow-soft); backdrop-filter: blur(2px); }
    .panel { position: absolute; top: 0; right: 0; bottom: 0; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; width: min(720px, 100vw); max-height: 100dvh; overflow: hidden; background: var(--color-surface); box-shadow: 0 0 40px var(--color-shadow-soft); }
    .panel__head, .panel__foot { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-4) var(--space-6); border-bottom: 1px solid var(--color-border); }
    .panel__foot { border-top: 1px solid var(--color-border); border-bottom: 0; justify-content: flex-end; flex-wrap: wrap; }
    .panel__head h2 { flex: 1; margin: 0; font-size: var(--font-lg); font-weight: 500; }
    .panel__body { display: grid; align-content: start; gap: var(--space-3); min-height: 0; padding: var(--space-4) var(--space-6) var(--space-8, var(--space-6)); overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
    h3 { margin: var(--space-2) 0 0; font-size: var(--font-sm); text-transform: uppercase; letter-spacing: 0.04em; color: var(--color-text-muted); }
    .x, .tool { display: grid; place-items: center; min-width: 32px; height: 32px; border: 0; border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text); cursor: pointer; }
    .tool[disabled] { opacity: 0.4; cursor: default; }
    .field { display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .field > span { color: var(--color-text-muted); font-size: var(--font-xs); }
    .field em { font-style: normal; opacity: 0.8; }
    input:not([type]), textarea { width: 100%; box-sizing: border-box; padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface-alt); color: var(--color-text); font: inherit; font-size: var(--font-sm); resize: vertical; }
    input:focus-visible, textarea:focus-visible, button:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-xs); }
    .icons { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .ic { display: grid; place-items: center; width: 34px; height: 34px; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface-alt); color: var(--color-text-muted); cursor: pointer; }
    .ic--on { border-color: var(--color-primary); background: var(--color-primary-soft); color: var(--color-primary); }
    .check { display: flex; justify-content: flex-start; gap: var(--space-2); align-items: center; font-size: var(--font-sm); cursor: pointer; }
    .check input { flex: none; width: 18px; height: 18px; min-height: 0; margin: 0; padding: 0; accent-color: var(--color-primary); }
    .step { display: grid; gap: var(--space-3); margin: 0; padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); }
    .step legend { display: flex; align-items: center; gap: var(--space-3); padding: 0 var(--space-2); font-size: var(--font-sm); font-weight: 600; }
    .step__tools { display: inline-flex; gap: var(--space-1); }
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3); }
    .more summary { cursor: pointer; font-size: var(--font-sm); color: var(--color-text-muted); }
    .more[open] { display: grid; gap: var(--space-3); }
    .add { justify-self: start; display: inline-flex; align-items: center; gap: var(--space-2); min-height: 36px; padding: 0 var(--space-4); border: 1px dashed var(--color-border); border-radius: var(--radius-full); background: none; color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 40px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-full); background: var(--color-navy); color: var(--color-primary-contrast); font-size: var(--font-sm); cursor: pointer; }
    .pill[disabled] { opacity: 0.6; cursor: default; }
    .link { border: 0; background: none; color: var(--color-text-muted); text-decoration: underline; font: inherit; cursor: pointer; }
    .err { flex-basis: 100%; margin: 0; color: var(--color-danger); font-size: var(--font-sm); }
    @media (max-width: 640px) { .grid2 { grid-template-columns: 1fr; } }
  `,
})
export class SkillEditor {
  /** Skill de partida (vacío para uno nuevo). */
  readonly skill = input<SkillDto | undefined>(undefined);
  /** 'skill' edita todo; 'step' edita (o agrega) un paso dentro del skill. */
  readonly mode = input<'skill' | 'step'>('skill');
  /** En modo paso: el paso a editar (vacío = paso nuevo). */
  readonly stepId = input<string | undefined>(undefined);
  readonly busy = input(false);
  readonly error = input('');
  readonly heading = input('Skill');
  readonly saved = output<SkillEditorResult>();
  readonly closed = output<void>();

  protected readonly icons = ICONS;
  protected readonly title = signal('');
  protected readonly summary = signal('');
  protected readonly icon = signal('layers');
  protected readonly rules = signal('');
  protected readonly global = signal(false);
  protected readonly steps = signal<StepForm[]>([]);
  private readonly localError = signal('');
  private readonly module = computed(() => this.skill()?.id ?? '');
  private loaded = false;

  ngOnInit(): void {
    if (this.loaded) return;
    this.loaded = true;
    const s = this.skill();
    this.title.set(s?.title ?? '');
    this.summary.set(s?.summary ?? '');
    this.icon.set(s?.icon ?? 'layers');
    this.rules.set((s?.rules ?? []).join('\n'));
    if (this.mode() === 'step') {
      this.steps.set([toForm(s?.steps.find((x) => x.id === this.stepId()), this.module())]);
    } else {
      this.steps.set(s?.steps.length ? s.steps.map((x) => toForm(x, this.module())) : [toForm(undefined, '')]);
    }
  }

  protected val(e: Event): string {
    return (e.target as HTMLInputElement | HTMLTextAreaElement).value;
  }
  protected checked(e: Event): boolean {
    return (e.target as HTMLInputElement).checked;
  }
  protected patch(i: number, key: keyof Omit<StepForm, 'original' | 'id'>, e: Event): void {
    const v = this.val(e);
    this.steps.update((list) => list.map((f, j) => (j === i ? { ...f, [key]: v } : f)));
  }
  protected addStep(): void {
    this.steps.update((l) => [...l, toForm(undefined, l.at(-1)?.module ?? '')]);
  }
  protected removeStep(i: number): void {
    this.steps.update((l) => l.filter((_, j) => j !== i));
  }
  protected move(i: number, d: -1 | 1): void {
    this.steps.update((l) => {
      const c = [...l];
      [c[i], c[i + d]] = [c[i + d]!, c[i]!];
      return c;
    });
  }

  protected save(): void {
    this.localError.set('');
    const steps: SkillStepDto[] = [];
    for (const f of this.steps()) {
      const st = fromForm(f);
      if (typeof st === 'string') return this.fail(st);
      steps.push(st);
    }
    const base = this.skill();
    if (this.mode() === 'step') {
      if (!base) return this.fail('Falta el skill.');
      this.saved.emit({ skill: base, step: steps[0], previousStepId: this.stepId(), global: false });
      return;
    }
    if (this.title().trim().length < 3) return this.fail('El skill necesita un título (mínimo 3 letras).');
    const skill: SkillDto = {
      ...(base ?? { controls: [] }),
      id: base?.id ?? '',
      title: this.title().trim(),
      summary: this.summary().trim(),
      icon: this.icon(),
      rules: splitLines(this.rules()),
      controls: base?.controls ?? [],
      steps,
    };
    this.saved.emit({ skill, global: this.global() });
  }

  private fail(msg: string): void {
    this.localError.set(msg);
  }
  protected readonly shownError = computed(() => this.localError() || this.error());
}
