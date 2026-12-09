import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import type { AgentStatusDto, ChatMessageDto, PendingProposalDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Conversations } from '../core/conversations';
import { AgentAvatar } from './agent-avatar';
import { Icon } from './icon';
import { Markdown } from './markdown';
import { ProposalCard } from './proposal-card';

type Tab = 'charla' | 'actividad' | 'propuestas' | 'automatizaciones';

/** Estado visible de un agente: anillo, texto y si está trabajando ahora. */
export function agentState(a: AgentStatusDto): { tone: 'activo' | 'trabajando' | 'espera' | 'alerta' | 'quieto'; text: string } {
  const au = a.auto;
  const pend = a.activity?.pending.length ?? 0;
  if (au?.state === 'revisando') return { tone: 'trabajando', text: 'Revisando los archivos que cambiaron…' };
  if (au?.state === 'error' || au?.state === 'tope') return { tone: 'alerta', text: au.note ?? 'Detenido' };
  if (pend) return { tone: 'espera', text: `${pend} propuesta(s) esperan tu decisión` };
  if (a.activity?.chains.some((c) => c.status === 'active')) return { tone: 'trabajando', text: 'Trabajando en una automatización' };
  if (au?.enabled) return { tone: 'activo', text: au.note ?? 'En automático: mira cada minuto si cambió algo' };
  return { tone: 'quieto', text: a.assigned ? 'Modo manual: trabaja cuando se lo pides' : 'Sin asignar' };
}

/**
 * Los agentes del proyecto como burbujas junto a Guardian (vista de escritorio): el anillo dice si
 * están activos o trabajando, la insignia cuántas propuestas esperan tu decisión. Cada uno abre su
 * propia ventana con una conversación aparte, lo que avisó en la conversación del equipo, sus
 * propuestas y sus automatizaciones. Todo se lee de lo mismo que ve el chat: está sincronizado.
 */
