import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { AgentStatusDto, AgentSuggestionDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { AgentAvatar } from './agent-avatar';

/** Marcador que Guardian lee en la tarea para saber qué agente la hace (y aplicar su alcance). */
export function withAgent(task: string, agentId: string | undefined): string {
  const base = task.replace(/<!--\s*guardian:agente\s+[a-z0-9-]+\s*-->/g, '').trimEnd();
  return agentId ? `${base}\n\n<!-- guardian:agente ${agentId} -->` : base;
}

/**
 * Quién hace la tarea. Mientras escribes, Guardian sugiere un agente por reglas (sin gastar IA):
 * el asignado al proyecto, o el rol que piden las palabras y los archivos de la tarea. Si las
 * reglas dudan, «Preguntar a la IA» hace una llamada corta. Puedes elegir otro o ninguno.
 */
@Component({
  selector: 'app-agent-pick',
  imports: [AgentAvatar, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (agents().length || suggestion()) {
      <div class="pick" role="group" aria-label="Agente que hace la tarea">
        @if (chosen(); as a) {
          <app-agent-avatar [avatar]="a.avatar" [size]="22" />
        }
        <label class="small">
          <span class="sr">Agente</span>
          <select [value]="selected() ?? ''" (change)="choose($any($event.target).value)">
            <option value="">Sin agente (Guardian decide el alcance)</option>
            @for (a of agents(); track a.id) {
              <option [value]="a.id" [selected]="a.id === selected()">{{ a.name }}{{ a.assigned ? ' · asignado' : '' }}{{ a.id === suggestion()?.agentId ? ' · sugerido' : '' }}</option>
            }
          </select>
        </label>
        @if (suggestion(); as s) {
          <span class="why small" [title]="s.reason">
            @if (s.needsCreate) {
              Sugerido: {{ s.name }} — <a routerLink="/skills" [queryParams]="{ tab: 'agentes', crear: s.role }">crearlo</a>
            } @else if (s.agentId === selected()) {
              {{ s.source === 'ia' ? 'Sugerido por la IA' : s.source === 'asignado' ? 'Asignado al proyecto' : 'Sugerido' }}: {{ s.reason }}
            }
            @if (s.source === 'reglas' && s.confidence < 0.5 && !asked()) {
              <button type="button" class="link" [disabled]="loading()" (click)="askAi()">{{ loading() ? 'Consultando…' : 'Preguntar a la IA' }}</button>
            }
          </span>
        }
      </div>
    }
  `,
  styles: `
    .pick { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
    select { font-size: var(--font-sm); padding: var(--space-1) var(--space-2); border-radius: var(--radius-md); border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); max-width: 260px; }
    .why { color: var(--color-text-muted); max-width: 520px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .link { background: none; border: 0; padding: 0; margin-left: var(--space-2); color: var(--color-primary); cursor: pointer; font: inherit; text-decoration: underline; }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  `,
})
export class AgentPick {
  private readonly client = inject(GuardianClient);
  /** Texto de la tarea (para sugerir). */
  readonly task = input('');
  /** Agente elegido (undefined = ninguno). */
  readonly selected = model<string | undefined>(undefined);

  protected readonly agents = signal<AgentStatusDto[]>([]);
  protected readonly suggestion = signal<AgentSuggestionDto | undefined>(undefined);
  protected readonly loading = signal(false);
  protected readonly asked = signal(false);
  protected readonly chosen = computed(() => this.agents().find((a) => a.id === this.selected()));
  /** La persona eligió a mano: la sugerencia ya no cambia su elección. */
  private manual = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    effect(() => {
      this.client.projectVersion();
      untracked(() => void this.load());
    });
    effect(() => {
      const t = this.task().trim();
      untracked(() => {
        this.asked.set(false);
        if (this.timer) clearTimeout(this.timer);
        if (t.length < 12) {
          this.suggestion.set(undefined);
          return;
        }
        this.timer = setTimeout(() => void this.suggest(t, false), 700);
      });
    });
    inject(DestroyRef).onDestroy(() => this.timer && clearTimeout(this.timer));
  }

  private async load(): Promise<void> {
    try {
      this.agents.set((await this.client.agentsOverview()).agents);
    } catch {
      this.agents.set([]);
    }
  }

  private async suggest(task: string, ai: boolean): Promise<void> {
    try {
      const s = await this.client.agentSuggest({ task, ai });
      if (task !== this.task().trim()) return;
      this.suggestion.set(s);
      if (!this.manual && s.agentId) this.selected.set(s.agentId);
    } catch {
      /* la sugerencia es opcional */
    }
  }

  protected async askAi(): Promise<void> {
    this.loading.set(true);
    this.asked.set(true);
    try {
      await this.suggest(this.task().trim(), true);
    } finally {
      this.loading.set(false);
    }
  }

  protected choose(id: string): void {
    this.manual = true;
    this.selected.set(id || undefined);
  }

  /** Después de enviar: la siguiente tarea vuelve a sugerirse sola. */
  reset(): void {
    this.manual = false;
    this.selected.set(undefined);
    this.suggestion.set(undefined);
  }
}
