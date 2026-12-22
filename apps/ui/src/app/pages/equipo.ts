import { ChangeDetectionStrategy, Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import type { TeamAiReviewDto, TeamInviteDto, TeamStatusDto, TeamTaskDto, TeamTaskStatus } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { I18n } from '../core/i18n';

const STATUS: Record<TeamTaskStatus, { label: string; cls: string }> = {
  open: { label: 'Libre', cls: '' },
  claimed: { label: 'Reservada', cls: 'badge-info' },
  in_progress: { label: 'En curso', cls: 'badge-info' },
  published: { label: 'Publicada', cls: 'badge-warn' },
  in_review: { label: 'En revisión', cls: 'badge-warn' },
  validated: { label: 'Validada', cls: 'badge-success' },
  conflicted: { label: 'En conflicto', cls: 'badge-danger' },
  rejected: { label: 'Rechazada', cls: 'badge-danger' },
  merged: { label: 'Integrada', cls: 'badge-success' },
};

/**
 * Equipo: varios desarrolladores, cada uno con su Guardian, sobre el mismo repo.
 * Tablero compartido, gana quien publica primero y la IA del otro valida como segunda capa:
 * lee solo el diff, y si propone un parche lo aplica en una copia aparte (git worktree) y lo sube a su rama.
 * Por el relay solo viajan avisos firmados; el código va por Git.
 */
@Component({
  selector: 'app-equipo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <h1>Equipo</h1>
      <p class="muted">Trabaja el mismo repositorio con otros desarrolladores, cada uno con su Guardian y su IA. Gana quien publica primero y el otro valida como segunda capa. El código viaja solo por Git; por el relay pasan avisos firmados.</p>
    </header>

    @if (!client.isDesktop) {
      <p class="muted">El equipo se usa desde la app de escritorio de Guardian.</p>
    } @else if (st(); as s) {
      @if (error()) {
        <p class="load-error" role="alert">{{ error() }} <button class="btn btn-sm" type="button" (click)="error.set('')">Cerrar</button></p>
      }

      @if (!s.me) {
        <section class="card stack">
          <h2>Tu nombre en el equipo</h2>
          <p class="muted">Así te verán los demás. Guardian crea tu clave de firma y la guarda en el llavero del sistema.</p>
          <form class="row" (submit)="$event.preventDefault(); run(api.setName(nameIn.value))">
            <input #nameIn class="input" maxlength="60" placeholder="Tu nombre" aria-label="Tu nombre" />
            <button class="btn btn-primary" type="submit" [disabled]="busy()">Guardar</button>
          </form>
        </section>
      } @else if (!s.repo) {
        <section class="card"><p class="muted">Este proyecto no tiene un remoto de Git (origin). Agrega uno para formar un equipo.</p></section>
      } @else if (!s.team) {
        <div class="split">
          <section class="card stack">
            <h2>Crear un equipo</h2>
            <p class="muted">Para el repositorio <code>{{ s.repo }}</code>.</p>
            <form class="row" (submit)="$event.preventDefault(); run(api.create(teamIn.value))">
              <input #teamIn class="input" maxlength="60" placeholder="Nombre del equipo" aria-label="Nombre del equipo" />
              <button class="btn btn-primary" type="submit" [disabled]="busy()">Crear</button>
            </form>
          </section>
          <section class="card stack">
            <h2>Unirme con una invitación</h2>
            <p class="muted">Abre aquí el mismo repositorio que usa el equipo.</p>
            <form class="row" (submit)="$event.preventDefault(); run(api.join(codeIn.value))">
              <input #codeIn class="input mono" maxlength="20" placeholder="Código" aria-label="Código de invitación" />
              <button class="btn btn-primary" type="submit" [disabled]="busy()">Unirme</button>
            </form>
          </section>
        </div>
      } @else {
        <section class="card team">
          <div class="team__head">
            <div>
              <h2>{{ s.team.name }}</h2>
              <p class="muted"><code>{{ s.repo }}</code></p>
            </div>
            <div class="row">
              <span class="badge" [class.badge-success]="s.connected" [class.badge-danger]="!s.connected">{{ s.connected ? 'Conectado' : 'Sin conexión' }}</span>
              @if (s.pending) { <span class="badge badge-warn">{{ s.pending }} por enviar</span> }
              <button class="btn btn-sm" type="button" [disabled]="busy()" (click)="newInvite()">Invitar</button>
              <button class="btn btn-sm btn-danger" type="button" [disabled]="busy()" (click)="confirmLeave.set(true)">Salir</button>
            </div>
          </div>
          <ul class="members" aria-label="Miembros">
            @for (m of s.team.members; track m.devId) {
              <li class="member" [class.member--me]="m.devId === s.me.devId">{{ m.name }}@if (m.role === 'owner') {<span class="muted"> · dueño</span>}</li>
            }
          </ul>
          @if (invite(); as inv) {
            <div class="invite">
              <span>Código de invitación</span>
              <strong class="mono">{{ inv.code }}</strong>
              <button class="btn btn-sm" type="button" (click)="copy(inv.code)">Copiar</button>
              <span class="muted">Un solo uso · vence {{ when(inv.expiresAt) }}</span>
            </div>
          }
          @if (confirmLeave()) {
            <div class="invite">
              <span>¿Salir del equipo en esta computadora?</span>
              <button class="btn btn-sm btn-danger" type="button" (click)="confirmLeave.set(false); run(api.leave())">Salir</button>
              <button class="btn btn-sm" type="button" (click)="confirmLeave.set(false)">Cancelar</button>
            </div>
          }
        </section>

        <section class="card stack">
          <h2>Nueva tarea</h2>
          <form class="new" (submit)="$event.preventDefault(); addTask(tIn, dIn, scIn)">
            <input #tIn class="input" maxlength="200" placeholder="Título" aria-label="Título" />
            <input #scIn class="input mono" placeholder="Archivos o carpetas que tocará (separados por coma)" aria-label="Alcance" />
            <textarea #dIn class="input" rows="2" maxlength="4000" placeholder="Detalle (opcional)" aria-label="Detalle"></textarea>
            <div><button class="btn btn-primary" type="submit" [disabled]="busy()">Agregar al tablero</button></div>
          </form>
        </section>

        <section class="stack" aria-label="Tablero">
          @for (t of s.tasks; track t.id) {
            <article class="card task" [class.task--mine]="t.assignee === s.me.devId">
              <div class="task__head">
                <span class="mono muted">{{ t.id }}</span>
                <h3>{{ t.title }}</h3>
                <span class="badge {{ status(t).cls }}">{{ status(t).label }}</span>
              </div>
              @if (t.detail) { <p class="task__detail">{{ t.detail }}</p> }
              <p class="muted">
                @if (t.assignee) {Asignada a {{ nameOf(t.assignee) }}} @else {Sin asignar}
                @if (t.scope.length) { · <span class="mono">{{ t.scope.join(', ') }}</span> }
              </p>
              @if (t.conflictWith) {
                <p class="warn">Toca los mismos archivos que {{ t.conflictWith }}, que se publicó antes. Pulsa «Adaptar» para traer su trabajo a tu rama y vuelve a publicar.</p>
              }
              @if (t.publication; as p) {
                <p class="muted">Rama <code>{{ p.branch }}</code> · {{ p.headSha.slice(0, 8) }} · {{ p.files.length }} archivo(s) · por {{ nameOf(p.devId) }}</p>
                @if (p.summary) { <p class="task__detail">{{ p.summary }}</p> }
              }
              @if (t.merged; as m) {
                <p class="muted">Integrada en <code>{{ m.target }}</code> · {{ m.sha.slice(0, 8) }} · por {{ nameOf(m.by) }}</p>
              }
              @if (adapted()?.taskId === t.id) {
                @let a = adapted()!;
                @if (a.ready) {
                  <p class="ok">Tu rama ya incluye la publicación ganadora. Revisa que todo funcione y vuelve a publicar.</p>
                } @else {
                  <p class="warn">Hay conflictos en {{ a.conflicts.join(', ') }}. La fusión quedó en curso en tu proyecto: resuélvelos (a mano o pidiéndoselo a Guardian en la conversación), haz commit y vuelve a publicar.</p>
                }
              }
              @for (r of t.reviews; track r.reviewer) {
                <p class="review"><strong>{{ nameOf(r.reviewer) }}:</strong> {{ reviewLabel(r.result) }}@if (r.notes.length) { — {{ r.notes.join(' · ') }}}
                  @if (r.patchRef && t.publication?.devId === s.me.devId && t.status === 'in_review') {
                    <button class="btn btn-sm" type="button" [disabled]="busy()" (click)="run(api.applyImprovement(t.id, r.reviewer))">Traer mejora</button>
                  }
                </p>
              }

              <div class="row">
                @if (canClaim(t, s)) { <button class="btn btn-sm" type="button" [disabled]="busy()" (click)="run(api.claim(t.id))">Reservar</button> }
                @if (t.assignee === s.me.devId && (t.status === 'claimed' || t.status === 'in_progress' || t.status === 'conflicted')) {
                  <button class="btn btn-sm btn-primary" type="button" [disabled]="busy()" (click)="open.set({ id: t.id, kind: 'publish' })">Publicar</button>
                  <button class="btn btn-sm" type="button" [disabled]="busy()" (click)="run(api.release(t.id))">Soltar</button>
                }
                @if (t.assignee === s.me.devId && t.status === 'conflicted') {
                  <button class="btn btn-sm" type="button" [disabled]="busy()" (click)="adapt(t.id)">Adaptar</button>
                }
                @if (t.status === 'validated') {
                  <button class="btn btn-sm btn-primary" type="button" [disabled]="busy()" (click)="run(api.merge(t.id))">Integrar en la rama principal</button>
                }
                @if (t.publication && t.publication.devId !== s.me.devId && (t.status === 'published' || t.status === 'in_review')) {
                  <button class="btn btn-sm btn-primary" type="button" [disabled]="busy()" (click)="open.set({ id: t.id, kind: 'review' })">Revisar</button>
                }
              </div>

              @if (open()?.id === t.id) {
                <div class="panel">
                  @if (open()!.kind === 'publish') {
                    <p class="muted">Se sube el último commit a su rama de la tarea. Hace falta tener todo en commit.</p>
                    <textarea #sumIn class="input" rows="2" maxlength="2000" placeholder="Resumen para el equipo" aria-label="Resumen"></textarea>
                    <div class="row">
                      <button class="btn btn-sm btn-primary" type="button" [disabled]="busy()" (click)="publish(t.id, sumIn.value)">Publicar ahora</button>
                      <button class="btn btn-sm" type="button" (click)="open.set(undefined)">Cancelar</button>
                    </div>
                  } @else {
                    <p class="muted">Tu revisión (segunda capa) sobre {{ t.publication?.headSha?.slice(0, 8) }}. Tu IA lee solo el diff; no se ejecuta su código.</p>
                    @if (draft()?.taskId === t.id) {
                      @let d = draft()!.d;
                      <p>Tu IA sugiere: <strong>{{ reviewLabel(d.result) }}</strong>@if (d.costUsd) { <span class="muted"> · {{ '$' + d.costUsd.toFixed(4) }}</span>}</p>
                      @if (d.patchRef) { <p class="muted">Mejora aplicada en la rama <code>{{ d.patchRef }}</code>; viaja con tu revisión.</p> }
                    } @else {
                      <div><button class="btn btn-sm" type="button" [disabled]="busy()" (click)="askAi(t.id)">{{ busy() ? 'Revisando…' : 'Revisar con mi IA' }}</button></div>
                    }
                    <textarea #noteIn class="input" rows="4" maxlength="4000" placeholder="Notas: una por línea" aria-label="Notas" [value]="draft()?.taskId === t.id ? draft()!.d.notes.join('\n') : ''"></textarea>
                    <div class="row">
                      <button class="btn btn-sm" type="button" [class.btn-primary]="draft()?.d?.result === 'validated'" [disabled]="busy()" (click)="review(t.id, 'validated', noteIn.value)">Validar</button>
                      <button class="btn btn-sm" type="button" [class.btn-primary]="draft()?.d?.result === 'improvement'" [disabled]="busy()" (click)="review(t.id, 'improvement', noteIn.value)">Proponer mejora</button>
                      <button class="btn btn-sm btn-danger" type="button" [disabled]="busy()" (click)="review(t.id, 'rejected', noteIn.value)">Rechazar</button>
                      <button class="btn btn-sm" type="button" (click)="open.set(undefined); draft.set(undefined)">Cancelar</button>
                    </div>
                  }
                </div>
              }
            </article>
          } @empty {
            <p class="muted">Todavía no hay tareas en el tablero.</p>
          }
        </section>
      }
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-6); max-width: 960px; margin: 0 auto; }
    .head h1 { margin-bottom: var(--space-1); }
    .head p { margin: 0; max-width: 760px; }
    h2 { margin: 0; font-size: var(--font-lg); }
    h3 { margin: 0; font-size: var(--font-base); flex: 1; min-width: 0; }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    .row .input { flex: 1; min-width: 180px; }
    .split { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: var(--space-4); }
    .input { padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-text); font: inherit; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .team { display: grid; gap: var(--space-3); }
    .team__head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--space-3); }
    .team__head p { margin: var(--space-1) 0 0; }
    .members { display: flex; flex-wrap: wrap; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
    .member { padding: var(--space-1) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); font-size: var(--font-sm); }
    .member--me { border-color: var(--color-primary); background: var(--color-primary-soft); }
    .invite { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
    .invite strong { font-size: var(--font-lg); letter-spacing: 0.08em; }
    .new { display: grid; gap: var(--space-2); }
    .task { display: grid; gap: var(--space-2); }
    .task--mine { border-color: var(--color-primary); }
    .task__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    .task p { margin: 0; }
    .task__detail { white-space: pre-wrap; }
    .warn { color: var(--color-warning); font-size: var(--font-sm); }
    .ok { color: var(--color-success); font-size: var(--font-sm); }
    .review { font-size: var(--font-sm); }
    .panel { display: grid; gap: var(--space-2); padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); }
  `,
})
export class Equipo implements OnInit, OnDestroy {
  protected readonly client = inject(GuardianClient);
  private readonly i18n = inject(I18n);
  protected readonly st = signal<TeamStatusDto | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly invite = signal<TeamInviteDto | undefined>(undefined);
  protected readonly confirmLeave = signal(false);
  protected readonly adapted = signal<{ taskId: string; ready: boolean; conflicts: string[] } | undefined>(undefined);
  protected readonly draft = signal<{ taskId: string; d: TeamAiReviewDto } | undefined>(undefined);
  protected readonly open = signal<{ id: string; kind: 'publish' | 'review' } | undefined>(undefined);
  private readonly names = computed(() => new Map((this.st()?.team?.members ?? []).map((m) => [m.devId, m.name])));
  private off: (() => void) | undefined;

  protected get api() {
    return this.client.team;
  }

  ngOnInit(): void {
    if (!this.client.isDesktop) return;
    void this.run(this.api.status());
    this.off = this.api.onChanged((s) => this.st.set(s));
  }

  ngOnDestroy(): void {
    this.off?.();
  }

  protected async run(p: Promise<TeamStatusDto>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      this.st.set(await p);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async newInvite(): Promise<void> {
    this.busy.set(true);
    try {
      this.invite.set(await this.api.invite());
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected addTask(t: HTMLInputElement, d: HTMLTextAreaElement, sc: HTMLInputElement): void {
    const scope = sc.value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
    void this.run(this.api.upsert({ title: t.value, detail: d.value || undefined, scope })).then(() => {
      if (!this.error()) t.value = d.value = sc.value = '';
    });
  }

  protected publish(id: string, summary: string): void {
    void this.run(this.api.publish(id, summary)).then(() => !this.error() && this.open.set(undefined));
  }

  protected review(id: string, result: 'validated' | 'improvement' | 'rejected', notes: string): void {
    const list = notes.split('\n').map((n) => n.trim()).filter(Boolean);
    const d = this.draft()?.taskId === id ? this.draft()!.d : undefined;
    const patchRef = result === 'improvement' ? (d?.patchRef ?? undefined) : undefined;
    void this.run(this.api.review(id, result, list, patchRef)).then(() => {
      if (this.error()) return;
      this.open.set(undefined);
      this.draft.set(undefined);
    });
  }

  protected async adapt(id: string): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const r = await this.api.adapt(id);
      this.st.set(r.status);
      this.adapted.set({ taskId: id, ready: r.ready, conflicts: r.conflicts });
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async askAi(id: string): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      this.draft.set({ taskId: id, d: await this.api.aiReview(id) });
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected canClaim(t: TeamTaskDto, s: TeamStatusDto): boolean {
    if (t.assignee === s.me?.devId) return false;
    if (t.status === 'open') return true;
    return (t.status === 'claimed' || t.status === 'in_progress') && !!t.leaseUntil && Date.parse(t.leaseUntil) < Date.now();
  }

  protected status(t: TeamTaskDto) {
    return STATUS[t.status];
  }

  protected nameOf(devId: string): string {
    return this.names().get(devId) ?? devId;
  }

  protected reviewLabel(r: string): string {
    return this.i18n.t(r === 'validated' ? 'validada' : r === 'improvement' ? 'propone mejoras' : 'rechazada');
  }

  protected when(iso: string): string {
    return new Date(iso).toLocaleString();
  }

  protected copy(text: string): void {
    void navigator.clipboard?.writeText(text);
  }
}
