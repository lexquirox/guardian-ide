import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import type { AgentDto, AgentFindingDto, AgentModeDto, AgentReviewDto, AgentSideDto, AgentsOverviewDto, AgentStageDto, AgentStatusDto, AgentTemplateDto } from '@guardian/contracts';
import { Conversations } from '../core/conversations';
import { GuardianClient } from '../core/guardian-client';
import { AgentAvatar } from './agent-avatar';
import { agentState } from './agent-state';
import { AgentBusy } from '../core/agent-busy';
import { withAgent } from './agent-pick';
import { Icon } from './icon';

const STAGES: { id: AgentStageDto; title: string }[] = [
  { id: 'definicion', title: 'Definición y diseño' },
  { id: 'construccion', title: 'Construcción' },
  { id: 'validacion', title: 'Validación y salida' },
  { id: 'escala', title: 'Escala y crecimiento' },
];
const MODES: { id: AgentModeDto; title: string; hint: string }[] = [
  { id: 'revisa', title: 'Revisa', hint: 'Deja hallazgos que se vuelven tareas. Así empieza todo agente nuevo.' },
  { id: 'propone', title: 'Propone cambios', hint: 'Entrega propuestas dentro de su alcance; tú las apruebas.' },
  { id: 'informa', title: 'Informa', hint: 'Planifica y documenta; el código lo deja a otros roles.' },
];
const SIDES: { id: AgentSideDto; title: string }[] = [
  { id: 'web', title: 'Web' },
  { id: 'api', title: 'API' },
  { id: 'movil', title: 'Móvil' },
  { id: 'datos', title: 'Datos y migraciones' },
  { id: 'pruebas', title: 'Pruebas' },
  { id: 'infra', title: 'Infraestructura y CI' },
  { id: 'diseno', title: 'Diseño' },
  { id: 'docs', title: 'Documentación' },
];
const SEVERITY: Record<AgentFindingDto['severity'], string> = { alta: 'Alta', media: 'Media', baja: 'Baja' };

interface Draft {
  previousId?: string;
  global: boolean;
  agent: Partial<AgentDto> & { role: string };
  paths: string;
  controls: string;
  doneWhen: string;
}

const lines = (t: string) =>
  t
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * Agentes por rol (pestaña de Skills). Cada agente es un perfil encima de los skills: misión,
 * alcance, controles extra y tope de costo. Lo que propone pasa por la misma revisión de Guardian
 * y por tu aprobación; ningún agente aprueba, aplica ni despliega.
 */
