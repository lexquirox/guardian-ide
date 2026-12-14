import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import type { ProductionCheckDto, ProductionPolicyDto, ProductionReportDto } from '@guardian/contracts';
import { WorkState, workBusy } from '../shared/work-state';
import { safeResource } from '../core/safe-resource';
import { CodeChanges } from '../core/code-changes';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';
import { LinkedText } from '../shared/config-link';
import { IconStudio } from '../shared/icon-studio';
import { SecurityAuditPanel } from '../shared/security-audit-panel';

const STATUS: Record<ProductionCheckDto['status'], { label: string; icon: string }> = {
  pass: { label: 'Cumple', icon: 'check' },
  fail: { label: 'Bloquea', icon: 'x' },
  warn: { label: 'Revisar', icon: 'alert' },
  na: { label: 'No aplica', icon: 'chevron' },
};

/**
 * Pase a producción: Guardian revisa (sin IA) lo que el proyecto necesita antes de
 * desplegar: eliminación de cuenta, historial de cambios, Turnstile/reCAPTCHA en login
 * y registro, Cloudflare u otro borde, manifest de la PWA e íconos para instalar,
 * endpoints probados, sin secretos y diagnóstico reciente. El despliegue se bloquea
 * si algo falla (scripts/deploy.mjs → guardian release-check).
 * Diseño según .guardian/design/dashboard/dashboard.md.
 */
