import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { ProjectScriptDto } from '@guardian/contracts';
import { TerminalSession } from '../core/terminal-session';
import type { DeployConfigDto, DeployKindDto, DeployLayoutDto, DeployPlanDto, DeployRunDto, DeployTargetDto, ProductionReportDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';

const KINDS: { id: DeployKindDto; title: string; icon: string; text: string }[] = [
  { id: 'vps', title: 'Servidor por SSH', icon: 'server', text: 'Tu VPS (DigitalOcean, AWS EC2, Proxmox…): web y API con nginx y PM2, por SSH/SFTP.' },
  { id: 'agent', title: 'Agente en el servidor', icon: 'key', text: 'Instalas un agente en tu servidor y despliegas por HTTPS con peticiones firmadas, sin SSH.' },
  { id: 'cloud', title: 'Crear en la nube', icon: 'globe', text: 'Guardian crea el servidor en DigitalOcean o AWS, lo prepara y despliega ahí.' },
  { id: 'static', title: 'Hosting (SFTP/FTPS)', icon: 'folder', text: 'Solo la web (PWA) a un hosting compartido. La API necesita un servidor.' },
];
const KIND_LABEL: Record<DeployKindDto, string> = { vps: 'Servidor SSH', agent: 'Agente', cloud: 'Nube', static: 'Hosting' };
const ACTION_LABEL: Record<DeployRunDto['action'], string> = { deploy: 'Despliegue', rollback: 'Reversión', test: 'Verificación', 'create-server': 'Creación del servidor', rehearsal: 'Ensayo (sin subir)' };
const STATUS_LABEL: Record<DeployRunDto['status'], string> = { running: 'En curso', ok: 'Correcto', failed: 'Falló', cancelled: 'Cancelado' };

interface Draft extends Partial<DeployTargetDto> {
  secret?: string;
  agentKey?: string;
  cloudToken?: string;
  apiOn?: boolean;
}

/**
 * Despliegue a producción: destinos (servidor SSH, agente, nube o hosting), permisos en claro,
 * script de preparación del servidor, plan paso a paso y ejecución en vivo con reversión.
 * Lo sensible (contraseñas, llaves, tokens) se guarda cifrado en el llavero del sistema.
 */
@Component({
  selector: 'app-despliegue',
  imports: [DatePipe, DecimalPipe, FormsModule, Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './despliegue.html',
  styleUrl: './despliegue.css',
})
export class Despliegue {
  protected readonly client = inject(GuardianClient);
  protected readonly kinds = KINDS;
  protected readonly kindLabel = KIND_LABEL;
  protected readonly actionLabel = ACTION_LABEL;
  protected readonly statusLabel = STATUS_LABEL;

  protected readonly layout = signal<DeployLayoutDto | undefined>(undefined);
  protected readonly targets = signal<DeployTargetDto[]>([]);
  protected readonly selectedId = signal<string | undefined>(undefined);
  protected readonly selected = computed(() => this.targets().find((t) => t.id === this.selectedId()));
  protected readonly plan = signal<DeployPlanDto | undefined>(undefined);
  protected readonly script = signal<{ filename: string; script: string } | undefined>(undefined);
  protected readonly runs = signal<DeployRunDto[]>([]);
  protected readonly live = signal<DeployRunDto | undefined>(undefined);
  protected readonly prod = signal<ProductionReportDto | undefined>(undefined);
  protected readonly draft = signal<Draft | undefined>(undefined);
  protected readonly error = signal('');
  protected readonly info = signal('');
  protected readonly busy = signal(false);
  protected readonly now = signal(Date.now());
  protected readonly showScript = signal(false);
  /** Lo que Guardian usa de verdad con el destino (resuelto). */
  protected readonly config = signal<DeployConfigDto | undefined>(undefined);
  protected readonly openFile = signal<string | undefined>(undefined);
  /** Última verificación, ensayo y despliegue del destino: los tres pasos para confiar en él. */
  protected readonly progress = computed(() => {
    const id = this.selectedId();
    const last = (a: DeployRunDto['action']) => this.runs().find((r) => r.targetId === id && r.action === a && r.status !== 'running');
    return { test: last('test'), rehearsal: last('rehearsal'), deploy: last('deploy') };
  });

  /** La ejecución que se muestra: la en curso o la última del destino elegido. */
  protected readonly shown = computed(() => {
    const l = this.live();
    if (l && (l.status === 'running' || l.targetId === this.selectedId())) return l;
    return this.runs().find((r) => r.targetId === this.selectedId());
  });
  protected readonly history = computed(() => this.runs().filter((r) => r.targetId === this.selectedId()).slice(0, 8));
  protected readonly running = computed(() => this.live()?.status === 'running');

  /** Scripts de build y despliegue que el proyecto ya tiene (un clic, con permiso). */
  protected readonly term = inject(TerminalSession);
  protected readonly scripts = signal<ProjectScriptDto[]>([]);
  protected readonly scriptProc = signal<string | undefined>(undefined);
  protected readonly scriptRun = computed(() => {
    const id = this.scriptProc();
    return id ? this.term.blocks().find((b) => b.procId === id) : undefined;
  });
  protected readonly scriptGroups = computed(() => {
    const g: { kind: ProjectScriptDto['kind']; label: string; items: ProjectScriptDto[] }[] = [];
    const labels: Record<ProjectScriptDto['kind'], string> = { build: 'Compilar', test: 'Probar', deploy: 'Desplegar', release: 'Publicar versión' };
    for (const s of this.scripts()) {
      let x = g.find((y) => y.kind === s.kind);
      if (!x) g.push((x = { kind: s.kind, label: labels[s.kind], items: [] }));
      x.items.push(s);
    }
    return g;
  });

  protected async runScript(s: ProjectScriptDto): Promise<void> {
    await this.guard(async () => {
      const r = await this.client.git.runScript(s.id);
      if (r.kind === 'started') {
        this.term.track(r.id, r.command, r.where);
        this.scriptProc.set(r.id);
        queueMicrotask(() => document.querySelector('.srun')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
      } else if (r.kind === 'denied') this.info.set('No diste permiso: no se ejecutó nada.');
      else this.error.set(r.message);
    });
  }

  protected stopScript(): void {
    const b = this.scriptRun();
    if (b) void this.term.kill(b);
  }

  constructor() {
    effect(() => {
      this.client.projectVersion();
      untracked(() => void this.load());
    });
    const off = this.client.deploy.onUpdate((run) => {
      this.live.set({ ...run, steps: run.steps.map((s) => ({ ...s })), log: [...run.log] });
      if (run.status !== 'running') {
        void this.refreshRuns();
        void this.refreshTargets();
      }
      queueMicrotask(() => {
        const el = document.querySelector('.log pre');
        if (el) el.scrollTop = el.scrollHeight;
      });
    });
    const timer = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => {
      off();
      clearInterval(timer);
    });
  }

  private async guard(fn: () => Promise<void>): Promise<void> {
    this.error.set('');
    this.busy.set(true);
    try {
      await fn();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async load(): Promise<void> {
    if (!this.client.isDesktop) return;
    await this.guard(async () => {
      const [layout, targets, runs, cur] = await Promise.all([this.client.deploy.layout(), this.client.deploy.list(), this.client.deploy.runs(), this.client.deploy.current()]);
      this.layout.set(layout);
      this.targets.set(targets);
      this.runs.set(runs);
      this.live.set(cur);
      if (!targets.some((t) => t.id === this.selectedId())) this.selectedId.set(targets[0]?.id);
      await this.loadSelected();
    });
    this.client.git.scripts().then((s) => this.scripts.set(s), () => this.scripts.set([]));
    this.client.production().then((p) => this.prod.set(p), () => undefined);
  }

  private async refreshTargets(): Promise<void> {
    this.targets.set(await this.client.deploy.list());
  }
  private async refreshRuns(): Promise<void> {
    this.runs.set(await this.client.deploy.runs());
  }

  private async loadSelected(): Promise<void> {
    const t = this.selected();
    this.plan.set(undefined);
    this.script.set(undefined);
    this.config.set(undefined);
    this.openFile.set(undefined);
    this.showScript.set(false);
    if (!t) return;
    this.plan.set(await this.client.deploy.plan(t.id));
    this.config.set(await this.client.deploy.config(t.id));
    if (t.kind !== 'static') this.script.set(await this.client.deploy.setupScript(t.id));
  }

  protected async select(id: string): Promise<void> {
    this.draft.set(undefined);
    this.selectedId.set(id);
    this.info.set('');
    await this.guard(() => this.loadSelected());
  }

  // ── Formulario ──────────────────────────────────────────────────────────

  protected newTarget(kind: DeployKindDto): void {
    const l = this.layout();
    this.draft.set({
      kind,
      name: kind === 'static' ? 'Hosting' : 'Producción',
      user: 'deploy',
      port: kind === 'static' ? 22 : 22,
      auth: 'llave',
      protocol: 'sftp',
      remoteDir: '/public_html',
      staticWeb: l?.webs[0]?.path,
      webs: (l?.webs ?? []).map((w) => ({ path: w.path, domain: '' })),
      apiOn: !!l?.api && kind !== 'static',
      api: l?.api ? { path: l.api.path, port: 3000, healthPath: '/health', instances: 1, migrate: false } : undefined,
      cloud: kind === 'cloud' ? { provider: 'digitalocean', region: 'nyc3', size: 's-1vcpu-2gb' } : undefined,
    });
  }

  protected edit(t: DeployTargetDto): void {
    const l = this.layout();
    this.draft.set({
      ...t,
      webs: (l?.webs ?? []).map((w) => ({ path: w.path, domain: t.webs.find((x) => x.path === w.path)?.domain ?? '' })),
      apiOn: !!t.api,
      api: t.api ?? (l?.api ? { path: l.api.path, port: 3000, healthPath: '/health', instances: 1, migrate: false } : undefined),
      cloud: t.cloud ? { ...t.cloud } : undefined,
    });
  }

  protected patch(p: Partial<Draft>): void {
    this.draft.update((d) => (d ? { ...d, ...p } : d));
  }
  protected patchApi(p: Partial<NonNullable<DeployTargetDto['api']>>): void {
    this.draft.update((d) => (d?.api ? { ...d, api: { ...d.api, ...p } } : d));
  }
  protected patchCloud(p: Partial<NonNullable<DeployTargetDto['cloud']>>): void {
    this.draft.update((d) => (d ? { ...d, cloud: { ...(d.cloud ?? { provider: 'digitalocean', region: '', size: '' }), ...p } } : d));
  }
  protected setDomain(path: string, domain: string): void {
    this.draft.update((d) => (d ? { ...d, webs: (d.webs ?? []).map((w) => (w.path === path ? { ...w, domain } : w)) } : d));
  }

  protected async save(): Promise<void> {
    const d = this.draft();
    if (!d) return;
    await this.guard(async () => {
      const { secret, agentKey, cloudToken, apiOn, ...t } = d;
      const saved = await this.client.deploy.save({ ...t, api: apiOn ? t.api : undefined }, { secret, agentKey, cloudToken });
      this.draft.set(undefined);
      await this.refreshTargets();
      this.selectedId.set(saved.id);
      await this.loadSelected();
      this.info.set(`Destino «${saved.name}» guardado. Lo sensible quedó cifrado en el llavero.`);
    });
  }

  protected async remove(t: DeployTargetDto): Promise<void> {
    await this.guard(async () => {
      this.targets.set(await this.client.deploy.remove(t.id));
      this.selectedId.set(this.targets()[0]?.id);
      await this.loadSelected();
    });
  }

  // ── Acciones ────────────────────────────────────────────────────────────

  protected async act(kind: 'test' | 'rehearse' | 'run' | 'rollback' | 'createServer', t: DeployTargetDto): Promise<void> {
    this.info.set('');
    await this.guard(async () => {
      const run = await this.client.deploy[kind](t.id);
      this.live.set(run);
    });
  }

  protected async refreshServer(t: DeployTargetDto): Promise<void> {
    await this.guard(async () => {
      await this.client.deploy.refreshServer(t.id);
      await this.refreshTargets();
      await this.loadSelected();
    });
  }

  protected async cancel(): Promise<void> {
    await this.guard(async () => void (await this.client.deploy.cancel()));
  }

  protected async copyScript(): Promise<void> {
    const s = this.script();
    if (!s) return;
    await navigator.clipboard.writeText(s.script);
    this.info.set('Script copiado. Pégalo en el servidor y ejecútalo con sudo.');
  }

  protected async saveScript(t: DeployTargetDto): Promise<void> {
    await this.guard(async () => {
      const path = await this.client.deploy.saveScript(t.id);
      if (path) this.info.set(`Guardado en ${path}.`);
    });
  }

  protected async copy(text: string): Promise<void> {
    await navigator.clipboard.writeText(text);
    this.info.set('Copiado.');
  }

  // ── Vista ───────────────────────────────────────────────────────────────

  protected sshCmd(t: DeployTargetDto): string {
    const file = this.script()?.filename ?? 'guardian-preparar.sh';
    const host = t.host ?? 'TU_SERVIDOR';
    return `scp ${file} root@${host}:/root/ && ssh root@${host} 'bash /root/${file}'`;
  }

  protected where(t: DeployTargetDto): string {
    if (t.kind === 'static') return `${t.protocol?.toUpperCase()} ${t.user}@${t.host}:${t.remoteDir}`;
    if (t.kind === 'agent') return t.agentUrl ?? '';
    if (t.kind === 'cloud') return t.cloud?.ip ? `${t.cloud.provider === 'aws' ? 'AWS' : 'DigitalOcean'} · ${t.cloud.ip}` : `${t.cloud?.provider === 'aws' ? 'AWS' : 'DigitalOcean'} · sin crear`;
    return `${t.user}@${t.host}${t.port && t.port !== 22 ? `:${t.port}` : ''}`;
  }

  protected elapsed(from?: string, to?: string): string {
    if (!from) return '';
    const s = Math.max(0, Math.round(((to ? Date.parse(to) : this.now()) - Date.parse(from)) / 1000));
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`;
  }

  protected stepIcon(s: DeployRunDto['steps'][number]['status']): string {
    return s === 'ok' ? 'check' : s === 'failed' || s === 'warn' ? 'alert' : s === 'running' ? 'refresh' : s === 'skipped' ? 'chevron' : 'clock';
  }

  protected ago(iso?: string): string {
    if (!iso) return '';
    const m = Math.round((this.now() - Date.parse(iso)) / 60_000);
    return m < 1 ? 'hace un momento' : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`;
  }

  /** Resumen de una verificación: cuántas en verde, en aviso y con problema. */
  protected tally(r?: DeployRunDto): string {
    if (!r) return '';
    const n = (s: string) => r.steps.filter((x) => x.status === s).length;
    return `${n('ok')} en verde${n('warn') ? ` · ${n('warn')} aviso(s)` : ''}${n('failed') ? ` · ${n('failed')} con problema` : ''}`;
  }

  protected secretLabel(d: Draft): string {
    if (d.kind === 'static' && d.protocol === 'ftps') return 'Contraseña de FTPS';
    return d.auth === 'contrasena' ? 'Contraseña SSH' : 'Frase de la llave (si tiene)';
  }
}
