import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { safeResource } from '../core/safe-resource';
import { Router, RouterLink } from '@angular/router';
import { BLUEPRINT_CATALOG, type ArchitectureCheckDto, type CreationStepDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { TerminalSession } from '../core/terminal-session';
import { TechStack } from '../shared/tech-stack';
import { BuildProgress } from '../shared/build-progress';
import { Icon } from '../shared/icon';
import { ConfigLink } from '../shared/config-link';

/**
 * Arquitectura del proyecto: la plantilla elegida, el plan para crear la app
 * (CLIs oficiales → diseño con la IA → base segura) y las comprobaciones que
 * Guardian hace de la base. Para proyectos existentes, adoptar una arquitectura.
 * Diseño según .guardian/design/dashboard/dashboard.md (tarjetas, listas con icono circular).
 */
@Component({
  selector: 'app-arquitectura',
  imports: [BuildProgress, Icon, RouterLink, TechStack, ConfigLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <div>
        <h1>Arquitectura</h1>
        <p class="muted">{{ client.project().name ?? 'Proyecto' }}{{ st()?.blueprint ? ' · ' + st()!.blueprint!.title : '' }}{{ st()?.config ? ' · ' + (st()!.config!.mode === 'nueva' ? 'se aplica a todo el código' : 'se aplica a los archivos nuevos') : '' }}</p>
      </div>
      <div class="head__actions">
        <button class="btn" type="button" (click)="status.reload()"><app-icon name="refresh" [size]="16" /> Revisar de nuevo</button>
        @if (failing().length) {
          <button class="pill" type="button" [disabled]="busy()" (click)="automate()"><app-icon name="bolt" [size]="18" /> {{ busy() ? 'Creando…' : 'Automatizar lo que falta (' + failing().length + ')' }}</button>
        }
      </div>
    </header>

    @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }
    @if (status.error()) { <p class="badge badge-danger" role="alert">No se pudo leer la arquitectura. <button class="link" type="button" (click)="status.reload()">Reintentar</button></p> }

    @if (st(); as s) {
      @if (!s.config) {
        <section class="card-xl intro">
          <span class="bubble tone-info big"><app-icon name="layers" [size]="28" /></span>
          <h2>Este proyecto no tiene una arquitectura definida</h2>
          <p class="muted">Sin arquitectura, la IA decide la estructura en cada tarea. Adopta una y Guardian la hará cumplir: carpetas, patrones prohibidos, seguridad y reglas de base de datos.</p>
          @if (s.suggestion; as sg) {
            <p>Sugerida por lo que tiene el proyecto: <strong>{{ titleOf(sg.blueprint) }}</strong></p>
            <ul class="rows narrow">
              @for (p of sg.parts; track p.name + p.kind) { <li><span>{{ p.kind }}</span><code>{{ p.path }}</code></li> }
            </ul>
            <div class="row">
              <button class="pill" type="button" [disabled]="busy()" (click)="adopt(sg.blueprint, sg.parts, 'existente')">Adoptar para el código nuevo</button>
              <button class="btn" type="button" [disabled]="busy()" (click)="adopt(sg.blueprint, sg.parts, 'nueva')">Aplicar a todo el código</button>
            </div>
            <p class="hint">«Código nuevo» no bloquea lo heredado; «todo el código» exige que también lo existente cumpla.</p>
          }
        </section>
      } @else {
        <app-build-progress />

        <section class="summary">
          <article class="card-xl score" [class]="'score--' + level()">
            <span class="ring" [style.--p]="s.score" aria-hidden="true"><strong>{{ s.score }}</strong></span>
            <div>
              <span class="muted">Base de la arquitectura</span>
              <strong class="score__title">{{ pending() ? 'Faltan partes por crear' : level() === 'ok' ? 'Base sólida' : level() === 'warn' ? 'Necesita ajustes' : 'Base incompleta' }}</strong>
            </div>
          </article>
          @if (s.config.data; as d) {
            <article class="card-xl data">
              <h2>Datos</h2>
              <ul class="rows">
                <li><span>Montos</span><strong>{{ d.money === 'libro' ? 'Libro de movimientos' : d.money === 'simple' ? 'Simples' : 'Sin montos' }}{{ d.money !== 'ninguno' ? ' · ' + d.currency : '' }}</strong></li>
                <li><span>Cargos automáticos</span><strong>{{ d.charges.length ? d.charges.join(', ') : 'ninguno' }}</strong></li>
                <li><span>Escala</span><strong>{{ d.scale === 'grande' ? 'Grande' : d.scale === 'mediana' ? 'Mediana' : 'Pequeña' }}</strong></li>
                <li><span>Multiempresa</span><strong>{{ d.multiTenant ? 'Sí (RLS)' : 'No' }}</strong></li>
              </ul>
            </article>
          }
        </section>

        @if (s.technologies?.length) {
          <section class="card-xl">
            <h2>Tecnologías</h2>
            <p class="muted tech-note">Guardian guía a la IA con las prácticas vigentes de cada una; en Angular, las de la versión 22 (Signals, Signal Forms, <code>httpResource</code>, <code>&#64;Service()</code>, control de flujo nativo y Vitest).</p>
            <app-tech-stack [techs]="s.technologies!" />
          </section>
        }

        @if (s.plan.length) {
          <section class="card-xl">
            <h2>Plan de creación <span class="count">{{ doneSteps() }}/{{ s.plan.length }}</span></h2>
            <ol class="list">
              @for (p of s.plan; track p.id; let i = $index) {
                <li class="item" [class.is-done]="p.done">
                  <span class="bubble" [class]="p.done ? 'tone-success' : p.kind === 'ia' ? 'tone-accent' : 'tone-info'"><app-icon [name]="p.done ? 'check' : p.kind === 'ia' ? 'spark' : 'terminal'" [size]="18" /></span>
                  <div class="item__body">
                    <strong>{{ i + 1 }}. {{ p.title }}</strong>
                    <span class="muted">{{ p.why }}</span>
                    @if (p.kind === 'terminal') { <code class="cmd">{{ p.command }}</code> }
                  </div>
                  @if (!p.done) {
                    @if (p.kind === 'terminal') {
                      <button class="btn btn-sm" type="button" [disabled]="!client.isDesktop" (click)="runStep(p)">Abrir en la terminal</button>
                    } @else {
                      <button class="btn btn-sm" type="button" (click)="aiStep(p)">Enviar a la IA <app-icon name="arrow" [size]="16" /></button>
                    }
                  }
                </li>
              }
            </ol>
            <p class="hint">Los comandos se abren en la terminal de Guardian para que los revises; se ejecutan solo con tu permiso. El diseño pasa por Guardian y tu aprobación como cualquier propuesta.</p>
          </section>
        }

        <section class="card-xl">
          <h2>Comprobaciones <span class="count">{{ passing() }}/{{ s.checks.length - pendingCount() }}</span></h2>
          @for (g of groups(); track g.part) {
            <h3>{{ g.part }}</h3>
            <ul class="list">
              @for (c of g.checks; track c.id) {
                <li class="item">
                  <span class="bubble" [class]="c.status === 'pass' ? 'tone-success' : c.status === 'fail' ? 'tone-warning' : 'tone-muted'"><app-icon [name]="c.status === 'pass' ? 'check' : c.status === 'fail' ? 'alert' : 'clock'" [size]="16" /></span>
                  <div class="item__body">
                    <strong>{{ c.title }}</strong>
                    @if (c.status === 'fail') { <span class="muted">{{ c.fix }}</span> }
                    @if (c.status === 'pendiente') { <span class="muted">Se comprueba cuando exista la parte.</span> }
                  </div>
                  @if (c.status === 'fail') {
                    <button class="btn btn-sm" type="button" (click)="fixCheck(c)">Crear tarea</button>
                  }
                </li>
              }
            </ul>
          }
        </section>

        <p class="hint">Definida en <app-config-link path=".guardian/architecture.yaml" />. Toda propuesta de la IA se verifica contra ella; si no la respeta, vuelve a la IA con el motivo. <a routerLink="/automatizacion">Ver automatizaciones</a></p>
      }
    } @else if (status.isLoading()) {
      <p class="muted">Revisando la arquitectura…</p>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-6); max-width: 1180px; margin: 0 auto; }
    .head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: var(--space-4); }
    .head h1 { margin-bottom: var(--space-1); }
    .head p { margin: 0; }
    .head__actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    h2 { font-size: var(--font-lg); font-weight: 500; margin: 0 0 var(--space-3); }
    h3 { font-size: var(--font-sm); font-weight: 500; margin: var(--space-4) 0 var(--space-2); color: var(--color-text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .count { font-size: var(--font-sm); color: var(--color-success); }
    .card-xl { padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 44px; padding: 0 var(--space-6); border: 0; border-radius: var(--radius-full); background: var(--color-navy); color: var(--color-primary-contrast); font-size: var(--font-sm); cursor: pointer; transition: transform var(--dur-fast) var(--ease-standard); }
    .pill:active:not([disabled]) { transform: scale(0.97); }
    .pill[disabled] { opacity: 0.6; cursor: wait; }
    .btn { display: inline-flex; align-items: center; gap: var(--space-2); }
    .link { border: 0; background: none; color: inherit; text-decoration: underline; cursor: pointer; font: inherit; }
    .summary { display: grid; gap: var(--space-4); }
    .tech-note { margin: 0 0 var(--space-4); font-size: var(--font-sm); }
    .score { display: flex; align-items: center; gap: var(--space-6); }
    .score > div { display: grid; gap: var(--space-2); }
    .score__title { font-size: var(--font-xl); font-weight: 500; }
    .ring { --c: var(--color-success); display: grid; place-items: center; flex: none; width: 112px; height: 112px; border-radius: var(--radius-full); background: conic-gradient(var(--c) calc(var(--p) * 1%), var(--color-surface-alt) 0); }
    .ring strong { display: grid; place-items: center; width: 84px; height: 84px; border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-2xl); font-weight: 500; }
    .score--warn .ring { --c: var(--color-warning); }
    .score--bad .ring { --c: var(--color-danger); }
    .chips { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .chip { padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--color-info-soft); color: var(--color-info); font-size: var(--font-xs); }
    .bubble { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: var(--radius-full); }
    .bubble.big { width: 64px; height: 64px; }
    .tone-info { background: var(--color-info-soft); color: var(--color-info); }
    .tone-warning { background: var(--color-warning-soft); color: var(--color-warning); }
    .tone-accent { background: var(--color-accent-soft); color: var(--color-accent); }
    .tone-success { background: var(--color-success-soft); color: var(--color-success); }
    .tone-muted { background: var(--color-surface-alt); color: var(--color-text-muted); }
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .item { display: flex; align-items: flex-start; gap: var(--space-3); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .item.is-done { opacity: 0.7; }
    .item__body { flex: 1; min-width: 0; display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .cmd { display: block; padding: var(--space-2); border-radius: var(--radius-sm); background: var(--color-surface); overflow-x: auto; white-space: nowrap; }
    .btn-sm { min-height: 36px; padding: 0 var(--space-3); font-size: var(--font-sm); flex: none; }
    .rows { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .rows li { display: flex; justify-content: space-between; gap: var(--space-2); font-size: var(--font-sm); }
    .rows.narrow { max-width: 420px; width: 100%; }
    .intro { display: grid; justify-items: center; gap: var(--space-3); text-align: center; }
    .intro p { max-width: 600px; margin: 0; }
    .row { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-2); }
    .hint { margin: 0; font-size: var(--font-xs); color: var(--color-text-muted); }
    code { font-size: var(--font-xs); }
    @media (min-width: 900px) {
      .summary { grid-template-columns: 3fr 2fr; }
    }
  `,
})
export class Arquitectura {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  private readonly term = inject(TerminalSession);

  protected readonly status = safeResource({
    params: () => this.client.projectVersion(),
    loader: () => this.client.architecture(),
  });
  protected readonly st = computed(() => this.status.value());
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected readonly failing = computed(() => (this.st()?.checks ?? []).filter((c) => c.status === 'fail'));
  protected readonly passing = computed(() => (this.st()?.checks ?? []).filter((c) => c.status === 'pass').length);
  protected readonly pendingCount = computed(() => (this.st()?.checks ?? []).filter((c) => c.status === 'pendiente').length);
  protected readonly pending = computed(() => this.pendingCount() > 0);
  protected readonly doneSteps = computed(() => (this.st()?.plan ?? []).filter((p) => p.done).length);
  protected readonly level = computed(() => {
    const s = this.st()?.score ?? 0;
    return s >= 80 ? 'ok' : s >= 50 ? 'warn' : 'bad';
  });
  protected readonly groups = computed(() => {
    const map = new Map<string, ArchitectureCheckDto[]>();
    for (const c of this.st()?.checks ?? []) map.set(c.part, [...(map.get(c.part) ?? []), c]);
    return [...map].map(([part, checks]) => ({ part, checks }));
  });

  protected titleOf(id: string): string {
    return BLUEPRINT_CATALOG.find((b) => b.id === id)?.title ?? id;
  }

  protected runStep(p: CreationStepDto): void {
    this.term.suggest(p.command);
    void this.router.navigate(['/archivos']);
  }

  protected aiStep(p: CreationStepDto): void {
    void this.router.navigate(['/nueva'], { queryParams: { tarea: p.task } });
  }

  protected fixCheck(c: ArchitectureCheckDto): void {
    const design = this.st()?.plan.find((p) => p.kind === 'ia');
    if (c.id.endsWith(':documento') && design) return this.aiStep(design);
    const task = `# Arquitectura: ${c.title} (${c.part})\n\n${c.fix}\n\nRespeta la arquitectura del proyecto y los controles de seguridad; incluye pruebas si tocas endpoints.`;
    void this.router.navigate(['/nueva'], { queryParams: { tarea: task } });
  }

  protected async adopt(blueprint: string, parts: { name: string; path: string; kind: string }[], mode: 'nueva' | 'existente'): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.client.architectureAdopt({ blueprint, mode, parts: parts as never });
      this.status.reload();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async automate(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.client.architectureHardening();
      await this.router.navigate(['/automatizacion']);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
