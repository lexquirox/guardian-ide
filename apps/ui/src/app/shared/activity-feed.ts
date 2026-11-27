import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { safeResource } from '../core/safe-resource';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import type { ActivityItemDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

const KIND: Record<string, { icon: string; tone: string; label: string }> = {
  tarea: { icon: 'spark', tone: 'info', label: 'Tarea' },
  propuesta: { icon: 'inbox', tone: 'info', label: 'Propuesta' },
  aprobada: { icon: 'check', tone: 'success', label: 'Aprobada' },
  aplicada: { icon: 'check', tone: 'success', label: 'Aplicada' },
  rechazada: { icon: 'x', tone: 'danger', label: 'Rechazada' },
  revertida: { icon: 'back', tone: 'warning', label: 'Revertida' },
  bloqueada: { icon: 'shield', tone: 'danger', label: 'Bloqueada' },
  archivo: { icon: 'file', tone: 'accent', label: 'Archivo' },
  version: { icon: 'layers', tone: 'accent', label: 'Versión' },
  politica: { icon: 'lock', tone: 'warning', label: 'Seguridad' },
  diagnostico: { icon: 'chart', tone: 'info', label: 'Diagnóstico' },
  chat: { icon: 'chat', tone: 'accent', label: 'Chat' },
  ejecucion: { icon: 'play', tone: 'success', label: 'Ejecución' },
};

/** Actividad acumulada del proyecto: todo lo que se hizo con Guardian, en orden. */
@Component({
  selector: 'app-activity-feed',
  imports: [DatePipe, Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <h2>Actividad <span class="count">{{ data.value()?.items?.length ?? 0 }}</span></h2>
      <span class="totals muted">{{ data.value()?.totals?.tasks ?? 0 }} tareas · {{ data.value()?.totals?.applied ?? 0 }} aplicadas · {{ data.value()?.totals?.files ?? 0 }} ediciones · {{ data.value()?.totals?.chats ?? 0 }} mensajes</span>
    </header>
    <div class="card">
      <div class="spark" aria-label="Actividad de los últimos 14 días">
        @for (d of data.value()?.perDay ?? []; track d.day) {
          <span class="spark__bar" [style.height.%]="max() ? 12 + (d.count / max()) * 88 : 12" [class.is-zero]="!d.count" [title]="d.day + ': ' + d.count + ' evento(s)'"></span>
        }
      </div>
      <ul class="feed" role="list">
        @for (i of items(); track $index) {
          <li>
            <a class="row" [routerLink]="link(i)" [queryParams]="query(i)">
              <span class="ico" [class]="'ico ico--' + kind(i).tone"><app-icon [name]="kind(i).icon" [size]="14" /></span>
              <span class="txt"><strong>{{ i.title }}</strong>@if (i.detail) { <span class="muted">{{ i.detail }}</span> }</span>
              <span class="meta"><span class="tag">{{ kind(i).label }}</span><span class="muted">{{ i.at | date: 'd MMM, HH:mm' }}</span></span>
            </a>
          </li>
        } @empty {
          <li class="muted empty">Todavía no hay actividad. Crea una tarea o abre un archivo para empezar.</li>
        }
      </ul>
    </div>
  `,
  styles: `
    :host { display: grid; gap: var(--space-3); }
    .head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--space-2); }
    .head h2 { margin: 0; font-size: var(--font-lg); }
    .count { color: var(--color-success); font-size: var(--font-sm); }
    .muted { color: var(--color-text-muted); font-size: var(--font-xs); }
    .card { display: grid; gap: var(--space-3); padding: var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface); }
    .spark { display: flex; align-items: flex-end; gap: 4px; height: 48px; }
    .spark__bar { flex: 1; border-radius: var(--radius-sm); background: var(--color-primary); }
    .spark__bar.is-zero { background: var(--color-surface-alt); }
    .feed { display: grid; gap: 2px; max-height: 420px; margin: 0; padding: 0; overflow: auto; list-style: none; }
    .row { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-2); border-radius: var(--radius-md); color: var(--color-text); text-decoration: none; }
    .row:hover { background: var(--color-surface-alt); }
    .ico { display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: var(--radius-full); }
    .ico--info { background: var(--color-info-soft); color: var(--color-info); }
    .ico--success { background: var(--color-success-soft); color: var(--color-success); }
    .ico--danger { background: var(--color-warning-soft); color: var(--color-danger); }
    .ico--warning { background: var(--color-warning-soft); color: var(--color-warning); }
    .ico--accent { background: var(--color-accent-soft); color: var(--color-accent); }
    .txt { display: grid; flex: 1; min-width: 0; font-size: var(--font-sm); }
    .txt strong, .txt .muted { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .meta { display: grid; justify-items: end; gap: 2px; flex: none; }
    .tag { padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); }
    .empty { padding: var(--space-4); }
  `,
})
export class ActivityFeed {
  private readonly client = inject(GuardianClient);
  protected readonly data = safeResource({ params: () => this.client.projectVersion(), loader: () => this.client.activity() });
  protected readonly items = computed(() => (this.data.value()?.items ?? []).slice(0, 25));
  protected readonly max = computed(() => Math.max(0, ...(this.data.value()?.perDay ?? []).map((d) => d.count)));

  protected kind(i: ActivityItemDto) {
    return KIND[i.kind] ?? { icon: 'spark', tone: 'info', label: i.kind };
  }

  protected link(i: ActivityItemDto): string[] {
    if (i.taskId && ['propuesta', 'aprobada', 'aplicada', 'rechazada', 'revertida'].includes(i.kind)) return ['/propuestas', i.taskId];
    if (i.kind === 'archivo') return ['/archivos'];
    if (i.kind === 'diagnostico') return ['/adecuacion'];
    if (i.kind === 'politica') return ['/seguridad'];
    if (i.kind === 'ejecucion') return ['/ejecutar'];
    return ['/historial'];
  }

  protected query(i: ActivityItemDto): Record<string, string> | null {
    return i.kind === 'archivo' && i.file ? { ruta: i.file } : null;
  }
}
