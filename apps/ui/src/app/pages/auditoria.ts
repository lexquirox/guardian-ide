import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { AssessmentDto, PentestReportDto, ProductionReportDto } from '@guardian/contracts';
import { CodeChanges } from '../core/code-changes';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { ReadinessCard } from '../shared/readiness-card';

interface Area {
  route: string;
  icon: string;
  title: string;
  text: string;
  value?: string;
  tone?: 'ok' | 'warn' | 'bad';
}

/**
 * Resumen del modo Auditoría: todo lo de auditar un proyecto en un solo lugar (código,
 * pen testing, seguridad, rendimiento y pase a producción), con la app y sus archivos a mano.
 */
@Component({
  selector: 'app-auditoria',
  imports: [Icon, ReadinessCard, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <div>
        <h1>Auditoría de {{ client.project().name ?? 'tu proyecto' }}</h1>
        <p class="muted">Auditoría del código, pen testing, seguridad, rendimiento y pase a producción. Cuando algo falla, «Corregir con IA» lo manda a la conversación.</p>
      </div>
      <button type="button" class="pill" [disabled]="busy()" (click)="full()"><app-icon name="shield" [size]="16" /> {{ busy() ? step() : 'Auditoría completa' }}</button>
    </header>

    @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
    @if (summary(); as s) { <p class="summary" role="status"><app-icon name="check" [size]="14" /> {{ s }}</p> }

    <app-readiness-card [compact]="true" />

    <div class="grid">
      @for (a of areas(); track a.route) {
        <a class="area" [routerLink]="a.route">
          <span class="area__icon"><app-icon [name]="a.icon" [size]="20" /></span>
          <span class="area__body">
            <strong>{{ a.title }}</strong>
            <span class="muted">{{ a.text }}</span>
          </span>
          @if (a.value) { <span class="area__value" [class]="'tone-' + (a.tone ?? 'ok')">{{ a.value }}</span> }
        </a>
      }
    </div>

    <section class="card">
      <h2>Revisar la app</h2>
      <p class="muted">Córrela, mira sus archivos y corrige lo que encuentres sin salir del modo auditoría.</p>
      <div class="quick">
        <a class="ghost" routerLink="/ejecutar"><app-icon name="play" [size]="14" /> {{ client.run().running ? 'Corriendo · ver' : 'Correr la app' }}</a>
        <a class="ghost" routerLink="/archivos"><app-icon name="files" [size]="14" /> Archivos</a>
        <a class="ghost" routerLink="/git"><app-icon name="git" [size]="14" /> Git</a>
        <a class="ghost" routerLink="/nueva"><app-icon name="chat" [size]="14" /> Conversación y tareas</a>
      </div>
    </section>
  `,
  styles: `
    :host { display: grid; gap: var(--space-4); max-width: 1040px; margin: 0 auto; }
    .head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: var(--space-4); }
    h1 { margin: 0 0 var(--space-1); }
    h2 { margin: 0 0 var(--space-1); font-size: var(--font-base); }
    .head .muted { margin: 0; max-width: 640px; }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 42px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-full); background: var(--color-navy); color: var(--color-primary-contrast); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .pill[disabled] { opacity: 0.6; cursor: default; }
    .err { margin: 0; color: var(--color-danger); }
    .summary { display: flex; align-items: center; gap: var(--space-2); margin: 0; color: var(--color-success); font-size: var(--font-sm); }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: var(--space-3); }
    .area { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); color: var(--color-text); text-decoration: none; }
    .area:hover { border-color: var(--color-primary); }
    .area:focus-visible, .ghost:focus-visible, .pill:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .area__icon { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .area__body { display: grid; gap: 2px; flex: 1; min-width: 0; }
    .area__body .muted { font-size: var(--font-xs); }
    .area__value { flex: none; font-weight: 700; font-size: var(--font-sm); }
    .tone-ok { color: var(--color-success); }
    .tone-warn { color: var(--color-warning); }
    .tone-bad { color: var(--color-danger); }
    .card { padding: var(--space-4) var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    .card .muted { margin: 0 0 var(--space-3); font-size: var(--font-sm); }
    .quick { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .ghost { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 34px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); color: var(--color-text); font-size: var(--font-xs); text-decoration: none; }
  `,
})
export class Auditoria {
  protected readonly client = inject(GuardianClient);
  protected readonly assessment = signal<AssessmentDto | undefined>(undefined);
  protected readonly production = signal<ProductionReportDto | undefined>(undefined);
  protected readonly pentest = signal<PentestReportDto | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly step = signal('');
  protected readonly error = signal('');
  protected readonly summary = signal('');

  protected readonly areas = computed<Area[]>(() => {
    const a = this.assessment();
    const p = this.production();
    const t = this.pentest();
    const tone = (n: number): Area['tone'] => (n >= 80 ? 'ok' : n >= 50 ? 'warn' : 'bad');
    return [
      { route: '/adecuacion', icon: 'chart', title: 'Auditoría del código', text: a ? `${a.findings} hallazgos en ${a.filesWithIssues} de ${a.filesScanned} archivos` : 'Revisa todo el código contra las reglas de seguridad y negocio.', value: a ? `${a.score}/100` : undefined, tone: a ? tone(a.score) : undefined },
      { route: '/pentest', icon: 'lock', title: 'Pen testing', text: t ? `${t.findings.length} hallazgos · ${new Date(t.createdAt).toLocaleDateString()}` : 'Ataca tu propia app: pruebas automáticas y plan con IA.', value: t ? `${t.score}/100` : undefined, tone: t ? tone(t.score) : undefined },
      { route: '/seguridad', icon: 'shield', title: 'Seguridad', text: 'Controles que Guardian exige a cada cambio y pruebas de endpoints.' },
      { route: '/rendimiento', icon: 'bolt', title: 'Rendimiento', text: 'Pruebas de carga y comparación con la línea base.' },
      { route: '/produccion', icon: 'rocket', title: 'Pase a producción', text: p ? `${p.checks.filter((c) => c.status === 'fail').length} comprobaciones fallan` : 'Lo que falta para publicar con seguridad.', value: p ? (p.ready ? 'Lista' : `${p.score}/100`) : undefined, tone: p ? (p.ready ? 'ok' : tone(p.score)) : undefined },
      { route: '/despliegue', icon: 'globe', title: 'Despliegue', text: 'Publica en tus servidores con confirmación y vuelta atrás.' },
    ];
  });

  constructor() {
    effect(() => {
      this.client.projectVersion();
      this.client.codeVersion();
      untracked(() => void this.load());
    });
    inject(CodeChanges).watch(inject(DestroyRef));
  }

  private async load(): Promise<void> {
    const [prod, pen] = await Promise.allSettled([this.client.production(), this.client.pentestOverview()]);
    if (prod.status === 'fulfilled') this.production.set(prod.value);
    if (pen.status === 'fulfilled') this.pentest.set(pen.value.reports[0]);
  }

  /** Auditoría del código + pase a producción + pen testing automático (si la app corre). */
  protected async full(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    this.summary.set('');
    const done: string[] = [];
    try {
      this.step.set('Auditando el código…');
      const a = await this.client.assessProject();
      this.assessment.set(a);
      done.push(`código ${a.score}/100`);
      this.step.set('Revisando el pase a producción…');
      const p = await this.client.production();
      this.production.set(p);
      done.push(p.ready ? 'producción lista' : `producción ${p.score}/100`);
      const url = this.client.run().url ?? this.pentest()?.baseUrl;
      if (url && this.client.run().running) {
        this.step.set('Pen testing…');
        try {
          const t = await this.client.pentestRun({ baseUrl: url });
          this.pentest.set(t);
          done.push(`pen testing ${t.score}/100`);
        } catch (e) {
          done.push(`pen testing no se pudo hacer (${(e as Error).message})`);
        }
      } else done.push('pen testing pendiente: corre la app para incluirlo');
      this.summary.set(`Auditoría completa: ${done.join(' · ')}.`);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
      this.step.set('');
    }
  }
}
