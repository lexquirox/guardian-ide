import { ChangeDetectionStrategy, Component, ElementRef, HostListener, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { GitActionDto, GitBranchDto, GitStatusDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

/**
 * Selector de rama como el de WebStorm: rama actual con lo que falta traer (↙) y subir (↗), y un
 * menú con buscar, actualizar, commit, subir, nueva rama, ir a una etiqueta o commit y las ramas
 * (recientes, locales y remotas). Cada acción pasa por el permiso de Guardian.
 */
@Component({
  selector: 'app-branch-menu',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (client.isDesktop && status()?.repo) {
      <button type="button" class="chip" [class.chip--compact]="compact()" (click)="toggle()" [attr.aria-expanded]="open()" aria-haspopup="menu" [title]="'Rama: ' + (status()?.branch ?? 'sin rama') + (status()?.behind ? ' · ' + status()!.behind + ' por traer' : '') + (status()?.ahead ? ' · ' + status()!.ahead + ' por subir' : '')">
        <app-icon name="git" [size]="14" />
        @if (!compact()) { <span class="chip__name">{{ status()?.branch ?? 'HEAD separado' }}</span> }
        @if (status()?.behind) { <span class="in">↙{{ status()!.behind }}</span> }
        @if (status()?.ahead) { <span class="out">↗{{ status()!.ahead }}</span> }
        <app-icon name="chevron" [size]="12" />
      </button>
    }

    @if (open()) {
      <div class="pop" role="menu" aria-label="Git" [class.pop--up]="up()">
        <label class="search">
          <app-icon name="search" [size]="14" />
          <input #q type="search" placeholder="Buscar ramas y acciones…" [value]="query()" (input)="query.set(q.value)" (keydown.escape)="open.set(false)" autofocus />
        </label>

        @if (form(); as f) {
          <form class="form" (submit)="$event.preventDefault(); submitForm()">
            <label>
              <span class="small">{{ f.kind === 'new-branch' ? (f.from ? 'Nueva rama desde ' + f.from : 'Nueva rama desde ' + (status()?.branch ?? 'HEAD')) : 'Etiqueta o commit (p. ej. v1.2.0 o 3f2a9c1)' }}</span>
              <input #fi [value]="f.value" (input)="setForm(fi.value)" [placeholder]="f.kind === 'new-branch' ? 'feat/nombre-de-la-rama' : 'v1.2.0'" autofocus />
            </label>
            <div class="row">
              <button type="button" class="btn-s" (click)="form.set(undefined)">Cancelar</button>
              <button type="submit" class="btn-s btn-s--primary" [disabled]="busy() || !f.value.trim()">{{ f.kind === 'new-branch' ? 'Crear y cambiar' : 'Ir' }}</button>
            </div>
          </form>
        } @else {
          @if (repo(); as r) {
            <button type="button" class="back" (click)="pickRepo(undefined)">‹ {{ r.name }} · {{ r.branch ?? 'HEAD separado' }}@if (r.behind) { <span class="in">↙{{ r.behind }}</span> }@if (r.ahead) { <span class="out">↗{{ r.ahead }}</span> }</button>
          }
          <ul class="list">
            @for (a of actions(); track a.id) {
              <li><button type="button" role="menuitem" class="item" (click)="act(a.id)" [disabled]="busy()"><span class="ico">{{ a.icon }}</span> {{ a.label }}<span class="hint">{{ a.hint }}</span></button></li>
            }
          </ul>

          @if (!repo() && repos().length > 1) {
            <ul class="list repos" aria-label="Repositorios del proyecto">
              @for (r of repos(); track r.path) {
                <li><button type="button" class="item" (click)="pickRepo(r)" [title]="r.path">
                  <span class="sq" [style.background]="repoColor($index)"></span>
                  <span class="bname">{{ r.name }}</span>
                  @if (r.behind) { <span class="in">↙{{ r.behind }}</span> }
                  @if (r.ahead) { <span class="out">↗{{ r.ahead }}</span> }
                  <span class="hint">{{ r.branch ?? '—' }} ›</span>
                </button></li>
              }
            </ul>
          }
          @for (g of groups(); track g.id) {
            @if (g.items.length) {
              <div class="group">
                <button type="button" class="ghead" (click)="toggleGroup(g.id)" [attr.aria-expanded]="isOpen(g.id)">
                  <app-icon name="chevron" [size]="12" [class.rot]="!isOpen(g.id)" /> {{ g.label }} <span class="count">{{ g.items.length }}</span>
                </button>
                @if (isOpen(g.id)) {
                  <ul class="list">
                    @for (b of g.items; track b.kind + b.name) {
                      <li>
                        <div class="branch" [class.branch--on]="b.current">
                          <button type="button" role="menuitem" class="item" [disabled]="busy() || b.current" (click)="checkout(b)" [title]="b.current ? 'Rama actual' : 'Cambiar a ' + b.name">
                            <span class="ico">{{ b.current ? '◆' : b.kind === 'remote' ? '☁' : '⎇' }}</span>
                            <span class="bname">@if (folder(b.name); as f) { <span class="bdir">{{ f }}/</span> }{{ leaf(b.name) }}</span>
                            @if (b.behind) { <span class="in">↙{{ b.behind }}</span> }
                            @if (b.ahead) { <span class="out">↗{{ b.ahead }}</span> }
                            @if (b.upstream) { <span class="hint">{{ b.upstream }}</span> }
                          </button>
                          <button type="button" class="more" (click)="newFrom(b)" [title]="'Nueva rama desde ' + b.name" [attr.aria-label]="'Nueva rama desde ' + b.name">+</button>
                        </div>
                      </li>
                    }
                  </ul>
                }
              </div>
            }
          }
        }
        @if (msg(); as m) { <p class="msg" [class.msg--bad]="!m.ok" role="status">{{ m.text }}</p> }
      </div>
    }
  `,
  styles: `
    :host { position: relative; display: inline-block; }
    .chip { display: inline-flex; align-items: center; gap: var(--space-1); max-width: 260px; padding: var(--space-1) var(--space-2); border-radius: var(--radius-md); border: 1px solid transparent; background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .chip:hover, .chip[aria-expanded='true'] { background: var(--color-surface-alt); border-color: var(--color-border); }
    .chip__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .in { color: var(--color-primary); font-size: var(--font-xs); font-weight: 600; }
    .out { color: var(--color-success); font-size: var(--font-xs); font-weight: 600; }
    .pop { position: absolute; z-index: 60; top: calc(100% + var(--space-1)); left: 0; width: 380px; max-height: min(560px, 75vh); overflow: auto; padding: var(--space-2); border-radius: var(--radius-lg); border: 1px solid var(--color-border); background: var(--color-surface); box-shadow: 0 18px 48px var(--color-shadow-soft); display: grid; gap: var(--space-1); }
    .pop--up { top: auto; bottom: calc(100% + var(--space-1)); }
    .search { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2); border-radius: var(--radius-md); background: var(--color-surface-alt); color: var(--color-text-muted); }
    .search input { flex: 1; min-width: 0; border: 0; background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-sm); outline: none; }
    .list { list-style: none; margin: 0; padding: 0; }
    .item { display: flex; align-items: center; gap: var(--space-2); width: 100%; padding: var(--space-1) var(--space-2); min-height: 30px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-sm); text-align: left; cursor: pointer; }
    .item:hover:not(:disabled) { background: var(--color-primary-soft); }
    .item:disabled { cursor: default; }
    .ico { width: 16px; text-align: center; color: var(--color-text-muted); flex: none; }
    .hint { margin-left: auto; color: var(--color-text-muted); font-size: var(--font-xs); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 45%; }
    .repos { border-top: 1px solid var(--color-border); padding-top: var(--space-1); }
    .sq { width: 10px; height: 10px; border-radius: 2px; flex: none; }
    .back { display: flex; align-items: center; gap: var(--space-1); width: 100%; padding: var(--space-1) var(--space-2); border: 0; border-radius: var(--radius-sm); background: var(--color-surface-alt); color: var(--color-text); font: inherit; font-size: var(--font-sm); font-weight: 600; cursor: pointer; text-align: left; }
    .group { border-top: 1px solid var(--color-border); padding-top: var(--space-1); }
    .ghead { display: flex; align-items: center; gap: var(--space-1); width: 100%; padding: var(--space-1) var(--space-2); border: 0; background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-sm); font-weight: 600; cursor: pointer; }
    .ghead .rot { transform: rotate(-90deg); }
    .count { margin-left: auto; color: var(--color-text-muted); font-weight: 400; font-size: var(--font-xs); }
    .branch { display: flex; align-items: center; padding-left: var(--space-3); }
    .branch--on .bname { font-weight: 600; }
    .bdir { color: var(--color-text-muted); font-weight: 400; }
    .bname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .more { flex: none; width: 26px; height: 26px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); cursor: pointer; opacity: 0; }
    .branch:hover .more, .more:focus-visible { opacity: 1; }
    .more:hover { background: var(--color-surface-alt); color: var(--color-text); }
    .form { display: grid; gap: var(--space-2); padding: var(--space-2); }
    .form label { display: grid; gap: var(--space-1); }
    .form input { font: inherit; font-size: var(--font-sm); padding: var(--space-2); border-radius: var(--radius-md); border: 1px solid var(--color-border); background: var(--color-surface-alt); color: var(--color-text); }
    .row { display: flex; gap: var(--space-2); justify-content: flex-end; }
    .btn-s { font: inherit; font-size: var(--font-sm); padding: var(--space-1) var(--space-3); border-radius: var(--radius-md); border: 1px solid var(--color-border); background: transparent; color: var(--color-text); cursor: pointer; }
    .btn-s--primary { background: var(--color-primary); border-color: var(--color-primary); color: var(--color-primary-contrast); }
    .small { font-size: var(--font-xs); color: var(--color-text-muted); }
    .msg { margin: 0; padding: var(--space-2); border-radius: var(--radius-md); background: var(--color-success-soft); color: var(--color-success); font-size: var(--font-xs); white-space: pre-wrap; overflow-wrap: anywhere; }
    .msg--bad { background: var(--color-danger-soft); color: var(--color-danger); }
  `,
})
export class BranchMenu {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  private readonly el = inject(ElementRef<HTMLElement>);
  /** Solo el ícono y los contadores (barra lateral contraída). */
  readonly compact = input(false);
  /** Abre el menú hacia arriba (cuando el botón está al pie de la pantalla). */
  readonly up = input(false);

  protected readonly open = signal(false);
  protected readonly busy = signal(false);
  protected readonly query = signal('');
  protected readonly status = signal<GitStatusDto | undefined>(undefined);
  protected readonly branches = signal<GitBranchDto[]>([]);
  protected readonly msg = signal<{ ok: boolean; text: string } | undefined>(undefined);
  protected readonly form = signal<{ kind: 'new-branch' | 'checkout-rev'; value: string; from?: string } | undefined>(undefined);
  private readonly openGroups = signal(new Set(['recent']));
  /** Repositorios del proyecto (el suyo, APIs vinculadas y repositorios anidados): se detectan solos. */
  protected readonly repos = signal<{ name: string; path: string; main: boolean; branch?: string; ahead: number; behind: number; changes: number }[]>([]);
  /** Repositorio elegido en el menú (ninguno = el del proyecto). */
  protected readonly repo = signal<{ name: string; path: string; main: boolean; branch?: string; ahead: number; behind: number; changes: number } | undefined>(undefined);
  private readonly colors = ['var(--color-danger)', 'var(--color-success)', 'var(--color-primary)', 'var(--color-warning)', 'var(--color-text-muted)'];
  protected repoColor(i: number): string {
    return this.colors[i % this.colors.length]!;
  }
  protected async pickRepo(r: { name: string; path: string; main: boolean; branch?: string; ahead: number; behind: number; changes: number } | undefined): Promise<void> {
    this.form.set(undefined);
    this.msg.set(undefined);
    this.repo.set(r && !r.main ? r : undefined);
    await this.refresh();
  }

  constructor() {
    if (!this.client.isDesktop) return;
    void this.refresh();
    // Se mantiene al día (cambios de rama desde la terminal, commits, fetch).
    const t = setInterval(() => void this.refreshStatus(), 15_000);
    this.stop = () => clearInterval(t);
  }
  private stop: () => void = () => undefined;
  ngOnDestroy(): void {
    this.stop();
  }

  private async refreshStatus(): Promise<void> {
    try {
      this.status.set(await this.client.git.status());
    } catch {
      /* sin repositorio */
    }
  }

  private async refresh(): Promise<void> {
    await this.refreshStatus();
    if (!this.status()?.repo) return;
    const other = this.repo();
    try {
      this.branches.set(other ? await this.client.git.branchesOf(other.path) : (await this.client.git.graph(1)).branches);
    } catch {
      /* sin ramas */
    }
    if (this.open()) {
      try {
        const list = await this.client.git.repos();
        this.repos.set(list);
        if (other) this.repo.set(list.find((x) => x.path === other.path) ?? other);
      } catch {
        /* sin repositorios */
      }
    }
  }

  protected toggle(): void {
    const next = !this.open();
    this.open.set(next);
    this.msg.set(undefined);
    this.form.set(undefined);
    this.query.set('');
    this.repo.set(undefined);
    if (next) void this.refresh();
  }

  @HostListener('document:click', ['$event'])
  protected outside(ev: MouseEvent): void {
    if (this.open() && !this.el.nativeElement.contains(ev.target as Node)) this.open.set(false);
  }

  protected readonly actions = computed(() => {
    const q = this.query().trim().toLowerCase();
    const o = this.repo();
    const s = o ? { behind: o.behind, ahead: o.ahead, upstream: '', changes: { length: o.changes } } : this.status();
    const list = [
      { id: 'pull', icon: '↙', label: 'Actualizar proyecto…', hint: s?.behind ? `${s.behind} por traer` : (s?.upstream ?? '') },
      { id: 'commit', icon: '✓', label: 'Commit…', hint: s?.changes.length ? `${s.changes.length} cambio(s)` : '' },
      { id: 'push', icon: '↗', label: 'Subir (push)…', hint: s?.ahead ? `${s.ahead} por subir` : '' },
      { id: 'fetch', icon: '⟳', label: 'Buscar cambios (fetch)', hint: '' },
      { id: 'new-branch', icon: '+', label: 'Nueva rama…', hint: '' },
      { id: 'checkout-rev', icon: '⌖', label: 'Ir a una etiqueta o commit…', hint: '' },
      { id: 'open-git', icon: '⎇', label: 'Abrir Git (gráfico, historial, PR)', hint: '' },
    ].filter((a) => !o || (a.id !== 'commit' && a.id !== 'open-git'));
    return q ? list.filter((a) => a.label.toLowerCase().includes(q)) : list;
  });

  protected readonly groups = computed(() => {
    const q = this.query().trim().toLowerCase();
    const match = (b: GitBranchDto) => !q || b.name.toLowerCase().includes(q);
    const local = this.branches().filter((b) => b.kind === 'local' && match(b));
    const remote = this.branches().filter((b) => b.kind === 'remote' && match(b));
    const recent = [...local].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')).slice(0, 5);
    return [
      { id: 'recent', label: 'Ramas recientes', items: q ? [] : recent },
      { id: 'local', label: 'Ramas locales', items: local },
      { id: 'remote', label: 'Ramas remotas', items: remote },
    ];
  });

  /** Ramas con carpeta (feat/…, backup/…): la carpeta se muestra atenuada, como en WebStorm. */
  protected folder(name: string): string {
    const parts = name.split('/');
    return parts.length > 1 ? parts.slice(0, -1).join('/') : '';
  }
  protected leaf(name: string): string {
    return name.split('/').at(-1) ?? name;
  }

  protected isOpen(id: string): boolean {
    return !!this.query().trim() || this.openGroups().has(id);
  }
  protected toggleGroup(id: string): void {
    const s = new Set(this.openGroups());
    if (s.has(id)) s.delete(id);
    else s.add(id);
    this.openGroups.set(s);
  }

  protected act(id: string): void {
    if (id === 'commit' || id === 'open-git') {
      this.open.set(false);
      void this.router.navigate(['/git']);
      return;
    }
    if (id === 'new-branch' || id === 'checkout-rev') {
      this.form.set({ kind: id, value: '' });
      return;
    }
    void this.run({ kind: id as 'pull' | 'push' | 'fetch' });
  }

  protected newFrom(b: GitBranchDto): void {
    this.form.set({ kind: 'new-branch', value: '', from: b.name });
  }
  protected setForm(v: string): void {
    const f = this.form();
    if (f) this.form.set({ ...f, value: v });
  }
  protected submitForm(): void {
    const f = this.form();
    if (!f) return;
    void this.run(f.kind === 'new-branch' ? { kind: 'new-branch', name: f.value.trim(), ...(f.from ? { from: f.from } : {}) } : { kind: 'checkout-rev', ref: f.value.trim() });
  }

  protected checkout(b: GitBranchDto): void {
    if (b.current) return;
    if (b.kind === 'remote') {
      // Si ya hay una rama local que la sigue, se cambia a esa.
      const local = this.branches().find((x) => x.kind === 'local' && x.upstream === b.name);
      void this.run(local ? { kind: 'checkout', branch: local.name } : { kind: 'checkout', branch: b.name, remote: true });
    } else void this.run({ kind: 'checkout', branch: b.name });
  }

  private async run(action: GitActionDto): Promise<void> {
    this.busy.set(true);
    this.msg.set(undefined);
    try {
      const other = this.repo();
      const r = await this.client.git.action(action, other?.path);
      if (!other) this.status.set(r.status);
      this.msg.set({ ok: r.ok, text: r.ok ? 'Listo.' + (r.output ? `\n${r.output.trim().split('\n').slice(-3).join('\n')}` : '') : r.output || 'Git no pudo hacerlo.' });
      if (r.ok) this.form.set(undefined);
      await this.refresh();
    } catch (e) {
      this.msg.set({ ok: false, text: (e as Error).message });
    } finally {
      this.busy.set(false);
    }
  }
}
