import { ChangeDetectionStrategy, Component, computed, inject, OnDestroy, OnInit, output, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { SecurityAuditFindingDto, SecurityAuditRunDto, SecurityAuditSeverityDto, SecurityAuditStatusDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';
import { Markdown } from './markdown';

const SEV: SecurityAuditSeverityDto[] = ['critical', 'high', 'medium', 'low', 'informational'];
const SEV_LABEL: Record<SecurityAuditSeverityDto, string> = { critical: 'Crítica', high: 'Alta', medium: 'Media', low: 'Baja', informational: 'Informativa' };
const PROFILES = [
  { id: 'quick', label: 'Rápida', hint: 'Una pasada por superficie y frontera de confianza. Para empezar o repetir.' },
  { id: 'standard', label: 'Estándar', hint: 'El flujo completo del skill, con críticos de cobertura hasta una pasada limpia.' },
  { id: 'deep', label: 'Profunda', hint: 'Por subsistema y ciclo de vida, con doble verificación. Para antes de publicar.' },
] as const;

/**
 * Producción → Auditoría de seguridad con el skill security-audit de Cloudflare.
 * Claude Code lo ejecuta en la computadora (lectura del proyecto, escritura solo en sus
 * resultados, sin red ni ejecución de código del proyecto). Guardian muestra el avance, los
 * hallazgos confirmados con su severidad, los que faltan por validar y el reporte; cada
 * confirmado se corrige con Guardian (propuesta, controles y tu aprobación).
 */
@Component({
  selector: 'app-security-audit',
  imports: [Icon, Markdown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './security-audit-panel.html',
  styleUrl: './security-audit-panel.css',
})
export class SecurityAuditPanel implements OnInit, OnDestroy {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  /** La auditoría terminó: Producción vuelve a revisar sus controles. */
  readonly finished = output<void>();
  protected readonly profiles = PROFILES;
  protected readonly sevs = SEV;
  protected readonly sevLabel = SEV_LABEL;
  protected readonly profile = signal<'quick' | 'standard' | 'deep'>('quick');
  protected readonly status = signal<SecurityAuditStatusDto>({ running: false });
  protected readonly runs = signal<SecurityAuditRunDto[]>([]);
  protected readonly run = signal<SecurityAuditRunDto | undefined>(undefined);
  protected readonly tab = signal<'confirmados' | 'validar' | 'descartados' | 'reporte'>('confirmados');
  protected readonly open = signal('');
  protected readonly error = signal('');
  protected readonly now = signal(Date.now());
  private off: (() => void) | undefined;
  private tick: ReturnType<typeof setInterval> | undefined;

  protected readonly confirmed = computed(() =>
    (this.run()?.findings ?? []).filter((f) => f.verdict === 'confirmed').sort((a, b) => SEV.indexOf(a.severity ?? 'informational') - SEV.indexOf(b.severity ?? 'informational')),
  );
  protected readonly pending = computed(() => (this.run()?.findings ?? []).filter((f) => f.verdict === 'needs_validation'));
  protected readonly rejected = computed(() => (this.run()?.findings ?? []).filter((f) => f.verdict === 'rejected'));
  protected readonly elapsed = computed(() => {
    const s = this.status();
    if (!s.startedAt) return '';
    const ms = (s.finishedAt ? Date.parse(s.finishedAt) : this.now()) - Date.parse(s.startedAt);
    const m = Math.floor(ms / 60_000);
    return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
  });

  async ngOnInit(): Promise<void> {
    this.off = this.client.audit.onUpdate((st) => {
      const was = this.status().running;
      this.status.set(st);
      if (was && !st.running) void this.load(st.runId).then(() => this.finished.emit());
    });
    this.tick = setInterval(() => this.now.set(Date.now()), 30_000);
    try {
      this.status.set(await this.client.audit.status());
      await this.load();
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  ngOnDestroy(): void {
    this.off?.();
    clearInterval(this.tick);
  }

  private async load(id?: string): Promise<void> {
    const runs = await this.client.audit.runs();
    this.runs.set(runs);
    const pick = id ?? runs.find((r) => r.findings.length || r.status === 'complete')?.id ?? runs[0]?.id;
    this.run.set(pick ? await this.client.audit.run(pick) : undefined);
  }

  protected async pickRun(id: string): Promise<void> {
    this.run.set(await this.client.audit.run(id));
    this.tab.set('confirmados');
  }

  protected async start(): Promise<void> {
    this.error.set('');
    try {
      this.status.set(await this.client.audit.start(this.profile()));
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected async cancel(): Promise<void> {
    this.status.set(await this.client.audit.cancel());
  }

  protected fix(f: SecurityAuditFindingDto): void {
    const task = [
      `# Seguridad: ${f.title}`,
      '',
      `Hallazgo confirmado por la auditoría de seguridad (skill de Cloudflare)${f.severity ? `, severidad ${f.severity}` : ''}. Huella: ${f.fingerprint}.`,
      '',
      f.description,
      ...(f.rootCause ? ['', `Causa raíz: ${f.rootCause}`] : []),
      '',
      '## Recorrido en el código',
      ...f.trace.map((t) => `- ${t.kind}: ${t.file}:${t.line} — ${t.description}`),
      '',
      '## Corrección recomendada',
      f.remediation ?? 'Aplica el cambio mínimo que haga cumplir el invariante en el último punto de decisión confiable.',
      '',
      '## Criterios de aceptación',
      '- Corrige la causa raíz en el último punto de decisión confiable.',
      '- Incluye una prueba de regresión que falle sin la corrección y pase con ella.',
      '- No desactives validaciones ni controles para hacerla pasar.',
      '',
      '[progreso:prod:PROD-SECURITY-AUDIT]',
    ].join('\n');
    void this.router.navigate(['/nueva'], { queryParams: { tarea: task } });
  }

  protected openFile(file: string): void {
    void this.router.navigate(['/archivos'], { queryParams: { ruta: file } });
  }

  protected toggle(fp: string): void {
    this.open.set(this.open() === fp ? '' : fp);
  }

  protected statusLabel(r: SecurityAuditRunDto): string {
    return r.status === 'complete' ? 'Completa' : r.status === 'incomplete' ? 'Incompleta' : r.status === 'in_progress' ? 'Sin terminar' : 'Sin resultados';
  }
}