@Component({
  selector: 'app-produccion',
  imports: [DatePipe, Icon, IconStudio, RouterLink, SecurityAuditPanel, LinkedText, WorkState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <div>
        <h1>Pase a producción</h1>
        <p class="muted">{{ client.project().name ?? 'Proyecto' }} · Guardian revisa el código y la configuración antes de desplegar. Sin IA.</p>
      </div>
      <button type="button" class="pill" (click)="load()" [disabled]="loading()"><app-icon name="refresh" [size]="16" /> {{ loading() ? 'Revisando…' : 'Revisar ahora' }}</button>
    </header>

    @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }

    @if (report(); as r) {
      <section class="summary card" [class.summary--ok]="r.ready">
        <span class="ring" [style.--p]="r.score" aria-hidden="true"><strong>{{ r.score }}</strong></span>
        <div class="summary__text">
          <h2>{{ r.ready ? 'Listo para producción' : 'Todavía no se puede publicar' }}</h2>
          <p class="muted">{{ counts().fail }} bloquea(n) · {{ counts().warn }} por revisar · {{ counts().pass }} cumple(n) · {{ counts().na }} no aplica(n). Revisado {{ r.generatedAt | date: 'd MMM, HH:mm' }}.</p>
          <p class="muted small">El despliegue (<code>npm run deploy</code>) ejecuta <code>guardian release-check</code> y se detiene si algo bloquea. Los pendientes aparecen también en <a routerLink="/progreso">Progreso</a>.</p>
        </div>
      </section>

      <section class="checks">
        @for (c of ordered(); track c.id) {
          <article class="check card" [class]="'check card check--' + c.status">
            <header class="check__head">
              <span class="check__icon" [title]="statusLabel(c)"><app-icon [name]="statusIcon(c)" [size]="16" /></span>
              <div class="check__title">
                <strong>{{ c.title }}</strong>
                <span class="muted small">{{ c.id }} · {{ statusLabel(c) }}</span>
              </div>
            </header>
            <p class="check__desc">{{ c.description }}</p>
            <ul class="evidence">@for (e of c.evidence; track $index) { <li><app-linked-text [text]="e" /></li> }</ul>
            <footer class="check__actions">
              @if (c.fix && c.status === 'fail') {
                <app-work-state [status]="work()[fixTask(c)]" />
                @if (!busy(work()[fixTask(c)])) {
                  <button type="button" class="mini mini--primary" (click)="resolve(c)"><app-icon name="spark" [size]="12" /> {{ work()[fixTask(c)] ? 'Resolver de nuevo' : 'Resolver con Guardian' }}</button>
                }
              }
              @if ((c.id === 'PROD-PWA-MANIFEST' || c.id === 'PROD-APP-ICONS') && c.status === 'fail' && client.isDesktop) {
                <button type="button" class="mini" (click)="scrollToIcons()"><app-icon name="image" [size]="12" /> Generar íconos</button>
              }
              @if (c.id === 'PROD-ASSESSMENT' && c.status !== 'pass') { <a class="mini" routerLink="/adecuacion">Ir a Adecuación</a> }
              @if (c.id === 'PROD-SECURITY-AUDIT' && c.status !== 'pass' && client.isDesktop) { <button type="button" class="mini mini--primary" (click)="scrollToAudit()"><app-icon name="shield" [size]="12" /> Ir a la auditoría</button> }
              @if (c.id !== 'PROD-SECRETS' && c.id !== 'PROD-APP-BUILT') {
                <button type="button" class="mini mini--ghost" (click)="toggle(c)">{{ isDisabled(c) ? 'Activar' : 'Desactivar' }}</button>
              }
            </footer>
            @if (editing() === c.id) {
              <form class="reason" (submit)="$event.preventDefault(); confirmToggle(c, reason.value)">
                <input #reason type="text" maxlength="500" placeholder="Motivo (mínimo 10 caracteres; queda versionado y en la auditoría)" aria-label="Motivo" />
                <button type="submit" class="mini mini--primary" [disabled]="saving()">Guardar</button>
                <button type="button" class="mini" (click)="editing.set(undefined)">Cancelar</button>
              </form>
            }
          </article>
        }
      </section>
    } @else if (loading()) {
      <p class="muted">Revisando el proyecto…</p>
    }

    @if (client.isDesktop) {
      <section class="card audit" id="auditoria">
        <app-security-audit (finished)="load()" />
      </section>
    }

    @if (client.isDesktop) {
      <section class="card icons" id="iconos">
        <header class="icons__head">
          <span class="check__icon"><app-icon name="image" [size]="16" /></span>
          <div>
            <h2>Íconos e instalación en dispositivos</h2>
            <p class="muted small">Sube tu logo: Guardian genera los íconos de la PWA, iPhone/iPad, Android/iOS (Capacitor) y escritorio, y el manifest.</p>
          </div>
        </header>
        <app-icon-studio (generated)="load()" />
      </section>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-4); max-width: 1180px; margin: 0 auto; }
    .head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: var(--space-4); }
    h1 { margin: 0; font-size: var(--font-xl); }
    h2 { margin: 0; font-size: var(--font-base); }
    .muted { color: var(--color-text-muted); }
    .small { font-size: var(--font-xs); }
    code { font: var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 44px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-full); background: var(--color-primary); color: var(--color-primary-contrast); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .pill:disabled { opacity: 0.6; }
    .card { border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); }

    .summary { display: flex; align-items: center; gap: var(--space-6); padding: var(--space-6); border-color: var(--color-warning); }
    .summary--ok { border-color: var(--color-success); }
    .summary__text { display: grid; gap: var(--space-1); }
    .summary__text p { margin: 0; }
    .ring { --p: 0; display: grid; place-items: center; flex: none; width: 104px; height: 104px; border-radius: var(--radius-full); background: conic-gradient(var(--color-success) calc(var(--p) * 1%), var(--color-surface-alt) 0); }
    .ring strong { display: grid; place-items: center; width: 82px; height: 82px; border-radius: var(--radius-full); background: var(--color-surface); font-size: var(--font-xl); }

    .checks { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: var(--space-3); }
    .check { display: grid; gap: var(--space-2); align-content: start; padding: var(--space-4); border-left-width: 4px; }
    .check--pass { border-left-color: var(--color-success); }
    .check--fail { border-left-color: var(--color-danger); }
    .check--warn { border-left-color: var(--color-warning); }
    .check--na { opacity: 0.7; }
    .check__head, .icons__head { display: flex; align-items: center; gap: var(--space-3); }
    .check__icon { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); }
    .check--pass .check__icon { background: var(--color-success-soft); color: var(--color-success); }
    .check--fail .check__icon { background: var(--color-warning-soft); color: var(--color-danger); }
    .check--warn .check__icon { background: var(--color-warning-soft); color: var(--color-warning); }
    .icons__head .check__icon { background: var(--color-primary-soft); color: var(--color-primary); }
    .check__title { display: grid; gap: var(--space-1); }
    .check__title strong { font-size: var(--font-sm); }
    .check__desc { margin: 0; color: var(--color-text-muted); font-size: var(--font-sm); }
    .evidence { display: grid; gap: var(--space-1); margin: 0; padding-left: var(--space-4); font-size: var(--font-xs); }
    .check__actions { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-1); }
    .mini { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 32px; padding: 0 var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); text-decoration: none; cursor: pointer; }
    .mini--primary { border-color: var(--color-primary); background: var(--color-primary); color: var(--color-primary-contrast); }
    .mini--ghost { border-color: transparent; color: var(--color-text-muted); }
    .reason { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .reason input { flex: 1 1 200px; min-height: 32px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface-alt); color: var(--color-text); font: inherit; font-size: var(--font-sm); }

    .icons, .audit { display: grid; gap: var(--space-4); padding: var(--space-6); }
    .icons__head p { margin: var(--space-1) 0 0; }
    @media (max-width: 599px) {
      .summary { flex-direction: column; align-items: flex-start; padding: var(--space-4); }
      .icons, .audit { padding: var(--space-4); }
    }
  `,
})
export class Produccion {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  protected readonly report = signal<ProductionReportDto | undefined>(undefined);
  /** Trabajo ya encargado para cada comprobación que falla (desde aquí u otra sección). */
  private readonly workRes = safeResource({
    params: () => ({ tasks: (this.report()?.checks ?? []).filter((c) => c.fix && c.status === 'fail').map((c) => this.fixTask(c)), v: this.client.codeVersion() }),
    loader: ({ params }) => this.client.workStatus(params.tasks),
  });
  protected readonly work = computed(() => this.workRes.value() ?? {});
  protected readonly busy = workBusy;
  protected readonly policy = signal<ProductionPolicyDto | undefined>(undefined);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  protected readonly editing = signal<string | undefined>(undefined);

  protected readonly ordered = computed(() => {
    const order = { fail: 0, warn: 1, pass: 2, na: 3 } as const;
    return [...(this.report()?.checks ?? [])].sort((a, b) => order[a.status] - order[b.status]);
  });
  protected readonly counts = computed(() => {
    const c = { pass: 0, fail: 0, warn: 0, na: 0 };
    for (const x of this.report()?.checks ?? []) c[x.status]++;
    return c;
  });

  constructor() {
    effect(() => {
      this.client.projectVersion();
      this.client.codeVersion();
      untracked(() => void this.load());
    });
    inject(CodeChanges).watch(inject(DestroyRef));
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set('');
    try {
      const [r, p] = await Promise.all([this.client.production(), this.client.productionPolicy()]);
      this.report.set(r);
      this.policy.set(p);
    } catch (e) {
      this.error.set(this.msg(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected statusLabel(c: ProductionCheckDto): string {
    return STATUS[c.status].label;
  }
  protected statusIcon(c: ProductionCheckDto): string {
    return STATUS[c.status].icon;
  }
  protected isDisabled(c: ProductionCheckDto): boolean {
    return this.policy()?.disabledChecks.includes(c.id) ?? false;
  }

  protected scrollToAudit(): void {
    document.getElementById('auditoria')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /** El encargo tal como se lanza (mismo texto → mismo registro de trabajo en todas las secciones). */
  protected fixTask(c: ProductionCheckDto): string {
    return `${c.fix}\n\n[progreso:prod:${c.id}]`;
  }

  protected resolve(c: ProductionCheckDto): void {
    if (c.fix) void this.router.navigate(['/nueva'], { queryParams: { tarea: this.fixTask(c) } });
  }

  protected scrollToIcons(): void {
    document.getElementById('iconos')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  protected toggle(c: ProductionCheckDto): void {
    this.editing.set(this.editing() === c.id ? undefined : c.id);
  }

  protected async confirmToggle(c: ProductionCheckDto, reason: string): Promise<void> {
    const current = this.policy()?.disabledChecks ?? [];
    const disabledChecks = this.isDisabled(c) ? current.filter((x) => x !== c.id) : [...current, c.id];
    this.saving.set(true);
    this.error.set('');
    try {
      await this.client.setProductionPolicy({ disabledChecks, reason: reason.trim() });
      this.editing.set(undefined);
      await this.load();
    } catch (e) {
      this.error.set(this.msg(e));
    } finally {
      this.saving.set(false);
    }
  }

  private msg(e: unknown): string {
    return e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
  }
}