@Component({
  selector: 'app-agents-panel',
  imports: [AgentAvatar, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (draft(); as d) {
      <section class="editor" aria-label="Perfil del agente">
        <button type="button" class="back" (click)="close()"><app-icon name="back" [size]="16" /> Volver a los agentes</button>
        <div class="editor__head">
          <app-agent-avatar [avatar]="previewAvatar()" [size]="56" />
          <div>
            <p class="eyebrow">{{ d.previousId ? 'Editar agente' : 'Paso 1 de 1 · Configura tu agente' }}</p>
            <h3>{{ d.previousId ? d.agent.name : 'Nuevo agente: ' + roleName(d.agent.role) }}</h3>
            <p class="muted small">Revisa su misión y su alcance. Empieza en modo «Revisa»: deja hallazgos y no cambia código hasta que tú lo pases a «Propone cambios». Lo que proponga siempre pasa por la revisión de Guardian y por tu aprobación.</p>
          </div>
        </div>
        @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }
        <div class="grid">
          <label class="field"><span>Nombre</span><input [value]="d.agent.name ?? ''" (input)="patch({ name: val($event) })" maxlength="60" /></label>
          <label class="field"><span>Modo</span>
            <select (change)="patch({ mode: $any(val($event)) })">
              @for (m of modes; track m.id) { <option [value]="m.id" [selected]="(d.agent.mode ?? 'revisa') === m.id">{{ m.title }}</option> }
            </select>
            <small class="muted">{{ modeHint(d.agent.mode) }}</small>
          </label>
          <label class="field field--wide"><span>Misión</span><textarea rows="2" [value]="d.agent.mission ?? ''" (input)="patch({ mission: val($event) })" maxlength="600"></textarea></label>
          <fieldset class="field field--wide">
            <legend>Alcance: qué partes del proyecto puede tocar</legend>
            <div class="checks">
              @for (s of sides; track s.id) {
                <label class="check small"><input type="checkbox" [checked]="(d.agent.sides ?? []).includes(s.id)" (change)="toggleSide(s.id, checked($event))" /> {{ s.title }}</label>
              }
            </div>
          </fieldset>
          <label class="field field--wide"><span>Rutas extra (una por línea, relativas al proyecto)</span><textarea rows="2" [value]="d.paths" (input)="patchText('paths', val($event))" placeholder="src/modules/pagos/**"></textarea></label>
          <label class="field field--wide"><span>Controles extra que debe cumplir (uno por línea)</span><textarea rows="2" [value]="d.controls" (input)="patchText('controls', val($event))"></textarea></label>
          <label class="field field--wide"><span>Hecho cuando (uno por línea)</span><textarea rows="2" [value]="d.doneWhen" (input)="patchText('doneWhen', val($event))"></textarea></label>
          <label class="field"><span>Estrategia de modelo</span>
            <select (change)="patch({ model: $any(val($event)) || undefined })">
              <option value="" [selected]="!d.agent.model">La del proyecto</option>
              <option value="calidad" [selected]="d.agent.model === 'calidad'">Calidad</option>
              <option value="equilibrado" [selected]="d.agent.model === 'equilibrado'">Equilibrado</option>
              <option value="ahorro" [selected]="d.agent.model === 'ahorro'">Ahorro</option>
            </select>
          </label>
          <label class="field"><span>Tope diario (US$)</span>
            <input type="number" min="0" step="0.5" [value]="d.agent.dailyBudgetUsd ?? ''" [placeholder]="ov()?.defaultDailyBudgetUsd ? 'el de Ajustes: ' + ov()!.defaultDailyBudgetUsd : 'el de Ajustes'" (change)="patch({ dailyBudgetUsd: money(val($event)) })" />
          </label>
          <label class="check small field--wide"><input type="checkbox" [checked]="d.agent.autonomy !== 'manual'" (change)="patch({ autonomy: checked($event) ? undefined : 'manual' })" /> Trabaja en automático cuando está asignado: revisa cuando cambian sus archivos, avisa en la conversación y deja tareas (que esperan tu aprobación)</label>
          <label class="check small field--wide"><input type="checkbox" [checked]="d.global" [disabled]="!!d.previousId" (change)="setGlobal(checked($event))" /> Guardarlo en mis agentes (para todos mis proyectos)</label>
        </div>
        <div class="row">
          <button type="button" class="pill" [disabled]="busy()" (click)="save()"><app-icon name="save" [size]="16" /> Guardar agente</button>
          <button type="button" class="ghost" [disabled]="busy()" (click)="close()">Cancelar</button>
        </div>
      </section>
    } @else {
    <header class="head">
      <div>
        <h2>Agentes</h2>
        <p class="muted">Roles de un equipo de software encima de tus skills. Cada agente trabaja solo dentro de su alcance; Guardian rechaza lo que se salga, revisa todo con los mismos controles y nada se aplica sin ti.</p>
      </div>
      <div class="actions">
        <button type="button" class="pill pill--alt" [disabled]="busy()" (click)="aiOpen.set(!aiOpen())" [attr.aria-expanded]="aiOpen()"><app-icon name="spark" [size]="16" /> Crear con IA</button>
      </div>
    </header>

    @if (aiOpen()) {
      <section class="ai" aria-label="Crear un agente con IA">
        <label for="agent-ai"><strong>Describe el rol</strong> <span class="muted small">— la IA propone el perfil; lo revisas antes de guardarlo.</span></label>
        <textarea id="agent-ai" rows="3" [value]="aiText()" (input)="aiText.set(val($event))" placeholder="Revisa que cada pantalla de pagos muestre errores claros y no exponga datos de la tarjeta."></textarea>
        <div class="row">
          <button type="button" class="pill" [disabled]="busy() || aiText().trim().length < 10" (click)="draftAi()"><app-icon name="spark" [size]="16" /> {{ drafting() ? 'La IA lo prepara…' : 'Proponer agente' }}</button>
        </div>
      </section>
    }

    @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }
    @if (notice()) { <p class="badge badge-success" role="status">{{ notice() }}</p> }


    @if (ov(); as o) {
      <section aria-label="Tus agentes">
        <h3 class="section">Tus agentes <span class="muted small">{{ o.agents.length ? o.agents.length : 'ninguno todavía: empieza por una plantilla' }}</span></h3>
        <div class="cards">
          @for (a of o.agents; track a.id) {
            <article class="agent" [class.agent--assigned]="a.assigned">
              <header class="agent__head">
                <app-agent-avatar [avatar]="a.avatar" [size]="44" [label]="a.name" [mood]="faceOf(a)" />
                <div class="agent__t">
                  <h4>{{ a.name }}
                    @if (a.assigned) { <span class="badge badge-success">Asignado al proyecto</span> }
                    @if (a.global) { <span class="badge">En mis agentes</span> }
                  </h4>
                  <p class="muted small">{{ roleName(a.role) }} · {{ modeTitle(a.mode) }}</p>
                </div>
              </header>
              <p class="small">{{ a.mission }}</p>
              <p class="muted small">Alcance: {{ a.scopeFiles }} archivo(s) · {{ sideNames(a.sides) }}{{ a.paths.length ? ' · ' + a.paths.join(', ') : '' }}</p>
              <p class="muted small">Hoy: US$ {{ a.spentTodayUsd.toFixed(2) }}{{ a.budgetUsd !== undefined ? ' de ' + a.budgetUsd.toFixed(2) : ' (sin tope)' }}
                @if (a.lastReview) { · Última revisión: {{ a.lastReview.findings }} hallazgo(s) }
              </p>
              @if (a.auto?.enabled) {
                <p class="auto small" [class.auto--busy]="a.auto!.state === 'revisando'" [class.auto--warn]="a.auto!.state === 'tope' || a.auto!.state === 'error'" role="status">
                  <span class="pulse" aria-hidden="true"></span>
                  <span><strong>En automático</strong> · {{ autoText(a) }}</span>
                </p>
              } @else if (a.assigned) {
                <p class="muted small">Modo manual: trabaja solo cuando se lo pides.</p>
              }
              <footer class="agent__foot">
                <button type="button" class="pill" [disabled]="busy() || reviewing() === a.id" (click)="review(a)"><app-icon name="eye" [size]="16" /> {{ reviewing() === a.id ? 'Revisando…' : 'Revisar ahora' }}</button>
                <button type="button" class="ghost" [disabled]="busy()" (click)="assign(a, !a.assigned)">{{ a.assigned ? 'Quitar del proyecto' : 'Asignar al proyecto' }}</button>
                <button type="button" class="ghost" [disabled]="busy()" (click)="edit(a)">Editar</button>
                <button type="button" class="link small" [disabled]="busy()" (click)="remove(a)">Quitar</button>
              </footer>
              @if (reviews()[a.id]; as r) {
                <div class="review" role="region" [attr.aria-label]="'Revisión de ' + a.name">
                  <p class="small"><strong>{{ r.findings.length }} hallazgo(s)</strong> · {{ r.reviewed }} archivo(s) revisados, {{ r.reused }} sin cambios reutilizados{{ r.costUsd ? ' · US$ ' + r.costUsd.toFixed(3) : '' }}</p>
                  @if (r.note) { <p class="muted small">{{ r.note }}</p> }
                  <ul class="findings">
                    @for (f of r.findings; track $index) {
                      <li class="finding" [class]="'finding finding--' + f.severity">
                        <span class="sev">{{ sev(f.severity) }}</span>
                        <div>
                          <strong>{{ f.title }}</strong>
                          @if (f.file) { <code class="small">{{ f.file }}{{ f.line ? ':' + f.line : '' }}</code> }
                          <p class="small muted">{{ f.detail }}</p>
                        </div>
                        @if (f.task) { <button type="button" class="ghost" (click)="toTask(a, f)">Crear tarea</button> }
                      </li>
                    }
                  </ul>
                </div>
              }
            </article>
          }
        </div>
      </section>

      <section aria-label="Plantillas por etapa">
        <h3 class="section">Plantillas de rol</h3>
        @for (st of stages; track st.id) {
          <h4 class="stage">{{ st.title }}</h4>
          <div class="templates">
            @for (t of byStage(o.templates, st.id); track t.role) {
              <article class="tpl" [class.tpl--off]="!t.recommended">
                <app-agent-avatar [avatar]="t.avatar" [size]="36" />
                <div class="tpl__t">
                  <strong>{{ t.name }}</strong>
                  <span class="muted small">{{ t.mission }}</span>
                </div>
                <button type="button" class="ghost" [disabled]="busy()" (click)="fromTemplate(t)">{{ t.created ? 'Crear otro' : 'Crear' }}</button>
              </article>
            }
          </div>
        }
      </section>
    } @else if (loadError()) {
      <p class="badge badge-danger" role="alert">{{ loadError() }}</p>
    } @else {
      <p class="muted">Cargando agentes…</p>
    }
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-6); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 40px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-full); background: var(--color-navy); color: var(--color-primary-contrast); font-size: var(--font-sm); cursor: pointer; }
    .pill[disabled] { opacity: 0.6; cursor: default; }
    .pill--alt { background: var(--color-surface); color: var(--color-text); border: 1px solid var(--color-border); }
    .ghost { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 32px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: none; color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .ghost[disabled] { opacity: 0.4; cursor: default; }
    .link { border: 0; background: none; color: var(--color-text-muted); text-decoration: underline; font: inherit; cursor: pointer; }
    .pill:focus-visible, .ghost:focus-visible, .link:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .agent__foot .pill { min-height: 34px; }
    .head { display: flex; justify-content: space-between; gap: var(--space-4); align-items: flex-start; flex-wrap: wrap; }
    .head h2 { margin: 0 0 var(--space-1); font-size: var(--font-xl); }
    .actions, .row { display: flex; gap: var(--space-2); flex-wrap: wrap; align-items: center; }
    .ai, .editor { display: grid; gap: var(--space-3); padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); }
    textarea, input, select { font: inherit; font-size: var(--font-sm); padding: var(--space-2); border-radius: var(--radius-md); border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); }
    .editor__head { display: flex; align-items: flex-start; gap: var(--space-4); }
    .editor__head p { margin: 0 0 var(--space-1); }
    .eyebrow { font-size: var(--font-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--color-primary); }
    .back { justify-self: start; display: inline-flex; align-items: center; gap: var(--space-1); border: 0; background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-sm); cursor: pointer; padding: 0; }
    .editor__head h3 { margin: 0; font-size: var(--font-lg); }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-3); }
    .field { display: grid; gap: var(--space-1); font-size: var(--font-sm); border: 0; padding: 0; margin: 0; }
    .field--wide { grid-column: 1 / -1; }
    .checks { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); }
    .check { display: inline-flex; align-items: center; gap: var(--space-2); }
    .check input { width: 16px; height: 16px; accent-color: var(--color-primary); }
    .section { margin: 0 0 var(--space-3); font-size: var(--font-lg); }
    .stage { margin: var(--space-4) 0 var(--space-2); font-size: var(--font-sm); text-transform: uppercase; letter-spacing: 0.04em; color: var(--color-text-muted); }
    .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: var(--space-4); }
    .agent { display: grid; gap: var(--space-2); padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); }
    .agent--assigned { border-color: var(--color-success); box-shadow: 0 0 0 3px var(--color-success-soft); }
    .agent__head { display: flex; gap: var(--space-3); align-items: center; }
    .agent__t h4 { margin: 0; font-size: var(--font-base); display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; }
    .agent__t p, .agent p { margin: 0; }
    .auto { display: flex; align-items: center; gap: var(--space-2); margin: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-success-soft); color: var(--color-text); }
    .auto--warn { background: var(--color-warning-soft); }
    .pulse { width: 8px; height: 8px; flex: none; border-radius: var(--radius-full); background: var(--color-success); }
    .auto--warn .pulse { background: var(--color-warning); }
    .auto--busy .pulse { animation: pulse 1.2s var(--ease-standard) infinite; }
    @keyframes pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.35; transform: scale(1.6); } }
    @media (prefers-reduced-motion: reduce) { .auto--busy .pulse { animation: none; } }
    .agent__foot { display: flex; gap: var(--space-2); flex-wrap: wrap; align-items: center; margin-top: var(--space-2); }
    .review { border-top: 1px solid var(--color-border); padding-top: var(--space-3); display: grid; gap: var(--space-2); }
    .findings { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .finding { display: grid; grid-template-columns: auto 1fr auto; gap: var(--space-3); align-items: start; padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .finding p { margin: var(--space-1) 0 0; }
    .finding code { display: block; color: var(--color-text-muted); overflow-wrap: anywhere; }
    .sev { font-size: var(--font-xs); font-weight: 600; padding: 2px var(--space-2); border-radius: var(--radius-full); background: var(--color-info-soft); color: var(--color-info); }
    .finding--alta .sev { background: var(--color-warning-soft); color: var(--color-danger); }
    .finding--baja .sev { background: var(--color-surface); color: var(--color-text-muted); }
    .templates { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: var(--space-3); }
    .tpl { display: grid; grid-template-columns: auto 1fr auto; gap: var(--space-3); align-items: center; padding: var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); }
    .tpl--off { opacity: 0.7; }
    .tpl__t { display: grid; gap: var(--space-1); }
    .tpl__t span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    @media (max-width: 720px) { .grid { grid-template-columns: 1fr; } }
  `,
})
export class AgentsPanel {
  private readonly agentBusy = inject(AgentBusy);
  /** Cara del retrato según lo que pasa con el agente (trabaja, espera, aprobado, error). */
  protected faceOf(a: AgentStatusDto) {
    return agentState(a, this.agentBusy.has(a.id)).mood;
  }

  private readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly conversations = inject(Conversations);

  protected readonly stages = STAGES;
  protected readonly modes = MODES;
  protected readonly sides = SIDES;
  protected readonly ov = signal<AgentsOverviewDto | undefined>(undefined);
  protected readonly loadError = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly draft = signal<Draft | undefined>(undefined);
  protected readonly aiOpen = signal(false);
  protected readonly aiText = signal('');
  protected readonly drafting = signal(false);
  protected readonly reviewing = signal<string | undefined>(undefined);
  protected readonly reviews = signal<Record<string, AgentReviewDto>>({});
  protected readonly previewAvatar = computed(() => {
    const d = this.draft();
    const t = this.ov()?.templates.find((x) => x.role === d?.agent.role);
    return d?.agent.avatar ?? t?.avatar ?? { breed: 'labrador' as const, coat: 0, accessory: 'ninguno' as const };
  });
  private pendingCreate = this.route.snapshot.queryParamMap.get('crear') ?? undefined;

  constructor() {
    effect(() => {
      this.client.projectVersion();
      untracked(() => void this.load());
    });
    // Mientras haya agentes en automático, se refresca su estado (sin IA: solo lee archivos de Guardian).
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !this.draft() && this.ov()?.agents.some((a) => a.auto?.enabled)) void this.load();
    }, 15_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async load(): Promise<void> {
    try {
      const o = await this.client.agentsOverview();
      this.ov.set(o);
      this.loadError.set('');
      if (this.pendingCreate) {
        const t = o.templates.find((x) => x.role === this.pendingCreate);
        this.pendingCreate = undefined;
        if (t) this.fromTemplate(t);
      }
    } catch (e) {
      this.loadError.set((e as Error).message);
    }
  }

  protected val(e: Event): string {
    return (e.target as HTMLInputElement).value;
  }
  protected checked(e: Event): boolean {
    return (e.target as HTMLInputElement).checked;
  }
  protected money(v: string): number | undefined {
    const n = Number(v);
    return v === '' || !Number.isFinite(n) || n < 0 ? undefined : n;
  }
  protected roleName(role: string | undefined): string {
    return this.ov()?.templates.find((t) => t.role === role)?.name ?? 'Rol personalizado';
  }
  protected modeTitle(m: AgentModeDto): string {
    return MODES.find((x) => x.id === m)?.title ?? m;
  }
  protected modeHint(m: AgentModeDto | undefined): string {
    return MODES.find((x) => x.id === (m ?? 'revisa'))?.hint ?? '';
  }
  protected sideNames(s: AgentSideDto[]): string {
    return s.map((x) => SIDES.find((y) => y.id === x)?.title ?? x).join(', ') || 'solo rutas extra';
  }
  /** Qué hace ahora el agente en automático, en palabras. */
  protected autoText(a: AgentStatusDto): string {
    const au = a.auto;
    if (!au) return '';
    const when = (iso?: string) => {
      if (!iso) return '';
      const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
      return m < 1 ? 'hace un momento' : m < 60 ? `hace ${m} min` : `hace ${Math.round(m / 60)} h`;
    };
    switch (au.state) {
      case 'revisando':
        return 'revisando los archivos que cambiaron…';
      case 'al-dia':
        return `al día${au.covered ? ` (${au.covered} archivos revisados)` : ''}; vuelve a mirar cuando cambie algo · ${when(au.at)}`;
      case 'tope':
      case 'error':
        return au.note ?? '';
      case 'sin-cambios':
        return 'no hay archivos dentro de su alcance';
      default:
        return au.note ? `${au.note} · ${when(au.at)}` : 'empieza en la próxima vuelta (cada minuto mira si cambió algo, sin IA)';
    }
  }

  protected sev(s: AgentFindingDto['severity']): string {
    return SEVERITY[s];
  }
  protected byStage(list: AgentTemplateDto[], stage: AgentStageDto): AgentTemplateDto[] {
    return list.filter((t) => t.stage === stage);
  }

  protected fromTemplate(t: AgentTemplateDto): void {
    this.error.set('');
    const exists = this.ov()?.agents.filter((a) => a.role === t.role).length ?? 0;
    this.draft.set({
      global: false,
      // Todo agente nuevo empieza revisando; tú lo pasas a «Propone cambios» cuando confíes en él.
      agent: { role: t.role, name: exists ? `${t.name} ${exists + 1}` : t.name, mission: t.mission, stage: t.stage, mode: 'revisa', sides: [...t.sides], handoffTo: [...t.handoffTo] },
      paths: '',
      controls: t.controls.join('\n'),
      doneWhen: t.doneWhen.join('\n'),
    });
    this.top();
  }

  /** Volver a la lista de agentes (sin guardar). */
  protected close(): void {
    this.draft.set(undefined);
    this.error.set('');
    this.top();
  }

  private top(): void {
    queueMicrotask(() => (document.querySelector('main') ?? document.scrollingElement)?.scrollTo({ top: 0, behavior: 'smooth' }));
  }

  protected edit(a: AgentStatusDto): void {
    this.error.set('');
    this.draft.set({ previousId: a.id, global: a.global, agent: { ...a }, paths: a.paths.join('\n'), controls: a.controls.join('\n'), doneWhen: a.doneWhen.join('\n') });
    this.top();
  }

  protected patch(p: Partial<AgentDto>): void {
    this.draft.update((d) => (d ? { ...d, agent: { ...d.agent, ...p } } : d));
  }
  protected patchText(k: 'paths' | 'controls' | 'doneWhen', v: string): void {
    this.draft.update((d) => (d ? { ...d, [k]: v } : d));
  }
  protected setGlobal(v: boolean): void {
    this.draft.update((d) => (d ? { ...d, global: v } : d));
  }
  protected toggleSide(s: AgentSideDto, on: boolean): void {
    this.draft.update((d) => {
      if (!d) return d;
      const now = (d.agent.sides ?? []).filter((x) => x !== s);
      return { ...d, agent: { ...d.agent, sides: on ? [...now, s] : now } };
    });
  }

  private async run(fn: () => Promise<AgentsOverviewDto | void>, ok: string): Promise<boolean> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      const r = await fn();
      if (r) this.ov.set(r);
      else await this.load();
      this.notice.set(ok);
      return true;
    } catch (e) {
      this.error.set((e as Error).message);
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  protected async save(): Promise<void> {
    const d = this.draft();
    if (!d) return;
    const agent = { ...d.agent, paths: lines(d.paths), controls: lines(d.controls), doneWhen: lines(d.doneWhen) };
    delete (agent as Partial<AgentDto>).avatar;
    const ok = await this.run(() => this.client.agentSave({ agent, global: d.global, previousId: d.previousId }), `«${agent.name}» guardado. Guardian impone su alcance al revisar lo que proponga.`);
    if (ok) {
      this.draft.set(undefined);
      this.top();
    }
  }

  protected assign(a: AgentStatusDto, assigned: boolean): Promise<boolean> {
    return this.run(
      () => this.client.agentAssign({ id: a.id, assigned, chatId: this.conversations.currentId() }),
      assigned ? `${a.name} quedó asignado al proyecto y se presentó en la conversación.` : `${a.name} ya no está asignado al proyecto.`,
    ).then((ok) => {
      if (ok) this.conversations.changed();
      return ok;
    });
  }

  protected remove(a: AgentStatusDto): Promise<boolean> {
    return this.run(() => this.client.agentRemove({ id: a.id, global: a.global }), `${a.name} quitado (se conserva una copia del perfil).`);
  }

  protected async review(a: AgentStatusDto): Promise<void> {
    this.reviewing.set(a.id);
    this.error.set('');
    try {
      const r = await this.client.agentReview({ id: a.id });
      this.reviews.update((m) => ({ ...m, [a.id]: r }));
      await this.load();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.reviewing.set(undefined);
    }
  }

  /** El hallazgo se vuelve una tarea para el rol que recibe el trabajo de este agente. */
  protected toTask(a: AgentStatusDto, f: AgentFindingDto): void {
    const agents = this.ov()?.agents ?? [];
    const next = a.handoffTo.map((h) => agents.find((x) => x.id === h || x.role === h)).find(Boolean);
    const text = `${f.task}${f.file ? `\n\nArchivo: ${f.file}${f.line ? `:${f.line}` : ''}` : ''}\n\nHallazgo de ${a.name}: ${f.title}. ${f.detail}`;
    void this.router.navigate(['/nueva'], { queryParams: { tarea: withAgent(text, next?.id) } });
  }

  protected async draftAi(): Promise<void> {
    this.drafting.set(true);
    this.busy.set(true);
    this.error.set('');
    try {
      const a = await this.client.agentDraft(this.aiText());
      this.draft.set({ global: false, agent: { ...a, mode: 'revisa' }, paths: a.paths.join('\n'), controls: a.controls.join('\n'), doneWhen: a.doneWhen.join('\n') });
      this.aiOpen.set(false);
      this.top();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.drafting.set(false);
      this.busy.set(false);
    }
  }
}
