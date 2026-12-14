import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { resourceError, safeResource } from '../core/safe-resource';
import { RouterLink } from '@angular/router';
import type { AutomationListDto, FollowUpCheckDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { taskTitle } from '../core/task-text';
import { WorkContext } from '../core/work-context';
import { FileIcon } from '../shared/file-icon';
import { Icon } from '../shared/icon';
import { Markdown } from '../shared/markdown';
import { ProposalCard } from '../shared/proposal-card';

/**
 * Detalle de una propuesta, organizado en tarjetas.
 * Flujo: .guardian/design/flows/aprobar-propuesta.md
 */
@Component({
  selector: 'app-propuesta-detalle',
  imports: [FileIcon, Icon, Markdown, ProposalCard, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let p = proposal();
    @if (!p) {
      @if (outcome(); as o) {
        <!-- Ya decidida desde esta pantalla: sale de la lista de pendientes, pero se dice qué pasó. -->
        <section class="outcome" [class.outcome--ok]="o.kind === 'applied'" role="status">
          <app-icon [name]="o.kind === 'applied' ? 'check' : 'x'" [size]="20" />
          <div>
            <strong>{{ o.kind === 'applied' ? 'Aplicada' : 'Rechazada o cancelada' }}: {{ o.title }}</strong>
            <span class="muted">{{ o.kind === 'applied' ? 'Los cambios ya están en el proyecto. Puedes revertirla desde el Historial.' : 'Salió de la lista de pendientes sin aplicarse.' }}</span>
          </div>
        </section>
        <nav class="outcome__links">
          <a class="back" routerLink="/propuestas"><app-icon name="back" [size]="14" /> Propuestas</a>
          <a class="back" routerLink="/historial"><app-icon name="history" [size]="14" /> Historial</a>
        </nav>
      } @else if (list.error()) {
        <p class="badge badge-danger" role="alert">No se pudieron cargar las propuestas: {{ errorText(list) }}</p>
        <button type="button" class="back" (click)="list.reload()"><app-icon name="refresh" [size]="14" /> Reintentar</button>
      } @else {
        <p class="muted">{{ list.isLoading() ? 'Cargando…' : 'Propuesta no encontrada: ya se decidió o no existe.' }}</p>
        <a class="back" routerLink="/propuestas"><app-icon name="back" [size]="14" /> Propuestas</a>
      }
    } @else {
      <a class="back" routerLink="/propuestas"><app-icon name="back" [size]="14" /> Propuestas</a>
      <header class="hero">
        <h1>{{ title() }}</h1>
        <div class="chips">
          <span class="chip" [class.chip--warn]="p.approvalLevel === 'elevated'">Aprobación {{ p.approvalLevel === 'elevated' ? 'reforzada' : 'estándar' }}</span>
          <span class="chip">{{ p.proposal.changes.length }} archivo(s)</span>
          <span class="chip" [class.chip--ok]="okControls() === p.proposal.securityChecklist.length">{{ okControls() }}/{{ p.proposal.securityChecklist.length }} controles cumplen</span>
          @if (p.endpoints?.length) { <span class="chip chip--ok">{{ p.endpoints!.length }} endpoint(s) con prueba</span> }
          @if (p.uncoveredFiles.length) { <span class="chip chip--warn">{{ p.uncoveredFiles.length }} fuera de reglas</span> }
        </div>
      </header>

      <div class="layout">
        <div class="main">
          <section class="card">
            <button type="button" class="card__toggle" (click)="showTask.set(!showTask())" [attr.aria-expanded]="showTask()">
              <app-icon name="spark" [size]="16" /> <strong>Encargo</strong> <span class="muted">· lo que se pidió</span>
              <app-icon name="chevron" [size]="14" class="caret" [class.is-open]="showTask()" />
            </button>
            @if (showTask()) { <pre class="task">{{ p.task }}</pre> }
          </section>

          @if (p.proposal.alreadyDone && !p.proposal.changes.length) {
            <section class="card card--impact">
              <h2><app-icon name="check" [size]="16" /> Ya estaba hecho</h2>
              <p>{{ p.proposal.alreadyDone.evidence }}</p>
              <p class="muted">Archivos que lo cumplen: @for (f of p.proposal.alreadyDone.files; track f) { <code>{{ f }}</code> } — al aprobarla no cambia nada; queda registrada como hecha para todas las secciones.</p>
            </section>
          }

          @if (p.impact?.length) {
            <section class="card card--impact">
              <h2><app-icon name="alert" [size]="16" /> Impacto en el resto del app</h2>
              <p class="muted">La tarea lo pidió, por eso Guardian no la rechazó; revísalo antes de aprobar.</p>
              <ul class="impact">
                @for (n of p.impact; track n.code + (n.file ?? '') + (n.line ?? 0)) {
                  <li>@if (n.file) { <code>{{ n.file }}{{ n.line ? ':' + n.line : '' }}</code> } {{ n.message }}</li>
                }
              </ul>
            </section>
          }

          <section class="card card--plan">
            <h2><app-icon name="layers" [size]="16" /> Plan</h2>
            <app-md [text]="readable(p.proposal.plan)" />
          </section>

          <div class="duo">
            <section class="card" [class.is-clamped]="!expanded().has('razon')">
              <h2><app-icon name="spark" [size]="16" /> Razonamiento</h2>
              <div class="clamp"><app-md [text]="readable(p.proposal.reasoning)" /></div>
              @if (isLong(p.proposal.reasoning)) { <button type="button" class="more" (click)="expand('razon')">{{ expanded().has('razon') ? 'Ver menos' : 'Ver todo' }}</button> }
            </section>
            <section class="card" [class.is-clamped]="!expanded().has('impacto')">
              <h2><app-icon name="chart" [size]="16" /> Impacto en el negocio</h2>
              <div class="clamp"><app-md [text]="readable(p.proposal.businessImpact)" /></div>
              @if (isLong(p.proposal.businessImpact)) { <button type="button" class="more" (click)="expand('impacto')">{{ expanded().has('impacto') ? 'Ver menos' : 'Ver todo' }}</button> }
              <div class="chips">@for (r of p.proposal.rulesAffected; track r) { <span class="chip chip--info">{{ r }}</span> } @empty { <span class="chip">Sin reglas de negocio</span> }</div>
            </section>
          </div>

          <section class="card">
            <h2><app-icon name="file" [size]="16" /> Cambios</h2>
            <ul class="changes" role="list">
              @for (ch of p.proposal.changes; track ch.file) {
                <li>
                  <button type="button" class="change" (click)="toggle(ch.file)" [attr.aria-expanded]="open().has(ch.file)">
                    <span class="act" [class]="'act act--' + ch.action">{{ ch.action === 'create' ? 'nuevo' : ch.action === 'delete' ? 'borra' : 'cambia' }}</span>
                    <app-file-icon [path]="ch.file" />
                    <span class="change__text"><span class="mono">{{ ch.file }}</span><span class="muted">{{ ch.explanation }}</span></span>
                    <app-icon name="chevron" [size]="14" class="caret" [class.is-open]="open().has(ch.file)" />
                  </button>
                  @if (open().has(ch.file) && ch.content !== undefined) { <pre class="code">{{ ch.content }}</pre> }
                </li>
              } @empty {
                <li class="muted">Esta propuesta no tiene cambios.</li>
              }
            </ul>
          </section>
        </div>

        <aside class="side">
          <app-proposal-card [proposal]="p" [compact]="true" (decided)="decided($event)" />

          <section class="card">
            <h2><app-icon name="shield" [size]="16" /> Controles de seguridad</h2>
            <ul class="checks" role="list">
              @for (c of p.proposal.securityChecklist; track c.control) {
                <li>
                  <span class="dot" [class.dot--ok]="c.status === 'cumple'" [class.dot--warn]="c.status === 'riesgo-aceptado'"></span>
                  <span><strong class="mono">{{ c.control }}</strong> <span class="muted">· {{ c.status }}</span><br /><span class="ev">{{ c.evidence }}</span></span>
                </li>
              }
            </ul>
          </section>

          @if (p.proposal.securityRisks.length) {
            <section class="card">
              <h2><app-icon name="alert" [size]="16" /> Riesgos</h2>
              @for (r of p.proposal.securityRisks; track $index) { <p class="risk"><strong>{{ r.risk }}</strong><br /><span class="muted">→ {{ r.mitigation }}</span></p> }
            </section>
          }

          @if (p.endpoints?.length) {
            <section class="card">
              <h2><app-icon name="test" [size]="16" /> Endpoints y pruebas</h2>
              @for (e of p.endpoints; track e.endpoint) {
                <p class="risk"><span class="mono">{{ e.endpoint }}</span><br /><span class="muted">{{ e.tests.join(', ') }}{{ e.protected ? (e.authTested ? ' · 401/403 ✓' : ' · sin 401/403') : '' }}</span></p>
              }
            </section>
          }

          @if (p.proposal.followUps?.length || chain()) {
            <section class="card">
              <h2><app-icon name="bolt" [size]="16" /> Solicitudes siguientes</h2>
              <p class="muted small">Guardian las ejecuta una a una: revisa sin IA si el paso anterior quedó completo y solo entonces pide a la IA el siguiente. Cada una vuelve a pasar por tu aprobación.</p>
              <ol class="follow">
                @for (f of p.proposal.followUps ?? []; track $index) {
                  <li><strong>{{ f.title }}</strong>
                    @if (f.check.length) { <span class="muted small">Se da por hecho cuando: @for (c of f.check; track $index) { {{ checkLabel(c) }}@if (!$last) { · } }</span> }
                  </li>
                }
              </ol>
              @if (chain(); as c) {
                <a class="ask" routerLink="/automatizacion"><app-icon name="bolt" [size]="14" /> Cadena {{ chainLabel(c.status) }} · ver progreso</a>
              } @else {
                <button type="button" class="ask" [disabled]="chaining()" (click)="chainIt(p.taskId)"><app-icon name="bolt" [size]="14" /> Encadenar estas solicitudes</button>
              }
              @if (chainError()) { <p class="muted small" role="alert">{{ chainError() }}</p> }
            </section>
          }

          <button type="button" class="ask" (click)="ask(p.taskId)"><app-icon name="chat" [size]="14" /> Preguntar al chat sobre esta propuesta</button>
        </aside>
      </div>
    }
  `,
  styles: `
    .card--impact { border-color: var(--color-warning); }
    .impact { display: grid; gap: var(--space-2); margin: 0; padding-left: var(--space-4); font-size: var(--font-sm); }
    :host { display: grid; gap: var(--space-4); max-width: 1320px; margin: 0 auto; }
    .back { display: inline-flex; align-items: center; gap: var(--space-1); width: fit-content; color: var(--color-text-muted); font-size: var(--font-sm); text-decoration: none; }
    button.back { padding: 0; border: 0; background: none; font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .outcome { display: flex; align-items: flex-start; gap: var(--space-3); padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); color: var(--color-text-muted); }
    .outcome--ok { border-color: var(--color-success); color: var(--color-success); }
    .outcome div { display: grid; gap: var(--space-1); color: var(--color-text); }
    .outcome__links { display: flex; gap: var(--space-4); }
    .hero h1 { margin: 0 0 var(--space-3); font-size: var(--font-xl); line-height: 1.3; }
    .chips { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .chip { padding: 2px var(--space-3); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text-muted); font-size: var(--font-xs); }
    .chip--ok { background: var(--color-success-soft); color: var(--color-success); }
    .chip--warn { background: var(--color-warning-soft); color: var(--color-warning); }
    .chip--info { background: var(--color-info-soft); color: var(--color-info); }
    .muted { color: var(--color-text-muted); font-size: var(--font-xs); }
    .small { font-size: var(--font-xs); }
    .follow { display: grid; gap: var(--space-2); margin: var(--space-2) 0 var(--space-3); padding-left: var(--space-6); font-size: var(--font-sm); }
    .follow li { display: grid; gap: var(--space-1); }
    a.ask { text-decoration: none; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-xs); }
    .layout { display: grid; gap: var(--space-4); grid-template-columns: minmax(0, 1fr) 380px; align-items: start; }
    .main, .side { display: grid; gap: var(--space-4); min-width: 0; }
    .side { position: sticky; top: 0; }
    .card { display: grid; align-content: start; gap: var(--space-3); padding: var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface); min-width: 0; }
    .card--plan app-md { font-size: var(--font-base); }
    .duo { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-4); align-items: start; }
    .is-clamped .clamp { max-height: 15.5em; overflow: hidden; mask-image: linear-gradient(to bottom, black 70%, transparent); }
    .more { justify-self: start; padding: 0; border: 0; background: none; color: var(--color-primary); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    @media (max-width: 900px) { .duo { grid-template-columns: 1fr; } }
    .card h2 { display: flex; align-items: center; gap: var(--space-2); margin: 0; font-size: var(--font-base); }
    .card p { margin: 0; font-size: var(--font-sm); line-height: 1.6; }
    .card__toggle { display: flex; align-items: center; gap: var(--space-2); width: 100%; padding: 0; border: 0; background: none; color: var(--color-text); font: inherit; text-align: left; cursor: pointer; }
    .caret { margin-left: auto; color: var(--color-text-muted); transition: transform var(--dur-fast) var(--ease-standard); }
    .caret.is-open { transform: rotate(90deg); }
    .task { margin: 0; max-height: 320px; padding: var(--space-3); overflow: auto; border-radius: var(--radius-md); background: var(--color-surface-alt); font: var(--font-xs) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; }
    .trio { display: grid; gap: var(--space-4); grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
    .changes { display: grid; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
    .change { display: flex; align-items: center; gap: var(--space-2); width: 100%; padding: var(--space-2); border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text); font: inherit; text-align: left; cursor: pointer; }
    .change:hover { background: var(--color-surface-alt); }
    .change__text { display: grid; flex: 1; min-width: 0; }
    .change__text span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .act { flex: none; min-width: 52px; padding: 0 var(--space-1); border-radius: var(--radius-sm); font-size: var(--font-xs); text-align: center; }
    .act--create { background: var(--color-success-soft); color: var(--color-success); }
    .act--modify { background: var(--color-info-soft); color: var(--color-info); }
    .act--delete { background: var(--color-warning-soft); color: var(--color-danger); }
    .code { max-height: 420px; margin: 0 0 var(--space-2); padding: var(--space-3); overflow: auto; border-radius: var(--radius-sm); background: var(--color-surface-alt); font: var(--font-xs) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace; }
    .checks { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
    .checks li { display: flex; gap: var(--space-2); font-size: var(--font-sm); }
    .dot { flex: none; width: 8px; height: 8px; margin-top: 6px; border-radius: var(--radius-full); background: var(--color-text-muted); }
    .dot--ok { background: var(--color-success); }
    .dot--warn { background: var(--color-warning); }
    .ev { color: var(--color-text-muted); font-size: var(--font-xs); }
    .risk { font-size: var(--font-sm); }
    .ask { display: inline-flex; align-items: center; justify-content: center; gap: var(--space-2); min-height: 40px; border: 1px dashed var(--color-border); border-radius: var(--radius-md); background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .ask:hover { border-color: var(--color-primary); }
    @media (max-width: 1100px) { .layout { grid-template-columns: 1fr; } .side { position: static; } }
    @media (prefers-reduced-motion: reduce) { .caret { transition: none; } }
  `,
})
export class PropuestaDetalle {
  readonly id = input.required<string>();
  private readonly client = inject(GuardianClient);
  private readonly work = inject(WorkContext);
  protected readonly list = safeResource({ loader: () => this.client.listPending() });
  protected readonly proposal = computed(() => this.list.value()?.find((x) => x.taskId === this.id()));
  protected readonly title = computed(() => taskTitle(this.proposal()?.task ?? ''));
  protected readonly okControls = computed(() => this.proposal()?.proposal.securityChecklist.filter((c) => c.status !== 'riesgo-aceptado').length ?? 0);
  protected readonly showTask = signal(false);
  protected readonly expanded = signal<ReadonlySet<string>>(new Set());

  protected expand(id: string): void {
    const n = new Set(this.expanded());
    if (n.has(id)) n.delete(id);
    else n.add(id);
    this.expanded.set(n);
  }

  protected isLong(text: string): boolean {
    return text.length > 600;
  }

  /** Texto corrido de la IA → Markdown legible: enumeraciones "1) …" en lista y párrafos cortos. */
  protected readable(text: string): string {
    if (/^\s*(#|-|\d+\.)\s/m.test(text)) return text;
    const numbered = text.split(/\s(?=\d{1,2}\)\s)/);
    if (numbered.length > 1) {
      const [intro, ...items] = numbered;
      const head = /^\d{1,2}\)\s/.test(intro!) ? [] : [intro!.trim(), ''];
      return [...head, ...(head.length ? items : numbered).map((x) => x.replace(/^(\d{1,2})\)\s*/, '$1. ').trim())].join('\n');
    }
    const sentences = text.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [text];
    if (text.length < 320 || sentences.length < 4) return text;
    const out: string[] = [];
    for (let i = 0; i < sentences.length; i += 2) out.push(sentences.slice(i, i + 2).join('').trim());
    return out.join('\n\n');
  }
  protected readonly chains = safeResource({ loader: () => this.client.automationList().catch(() => ({ chains: [] }) as AutomationListDto) });
  protected readonly chain = computed(() =>
    this.chains.value()?.chains.find((c) => c.status !== 'cancelled' && ((c.origin.kind === 'proposal' && c.origin.taskId === this.id()) || c.steps.some((s) => s.taskId === this.id()))),
  );
  protected readonly chaining = signal(false);
  protected readonly chainError = signal('');

  protected checkLabel(c: FollowUpCheckDto): string {
    return c.kind === 'file-exists' ? `existe ${c.path}` : c.kind === 'endpoint-tested' ? `${c.endpoint} tiene prueba` : c.kind === 'skill-step' ? `paso «${c.step}» verificado en el código` : `pendiente ${c.id} cerrado`;
  }

  protected chainLabel(s: string): string {
    return { active: 'activa', paused: 'en pausa', done: 'terminada', cancelled: 'cancelada' }[s] ?? s;
  }

  protected async chainIt(taskId: string): Promise<void> {
    this.chaining.set(true);
    this.chainError.set('');
    try {
      await this.client.automationCreate({ fromTaskId: taskId });
      this.chains.reload();
    } catch (e) {
      this.chainError.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.chaining.set(false);
    }
  }
  protected readonly open = signal<ReadonlySet<string>>(new Set());

  protected toggle(file: string): void {
    const s = new Set(this.open());
    if (s.has(file)) s.delete(file);
    else s.add(file);
    this.open.set(s);
  }

  /** Resultado de la decisión tomada aquí (para no mostrar «no encontrada» al salir de la lista). */
  protected readonly outcome = signal<{ kind: 'applied' | 'approved' | 'rejected'; title: string } | undefined>(undefined);
  protected readonly errorText = resourceError;

  protected decided(kind: 'applied' | 'approved' | 'rejected'): void {
    if (kind !== 'approved') this.outcome.set({ kind, title: this.title() });
    // La tarjeta muestra el resultado; la lista se refresca para que no quede como pendiente.
    setTimeout(() => this.list.reload(), 2500);
  }

  protected ask(taskId: string): void {
    const p = this.proposal();
    if (!p) return;
    this.work.set({ note: `Propuesta ${taskId}: ${this.title()}\nPlan: ${p.proposal.plan}\nArchivos: ${p.proposal.changes.map((c) => c.file).join(', ')}` });
    this.work.askChat(`Revisa la propuesta "${this.title()}": ¿cumple los controles y qué riesgos ves antes de aprobarla?`);
  }
}
