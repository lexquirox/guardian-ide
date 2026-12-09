import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { AgentAvatar } from '../shared/agent-avatar';
import { agentState } from '../shared/agent-state';
import type { AgentStatusDto, BenchmarkOverviewDto, DeployRunDto, DeployTargetDto, PhoneDeployPrepareDto, PhoneProjectDto, ProductionReportDto, UsageReportDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { ReadinessCard } from '../shared/readiness-card';

/** Texto de un error, sin prefijos técnicos. */
function message(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

const RUN_LABEL: Record<DeployRunDto['status'], string> = { running: 'En curso', ok: 'Listo', failed: 'Falló', cancelled: 'Cancelado' };
const ACTION_LABEL: Record<DeployRunDto['action'], string> = { deploy: 'Despliegue', rollback: 'Reversión', test: 'Verificación', 'create-server': 'Crear servidor', rehearsal: 'Ensayo' };

/**
 * Panel del teléfono: todo lo que hace falta para llevar la app a producción sin estar en
 * la computadora. Cambiar de proyecto (entre los recientes), en qué va la app, pase a
 * producción, rendimiento, consumo de la IA y desplegar o revertir con confirmación aquí.
 * Lo pesado (compilar, subir, activar) lo hace la computadora; el teléfono solo decide.
 */
@Component({
  selector: 'app-panel-telefono',
  imports: [DatePipe, DecimalPipe, Icon, ReadinessCard, RouterLink, AgentAvatar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="panel">
      <!-- Proyecto -->
      <section class="card proj" aria-labelledby="proj-t">
        <div class="proj__head">
          <app-icon name="folder" [size]="18" />
          <div class="proj__text">
            <span class="muted small" id="proj-t">Proyecto abierto en la computadora</span>
            <strong>{{ client.project().name ?? 'Ninguno' }}</strong>
          </div>
          <button type="button" class="pill" [attr.aria-expanded]="showProjects()" (click)="toggleProjects()">Cambiar</button>
        </div>
        @if (showProjects()) {
          @if (projects(); as list) {
            <ul class="list" aria-label="Proyectos recientes">
              @for (p of list; track p.path) {
                <li>
                  <button type="button" class="row" [disabled]="p.current || !p.available || busy()" (click)="open(p)">
                    <span class="row__text"><strong>{{ p.name }}</strong><span class="muted small mono">{{ p.path }}</span></span>
                    @if (p.current) { <span class="tag tag--ok">Abierto</span> } @else if (!p.available) { <span class="tag">No disponible</span> } @else { <app-icon name="arrow" [size]="14" /> }
                  </button>
                </li>
              } @empty {
                <li class="muted small">No hay proyectos recientes. Ábrelos una vez en la computadora.</li>
              }
            </ul>
            <p class="muted small">Solo aparecen los proyectos que ya abriste en la computadora.</p>
          } @else {
            <p class="muted small">Cargando…</p>
          }
        }
      </section>

      @if (error()) { <p class="note" role="alert">{{ error() }}</p> }

      <!-- En qué va la app -->
      <app-readiness-card />

      <!-- Producción, rendimiento y consumo -->
      <section class="tiles" aria-label="Indicadores">
        <a class="tile" routerLink="/produccion">
          <span class="tile__label"><app-icon name="rocket" [size]="14" /> Pase a producción</span>
          @if (production(); as p) {
            <strong [class.ok]="p.ready" [class.warn]="!p.ready">{{ p.score }}%</strong>
            <span class="muted small">{{ p.ready ? 'Listo para publicar' : failing(p) + ' por resolver' }}</span>
          } @else { <span class="muted small">—</span> }
        </a>
        <a class="tile" routerLink="/rendimiento">
          <span class="tile__label"><app-icon name="bolt" [size]="14" /> Rendimiento</span>
          @if (bench()?.latest; as b) {
            <strong [class.ok]="b.valid && b.passed" [class.warn]="!b.valid || !b.passed">p95 {{ b.summary.p95Ms | number: '1.0-0' }} ms</strong>
            <span class="muted small">{{ b.summary.rps | number: '1.0-0' }} req/s · {{ b.valid ? (b.passed ? 'cumple' : 'no cumple') : 'medición no válida' }} · {{ b.at | date: 'd MMM' }}</span>
          } @else { <span class="muted small">{{ bench()?.configured ? 'Sin mediciones' : 'Sin configurar' }}</span> }
        </a>
        <a class="tile" routerLink="/consumo">
          <span class="tile__label"><app-icon name="chart" [size]="14" /> Consumo de IA · 30 días</span>
          @if (usage(); as u) {
            <strong>US$ {{ u.totals.costUsd | number: '1.2-2' }}</strong>
            <span class="muted small">{{ u.totals.calls }} llamadas@if (u.budget) { · {{ u.budget.pct | number: '1.0-0' }}% del presupuesto }</span>
          } @else { <span class="muted small">—</span> }
        </a>
      </section>

      <!-- Agentes del proyecto -->
      @if (agents()?.length) {
        <section class="card" aria-labelledby="ag-t">
          <h2 id="ag-t"><app-icon name="user" [size]="18" /> Agentes</h2>
          <ul class="agents">
            @for (a of agents(); track a.id) {
              <li class="agent">
                <app-agent-avatar [avatar]="a.avatar" [size]="36" [label]="a.name" [mood]="faceOf(a)" />
                <div class="agent__t">
                  <strong>{{ a.name }}</strong>
                  <span class="muted small">{{ modeLabel[a.mode] }} · {{ a.scopeFiles }} archivo(s) · hoy US$ {{ a.spentTodayUsd | number: '1.2-2' }}{{ a.budgetUsd !== undefined ? ' de ' + (a.budgetUsd | number: '1.2-2') : '' }}</span>
                  @if (a.lastReview) { <span class="muted small">Última revisión: {{ a.lastReview.findings }} hallazgo(s) · {{ a.lastReview.at | date: 'd MMM, HH:mm' }}</span> }
                </div>
                <button type="button" class="chip" [class.chip--on]="a.assigned" [disabled]="busy()" (click)="assign(a)" [attr.aria-pressed]="a.assigned">{{ a.assigned ? 'Asignado' : 'Asignar' }}</button>
              </li>
            }
          </ul>
          <p class="muted small">Crear o editar agentes y revisar con la IA: en la computadora (Skills → Agentes).</p>
        </section>
      }

      <!-- Despliegue -->
      <section class="card" aria-labelledby="dep-t">
        <h2 id="dep-t"><app-icon name="globe" [size]="18" /> Despliegue</h2>

        @if (current(); as r) {
          <div class="run" [class]="'run run--' + r.status" role="status" aria-live="polite">
            <div class="run__head">
              <strong>{{ actionLabel[r.action] }} en «{{ r.targetName }}»</strong>
              <span class="tag" [class.tag--ok]="r.status === 'ok'" [class.tag--bad]="r.status === 'failed'">{{ runLabel[r.status] }}</span>
            </div>
            <ol class="steps">
              @for (s of r.steps; track s.id) {
                <li [class]="'step step--' + s.status">
                  <span class="step__dot" aria-hidden="true">{{ s.status === 'ok' ? '✓' : s.status === 'failed' ? '✕' : s.status === 'running' ? '…' : '' }}</span>
                  {{ s.title }}
                </li>
              }
            </ol>
            @if (r.error) { <p class="note">{{ r.error }}</p> }
            @if (r.url && r.status === 'ok') { <a class="pill pill--primary" [href]="r.url" target="_blank" rel="noopener">Abrir {{ r.url }}</a> }
            @if (r.status === 'running') { <button type="button" class="pill" (click)="cancel()">Cancelar</button> }
            @if (r.log.length) {
              <details class="log"><summary>Bitácora ({{ r.log.length }})</summary><pre>{{ r.log.slice(-40).join('\n') }}</pre></details>
            }
          </div>
        }

        @if (targets(); as list) {
          <ul class="list">
            @for (t of list; track t.id) {
              <li class="target">
                <div class="target__text">
                  <strong>{{ t.name }}</strong>
                  <span class="muted small">{{ t.webs.length ? t.webs[0].domain : (t.host ?? t.agentUrl ?? '') }}@if (t.webs.length > 1) { y {{ t.webs.length - 1 }} más }</span>
                  @if (t.lastRun; as l) { <span class="muted small">Último: {{ actionLabel[l.action] }} · {{ runLabel[l.status] }} · {{ l.at | date: 'd MMM, HH:mm' }}</span> }
                </div>
                <div class="target__actions">
                  <button type="button" class="pill pill--primary" [disabled]="busy() || running()" (click)="prepare(t, 'deploy')"><app-icon name="rocket" [size]="14" /> Desplegar</button>
                  @if (t.kind !== 'static' && t.lastRun) {
                    <button type="button" class="pill" [disabled]="busy() || running()" (click)="prepare(t, 'rollback')">Revertir</button>
                  }
                </div>
              </li>
            } @empty {
              <li class="muted small">No hay destinos. Créalos una vez en la computadora (Despliegue); después despliegas desde aquí.</li>
            }
          </ul>
        } @else {
          <p class="muted small">Cargando destinos…</p>
        }

        @if (runs().length) {
          <details class="hist">
            <summary>Despliegues anteriores</summary>
            <ul class="list">
              @for (r of runs(); track r.id) {
                <li class="muted small">{{ r.startedAt | date: 'd MMM, HH:mm' }} · {{ actionLabel[r.action] }} en {{ r.targetName }} · <span [class.ok]="r.status === 'ok'" [class.bad]="r.status === 'failed'">{{ runLabel[r.status] }}</span>@if (r.release) { · {{ r.release }} }</li>
              }
            </ul>
          </details>
        }
      </section>
    </div>

    <!-- Confirmación en el teléfono -->
    @if (pending(); as p) {
      <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-t">
        <div class="sheet__box">
          <h2 id="sheet-t">{{ p.action === 'deploy' ? '¿Desplegar en «' + p.target + '»?' : '¿Volver a la versión anterior en «' + p.target + '»?' }}</h2>
          <ul class="sum">@for (l of p.lines; track l) { <li>{{ l }}</li> }</ul>
          @if (p.action === 'deploy') {
            <p class="prod" [class.ok]="p.production.ready" [class.warn]="!p.production.ready">
              {{ p.production.ready ? 'Pase a producción listo (' + p.production.score + '%).' : 'Pase a producción NO listo (' + p.production.score + '%): ' + p.production.failing.slice(0, 3).join(' · ') }}
            </p>
          }
          @for (w of p.warnings; track w) { <p class="note">{{ w }}</p> }
          <p class="muted small">Se compila y se sube desde tu computadora. Si la API no responde, vuelve sola a la versión anterior. Queda en la auditoría como hecho desde el teléfono. Esta confirmación vence a las {{ p.expiresAt | date: 'HH:mm' }}.</p>
          <div class="sheet__actions">
            <button type="button" class="pill" (click)="pending.set(undefined)">Cancelar</button>
            <button type="button" class="pill" [class.pill--primary]="p.production.ready || p.action === 'rollback'" [class.pill--danger]="!p.production.ready && p.action === 'deploy'" [disabled]="busy()" (click)="confirm(p)">{{ p.okLabel }}</button>
          </div>
        </div>
      </div>
    }
  `,
  styles: `
    .agents { list-style: none; margin: 0 0 var(--space-2); padding: 0; display: grid; gap: var(--space-2); }
    .agent { display: grid; grid-template-columns: auto 1fr auto; gap: var(--space-3); align-items: center; }
    .agent__t { display: grid; min-width: 0; }
    .agent__t span { overflow: hidden; text-overflow: ellipsis; }
    .chip { padding: var(--space-1) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); }
    .chip--on { border-color: var(--color-success); background: var(--color-success-soft); color: var(--color-text); }
    :host { display: block; }
    .panel { display: grid; gap: var(--space-4); max-width: 720px; margin: 0 auto; padding-bottom: var(--space-8); }
    .card { display: grid; gap: var(--space-3); padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); min-width: 0; }
    h2 { display: flex; align-items: center; gap: var(--space-2); margin: 0; font-size: var(--font-base); }
    p { margin: 0; }
    .muted { color: var(--color-text-muted); }
    .small { font-size: var(--font-xs); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
    .ok { color: var(--color-success); }
    .warn { color: var(--color-warning); }
    .bad { color: var(--color-danger); }
    .note { padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-warning-soft); font-size: var(--font-sm); }
    .proj__head { display: flex; align-items: center; gap: var(--space-3); }
    .proj__text { flex: 1; min-width: 0; display: grid; }
    .proj__text strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pill { display: inline-flex; align-items: center; justify-content: center; gap: var(--space-1); min-height: 40px; padding: 0 var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); text-decoration: none; cursor: pointer; }
    .pill[disabled] { opacity: 0.5; cursor: not-allowed; }
    .pill--primary { border-color: var(--color-primary); background: var(--color-primary); color: var(--color-primary-contrast); font-weight: 600; }
    .pill--danger { border-color: var(--color-danger); background: var(--color-danger); color: var(--color-primary-contrast); font-weight: 600; }
    .pill:focus-visible, .row:focus-visible, .tile:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .row { display: flex; align-items: center; gap: var(--space-2); width: 100%; min-height: 48px; padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface-alt); color: var(--color-text); font: inherit; text-align: left; cursor: pointer; }
    .row[disabled] { cursor: default; }
    .row__text { flex: 1; min-width: 0; display: grid; gap: 2px; font-size: var(--font-sm); }
    .tag { flex: none; padding: 2px var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); font-size: var(--font-xs); color: var(--color-text-muted); }
    .tag--ok { background: var(--color-success-soft); color: var(--color-success); }
    .tag--bad { background: var(--color-accent-soft); color: var(--color-danger); }
    .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); gap: var(--space-3); }
    .tile { display: grid; gap: var(--space-1); padding: var(--space-3) var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); color: var(--color-text); text-decoration: none; }
    .tile__label { display: inline-flex; align-items: center; gap: var(--space-1); font-size: var(--font-xs); color: var(--color-text-muted); }
    .tile strong { font-size: var(--font-xl); }
    .target { display: grid; gap: var(--space-2); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .target__text { display: grid; gap: 2px; min-width: 0; font-size: var(--font-sm); }
    .target__actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .run { display: grid; gap: var(--space-2); padding: var(--space-3); border-radius: var(--radius-md); border: 1px solid var(--color-primary); background: var(--color-primary-soft); }
    .run--ok { border-color: var(--color-success); background: var(--color-success-soft); }
    .run--failed { border-color: var(--color-danger); background: var(--color-accent-soft); }
    .run__head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); font-size: var(--font-sm); }
    .steps { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .step { display: flex; align-items: center; gap: var(--space-2); color: var(--color-text-muted); }
    .step__dot { display: grid; place-items: center; width: 20px; height: 20px; flex: none; border-radius: var(--radius-full); background: var(--color-border); font-size: var(--font-xs); }
    .step--ok { color: var(--color-text); }
    .step--ok .step__dot { background: var(--color-success); color: var(--color-primary-contrast); }
    .step--running { color: var(--color-text); font-weight: 600; }
    .step--running .step__dot { background: var(--color-primary); color: var(--color-primary-contrast); }
    .step--failed .step__dot { background: var(--color-danger); color: var(--color-primary-contrast); }
    .log summary, .hist summary { cursor: pointer; font-size: var(--font-sm); color: var(--color-text-muted); }
    .log pre { max-height: 240px; overflow: auto; margin: var(--space-2) 0 0; padding: var(--space-2); border-radius: var(--radius-sm); background: var(--color-ink); color: var(--color-surface); font-size: var(--font-xs); white-space: pre-wrap; }
    .hist .list { margin-top: var(--space-2); }
    .sheet { position: fixed; inset: 0; z-index: 1000; display: grid; align-items: end; background: var(--color-shadow-soft); backdrop-filter: blur(2px); }
    .sheet__box { display: grid; gap: var(--space-3); max-height: 85dvh; overflow: auto; padding: var(--space-4) var(--space-4) calc(var(--space-4) + env(safe-area-inset-bottom)); border-radius: var(--radius-lg) var(--radius-lg) 0 0; background: var(--color-surface); }
    .sheet h2 { font-size: var(--font-lg); }
    .sum { margin: 0; padding-left: var(--space-4); font-size: var(--font-sm); display: grid; gap: var(--space-1); }
    .prod { font-size: var(--font-sm); font-weight: 600; }
    .sheet__actions { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-2); }
  `,
})
export class PanelTelefono {
  /** Cara del retrato según lo que pasa con el agente (trabaja, espera, aprobado, error). */
  protected faceOf(a: AgentStatusDto) {
    return agentState(a).mood;
  }

  protected readonly client = inject(GuardianClient);
  protected readonly runLabel = RUN_LABEL;
  protected readonly actionLabel = ACTION_LABEL;

  protected readonly projects = signal<PhoneProjectDto[] | undefined>(undefined);
  protected readonly showProjects = signal(false);
  protected readonly production = signal<ProductionReportDto | undefined>(undefined);
  protected readonly bench = signal<BenchmarkOverviewDto | undefined>(undefined);
  protected readonly usage = signal<UsageReportDto | undefined>(undefined);
  protected readonly targets = signal<DeployTargetDto[] | undefined>(undefined);
  protected readonly runs = signal<DeployRunDto[]>([]);
  protected readonly current = signal<DeployRunDto | undefined>(undefined);
  protected readonly pending = signal<PhoneDeployPrepareDto | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly running = computed(() => this.current()?.status === 'running');
  protected readonly agents = signal<AgentStatusDto[] | undefined>(undefined);
  protected readonly modeLabel: Record<AgentStatusDto['mode'], string> = { propone: 'Propone cambios', revisa: 'Revisa', informa: 'Informa' };

  /** Asignar o quitar un agente del proyecto desde el teléfono (se anuncia en la conversación). */
  protected async assign(a: AgentStatusDto): Promise<void> {
    this.busy.set(true);
    try {
      const o = await this.client.agentAssign({ id: a.id, assigned: !a.assigned });
      this.agents.set(o.agents);
    } catch (e) {
      this.error.set(message(e));
    } finally {
      this.busy.set(false);
    }
  }

  constructor() {
    void this.loadAll();
    // Mientras hay un despliegue en curso se sigue cada 3 s; si no, cada 30 s.
    let t: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await this.loadDeploy();
      t = setTimeout(tick, this.running() ? 3000 : 30_000);
    };
    t = setTimeout(tick, 3000);
    inject(DestroyRef).onDestroy(() => clearTimeout(t));
  }

  protected failing(p: ProductionReportDto): string {
    const n = p.checks.filter((c) => c.status === 'fail').length;
    return n === 1 ? '1 punto' : `${n} puntos`;
  }

  private async loadAll(): Promise<void> {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    await Promise.all([
      this.client.production().then((p) => this.production.set(p), () => undefined),
      this.client.benchmark().then((b) => this.bench.set(b), () => undefined),
      this.client.usageReport({ from: since }).then((u) => this.usage.set(u), () => undefined),
      this.client.agentsOverview().then((o) => this.agents.set(o.agents), () => undefined),
      this.loadDeploy(),
    ]);
  }

  private async loadDeploy(): Promise<void> {
    try {
      const [targets, runs, current] = await Promise.all([this.client.phone.deployTargets(), this.client.phone.deployRuns(), this.client.phone.deployCurrent()]);
      this.targets.set(targets);
      this.runs.set(runs.slice(0, 8));
      // Al terminar se queda visible el resultado del último.
      this.current.set(current ?? (this.current()?.status === 'running' ? runs.find((r) => r.id === this.current()!.id) : this.current()));
    } catch (e) {
      this.error.set(message(e));
    }
  }

  protected async toggleProjects(): Promise<void> {
    this.showProjects.update((v) => !v);
    if (this.showProjects()) {
      try {
        this.projects.set(await this.client.phone.projects());
      } catch (e) {
        this.error.set(message(e));
      }
    }
  }

  protected async open(p: PhoneProjectDto): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.client.phone.openProject(p.path);
      this.showProjects.set(false);
      this.current.set(undefined);
      await this.loadAll();
    } catch (e) {
      this.error.set(message(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async prepare(t: DeployTargetDto, action: 'deploy' | 'rollback'): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      this.pending.set(await this.client.phone.deployPrepare(t.id, action));
    } catch (e) {
      this.error.set(message(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async confirm(p: PhoneDeployPrepareDto): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      this.current.set(await this.client.phone.deployConfirm(p.token));
      this.pending.set(undefined);
      await this.loadDeploy();
    } catch (e) {
      this.pending.set(undefined);
      this.error.set(message(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async cancel(): Promise<void> {
    try {
      await this.client.phone.deployCancel();
      await this.loadDeploy();
    } catch (e) {
      this.error.set(message(e));
    }
  }
}
