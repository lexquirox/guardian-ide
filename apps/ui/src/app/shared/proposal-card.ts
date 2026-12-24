import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import type { PendingProposalDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { MascotMoodService } from '../core/mascot-mood';
import { taskSummary, taskTitle } from '../core/task-text';
import { usageLabel } from '../core/usage-format';
import { FileIcon } from './file-icon';
import { Icon } from './icon';

/**
 * Tarjeta de propuesta con acciones directas (aprobar y aplicar, solo aprobar, rechazar).
 * Se usa en Propuestas y dentro del chat.
 */
@Component({
  selector: 'app-proposal-card',
  imports: [DatePipe, FileIcon, Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let p = proposal();
    <article class="pc" [class.pc--compact]="compact()" [class.pc--elevated]="p.approvalLevel === 'elevated'">
      <header class="pc__head">
        <span class="pc__icon"><app-icon name="inbox" [size]="16" /></span>
        <span class="pc__title">
          <a [routerLink]="['/propuestas', p.taskId]"><strong>{{ title() }}</strong></a>
          <span class="muted">{{ p.createdAt | date: 'd MMM, HH:mm' }} · {{ p.proposal.changes.length }} archivo(s)@if (p.usage?.calls) { <span title="Lo que costó generarla (todos sus intentos)"> · {{ usage(p.usage) }}</span> }</span>
        </span>
        <span class="chip" [class.chip--warn]="p.approvalLevel === 'elevated'">{{ p.approvalLevel === 'elevated' ? 'Reforzada' : 'Estándar' }}</span>
        @if (sourceLabel(p.source); as src) { <span class="chip" [title]="sourceTitle(src)">{{ src }}</span> }
      </header>

      <p class="pc__plan">{{ p.proposal.plan }}</p>

      @if (!compact()) {
        <ul class="pc__files" role="list">
          @for (c of p.proposal.changes.slice(0, 4); track c.file) {
            <li><span class="act" [class]="'act act--' + c.action">{{ c.action === 'create' ? 'nuevo' : c.action === 'delete' ? 'borra' : 'cambia' }}</span><app-file-icon [path]="c.file" /><span class="mono">{{ c.file }}</span></li>
          }
          @if (p.proposal.changes.length > 4) { <li class="muted">… y {{ p.proposal.changes.length - 4 }} más</li> }
        </ul>
      }

      <div class="pc__chips">
        @for (c of controls(); track c.control) {
          <span class="chip" [class.chip--ok]="c.status === 'cumple'" [class.chip--warn]="c.status === 'riesgo-aceptado'" [title]="c.evidence">{{ c.control }}</span>
        }
        @for (r of p.proposal.rulesAffected; track r) { <span class="chip chip--info">{{ r }}</span> }
        @if (p.endpoints?.length) { <span class="chip chip--ok">{{ p.endpoints!.length }} endpoint(s) probados</span> }
        @if (p.proposal.followUps?.length) { <a class="chip chip--info chip--link" routerLink="/automatizacion" title="Guardian las ejecutará una a una cuando cada paso se complete">{{ p.proposal.followUps!.length }} solicitud(es) siguiente(s)</a> }
      </div>

      @if (p.stale?.length && !done()) {
        <div class="pc__stale" role="alert">
          <app-icon name="alert" [size]="14" />
          <span>
            <strong>{{ p.stale!.length === 1 ? p.stale![0] + ' cambió' : p.stale!.length + ' archivos cambiaron' }}</strong> desde que se generó esta propuesta
            (lo editaste u otra propuesta lo modificó). Aplicarla borraría esos cambios, así que Guardian no la aplicará.
          </span>
          <button type="button" class="btn-p" [disabled]="busy()" (click)="redo()"><app-icon name="refresh" [size]="13" /> Rehacer sobre la versión actual</button>
        </div>
      }
      @if (done(); as d) {
        <div class="pc__done" [class.pc__done--bad]="d.bad" role="status">
          <span>{{ d.text }}</span>
          @if (d.audit && client.isRelay) {
            <span class="pc__hint">La auditoría tiene enlaces rotos. Por seguridad, solo se puede reparar desde la computadora: aplica esta propuesta allí y Guardian te ofrecerá repararla.</span>
          } @else if (d.audit) {
            <span class="pc__hint">Escrituras simultáneas de una versión anterior de Guardian dejaron enlaces rotos en la auditoría. Guardian puede re-enlazarla: comprueba que ningún evento fue alterado, guarda una copia del original y deja constancia. Si algún evento fue modificado, no repara nada.</span>
          }
          <span class="pc__done-actions">
            @if (d.audit && !client.isRelay) { <button type="button" class="btn-p" [disabled]="busy()" (click)="repairAndApply()"><app-icon name="shield" [size]="13" /> Reparar auditoría y aplicar</button> }
            @if (d.retry) { <button type="button" class="link" [disabled]="busy()" (click)="applyOnly(false)">Aplicar sin commit</button> }
            @if (d.bad && !d.audit) { <button type="button" class="link" [disabled]="busy()" (click)="applyOnly(commit())">Reintentar</button> }
            @if (d.stale) { <button type="button" class="btn-p" [disabled]="busy()" (click)="redo()"><app-icon name="refresh" [size]="13" /> Rehacer sobre la versión actual</button> }
            @if (d.cancellable) { <button type="button" class="link link--danger" [disabled]="busy()" (click)="cancel()" title="Ya no la quieres: sale de la lista de pendientes sin aplicarse">Cancelar propuesta</button> }
          </span>
        </div>
      } @else if (p.status === 'approved') {
        <footer class="pc__actions">
          <span class="pc__approved"><app-icon name="check" [size]="13" /> Aprobada · falta aplicarla</span>
          <button type="button" class="btn-p" [disabled]="busy()" (click)="applyOnly(commit())"><app-icon name="check" [size]="14" /> Aplicar ahora</button>
          <label class="commit" title="Crea un commit con la auditoría (requiere repositorio git sin otros cambios en stage)"><input type="checkbox" [checked]="commit()" (change)="commit.set(!commit())" /> commit</label>
          <button type="button" class="btn-s btn-s--danger" [disabled]="busy()" (click)="cancel()" title="Ya no la quieres: sale de la lista de pendientes sin aplicarse">Cancelar propuesta</button>
          <span class="spacer"></span>
          <a class="link" [routerLink]="['/propuestas', p.taskId]">Ver detalle <app-icon name="chevron" [size]="12" /></a>
        </footer>
      } @else {
        @if (p.approvalLevel === 'elevated' || showNote()) {
          <textarea class="pc__note" rows="2" [value]="note()" (input)="note.set($any($event.target).value)"
            [placeholder]="p.approvalLevel === 'elevated' ? 'Nota obligatoria (aprobación reforzada)…' : 'Nota opcional…'" aria-label="Nota de aprobación"></textarea>
        }
        <footer class="pc__actions">
          <button type="button" class="btn-p" [disabled]="busy() || needsNote()" (click)="approveAndApply()"><app-icon name="check" [size]="14" /> Aprobar y aplicar</button>
          <button type="button" class="btn-s" [disabled]="busy() || needsNote()" (click)="approve()">Solo aprobar</button>
          <button type="button" class="btn-s btn-s--danger" [disabled]="busy()" (click)="reject()" title="No la quieres: sale de la lista sin aplicarse (si es de una cadena, la cadena se pausa)">Rechazar</button>
          <label class="commit" title="Crea un commit con la auditoría (requiere repositorio git sin otros cambios en stage)"><input type="checkbox" [checked]="commit()" (change)="commit.set(!commit())" /> commit</label>
          @if (p.approvalLevel !== 'elevated' && !showNote()) { <button type="button" class="link" (click)="showNote.set(true)">+ nota</button> }
          <span class="spacer"></span>
          <a class="link" [routerLink]="['/propuestas', p.taskId]">Ver detalle <app-icon name="chevron" [size]="12" /></a>
        </footer>
      }
    </article>
  `,
  styles: `
    .pc__done { display: grid; gap: var(--space-2); }
    .pc__done-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    .pc__hint { color: var(--color-text-muted); font-size: var(--font-xs); line-height: 1.5; }
    .pc__approved { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-success); font-size: var(--font-xs); font-weight: 600; }
    .chip--link { text-decoration: none; }
    .pc { display: grid; gap: var(--space-3); padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); }
    .pc--elevated { border-color: var(--color-warning); }
    .pc--compact { gap: var(--space-2); padding: var(--space-3); border-radius: var(--radius-md); }
    .pc__head { display: flex; align-items: flex-start; gap: var(--space-3); }
    .pc__icon { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .pc__title { display: grid; flex: 1; min-width: 0; }
    .pc__title a { color: var(--color-text); text-decoration: none; }
    .pc__title a:hover { text-decoration: underline; }
    .pc__title strong { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .muted { color: var(--color-text-muted); font-size: var(--font-xs); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pc__plan { margin: 0; color: var(--color-text-muted); font-size: var(--font-sm); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
    .pc--compact .pc__plan { -webkit-line-clamp: 2; }
    .pc__files { display: grid; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
    .pc__files li { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
    .act { flex: none; min-width: 48px; padding: 0 var(--space-1); border-radius: var(--radius-sm); font-size: var(--font-xs); text-align: center; }
    .act--create { background: var(--color-success-soft); color: var(--color-success); }
    .act--modify { background: var(--color-info-soft); color: var(--color-info); }
    .act--delete { background: var(--color-warning-soft); color: var(--color-danger); }
    .pc__chips { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .chip { padding: 1px var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); white-space: nowrap; }
    .chip--ok { background: var(--color-success-soft); color: var(--color-success); }
    .chip--warn { background: var(--color-warning-soft); color: var(--color-warning); }
    .chip--info { background: var(--color-info-soft); color: var(--color-info); }
    .pc__note { min-height: 56px; padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface-alt); color: var(--color-text); font: inherit; font-size: var(--font-sm); resize: vertical; }
    .pc__actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    .spacer { flex: 1; }
    .commit { white-space: nowrap; flex: none; display: inline-flex; align-items: center; gap: 2px; color: var(--color-text-muted); font-size: var(--font-xs); }
    .commit input { accent-color: var(--color-primary); }
    .btn-p, .btn-s { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 32px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-sm); font: inherit; font-size: var(--font-xs); font-weight: 600; cursor: pointer; }
    .btn-p { background: var(--color-primary); color: var(--color-primary-contrast); }
    .btn-s { background: var(--color-surface-alt); color: var(--color-text); }
    .btn-s--danger { color: var(--color-danger); }
    .btn-p[disabled], .btn-s[disabled] { opacity: 0.45; cursor: default; }
    .link { display: inline-flex; align-items: center; gap: 2px; padding: 0; border: 0; background: none; color: var(--color-primary); font: inherit; font-size: var(--font-xs); text-decoration: none; cursor: pointer; }
    .link--danger { color: var(--color-danger); }
    .pc__stale { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border: 1px solid var(--color-warning); border-radius: var(--radius-md); background: var(--color-warning-soft); color: var(--color-text); font-size: var(--font-xs); }
    .pc__stale span { flex: 1; min-width: 200px; }
    .pc__done { margin: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--color-success-soft); color: var(--color-success); font-size: var(--font-sm); }
    .pc__done--bad { background: var(--color-warning-soft); color: var(--color-danger); }
  `,
})
export class ProposalCard {
  protected readonly client = inject(GuardianClient);
  protected readonly usage = usageLabel;
  private readonly mood = inject(MascotMoodService);
  readonly proposal = input.required<PendingProposalDto>();
  readonly compact = input(false);
  readonly decided = output<'applied' | 'approved' | 'rejected'>();

  /** «mcp:claude-code» → «Claude Code»; «cli» → «CLI». Sin origen: la escribió la IA de Guardian. */
  protected sourceLabel(source?: string): string | undefined {
    if (!source) return undefined;
    const id = source.replace(/^mcp:/, '').toLowerCase();
    const known: Record<string, string> = { chat: 'Chat (tal cual)', 'claude-code': 'Claude Code', cli: 'CLI', vscode: 'VS Code', 'visual-studio-code': 'VS Code', cursor: 'Cursor', windsurf: 'Windsurf' };
    return known[id] ?? id;
  }

  protected sourceTitle(src: string): string {
    return `Escrita por ${src} y revisada por Guardian con los mismos controles`;
  }

  protected readonly note = signal('');
  protected readonly showNote = signal(false);
  protected readonly busy = signal(false);
  protected readonly done = signal<{ text: string; bad: boolean; retry?: boolean; audit?: boolean; cancellable?: boolean; stale?: boolean } | undefined>(undefined);
  private readonly router = inject(Router);
  protected readonly commit = signal(false);

  protected readonly title = computed(() => taskTitle(this.proposal().task));
  protected readonly summary = computed(() => taskSummary(this.proposal().task));
  protected readonly controls = computed(() => this.proposal().proposal.securityChecklist.filter((c) => c.status !== 'no-aplica').slice(0, 8));
  protected readonly needsNote = computed(() => this.proposal().approvalLevel === 'elevated' && this.note().trim().length < 5);

  private async run(fn: () => Promise<unknown>, ok: string, kind: 'applied' | 'approved' | 'rejected'): Promise<void> {
    this.busy.set(true);
    try {
      await fn();
      this.done.set({ text: ok, bad: false });
      this.decided.emit(kind);
    } catch (e) {
      this.done.set({ text: (e as Error).message, bad: true });
    } finally {
      this.busy.set(false);
    }
  }

  protected async approveAndApply(): Promise<void> {
    const id = this.proposal().taskId;
    this.busy.set(true);
    try {
      await this.client.approve(id, this.note());
    } catch (e) {
      this.done.set({ text: (e as Error).message, bad: true });
      this.busy.set(false);
      return;
    }
    this.busy.set(false);
    await this.applyOnly(this.commit());
    // Si se aprobó pero no se aplicó, que la lista la muestre como aprobada (y no como pendiente,
    // que al volver a aprobar daría «ya fue aprobada»).
    if (this.done()?.bad) this.decided.emit('approved');
  }

  /** Aplica una propuesta ya aprobada; si el commit falla, ofrece aplicar sin commit. */
  protected async applyOnly(commit: boolean): Promise<void> {
    this.busy.set(true);
    try {
      await this.client.apply(this.proposal().taskId, commit);
      this.done.set({ text: `Aprobada y aplicada${commit ? ' con commit' : ''}. Puedes revertirla desde el Historial.`, bad: false });
      this.decided.emit('applied');
      this.mood.celebrate();
    } catch (e) {
      const msg = (e as Error).message;
      this.mood.fail();
      this.done.set({ text: `Aprobada, pero no se aplicó: ${msg}`, bad: true, retry: commit && !/auditor[ií]a/i.test(msg), audit: /auditor[ií]a est[aá] alterada/i.test(msg), cancellable: !/ya fue aplicada/i.test(msg), stale: /desde que se gener[oó] la propuesta/i.test(msg) });
    } finally {
      this.busy.set(false);
    }
  }

  /** Re-enlaza la auditoría (sin tocar el contenido de ningún evento) y vuelve a aplicar. */
  protected async repairAndApply(): Promise<void> {
    this.busy.set(true);
    try {
      const r = await this.client.auditRepair();
      this.done.set({ text: r.repaired ? `Auditoría re-enlazada (${r.relinked.length} evento(s)); copia en ${r.backup}. Aplicando…` : 'La auditoría ya estaba íntegra. Aplicando…', bad: false });
    } catch (e) {
      this.done.set({ text: `No se reparó la auditoría: ${(e as Error).message}`, bad: true });
      this.busy.set(false);
      return;
    }
    this.busy.set(false);
    await this.applyOnly(this.commit());
  }

  protected approve(): Promise<void> {
    return this.run(() => this.client.approve(this.proposal().taskId, this.note()), 'Aprobada. Aplícala cuando quieras desde el detalle.', 'approved');
  }

  /**
   * Los archivos cambiaron: se cancela esta propuesta (ya no sirve) y se abre la misma tarea
   * para que la IA la rehaga leyendo la versión actual de los archivos.
   */
  protected async redo(): Promise<void> {
    const p = this.proposal();
    this.busy.set(true);
    try {
      await this.client.reject(p.taskId, 'Cancelada para rehacerla sobre la versión actual de los archivos.');
      this.decided.emit('rejected');
    } catch {
      /* ya estaba decidida: igual se puede rehacer */
    } finally {
      this.busy.set(false);
    }
    void this.router.navigate(['/nueva'], { queryParams: { tarea: redoTask(p) } });
  }

  /** Cancela una propuesta aprobada que no se aplicó (p. ej. porque aplicar falló). */
  protected cancel(): Promise<void> {
    return this.run(() => this.client.reject(this.proposal().taskId, this.note().trim() || 'Cancelada por ti.'), 'Cancelada: salió de la lista de pendientes sin aplicarse.', 'rejected');
  }

  protected reject(): Promise<void> {
    return this.run(() => this.client.reject(this.proposal().taskId, this.note()), 'Rechazada.', 'rejected');
  }
}

/** Máximo de código que se adjunta al rehacer (la tarea admite 20 000 caracteres). */
const REDO_CODE_BUDGET = 14_000;

/**
 * Texto para rehacer una propuesta sobre la versión actual de los archivos. Sin las marcas
 * internas de cadena o progreso. Si vino del chat, lleva el código acordado: el texto de la
 * tarea solo trae un resumen de la conversación y sin el código la IA tendría que inventarlo.
 */
export function redoTask(p: PendingProposalDto): string {
  const base = p.task
    .split('\n\n## Alcance de esta entrega (Guardian)')[0]!
    .replace(/[ \t]*\[(?:cadena|progreso):[^\]]*\]/g, '')
    .trim();
  if (p.source !== 'chat') return base;
  let budget = REDO_CODE_BUDGET;
  const blocks = p.proposal.changes
    .filter((c) => c.action !== 'delete' && c.content)
    .map((c) => {
      const cut = c.content!.length > budget;
      const body = cut ? `${c.content!.slice(0, Math.max(0, budget))}\n… (recortado: abre el chat para ver el resto)` : c.content!;
      budget -= Math.min(budget, c.content!.length);
      return `### ${c.file}\n\`\`\`\n${body}\n\`\`\``;
    });
  return [
    base,
    'Los archivos cambiaron desde entonces: integra este código acordado en el chat SOBRE la versión actual, conservando lo que cambió después.',
    ...blocks,
  ].join('\n\n');
}