@Component({
  selector: 'app-agent-dock',
  imports: [AgentAvatar, Icon, DatePipe, Markdown, ProposalCard, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (team().length) {
      <div class="heads" role="toolbar" aria-label="Agentes del proyecto">
        @for (a of team(); track a.id) {
          @let s = state(a);
          <button type="button" class="head ring--{{ s.tone }}" [class.is-open]="openId() === a.id" (click)="toggle(a.id)" [attr.aria-label]="a.name + ': ' + s.text" [attr.aria-pressed]="openId() === a.id">
            <app-agent-avatar [avatar]="a.avatar" [size]="40" />
            @if (a.activity?.pending?.length) { <span class="badge" aria-hidden="true">{{ a.activity!.pending.length }}</span> }
            @if (activeChains(a)) { <span class="bolt" aria-hidden="true"><app-icon name="bolt" [size]="10" /></span> }
            <span class="tip" role="tooltip"><strong>{{ a.name }}</strong><span>{{ s.text }}</span>@if (a.activity?.chains?.length) { <span>{{ a.activity!.chains.length }} automatización(es)</span> }</span>
          </button>
        }
      </div>
    }

    @if (current(); as a) {
      <section class="win" role="dialog" [attr.aria-label]="'Agente ' + a.name" [style.right]="offset()">
        <header class="win__head">
          <app-agent-avatar [avatar]="a.avatar" [size]="34" />
          <span class="win__title">
            <strong>{{ a.name }}</strong>
            <span class="muted small"><span class="dot dot--{{ state(a).tone }}"></span> {{ state(a).text }}</span>
          </span>
          <a class="icon-btn" [routerLink]="['/skills']" [queryParams]="{ tab: 'agentes' }" title="Configurar el agente" aria-label="Configurar el agente"><app-icon name="settings" [size]="15" /></a>
          <button type="button" class="icon-btn" (click)="openId.set(undefined)" aria-label="Cerrar"><app-icon name="x" [size]="15" /></button>
        </header>
        <nav class="tabs" role="tablist">
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'charla'" [class.is-on]="tab() === 'charla'" (click)="tab.set('charla')">Conversación</button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'actividad'" [class.is-on]="tab() === 'actividad'" (click)="tab.set('actividad')">Equipo</button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'propuestas'" [class.is-on]="tab() === 'propuestas'" (click)="tab.set('propuestas')">Propuestas @if (a.activity?.pending?.length) { <span class="n">{{ a.activity!.pending.length }}</span> }</button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'automatizaciones'" [class.is-on]="tab() === 'automatizaciones'" (click)="tab.set('automatizaciones')">Automatización @if (a.activity?.chains?.length) { <span class="n">{{ a.activity!.chains.length }}</span> }</button>
        </nav>

        <div class="win__body">
          @switch (tab()) {
            @case ('charla') {
              <p class="muted small">Conversación aparte con {{ a.name }}: responde desde su rol y su alcance. No mezcla la del equipo.</p>
              @for (m of direct(); track $index) {
                <div class="msg" [class.msg--me]="m.role === 'user'">
                  @if (m.role === 'assistant') { <app-agent-avatar [avatar]="a.avatar" [size]="22" /> }
                  <div class="msg__body">@if (m.role === 'user') { {{ m.content }} } @else { <app-md [text]="m.content" /> }</div>
                </div>
              } @empty {
                <p class="muted small">Pregúntale algo o pídele un cambio. Lo que proponga pasa por Guardian y espera tu aprobación.</p>
              }
              @if (sending()) { <p class="muted small">{{ a.name }} está pensando…</p> }
            }
            @case ('actividad') {
              <p class="muted small">Lo que {{ a.name }} avisó en la conversación del equipo (la misma que ves en el chat y en el teléfono).</p>
              @for (m of teamMsgs(); track $index) {
                <article class="note">
                  <span class="muted small">{{ m.at | date: 'd MMM HH:mm' }}</span>
                  <app-md [text]="m.content" />
                  @if (m.task?.taskId) { <a class="link small" [routerLink]="['/propuestas', m.task!.taskId]">Revisar propuesta · {{ m.task!.status }}</a> }
                </article>
              } @empty { <p class="muted small">Aún no ha avisado nada.</p> }
            }
            @case ('propuestas') {
              @for (p of proposals(); track p.taskId) {
                <app-proposal-card [proposal]="p" [compact]="true" (decided)="refresh()" />
              } @empty { <p class="muted small">No tiene propuestas esperando tu decisión.</p> }
            }
            @case ('automatizaciones') {
              @for (c of a.activity?.chains ?? []; track c.id) {
                <a class="chain" [routerLink]="['/automatizacion']" [queryParams]="{ id: c.id }">
                  <span class="chain__top"><strong>{{ c.title }}</strong><span class="tag tag--{{ c.status }}">{{ c.status === 'active' ? 'activa' : c.status === 'paused' ? 'en pausa' : c.status }}</span></span>
                  <span class="bar" [attr.aria-label]="c.done + ' de ' + c.total + ' pasos'"><span [style.width.%]="c.total ? (c.done / c.total) * 100 : 0"></span></span>
                  <span class="muted small">{{ c.done }}/{{ c.total }} pasos{{ c.current ? ' · ahora: ' + c.current : '' }}</span>
                </a>
              } @empty { <p class="muted small">No tiene automatizaciones en curso.</p> }
            }
          }
        </div>

        @if (tab() === 'charla') {
          <form class="composer" (submit)="$event.preventDefault(); send()">
            <textarea rows="2" [value]="draft()" (input)="draft.set($any($event.target).value)" (keydown.enter)="onEnter($event)" [placeholder]="'Escribe a ' + a.name + '…'" [attr.aria-label]="'Mensaje para ' + a.name"></textarea>
            <button type="submit" class="btn btn-primary" [disabled]="sending() || !draft().trim()">Enviar</button>
          </form>
          @if (error()) { <p class="err small">{{ error() }}</p> }
        }
      </section>
    }
  `,
  styles: `
    :host { position: fixed; right: 96px; bottom: 24px; z-index: 60; pointer-events: none; }
    :host > * { pointer-events: auto; }
    @media (max-width: 760px) { :host { display: none; } }
    .heads { display: flex; gap: var(--space-2); align-items: center; height: 64px; }
    .head { position: relative; display: grid; place-items: center; width: 52px; height: 52px; padding: 0; border-radius: var(--radius-full); border: 3px solid var(--color-border); background: var(--color-surface); cursor: pointer; box-shadow: 0 6px 16px var(--color-shadow-soft); transition: transform var(--dur-fast) var(--ease-standard); }
    .head:hover, .head.is-open { transform: translateY(-3px); }
    .head:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .ring--activo { border-color: var(--color-success); }
    .ring--trabajando { border-color: var(--color-success); animation: ring 1.4s var(--ease-standard) infinite; }
    .ring--espera { border-color: var(--color-warning); }
    .ring--alerta { border-color: var(--color-danger); }
    .ring--quieto { border-color: var(--color-border); }
    @keyframes ring { 0%, 100% { box-shadow: 0 0 0 0 var(--color-success-soft); } 50% { box-shadow: 0 0 0 8px var(--color-success-soft); } }
    @media (prefers-reduced-motion: reduce) { .ring--trabajando { animation: none; } .head { transition: none; } }
    .badge { position: absolute; top: -4px; right: -4px; min-width: 20px; height: 20px; padding: 0 var(--space-1); display: grid; place-items: center; border-radius: var(--radius-full); background: var(--color-warning); color: var(--color-ink); font-size: var(--font-xs); font-weight: 700; box-shadow: 0 0 0 2px var(--color-surface); }
    .bolt { position: absolute; bottom: -3px; right: -3px; width: 18px; height: 18px; display: grid; place-items: center; border-radius: var(--radius-full); background: var(--color-primary); color: var(--color-primary-contrast); box-shadow: 0 0 0 2px var(--color-surface); }
    .tip { position: absolute; bottom: calc(100% + 10px); left: 50%; transform: translateX(-50%); display: none; gap: 2px; min-width: 200px; max-width: 260px; padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--color-surface); border: 1px solid var(--color-border); box-shadow: 0 8px 24px var(--color-shadow-soft); color: var(--color-text); font-size: var(--font-xs); text-align: left; }
    .head:hover .tip, .head:focus-visible .tip { display: grid; }
    .head.is-open .tip { display: none; }
    .win { position: fixed; bottom: 100px; width: 430px; max-height: min(620px, calc(100vh - 140px)); display: grid; grid-template-rows: auto auto minmax(0, 1fr) auto auto; border-radius: var(--radius-lg); border: 1px solid var(--color-border); background: var(--color-surface); box-shadow: 0 18px 48px var(--color-shadow-soft); overflow: hidden; }
    .win__head { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-3); border-bottom: 1px solid var(--color-border); }
    .win__title { flex: 1; display: grid; min-width: 0; }
    .win__title .small { display: flex; align-items: center; gap: var(--space-1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .icon-btn { display: grid; place-items: center; width: 30px; height: 30px; border: 0; border-radius: var(--radius-sm); background: none; color: var(--color-text-muted); cursor: pointer; }
    .icon-btn:hover { background: var(--color-surface-alt); color: var(--color-text); }
    .dot { width: 8px; height: 8px; border-radius: var(--radius-full); flex: none; background: var(--color-border); }
    .dot--activo, .dot--trabajando { background: var(--color-success); }
    .dot--espera { background: var(--color-warning); }
    .dot--alerta { background: var(--color-danger); }
    .tabs { display: flex; gap: var(--space-1); padding: var(--space-2) var(--space-3) 0; border-bottom: 1px solid var(--color-border); overflow-x: auto; }
    .tabs button { padding: var(--space-2) var(--space-1); border: 0; border-bottom: 2px solid transparent; background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); font-weight: 600; cursor: pointer; white-space: nowrap; }
    .tabs button.is-on { color: var(--color-primary); border-bottom-color: var(--color-primary); }
    .n { margin-left: 2px; padding: 0 var(--space-1); border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .win__body { overflow: auto; padding: var(--space-3); display: grid; align-content: start; gap: var(--space-2); }
    .win__body p { margin: 0; }
    .small { font-size: var(--font-xs); }
    .muted { color: var(--color-text-muted); }
    .msg { display: flex; gap: var(--space-2); align-items: flex-start; }
    .msg__body { flex: 0 1 auto; max-width: 85%; overflow-wrap: anywhere; padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-alt); font-size: var(--font-sm); }
    .msg:not(.msg--me) .msg__body { flex: 1 1 auto; min-width: 0; }
    .msg--me { justify-content: flex-end; }
    .msg--me .msg__body { background: var(--color-primary-soft); }
    .note { display: grid; gap: var(--space-1); padding: var(--space-2) var(--space-3); border-left: 3px solid var(--color-primary); background: var(--color-surface-alt); border-radius: var(--radius-sm); font-size: var(--font-sm); }
    .link { color: var(--color-primary); text-decoration: none; }
    .chain { display: grid; gap: var(--space-1); padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); color: var(--color-text); text-decoration: none; font-size: var(--font-sm); }
    .chain:hover { border-color: var(--color-primary); }
    .chain__top { display: flex; justify-content: space-between; gap: var(--space-2); }
    .tag { font-size: var(--font-xs); padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); white-space: nowrap; }
    .tag--active { background: var(--color-success-soft); color: var(--color-success); }
    .tag--paused { background: var(--color-warning-soft); color: var(--color-warning); }
    .bar { height: 6px; border-radius: var(--radius-full); background: var(--color-surface-alt); overflow: hidden; }
    .bar span { display: block; height: 100%; background: var(--color-primary); }
    .composer { display: flex; gap: var(--space-2); align-items: flex-end; padding: var(--space-2) var(--space-3); border-top: 1px solid var(--color-border); }
    .composer textarea { flex: 1; resize: none; padding: var(--space-2); border-radius: var(--radius-sm); border: 1px solid var(--color-border); background: var(--color-surface-alt); color: var(--color-text); font: inherit; font-size: var(--font-sm); }
    .err { margin: 0; padding: 0 var(--space-3) var(--space-2); color: var(--color-danger); }
  `,
})
export class AgentDock {
  private readonly client = inject(GuardianClient);
  private readonly conversations = inject(Conversations);
  /** ¿Está abierto el chat principal? (la ventana del agente se corre a su izquierda). */
  readonly chatOpen = input(false);
  readonly chatWide = input(false);

  protected readonly agents = signal<AgentStatusDto[]>([]);
  protected readonly team = computed(() => this.agents().filter((a) => a.assigned));
  protected readonly openId = signal<string | undefined>(undefined);
  protected readonly current = computed(() => this.team().find((a) => a.id === this.openId()));
  protected readonly tab = signal<Tab>('charla');
  protected readonly direct = signal<ChatMessageDto[]>([]);
  protected readonly teamMsgs = signal<ChatMessageDto[]>([]);
  protected readonly proposals = signal<PendingProposalDto[]>([]);
  protected readonly draft = signal('');
  protected readonly sending = signal(false);
  protected readonly error = signal('');
  protected readonly offset = computed(() => (this.chatOpen() ? (this.chatWide() ? 'calc(min(760px, 100vw - 48px) + 40px)' : '480px') : '24px'));
  protected readonly state = agentState;

  constructor() {
    effect(() => {
      this.client.projectVersion();
      this.conversations.version();
      untracked(() => void this.refresh());
    });
    effect(() => {
      this.openId();
      this.tab();
      untracked(() => void this.loadWindow());
    });
    // La conversación se mantiene al final, como un chat.
    effect(() => {
      this.direct();
      this.sending();
      queueMicrotask(() => {
        const el = document.querySelector('app-agent-dock .win__body');
        if (el && this.tab() === 'charla') el.scrollTop = el.scrollHeight;
      });
    });
    // Mientras haya equipo, se mantiene al día (solo lee archivos de Guardian; sin IA).
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && this.team().length) void this.refresh();
    }, 15_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected activeChains(a: AgentStatusDto): number {
    return a.activity?.chains.filter((c) => c.status === 'active').length ?? 0;
  }

  protected toggle(id: string): void {
    if (this.openId() === id) return this.openId.set(undefined);
    this.openId.set(id);
    const a = this.team().find((x) => x.id === id);
    this.tab.set(a?.activity?.pending.length ? 'propuestas' : 'charla');
  }

  async refresh(): Promise<void> {
    try {
      this.agents.set((await this.client.agentsOverview()).agents);
      await this.loadWindow();
    } catch {
      /* sin proyecto o sin agentes */
    }
  }

  private async loadWindow(): Promise<void> {
    const a = this.current();
    if (!a) return;
    try {
      if (this.tab() === 'charla') this.direct.set(a.activity?.direct ? (await this.client.chatGet(a.activity.direct)).messages : []);
      if (this.tab() === 'actividad') this.teamMsgs.set(a.activity?.team ? (await this.client.chatGet(a.activity.team)).messages.filter((m) => m.agent?.id === a.id).reverse() : []);
      if (this.tab() === 'propuestas') {
        const ids = new Set(a.activity?.pending.map((p) => p.taskId) ?? []);
        this.proposals.set((await this.client.listPending()).filter((p) => ids.has(p.taskId)));
      }
    } catch {
      /* se reintenta en la siguiente vuelta */
    }
  }

  protected onEnter(e: Event): void {
    if ((e as KeyboardEvent).shiftKey) return;
    e.preventDefault();
    void this.send();
  }

  protected async send(): Promise<void> {
    const a = this.current();
    const text = this.draft().trim();
    if (!a || !text || this.sending()) return;
    this.sending.set(true);
    this.error.set('');
    this.direct.update((m) => [...m, { role: 'user', content: text, at: new Date().toISOString() } as ChatMessageDto]);
    this.draft.set('');
    try {
      const r = await this.client.chatSend({ text, ...(a.activity?.direct ? { sessionId: a.activity.direct } : { agentId: a.id }) });
      this.direct.set(r.session.messages);
      await this.refresh();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.sending.set(false);
    }
  }
}
