import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, OnDestroy, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs';
import type { AgentStatusDto, ChatContextDto, ChatListItemDto, ChatMessageDto, ChatSessionDto, PendingProposalDto } from '@guardian/contracts';
import { Attention } from '../core/attention';
import { AttentionAlerts } from './attention-alerts';
import { GuardianClient } from '../core/guardian-client';
import { WorkContext } from '../core/work-context';
import { Icon } from './icon';
import { PipelineStatus } from './pipeline-status';
import { Markdown } from './markdown';
import { Mascot } from './mascot';
import { MascotMoodService } from '../core/mascot-mood';
import { TerminalSession } from '../core/terminal-session';
import { ProposalCard } from './proposal-card';
import { Conversations } from '../core/conversations';
import { TaskAlreadyDone, TaskInProgress, TaskRunner } from '../core/task-runner';
import { AgentAvatar } from './agent-avatar';
import { AgentDock } from './agent-dock';
import { agentState } from './agent-state';
import { AgentBusy } from '../core/agent-busy';
import { AgentWindows } from '../core/agent-windows';
import { AgentPick, withAgent } from './agent-pick';
import { RouterLink } from '@angular/router';

interface PendingImage {
  name: string;
  mediaType: string;
  base64: string;
  url: string;
}

interface Part {
  kind: 'text' | 'code';
  text: string;
  lang?: string;
  /** Índice del bloque de código (para cruzarlo con la revisión de Guardian). */
  block?: number;
}

interface ApplyState {
  status: 'running' | 'ok' | 'bad' | 'error';
  taskId?: string;
  detail?: string;
  /** No se pudo aplicar tal cual: ofrecer que la IA lo integre. */
  integrate?: () => void;
}

/** Reconocimiento de voz del navegador (Chrome/Edge/Safari). En Electron no siempre existe. */
type SpeechCtor = new () => {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
};

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGE = 5_000_000;
const ROUTE_LABEL: Record<string, string> = {
  inicio: 'Inicio', propuestas: 'Propuestas', nueva: 'Conversación y tareas', auditoria: 'Auditoría', pentest: 'Pen testing', historial: 'Historial', archivos: 'Archivos',
  adecuacion: 'Adecuación', seguridad: 'Seguridad', ajustes: 'Ajustes', ejecutar: 'Ejecutar', estudio: 'Estudio',
};

/**
 * Burbuja de chat de desarrollo: conversación continua con la IA (misma sesión,
 * como en la terminal), con el contexto de la pantalla y las reglas de Guardian.
 * Acepta imágenes (adjuntar, pegar, arrastrar) y dictado por voz.
 */
@Component({
  selector: 'app-chat-bubble',
  imports: [AttentionAlerts, Icon, DatePipe, NgTemplateOutlet, ProposalCard, Mascot, Markdown, PipelineStatus, RouterLink, AgentAvatar, AgentPick, AgentDock],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.is-page]': 'page()' },
  template: `
    @if (!page() && client.isDesktop) { <app-agent-dock [chatOpen]="open()" [chatWide]="wide()" /> }
    @if (!open() && !page()) {
      <button type="button" class="fab" [class.fab--alert]="attention.count()" (click)="fabMascot.bark(); openSoon()" [attr.aria-label]="attention.count() ? 'Abrir el chat: ' + attention.count() + ' cosa(s) para revisar' : 'Abrir el chat con la IA'" title="Chat con la IA (⌘J)">
        <app-mascot #fabMascot [size]="56" [mood]="mood.mood()" [attention]="mood.needsYou()" />
        @if (attention.count()) { <span class="fab__badge" aria-hidden="true">{{ attention.count() }}</span> }
      </button>
    } @else {
      @if (docked() && !page()) { <div class="dock-grip" (pointerdown)="startResize($event)" title="Arrastra para cambiar el ancho" aria-hidden="true"></div> }
      <section class="panel" [class.panel--wide]="wide() && !docked()" [class.panel--page]="page()" [class.panel--docked]="docked() && !page()" [style.width.px]="docked() && !page() ? dockWidth() : null" role="dialog" aria-label="Chat con la IA" (dragover)="$event.preventDefault()" (drop)="onDrop($event)">
        <header class="head">
          <button type="button" class="avatar-btn" (click)="headMascot.bark()" title="Guardian" aria-label="Guardian (ladra)"><app-mascot #headMascot [size]="34" [mood]="mood.mood()" [attention]="mood.needsYou()" /></button>
          <span class="head__title">
            <strong>{{ session()?.title ?? 'Nueva conversación' }}</strong>
            <span class="muted">{{ client.project().name ?? 'Sin proyecto' }} · {{ session()?.providerSession ? 'sesión de Claude Code activa' : 'reglas de Guardian' }}</span>
          </span>
          <button type="button" class="icon-btn" (click)="toggleProposals()" [class.is-on]="showProposals()" title="Propuestas pendientes" aria-label="Propuestas pendientes">
            <app-icon name="inbox" [size]="16" />
            @if (proposals().length) { <span class="dot-count">{{ proposals().length }}</span> }
          </button>
          <button type="button" class="icon-btn" (click)="showHistory.set(!showHistory())" [class.is-on]="showHistory()" title="Conversaciones" aria-label="Conversaciones"><app-icon name="history" [size]="16" /></button>
          <button type="button" class="icon-btn" (click)="newChat()" title="Nueva conversación" aria-label="Nueva conversación"><app-icon name="plus" [size]="16" /></button>
          @if (!page()) {
            @if (client.isDesktop) {
              <button type="button" class="icon-btn" (click)="detach()" title="Abrir el chat en su propia ventana" aria-label="Abrir el chat en su propia ventana"><app-icon name="detach" [size]="16" /></button>
            }
            <button type="button" class="icon-btn" [class.is-on]="docked()" (click)="setDocked(!docked())" [title]="docked() ? 'Volver a flotar' : 'Acoplar a la derecha (como un panel)'" [attr.aria-label]="docked() ? 'Volver a flotar' : 'Acoplar a la derecha'"><app-icon name="sidebar" [size]="16" /></button>
            @if (!docked()) { <button type="button" class="icon-btn" (click)="wide.set(!wide())" [title]="wide() ? 'Reducir' : 'Ampliar'" [attr.aria-label]="wide() ? 'Reducir' : 'Ampliar'"><app-icon name="expand" [size]="16" /></button> }
            <button type="button" class="icon-btn" (click)="toggle()" title="Cerrar" aria-label="Cerrar chat"><app-icon name="x" [size]="16" /></button>
          }
        </header>

        <app-pipeline-status />
        @if (aiTerm(); as t) {
          <section class="team" aria-label="Quién participa en esta conversación">
            <p class="team__row">
              <span class="team__who"><span class="team__dot team__dot--live" aria-hidden="true"></span><strong>{{ t.tool }}</strong> en la terminal</span>
              <button type="button" class="team__files" [attr.aria-expanded]="termFilesOpen()" (click)="termFilesOpen.set(!termFilesOpen())">{{ t.files }} archivo(s) cambiado(s)</button>
              <button type="button" class="team__talk" [class.is-on]="mode() === 'terminal'" (click)="mode.set(mode() === 'terminal' ? 'preguntar' : 'terminal')">{{ mode() === 'terminal' ? 'Hablando con ' + t.tool : 'Hablarle' }}</button>
            </p>
            <p class="team__also muted">En el hilo: tú, Guardian IA y {{ t.tool }}. Lo que le escribas aquí o desde el teléfono queda en esta conversación y en la auditoría.</p>
            @if (termFilesOpen()) {
              <ul class="team__list">
                @for (p of t.paths; track p) { <li><button type="button" (click)="openPath(p)">{{ p }}</button></li> } @empty { <li class="muted">Aún no cambió archivos.</li> }
                @if (t.files > t.paths.length) { <li class="muted">y {{ t.files - t.paths.length }} más (todos en el historial)</li> }
              </ul>
            }
            @if (mode() === 'terminal') {
              <pre class="team__screen" data-no-i18n aria-label="Lo que se ve ahora en la terminal">{{ termScreen() }}</pre>
            }
          </section>
        }

        <app-attention-alerts (review)="reviewAlert($event)" (more)="toggleProposals()" />

        @if (team().length) {
          <div class="team" role="group" aria-label="Agentes asignados a este proyecto">
            <span class="team__label">Equipo</span>
            @for (a of team(); track a.id) {
              <button type="button" class="team__chip" [class.is-on]="teamOpen() === a.id || agentWindows.openId() === a.id" (click)="openTeam(a.id)" [attr.aria-expanded]="teamOpen() === a.id || agentWindows.openId() === a.id" [attr.aria-label]="a.name + ': ' + teamState(a).text">
                @let ts = teamState(a);
                <span class="team__face tone--{{ ts.tone }}"><app-agent-avatar [avatar]="a.avatar" [size]="22" [mood]="ts.mood" [badge]="false" /></span> {{ a.name }}
                @if (a.auto?.enabled || ts.tone === 'trabajando') { <span class="team__dot" [class.is-busy]="ts.tone === 'trabajando'" [title]="ts.text"></span> }
                @if (a.activity?.pending?.length) { <span class="team__count" [title]="ts.text">{{ a.activity!.pending.length }}</span> }
              </button>
            }
          </div>
          @if (teamAgent(); as a) {
            <div class="team__card" role="region" [attr.aria-label]="a.name">
              <app-agent-avatar [avatar]="a.avatar" [size]="40" [label]="a.name" [mood]="teamState(a).mood" />
              <div>
                <p><strong>{{ a.name }}</strong> <span class="muted">· {{ AGENT_MODE[a.mode] }}</span></p>
                <p class="muted">{{ a.mission }}</p>
                @if (a.auto?.enabled) { <p><strong>En automático</strong> <span class="muted">· {{ a.auto!.note ?? 'mira cada minuto si cambió algo (sin IA) y revisa solo lo que cambió' }}</span></p> }
                <p class="muted">Alcance: {{ a.scopeFiles }} archivo(s) · Hoy US$ {{ a.spentTodayUsd.toFixed(2) }}{{ a.budgetUsd !== undefined ? ' de ' + a.budgetUsd.toFixed(2) : '' }}{{ a.lastReview ? ' · Última revisión: ' + a.lastReview.findings + ' hallazgo(s)' : '' }}</p>
                <p class="team__acts">
                  <button type="button" class="act" (click)="askAgent(a)">Pedirle una tarea</button>
                  @if (!page()) { <a class="act" routerLink="/skills" [queryParams]="{ tab: 'agentes' }">Ver en Agentes</a> }
                </p>
              </div>
            </div>
          }
        }

        @if (showProposals()) {
          <div class="props">
            <p class="props__title">Propuestas esperando tu decisión</p>
            @for (g of proposalGroups(); track g.key) {
              <section class="pgroup" [attr.aria-label]="g.label">
                <header class="pgroup__head">
                  @if (g.agent; as ag) { <app-agent-avatar [avatar]="ag.avatar" [size]="24" [label]="ag.name" /> } @else { <app-icon name="user" [size]="14" /> }
                  <strong>{{ g.label }}</strong>
                  <span class="mini">{{ g.items.length }}</span>
                </header>
                @for (p of g.items; track p.taskId) {
                  <app-proposal-card [proposal]="p" [compact]="true" (decided)="refreshProposals(1500)" />
                }
              </section>
            } @empty { <p class="muted pad">No hay propuestas pendientes.</p> }
          </div>
        }
        @if (showHistory()) {
          <ul class="history" role="list">
            @for (c of chats(); track c.id) {
              <li><button type="button" class="history__item" [class.is-active]="c.id === session()?.id" (click)="load(c.id)">
                <span>{{ c.title }}</span><span class="muted">{{ c.updatedAt | date: 'd MMM, HH:mm' }} · {{ c.messages }} msj.</span>
              </button></li>
            } @empty { <li class="muted pad">Todavía no hay conversaciones.</li> }
          </ul>
        }

        <div class="messages" #scroller aria-live="polite">
          @if (!messages().length) {
            <div class="hello">
              <button type="button" class="avatar-btn" (click)="helloMascot.bark()" aria-label="Guardian (ladra)"><app-mascot #helloMascot [size]="88" [glow]="true" /></button>
              <p><strong>¿En qué trabajamos?</strong></p>
              <p class="muted">Pregunta sobre lo que tienes en pantalla. Conozco tus reglas de negocio, seguridad y diseño. Para cambiar código preparo el encargo y Guardian lo valida.</p>
              <div class="suggest">
                @for (s of suggestions(); track s) { <button type="button" (click)="draft.set(s)">{{ s }}</button> }
              </div>
            </div>
          }
          @if (earlier()) {
            <button type="button" class="earlier" (click)="showEarlier.set(true)">{{ earlier() }} mensaje(s) de días anteriores · Ver</button>
          } @else if (showEarlier() && allMessages().length) {
            <button type="button" class="earlier" (click)="showEarlier.set(false)">Mostrar solo lo de hoy</button>
          }
          @for (m of messages(); track $index) {
            @if (m.task; as t) {
              @let by = m.role === 'assistant' ? (m.agent ?? agentOfTask($index)) : undefined;
              <article class="msg msg--task" [class.msg--me]="m.role === 'user'" [class.msg--agent]="by">
                @if (by) { <span class="agent-tag"><app-agent-avatar [avatar]="by.avatar" [size]="26" [label]="by.name" /> <strong>{{ by.name }}</strong></span> }
                @if (m.role === 'user') {
                  <span class="task-tag"><app-icon name="spark" [size]="11" /> Tarea</span>
                  <div class="bubble"><p class="text task-text">{{ display(m) }}</p></div>
                } @else {
                  <div class="task-card" [class.task-card--ok]="t.status === 'propuesta' || t.status === 'aplicada'" [class.task-card--bad]="t.status === 'rechazada' || t.status === 'error'">
                    <app-icon [name]="t.status === 'enviada' ? 'spark' : t.status === 'propuesta' || t.status === 'aplicada' ? 'check' : 'alert'" [size]="14" />
                    <span class="task-card__body">
                      <strong>{{ TASK_LABEL[t.status] }}</strong>
                      @if (t.status === 'enviada' && liveJob(t.jobId); as lj) { <span class="muted">{{ lj.status === 'queued' ? 'En cola' + (lj.position ? ' · puesto ' + lj.position : '') : 'La IA trabaja…' }}</span> }
                      @if (by && t.title) { <span>{{ t.title }}</span> }
                      <span class="muted">{{ m.content }}</span>
                      @if (t.detail && t.status !== 'propuesta') { <span class="muted">{{ t.detail }}</span> }
                    </span>
                    <span class="task-card__acts">
                      @if (t.status === 'enviada' && t.jobId) { <a class="act" [routerLink]="['/nueva']" [queryParams]="{ trabajo: t.jobId }">Ver progreso</a> }
                      @if (t.status === 'propuesta' && t.taskId) { <a class="act act--primary" [routerLink]="['/propuestas', t.taskId]">Revisar propuesta</a> }
                      @if ((t.status === 'rechazada' || t.status === 'error') && taskTextBefore($index); as again) { <button type="button" class="act" (click)="retryTask(again)">Ajustar y reintentar</button> }
                    </span>
                  </div>
                }
              </article>
            } @else if (m.agent; as ag) {
              <article class="msg msg--agent">
                <span class="agent-tag"><app-agent-avatar [avatar]="ag.avatar" [size]="26" [label]="ag.name" /> <strong>{{ ag.name }}</strong></span>
                <div class="bubble"><p class="text">{{ m.content }}</p></div>
              </article>
            } @else {
            <article class="msg" [class.msg--me]="m.role === 'user'">
              @if (m.terminal; as tm) {
                <span class="task-tag term-tag" [class.term-tag--bad]="tm.findings && m.role === 'assistant'"><app-icon name="terminal" [size]="11" /> Terminal · {{ tm.tool }}</span>
              }
              @if (m.role === 'user' && m.context && (m.context.file || m.context.endpoint)) {
                <span class="msg__ctx">{{ m.context.file }}{{ m.context.line ? ':' + m.context.line : '' }} {{ m.context.endpoint }}</span>
              }
              @for (img of localImages()[$index] ?? []; track img) { <img class="msg__img" [src]="img" alt="Imagen adjunta" /> }
              @if (!localImages()[$index]) { @for (img of m.images ?? []; track img.file) { <span class="chip"><app-icon name="image" [size]="12" /> {{ img.name }}</span> } }
              <div class="bubble">
                @for (p of parts(display(m)); track $index) {
                  @if (p.kind === 'code') {
                    @let rv = blockReview(m, p.block!);
                    <div class="codebox" [class.codebox--bad]="rv?.violations?.length">
                      <pre class="code">{{ p.text }}</pre>
                      @if (m.role === 'assistant') {
                        <div class="codebox__bar">
                          @if (rv) {
                            <span class="mini" [class.mini--ok]="!rv.violations.length" [class.mini--bad]="rv.violations.length">
                              <app-icon [name]="rv.violations.length ? 'alert' : 'shield'" [size]="11" /> {{ rv.violations.length ? rv.violations.length + ' problema(s)' : 'Cumple' }}
                            </span>
                            @if (rv.file) { <span class="mini mono">{{ rv.file }}</span> }
                          }
                          <span class="spacer"></span>
                          <button type="button" class="act" (click)="copy(p.text)"><app-icon name="copy" [size]="11" /> Copiar</button>
                          @if (isShell(p.lang) && client.isDesktop) {
                            <button type="button" class="act" (click)="toTerminal(p.text)" title="Lo deja escrito en la terminal del IDE; Guardian lo revisa y te pide permiso al ejecutarlo"><app-icon name="terminal" [size]="11" /> Llevar a la terminal</button>
                          }
                          @if (rv && !rv.violations.length) {
                            @if (isDirect(p.text)) {
                              <button type="button" class="act act--primary" [disabled]="apply()[key(-1, m, p.block)]?.status === 'running'" (click)="applyCode(m, $index, p)"
                                title="Guardian convierte este bloque en una propuesta SIN volver a llamar a la IA: lo valida y espera tu aprobación"><app-icon name="check" [size]="11" /> Aplicar tal cual</button>
                            } @else {
                              <button type="button" class="act" [disabled]="apply()[key(-1, m, p.block)]?.status === 'running'" (click)="integrate(m, p)"
                                title="Es un fragmento: aplicarlo tal cual borraría el resto del archivo. La IA lo integra en el archivo y Guardian valida el resultado"><app-icon name="spark" [size]="11" /> Pedir a la IA que lo integre</button>
                            }
                          }
                        </div>
                        @for (v of rv?.violations ?? []; track $index) { <p class="viol">[{{ v.code }}] {{ v.message }}</p> }
                        @if (apply()[key(-1, m, p.block)]; as st) { <ng-container [ngTemplateOutlet]="applyTpl" [ngTemplateOutletContext]="{ $implicit: st }" /> }
                      }
                    </div>
                  } @else { @if (m.role === 'assistant') { <app-md [text]="p.text" [unknown]="m.review?.unknown ?? []" /> } @else { <p class="text">{{ p.text }}</p> } }
                }
              </div>
              @if (m.role === 'assistant') {
                @if (m.review; as r) {
                  <details class="review" [class.review--bad]="!r.ok">
                    <summary>
                      <span class="review__state"><app-icon [name]="r.ok ? 'shield' : 'alert'" [size]="12" /> Chequeo de Guardian: {{ r.ok ? 'cumple' : 'revisar' }}</span>
                      @if (r.checks?.length) { <span class="mini">{{ passed(r) }}/{{ r.checks!.length }}</span> }
                      @if (r.corrected) { <span class="mini" title="La primera respuesta no cumplía y la IA la corrigió">corregida</span> }
                      @for (c of r.missing; track c) { <span class="mini mini--warn" title="Guardian lo detectó en el código pero la IA no lo citó">{{ c }}?</span> }
                    </summary>
                    <ul class="checks">
                      @for (c of r.checks ?? []; track c.id) {
                        <li [class.is-bad]="!c.ok"><app-icon [name]="c.ok ? 'check' : 'alert'" [size]="12" /><span>{{ c.label }}@if (c.detail) { <span class="muted"> · {{ c.detail }}</span> }</span></li>
                      }
                      @for (s of r.structure ?? []; track s) { <li class="is-bad"><app-icon name="alert" [size]="12" /><span>{{ s }}</span></li> }
                    </ul>
                  </details>
                }
                <div class="msg__actions">
                  @if (taskOf(m.content); as task) {
                    <button type="button" class="act act--primary" [disabled]="apply()[msgKey(m)]?.status === 'running'" (click)="applyTask(m, task)"><app-icon name="check" [size]="12" /> Aplicar con Guardian</button>
                    <button type="button" class="act" (click)="toTask(task)"><app-icon name="arrow" [size]="12" /> Editar como tarea</button>
                  }
                  <button type="button" class="act" (click)="copy(m.content)"><app-icon name="copy" [size]="12" /> Copiar</button>
                </div>
                @if (apply()[msgKey(m)]; as st) { <ng-container [ngTemplateOutlet]="applyTpl" [ngTemplateOutletContext]="{ $implicit: st }" /> }
              }
            </article>
            }
          }
          @if (busy()) { <div class="typing" aria-label="La IA está respondiendo"><span></span><span></span><span></span></div> }
          @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
        </div>

        <footer class="composer">
          @if (!page()) {
          <div class="ctx">
            <label class="ctx__toggle"><input type="checkbox" [checked]="withContext()" (change)="withContext.set(!withContext())" /> Contexto</label>
            @if (withContext()) {
              <span class="chip">{{ routeLabel() }}</span>
              @if (ctx().file) { <span class="chip chip--file" [title]="ctx().file!">{{ fileName(ctx().file!) }}{{ ctx().line ? ':' + ctx().line : '' }}</span> }
              @if (ctx().endpoint) { <span class="chip chip--ep">{{ ctx().endpoint }}</span> }
            }
          </div>
          }
          @if (pending().length) {
            <div class="thumbs">
              @for (p of pending(); track p.url) {
                <span class="thumb"><img [src]="p.url" [alt]="p.name" /><button type="button" aria-label="Quitar imagen" (click)="removeImage(p)"><app-icon name="x" [size]="10" /></button></span>
              }
            </div>
          }
          @if (voiceTip()) { <p class="tip">{{ voiceTip() }}</p> }
          <div class="modes" role="radiogroup" aria-label="Qué quieres hacer">
            <button type="button" role="radio" class="mode" [class.is-on]="mode() === 'preguntar'" [attr.aria-checked]="mode() === 'preguntar'" (click)="mode.set('preguntar')" title="Conversa con la IA: no cambia archivos">Preguntar</button>
            <button type="button" role="radio" class="mode" [class.is-on]="mode() === 'cambio'" [attr.aria-checked]="mode() === 'cambio'" (click)="mode.set('cambio')" title="La IA prepara el cambio y Guardian lo valida antes de mostrártelo">Pedir un cambio</button>
            @if (aiTerm(); as t) {
              <button type="button" role="radio" class="mode" [class.is-on]="mode() === 'terminal'" [attr.aria-checked]="mode() === 'terminal'" (click)="mode.set('terminal')" [title]="'Escríbele a ' + t.tool + ' que trabaja en la terminal'">{{ t.tool }} · terminal</button>
            }
          </div>
          @if (mode() === 'cambio') {
            <app-agent-pick class="agent-pick" [task]="draft()" [(selected)]="agentId" />
          }
          @if (busyElsewhere(); as b) {
            <p class="tip" role="status">{{ b.text }}
              @if (b.taskId) { <a class="act" [routerLink]="['/propuestas', b.taskId]">Ver la propuesta</a> }
              <button type="button" class="act" (click)="busyElsewhere.set(undefined); sendAnyway()">Enviar igual</button>
            </p>
          }
          @if (doneBefore(); as d) {
            <p class="tip" role="status">Esta tarea ya se aplicó ({{ d.at?.slice(0, 10) }}) y sus archivos no cambiaron: no hace falta volver a llamar a la IA.
              <a class="act" [routerLink]="['/propuestas', d.taskId]">Ver la propuesta</a>
              <button type="button" class="act" (click)="sendAnyway()">Enviar igual</button>
            </p>
          }
          <div class="input">
            <textarea
              #box
              rows="1"
              [value]="draft()"
              (input)="draft.set($any($event.target).value); grow()"
              (keydown.enter)="onEnter($any($event))"
              (paste)="onPaste($event)"
              [placeholder]="mode() === 'terminal' ? 'Indicación para ' + (aiTerm()?.tool ?? 'la IA') + ' en la terminal (Enter envía)…' : mode() === 'cambio' ? 'Describe el cambio que quieres (Guardian lo valida antes de aplicarlo)…' : 'Escribe, pega una imagen o dicta…'"
              aria-label="Mensaje para la IA"
            ></textarea>
            <label class="icon-btn" title="Adjuntar imagen">
              <app-icon name="image" [size]="18" />
              <input class="sr-only" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple (change)="onFiles($event)" />
            </label>
            <button type="button" class="icon-btn" [class.is-rec]="listening()" (click)="toggleVoice()" [title]="listening() ? 'Detener dictado' : 'Dictar por voz'" [attr.aria-label]="listening() ? 'Detener dictado' : 'Dictar por voz'">
              <app-icon name="mic" [size]="18" />
            </button>
            <button type="button" class="send" [disabled]="busy() || (!draft().trim() && !pending().length) || (mode() === 'cambio' && draft().trim().length < 3)" (click)="send()" [attr.aria-label]="mode() === 'cambio' ? 'Enviar la tarea' : 'Enviar'">
              <app-icon name="up" [size]="18" />
            </button>
          </div>
        </footer>
      </section>
    }

    <ng-template #applyTpl let-st>
      <div class="applied" [class.applied--ok]="st.status === 'ok'" [class.applied--bad]="st.status === 'bad' || st.status === 'error'">
        @switch (st.status) {
          @case ('running') { <span>{{ st.detail ?? 'Guardian está validando la propuesta…' }}</span> }
          @case ('ok') {
            @if (proposalById(st.taskId); as prop) {
              <app-proposal-card class="inline-card" [proposal]="prop" [compact]="true" (decided)="refreshProposals(1500)" />
            } @else {
              <span>Propuesta lista para tu aprobación.</span> <button type="button" class="act act--primary" (click)="openProposal(st.taskId)">Revisar y aplicar <app-icon name="arrow" [size]="11" /></button>
            }
          }
          @case ('bad') { <span>{{ st.detail }}</span> @if (st.integrate) { <button type="button" class="act" (click)="st.integrate()"><app-icon name="spark" [size]="11" /> Pedir a la IA que lo integre</button> } }
          @case ('error') { <span>{{ st.detail }}</span> @if (st.integrate) { <button type="button" class="act" (click)="st.integrate()"><app-icon name="spark" [size]="11" /> Pedir a la IA que lo integre</button> } }
        }
      </div>
    </ng-template>
  `,
  styles: `
    .term-tag { color: var(--color-primary); }
    .term-tag--bad { color: var(--color-danger); }
    .team { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--color-border); overflow-x: auto; scrollbar-width: none; }
    .team__label { font-size: var(--font-xs); font-weight: 600; color: var(--color-text-muted); text-transform: uppercase; letter-spacing: 0.04em; flex: none; }
    .team__chip { display: inline-flex; align-items: center; gap: var(--space-1); flex: none; padding: 2px var(--space-2) 2px 2px; border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .team__count { display: grid; place-items: center; min-width: 18px; height: 18px; padding: 0 var(--space-1); border-radius: var(--radius-full); background: var(--color-warning); color: var(--color-ink); font-size: var(--font-xs); font-weight: 700; }
    .team__face { display: grid; place-items: center; border-radius: var(--radius-full); border: 2px solid var(--color-border); }
    .team__face.tone--activo, .team__face.tone--trabajando { border-color: var(--color-success); }
    .team__face.tone--trabajando { box-shadow: 0 0 0 2px var(--color-success-soft); }
    .team__face.tone--espera { border-color: var(--color-warning); }
    .team__face.tone--alerta { border-color: var(--color-danger); }
    .team__chip.is-on { border-color: var(--color-primary); background: var(--color-primary-soft); }
    .team__dot { width: 7px; height: 7px; border-radius: var(--radius-full); background: var(--color-success); }
    .team__dot.is-busy { animation: team-pulse 1.2s var(--ease-standard) infinite; }
    @keyframes team-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
    @media (prefers-reduced-motion: reduce) { .team__dot.is-busy { animation: none; } }
    .team__card { display: flex; gap: var(--space-3); padding: var(--space-3); border-bottom: 1px solid var(--color-border); background: var(--color-surface-alt); font-size: var(--font-sm); }
    .team__card p { margin: 0 0 var(--space-1); }
    .team__acts { display: flex; gap: var(--space-2); flex-wrap: wrap; }
    .agent-pick { display: block; padding: 0 var(--space-2) var(--space-2); }
    .msg--agent .agent-tag { display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--font-sm); margin-bottom: var(--space-1); }
    :host { position: fixed; right: var(--space-6); bottom: var(--space-6); z-index: 40; }
    .fab {
      display: grid; place-items: center; width: 64px; height: 64px; padding: 0;
      border: 0; border-radius: var(--radius-full);
      background: transparent; color: var(--color-primary-contrast);
      cursor: pointer;
      transition: transform var(--dur-fast) var(--ease-standard);
    }
    .avatar-btn { display: grid; place-items: center; flex: none; padding: 0; border: 0; border-radius: var(--radius-full); background: transparent; cursor: pointer; }
    .avatar-btn:focus-visible, .fab:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .fab:hover { transform: translateY(-2px); }
    .panel {
      display: flex; flex-direction: column;
      width: 420px; height: min(680px, calc(100dvh - 2 * var(--space-6)));
      border: 1px solid var(--color-border); border-radius: var(--radius-lg);
      background:
        radial-gradient(120% 55% at 50% 115%, var(--color-glow), transparent 70%),
        radial-gradient(80% 40% at 15% -10%, var(--color-glow-soft), transparent 70%),
        var(--color-surface);
      box-shadow: 0 24px 60px var(--color-shadow-soft);
      overflow: hidden;
    }
    .panel--wide { width: min(760px, calc(100vw - 2 * var(--space-6))); }
    .head { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-3) var(--space-3) var(--space-3) var(--space-4); border-bottom: 1px solid var(--color-border); }
    .head__title { display: grid; flex: 1; min-width: 0; }
    .head__title strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--font-sm); }
    .avatar { display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .avatar--big { width: 48px; height: 48px; }
    .muted { color: var(--color-text-muted); font-size: var(--font-xs); }
    .pad { padding: var(--space-3) var(--space-4); }
    .icon-btn { position: relative; display: inline-grid; place-items: center; flex: none; width: 32px; height: 32px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .icon-btn:hover, .icon-btn.is-on { background: var(--color-surface-alt); color: var(--color-text); }
    .icon-btn.is-rec { background: var(--color-warning-soft); color: var(--color-danger); }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    .history { max-height: 220px; margin: 0; padding: var(--space-2); overflow: auto; list-style: none; border-bottom: 1px solid var(--color-border); background: var(--color-surface-alt); }
    .history__item { display: grid; width: 100%; padding: var(--space-2) var(--space-3); border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-sm); text-align: left; cursor: pointer; }
    .history__item:hover, .history__item.is-active { background: var(--color-surface); }
    .earlier { justify-self: center; align-self: center; font: inherit; font-size: var(--font-xs); padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); border: 1px dashed var(--color-border); background: transparent; color: var(--color-text-muted); cursor: pointer; }
    .earlier:hover { color: var(--color-text); border-color: var(--color-primary); }
    .messages { flex: 1; min-height: 0; display: grid; align-content: start; gap: var(--space-4); padding: var(--space-4); overflow: auto; }
    .head, .history, .composer { flex: none; }
    .hello { display: grid; justify-items: center; gap: var(--space-2); padding: var(--space-6) var(--space-2); text-align: center; }
    .hello p { margin: 0; }
    .suggest { display: grid; gap: var(--space-2); width: 100%; margin-top: var(--space-3); }
    .suggest button { padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); text-align: left; cursor: pointer; }
    .suggest button:hover { background: var(--color-surface-alt); }
    .msg { display: grid; justify-items: start; gap: var(--space-1); max-width: 92%; }
    .msg--me { justify-self: end; justify-items: end; }
    /* La respuesta de la IA usa todo el ancho: app-md es un contenedor (container-type) sin ancho propio y,
       ajustada a su contenido, la burbuja se encogía hasta dejar dos o tres palabras por línea. */
    .msg:not(.msg--me) { width: 100%; justify-items: stretch; }
    .msg__ctx { color: var(--color-text-muted); font: var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; }
    .msg__img { max-width: 220px; max-height: 160px; border-radius: var(--radius-md); }
    .bubble { padding: var(--space-3) var(--space-4); border-radius: var(--radius-md); background: var(--color-surface-alt); color: var(--color-text); font-size: var(--font-sm); line-height: 1.55; min-width: 0; max-width: 100%; }
    .msg--me .bubble { background: var(--color-primary); color: var(--color-primary-contrast); }
    .text { margin: 0 0 var(--space-2); white-space: pre-wrap; overflow-wrap: anywhere; }
    .text:last-child { margin-bottom: 0; }
    .code { margin: var(--space-2) 0; padding: var(--space-3); overflow: auto; border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font: var(--font-xs) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace; }
    .msg__actions { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .codebox { margin: var(--space-2) 0; border-radius: var(--radius-sm); background: var(--color-surface); overflow: hidden; }
    .codebox .code { margin: 0; }
    .codebox--bad { box-shadow: inset 0 0 0 1px var(--color-danger); }
    .codebox__bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); padding: var(--space-1) var(--space-2); border-top: 1px solid var(--color-border); }
    .spacer { flex: 1; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .mini { display: inline-flex; align-items: center; gap: 2px; padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); }
    .mini--ok { background: var(--color-success-soft); color: var(--color-success); }
    .mini--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .mini--warn { background: var(--color-warning-soft); color: var(--color-warning); }
    .viol { margin: 0; padding: var(--space-1) var(--space-3); color: var(--color-danger); font-size: var(--font-xs); }
    .review { width: 100%; font-size: var(--font-xs); }
    .review summary { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); cursor: pointer; list-style: none; }
    .review summary::-webkit-details-marker { display: none; }
    .checks { display: grid; gap: var(--space-1); margin: var(--space-2) 0 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--color-surface-alt); list-style: none; }
    .checks li { display: flex; align-items: flex-start; gap: var(--space-2); color: var(--color-success); }
    .checks li span { color: var(--color-text); }
    .checks li.is-bad { color: var(--color-warning); }
    .review__state { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-success); font-size: var(--font-xs); font-weight: 600; }
    .review--bad .review__state { color: var(--color-danger); }
    .inline-card { flex-basis: 100%; }
    .props { flex: none; display: grid; gap: var(--space-3); max-height: 45%; padding: var(--space-3); overflow: auto; border-bottom: 1px solid var(--color-border); background: var(--color-surface-alt); }
    .pgroup { display: grid; gap: var(--space-2); padding: var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); }
    .pgroup__head { display: flex; align-items: center; gap: var(--space-2); font-size: var(--font-sm); }
    .msg--task.msg--agent .agent-tag { display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--font-sm); margin-bottom: var(--space-1); }
    .props__title { margin: 0; color: var(--color-text-muted); font-size: var(--font-xs); font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
    .dot-count { position: absolute; top: 2px; right: 2px; min-width: 14px; height: 14px; padding: 0 3px; border-radius: var(--radius-full); background: var(--color-warning); color: var(--color-navy); font-size: var(--font-xs); line-height: 14px; text-align: center; transform: scale(0.8); }
    .applied { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--color-surface-alt); font-size: var(--font-xs); }
    .applied--ok { background: var(--color-success-soft); }
    .applied--bad { background: var(--color-warning-soft); color: var(--color-danger); }
    .act[disabled] { opacity: 0.5; cursor: default; }
    .act { display: inline-flex; align-items: center; gap: var(--space-1); padding: 2px var(--space-2); border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .act:hover { background: var(--color-surface-alt); color: var(--color-text); }
    .act--primary { background: var(--color-primary-soft); color: var(--color-primary-strong); }
    .typing { display: inline-flex; gap: 4px; padding: var(--space-3) var(--space-4); border-radius: var(--radius-md); background: var(--color-surface-alt); justify-self: start; }
    .typing span { width: 6px; height: 6px; border-radius: var(--radius-full); background: var(--color-text-muted); animation: blink var(--dur-slow) var(--ease-standard) infinite alternate; }
    .typing span:nth-child(2) { animation-delay: var(--dur-fast); }
    .typing span:nth-child(3) { animation-delay: var(--dur-base); }
    @keyframes blink { from { opacity: 0.25; } to { opacity: 1; } }
    .error { margin: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--color-warning-soft); color: var(--color-danger); font-size: var(--font-sm); }
    .team { flex: none; display: grid; gap: var(--space-1); padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--color-border); background: color-mix(in srgb, var(--color-primary) 6%, var(--color-surface)); font-size: var(--font-xs); }
    .team p { margin: 0; }
    .team__row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1) var(--space-2); }
    .team__who { flex: 1 1 auto; min-width: 0; white-space: nowrap; display: inline-flex; align-items: center; gap: var(--space-1); font-size: var(--font-sm); }
    .team__dot { width: 8px; height: 8px; flex: none; border-radius: var(--radius-full); background: var(--color-success); }
    .team__dot--live { animation: team-pulse 1.6s ease-in-out infinite; }
    @keyframes team-pulse { 50% { opacity: 0.35; } }
    @media (prefers-reduced-motion: reduce) { .team__dot--live { animation: none; } }
    .team__files, .team__talk { padding: 2px var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-xs); white-space: nowrap; cursor: pointer; }
    .team__talk.is-on { background: var(--color-primary); border-color: var(--color-primary); color: var(--color-on-primary); }
    .team__list { margin: 0; padding: 0; list-style: none; max-height: 160px; overflow: auto; }
    .team__list button { display: block; width: 100%; padding: 1px var(--space-1); border: 0; background: none; color: var(--color-text); font-family: var(--font-mono, ui-monospace, monospace); font-size: var(--font-xs); text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
    .team__list button:hover { background: var(--color-surface-alt); }
    .team__screen { margin: 0; max-height: 220px; overflow: auto; padding: var(--space-2); border-radius: var(--radius-sm); background: var(--color-surface-alt); color: var(--color-text); font-family: var(--font-mono, ui-monospace, monospace); font-size: 10.5px; line-height: 1.35; white-space: pre-wrap; word-break: break-word; }
    .composer { display: grid; gap: var(--space-2); padding: var(--space-3); border-top: 1px solid var(--color-border); }
    .ctx { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); }
    .ctx__toggle { display: inline-flex; align-items: center; gap: var(--space-1); margin-right: var(--space-1); color: var(--color-text-muted); font-size: var(--font-xs); cursor: pointer; }
    .ctx__toggle input { accent-color: var(--color-primary); }
    .chip { display: inline-flex; align-items: center; gap: var(--space-1); max-width: 200px; padding: 1px var(--space-2); overflow: hidden; border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text-muted); font-size: var(--font-xs); text-overflow: ellipsis; white-space: nowrap; }
    .chip--file { color: var(--color-info); }
    .chip--ep { color: var(--color-warning); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .thumbs { display: flex; gap: var(--space-2); flex-wrap: wrap; }
    .thumb { position: relative; }
    .thumb img { width: 56px; height: 56px; object-fit: cover; border-radius: var(--radius-sm); }
    .thumb button { position: absolute; top: -6px; right: -6px; display: grid; place-items: center; width: 18px; height: 18px; border: 0; border-radius: var(--radius-full); background: var(--color-text); color: var(--color-surface); cursor: pointer; }
    .tip { margin: 0; color: var(--color-text-muted); font-size: var(--font-xs); }
    .input { display: flex; align-items: flex-end; gap: var(--space-1); padding: var(--space-1) var(--space-1) var(--space-1) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); }
    .input:focus-within { border-color: var(--color-primary); }
    .modes { display: inline-flex; gap: 2px; margin-bottom: var(--space-2); padding: 2px; border-radius: var(--radius-full); background: var(--color-surface-alt); }
    .mode { min-height: 28px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-full); background: none; color: var(--color-text-muted); font: inherit; font-size: var(--font-xs); cursor: pointer; }
    .mode.is-on { background: var(--color-surface); color: var(--color-text); box-shadow: 0 1px 2px var(--color-shadow-soft); font-weight: 600; }
    .mode:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .task-tag { display: inline-flex; align-items: center; gap: 4px; align-self: flex-end; font-size: var(--font-xs); color: var(--color-primary); font-weight: 600; }
    .task-text { white-space: pre-wrap; max-height: 9.5em; overflow: hidden; }
    .task-card { display: flex; gap: var(--space-2); align-items: flex-start; padding: var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface-alt); font-size: var(--font-sm); }
    .task-card--ok { border-color: var(--color-success); }
    .task-card--bad { border-color: var(--color-danger); }
    .task-card__body { display: grid; gap: 2px; flex: 1; min-width: 0; }
    .task-card__body .muted { font-size: var(--font-xs); white-space: pre-wrap; }
    .task-card__acts { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .input textarea { flex: 1; min-height: 72px; max-height: 320px; padding: var(--space-2) 0; border: 0; background: transparent; color: var(--color-text); font: inherit; font-size: var(--font-sm); resize: none; }
    .input textarea:focus-visible { outline: none; }
    .send { display: grid; place-items: center; flex: none; width: 34px; height: 34px; border: 0; border-radius: var(--radius-full); background: var(--color-primary); color: var(--color-primary-contrast); cursor: pointer; }
    .send[disabled] { opacity: 0.4; cursor: default; }
    @media (max-width: 959px) {
      :host { right: var(--space-4); bottom: calc(88px + env(safe-area-inset-bottom)); }
      .team__chip { min-height: 36px; padding-right: var(--space-3); font-size: var(--font-sm); }
      .panel, .panel--wide { position: fixed; inset: 0; width: auto; height: auto; border-radius: 0; }
    }
    .fab { position: relative; }
    .fab__badge { position: absolute; top: 0; right: 0; display: grid; place-items: center; min-width: 22px; height: 22px; padding: 0 var(--space-1); border-radius: var(--radius-full); background: var(--color-danger); color: var(--color-primary-contrast); font-size: var(--font-xs); font-weight: 700; box-shadow: 0 0 0 2px var(--color-surface); }
    .fab--alert { animation: ring var(--dur-slow) var(--ease-emphasized) 3; }
    @keyframes ring { 0%, 100% { transform: rotate(0); } 25% { transform: rotate(-10deg); } 75% { transform: rotate(10deg); } }
    @media (prefers-reduced-motion: reduce) { .fab--alert { animation: none; } }
    /* Modo página (teléfono): el chat ocupa su contenedor, sin flotar. */
    :host(.is-page) { position: static; display: flex; flex: 1; min-height: 0; }
    /* Acoplado a la derecha: panel de altura completa, el resto de la app le deja sitio. */
    .panel.panel--docked { position: fixed; top: 0; right: 0; bottom: 0; height: auto; border-radius: 0; border-width: 0 0 0 1px; box-shadow: none; }
    .dock-grip { position: fixed; top: 0; bottom: 0; width: 6px; z-index: 41; cursor: col-resize; right: calc(var(--chat-dock-w, 420px) - 3px); }
    .dock-grip:hover { background: var(--color-primary-soft); }
    .panel--docked .messages { padding: var(--space-3); }
    .panel.panel--page { position: static; flex: 1; width: 100%; height: auto; min-height: 0; border: 0; border-radius: 0; box-shadow: none; }
    .panel--page .composer { padding-bottom: calc(var(--space-3) + env(safe-area-inset-bottom)); }
    @media (prefers-reduced-motion: reduce) {
      .fab { transition: none; }
      .typing span { animation: none; }
    }
  `,
})
export class ChatBubble implements OnDestroy {
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  private readonly term = inject(TerminalSession);
  private readonly work = inject(WorkContext);
  private readonly scroller = viewChild<ElementRef<HTMLDivElement>>('scroller');
  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');
  private readonly headMascot = viewChild<Mascot>('headMascot');
  private readonly conversations = inject(Conversations);
  private readonly runner = inject(TaskRunner);
  /** Preguntar (conversación) o Pedir un cambio (tarea validada por Guardian): todo queda en la misma conversación. */
  protected readonly mode = signal<'preguntar' | 'cambio' | 'terminal'>('preguntar');
  /** IA (claude, codex…) trabajando ahora en una terminal de Guardian: participa en el chat. */
  protected readonly aiTerm = computed(() => {
    const live = this.term.aiLive()[0];
    if (!live) return undefined;
    const info = this.term.aiInfo()[live.ptyId];
    return { ptyId: live.ptyId, tool: live.tool, sessionId: info?.sessionId ?? '', files: info?.files ?? 0, paths: info?.paths ?? [] };
  });
  protected readonly termFilesOpen = signal(false);
  protected readonly termScreen = signal('');
  /** Abrir directamente en modo «Pedir un cambio» (la página Nueva tarea). */
  readonly startInTaskMode = input(false);
  protected readonly TASK_LABEL: Record<string, string> = { enviada: 'Encargo enviado', propuesta: 'Propuesta lista', rechazada: 'Rechazada por Guardian', error: 'La tarea se detuvo', aplicada: 'Aplicada' };

  /** Modo página: siempre abierto y ocupando la pantalla (PWA del teléfono). */
  readonly page = input(false);
  protected readonly open = signal(false);
  protected readonly attention = inject(Attention);
  protected readonly mood = inject(MascotMoodService);
  protected readonly wide = signal(false);
  /** Chat acoplado a la derecha (como el AI Chat de WebStorm); se recuerda. */
  protected readonly docked = signal(readLocal('guardian.chat.docked') === '1');
  protected readonly dockWidth = signal(Math.min(760, Math.max(340, Number(readLocal('guardian.chat.dockWidth')) || 440)));
  protected setDocked(on: boolean): void {
    this.docked.set(on);
    writeLocal('guardian.chat.docked', on ? '1' : '0');
  }
  protected startResize(ev: PointerEvent): void {
    ev.preventDefault();
    const move = (e: PointerEvent) => this.dockWidth.set(Math.min(Math.max(340, window.innerWidth - e.clientX), Math.min(900, window.innerWidth - 480)));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      writeLocal('guardian.chat.dockWidth', String(this.dockWidth()));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  protected readonly showHistory = signal(false);
  protected readonly session = signal<ChatSessionDto | undefined>(undefined);
  protected readonly chats = signal<ChatListItemDto[]>([]);
  protected readonly draft = signal('');
  /** Agente que hace la tarea en «Pedir un cambio» (sugerido o elegido). */
  protected readonly agentId = signal<string | undefined>(undefined);
  /** Agentes asignados al proyecto (se ven en el escritorio y en el teléfono). */
  protected readonly agents = signal<AgentStatusDto[]>([]);
  protected readonly team = computed(() => this.agents().filter((a) => a.assigned));
  protected readonly teamOpen = signal<string | undefined>(undefined);
  protected readonly teamAgent = computed(() => this.team().find((a) => a.id === this.teamOpen()));
  private readonly agentBusy = inject(AgentBusy);
  protected teamState(a: AgentStatusDto) {
    return agentState(a, this.agentBusy.has(a.id));
  }
  protected readonly AGENT_MODE: Record<AgentStatusDto['mode'], string> = { propone: 'Propone cambios', revisa: 'Revisa', informa: 'Informa' };
  private async loadTeam(): Promise<void> {
    try {
      this.agents.set((await this.client.agentsOverview()).agents);
    } catch {
      this.agents.set([]);
    }
  }
  protected readonly agentWindows = inject(AgentWindows);
  /**
   * Toca un agente de la franja «Equipo». En la app de escritorio abre su ventana completa
   * (conversación aparte, equipo, propuestas, automatizaciones): con el chat abierto sus burbujas
   * flotantes se esconden para no tapar la caja de mensajes, así que este es el acceso. En el
   * teléfono (sin ventanas de agente) muestra su tarjeta dentro del chat.
   */
  protected openTeam(id: string): void {
    if (!this.page() && this.client.isDesktop) {
      this.teamOpen.set(undefined);
      this.agentWindows.toggle(id);
      return;
    }
    const next = this.teamOpen() === id ? undefined : id;
    this.teamOpen.set(next);
    if (next) {
      this.showProposals.set(false);
      this.showHistory.set(false);
    }
  }
  /** Agente que firma una tarea (por la marca que lleva su texto). */
  private agentOfText(text?: string): AgentStatusDto | undefined {
    const id = text ? /<!--\s*guardian:agente\s+([a-z0-9-]+)\s*-->/.exec(text)?.[1] : undefined;
    return id ? this.agents().find((a) => a.id === id) : undefined;
  }
  /** La tarjeta de una tarea pedida a un agente lleva su firma (la marca está en el mensaje anterior). */
  protected agentOfTask(i: number): AgentStatusDto | undefined {
    const prev = this.messages()[i - 1];
    return prev?.role === 'user' && prev.task ? this.agentOfText(prev.content) : undefined;
  }
  /** Propuestas agrupadas por quién las hizo: cada agente con las suyas, y aparte las tuyas. */
  protected readonly proposalGroups = computed(() => {
    const groups = new Map<string, { key: string; label: string; agent?: AgentStatusDto; items: PendingProposalDto[] }>();
    for (const p of this.proposals()) {
      const ag = this.agentOfText(p.task);
      const key = ag?.id ?? '_';
      if (!groups.has(key)) groups.set(key, { key, label: ag ? `De ${ag.name}` : 'Pedidas por ti o por Guardian', agent: ag, items: [] });
      groups.get(key)!.items.push(p);
    }
    return [...groups.values()].sort((a, b) => Number(!a.agent) - Number(!b.agent));
  });
  /** «Pedirle una tarea»: el composer pasa a «Pedir un cambio» con este agente elegido. */
  protected askAgent(a: AgentStatusDto): void {
    this.mode.set('cambio');
    this.agentId.set(a.id);
    this.teamOpen.set(undefined);
    setTimeout(() => this.box()?.nativeElement.focus(), 30);
  }
  /** La tarea ya se aplicó y sus archivos siguen igual (para no gastar IA de nuevo). */
  protected readonly doneBefore = signal<{ taskId?: string; at?: string } | undefined>(undefined);
  /** El mismo trabajo ya está en marcha o por aprobar (desde aquí u otra sección). */
  protected readonly busyElsewhere = signal<{ text: string; taskId?: string } | undefined>(undefined);
  protected readonly pending = signal<PendingImage[]>([]);
  /** Miniaturas de imágenes enviadas en esta sesión de la app (por índice de mensaje). */
  protected readonly localImages = signal<Record<number, string[]>>({});
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly withContext = signal(true);
  protected readonly listening = signal(false);
  /** Estado de "Aplicar con Guardian" por mensaje o por bloque de código. */
  protected readonly apply = signal<Record<string, ApplyState>>({});
  protected readonly proposals = signal<PendingProposalDto[]>([]);
  protected readonly showProposals = signal(false);
  protected readonly voiceTip = signal('');
  private recognizer?: InstanceType<SpeechCtor>;

  private readonly url = toSignal(this.router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd), map((e) => e.urlAfterRedirects)), { initialValue: this.router.url });
  /** Mostrar también los días anteriores (por defecto, solo lo de hoy y las tareas abiertas). */
  protected readonly showEarlier = signal(false);
  protected readonly allMessages = computed<ChatMessageDto[]>(() => this.session()?.messages ?? []);
  /** Desde dónde se muestra: el primer mensaje de hoy o la primera tarea aún abierta, lo que venga antes. */
  private readonly start = computed(() => {
    const all = this.allMessages();
    if (this.showEarlier()) return 0;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const from = today.toISOString();
    const i = all.findIndex((m) => m.at >= from || (m.task && (m.task.status === 'enviada' || m.task.status === 'propuesta')));
    // Una tarea se muestra con su encargo (el mensaje anterior).
    if (i > 0 && all[i]!.role === 'assistant' && all[i]!.task && all[i - 1]?.task) return i - 1;
    return i < 0 ? all.length : i;
  });
  protected readonly earlier = computed(() => this.start());
  protected readonly messages = computed<ChatMessageDto[]>(() => this.allMessages().slice(this.start()));
  protected readonly ctx = computed(() => this.work.current());
  protected readonly routeLabel = computed(() => ROUTE_LABEL[this.url().split(/[/?#]/)[1] ?? ''] ?? (this.url().split('?')[0] || '/'));
  protected readonly suggestions = computed(() => {
    const c = this.ctx();
    if (c.endpoint) return [`¿Qué recibe y qué devuelve ${c.endpoint}? ¿Le falta alguna prueba?`, `Revisa ${c.endpoint} contra los controles de seguridad`];
    if (c.file) return [`Explícame ${this.fileName(c.file)} y sus riesgos`, `¿Qué reglas de negocio aplican a ${this.fileName(c.file)}?`];
    return ['¿Qué controles de seguridad aplican a mi proyecto?', 'Ayúdame a planear la siguiente funcionalidad', '¿Qué endpoints no tienen pruebas?'];
  });

  private readonly keyHandler = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
      e.preventDefault();
      this.toggle();
    }
  };

  constructor() {
    // Acoplado: la app le deja sitio a la derecha (no lo tapa ni queda tapada).
    effect(() => {
      const on = this.docked() && this.open() && !this.page() && window.innerWidth >= 960;
      const root = document.documentElement;
      root.classList.toggle('chat-docked', on);
      root.style.setProperty('--chat-dock-w', `${this.dockWidth()}px`);
    });
    document.addEventListener('keydown', this.keyHandler);
    // Llega algo para revisar: se actualiza la lista de propuestas del chat.
    effect(() => {
      if (this.attention.pulse() && this.open()) untracked(() => void this.refreshProposals());
    });
    // En modo página el chat arranca abierto, con la lista de conversaciones y las propuestas.
    effect(() => {
      if (!this.page()) return;
      this.client.projectVersion();
      untracked(() => {
        this.open.set(true);
        void this.refreshList();
        void this.refreshProposals();
      });
    });
    effect(() => {
      this.messages();
      this.busy();
      queueMicrotask(() => {
        const el = this.scroller()?.nativeElement;
        if (el) el.scrollTop = el.scrollHeight;
      });
    });
    // «Seguir en el chat» desde la barra de la terminal: se abre hablando con esa IA.
    let lastChatReq = this.term.chatRequest();
    effect(() => {
      const n = this.term.chatRequest();
      if (n === lastChatReq) return;
      lastChatReq = n;
      untracked(() => {
        this.open.set(true);
        if (this.aiTerm()) this.mode.set('terminal');
      });
    });
    // Si la IA de la terminal termina, el chat vuelve a «Preguntar».
    effect(() => {
      if (!this.aiTerm() && untracked(() => this.mode()) === 'terminal') untracked(() => this.mode.set('preguntar'));
    });
    // Pantalla de la terminal dentro del chat, mientras le hablas.
    const screenTimer = setInterval(() => {
      const t = this.aiTerm();
      if (t && this.mode() === 'terminal' && this.open()) this.termScreen.set(this.term.screenOf(t.ptyId, 16).join('\n'));
    }, 1500);
    inject(DestroyRef).onDestroy(() => clearInterval(screenTimer));
    // Otras pantallas (p. ej. Ejecutar) pueden abrir el chat con una pregunta lista.
    effect(() => {
      const req = this.work.ask();
      if (!req) return;
      queueMicrotask(() => this.work.ask.set(undefined));
      this.open.set(true);
      // Una tarea que llega con su agente (p. ej. un hallazgo convertido en tarea): se preselecciona.
      const mark = /<!--\s*guardian:agente\s+([a-z0-9-]+)\s*-->/.exec(req.text);
      if (mark) {
        this.mode.set('cambio');
        this.agentId.set(mark[1]);
      }
      this.draft.set(req.text.replace(/\s*<!--\s*guardian:agente\s+[a-z0-9-]+\s*-->/g, ''));
      // «Analizar con Guardian»: se envía enseguida como pregunta (no cambia archivos).
      if (req.send && !mark) {
        this.mode.set('preguntar');
        void this.refreshList();
        setTimeout(() => void this.send(req.context), 30);
        return;
      }
      void this.refreshList();
      setTimeout(() => {
        this.grow();
        this.box()?.nativeElement.focus();
      }, 30);
    });
    // La conversación actual es compartida con «Nueva tarea»: se carga y se refresca cuando cambia.
    effect(() => {
      const id = this.conversations.currentId();
      this.conversations.version();
      const visible = this.open() || this.page();
      untracked(() => {
        if (!visible || !id) return;
        if (this.busy() && this.session()?.id === id) return;
        void this.client
          .chatGet(id)
          .then((s) => {
            if (this.conversations.currentId() === id) this.session.set(s);
          })
          .catch(() => this.conversations.select(undefined));
      });
    });
    effect(() => {
      if (this.startInTaskMode()) untracked(() => this.mode.set('cambio'));
    });
    // Agentes en automático escriben en la conversación por su cuenta: mientras el chat está a la
    // vista se vuelve a leer cada 15 s (solo lectura de archivos de Guardian, sin IA).
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible' && (this.open() || this.page()) && this.team().some((a) => a.auto?.enabled) && !this.busy()) this.conversations.changed();
    }, 15_000);
    inject(DestroyRef).onDestroy(() => clearInterval(poll));
    // Equipo del proyecto: al cambiar de proyecto o cuando cambia la conversación (un agente se unió).
    effect(() => {
      this.client.projectVersion();
      this.conversations.version();
      if (!this.client.connected()) return;
      untracked(() => void this.loadTeam());
    });
    // Al cambiar de proyecto, la conversación anterior ya no aplica.
    effect(() => {
      this.client.projectVersion();
      this.session.set(undefined);
      this.localImages.set({});
    });
  }

  ngOnDestroy(): void {
    document.removeEventListener('keydown', this.keyHandler);
    this.recognizer?.stop();
    for (const p of this.pending()) URL.revokeObjectURL(p.url);
  }

  /** El chat en su propia ventana (escritorio); el panel flotante se cierra aquí. */
  protected detach(): void {
    void this.client.detachWindow('conversacion');
    this.open.set(false);
  }

  /** Deja ver el ladrido de la mascota antes de abrir el panel. */
  protected openSoon(): void {
    const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    setTimeout(() => { if (!this.open()) this.toggle(); }, reduce ? 0 : 520);
  }

  protected toggle(): void {
    this.open.update((v) => !v);
    if (this.open()) {
      void this.refreshList();
      void this.refreshProposals();
      setTimeout(() => this.box()?.nativeElement.focus(), 30);
    }
  }

  private async refreshList(): Promise<void> {
    try {
      this.chats.set(await this.client.chatList());
    } catch {
      /* sin proyecto o sin conexión */
    }
  }

  protected newChat(): void {
    this.conversations.select(undefined);
    this.session.set(undefined);
    this.localImages.set({});
    this.showHistory.set(false);
    this.error.set('');
  }

  protected async load(id: string): Promise<void> {
    try {
      this.showEarlier.set(false);
      this.session.set(await this.client.chatGet(id));
      this.conversations.select(id);
      this.localImages.set({});
      this.showHistory.set(false);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected fileName(path: string): string {
    return path.split('/').pop() ?? path;
  }

  /** El mensaje del usuario se guarda con el bloque <contexto>; en pantalla se muestra limpio. */
  protected display(m: ChatMessageDto): string {
    const text = m.role === 'user' ? m.content.replace(/^<contexto>[\s\S]*?<\/contexto>\s*/, '') : m.content;
    return text.replace(/\s*<!--\s*guardian:[^>]*-->/g, '');
  }

  protected parts(text: string): Part[] {
    const out: Part[] = [];
    const re = /```([\w-]*)\n?([\s\S]*?)```/g;
    let last = 0;
    let block = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index).trim() });
      out.push({ kind: 'code', text: m[2]!.replace(/\n$/, ''), lang: m[1] || undefined, block: block++ });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ kind: 'text', text: text.slice(last).trim() });
    return out.filter((p) => p.text);
  }

  protected taskOf(content: string): string | undefined {
    const m = /##\s*Encargo para Guardian\s*\n([\s\S]+)/i.exec(content);
    return m?.[1]?.trim() || undefined;
  }

  protected async refreshProposals(delay = 0): Promise<void> {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    try {
      this.proposals.set([...(await this.client.listPending())].reverse());
    } catch {
      /* sin proyecto */
    }
  }

  /** Abre la propuesta del aviso; en el chat se ve la lista para decidir sin salir. */
  protected reviewAlert(id: string): void {
    this.attention.dismiss(id);
    this.showProposals.set(true);
    this.showHistory.set(false);
    void this.refreshProposals();
    if (!this.open()) this.open.set(true);
    if (this.page()) return;
    void this.router.navigate(['/propuestas', id]);
  }

  protected toggleProposals(): void {
    this.showProposals.update((v) => !v);
    this.showHistory.set(false);
    this.teamOpen.set(undefined);
    if (this.showProposals()) void this.refreshProposals();
  }

  protected proposalById(id?: string): PendingProposalDto | undefined {
    return id ? this.proposals().find((p) => p.taskId === id) : undefined;
  }

  protected passed(r: { checks?: { ok: boolean }[] }): number {
    return (r.checks ?? []).filter((c) => c.ok).length;
  }

  protected blockReview(m: ChatMessageDto, block: number) {
    return m.review?.blocks.find((b) => b.index === block);
  }

  protected msgKey(m: ChatMessageDto): string {
    return `m:${m.at}`;
  }

  protected key(_i: number, m: ChatMessageDto, block?: number): string {
    return `b:${m.at}:${block ?? 0}`;
  }

  /** Archivo de contexto del mensaje del usuario al que responde esta respuesta. */
  private contextFileFor(m: ChatMessageDto): string | undefined {
    const list = this.messages();
    const i = list.indexOf(m);
    for (let j = i - 1; j >= 0; j--) if (list[j]!.role === 'user') return list[j]!.context?.file;
    return undefined;
  }

  private async filesFor(paths: (string | undefined)[]): Promise<{ path: string; content: string }[]> {
    if (!this.client.isDesktop) return [];
    const out: { path: string; content: string }[] = [];
    for (const p of [...new Set(paths.filter((x): x is string => !!x))]) {
      try {
        const f = await this.client.workspace.read(p);
        // Un archivo grande llega por partes: enviar una parte como si fuera el archivo
        // completo haría que la IA lo reescriba truncado. Va sin contenido.
        if (!f.readOnly) out.push({ path: f.path, content: f.content });
      } catch {
        /* archivo nuevo o protegido: va sin contenido */
      }
    }
    return out;
  }

  private async submit(stateKey: string, task: string, paths: (string | undefined)[]): Promise<void> {
    this.apply.update((a) => ({ ...a, [stateKey]: { status: 'running' } }));
    const done = this.mood.begin(`aplicar:${stateKey}`);
    try {
      const files = await this.filesFor(paths);
      const r = (await this.client.submitTask({ task, files })) as { status: string; taskId: string; violations?: unknown[] };
      this.apply.update((a) => ({
        ...a,
        [stateKey]: r.status === 'pending_approval'
          ? { status: 'ok' as const, taskId: r.taskId }
          : { status: 'bad', taskId: r.taskId, detail: `Guardian rechazó la propuesta (${r.violations?.length ?? 0} problema(s)). Edítala como tarea para ajustarla.` },
      }));
      await this.refreshProposals();
      if (r.status === 'pending_approval') this.mood.celebrate();
      else this.mood.fail();
    } catch (e) {
      this.apply.update((a) => ({ ...a, [stateKey]: { status: 'error', detail: (e as Error).message } }));
      this.mood.fail();
    } finally {
      done();
    }
  }

  /** Envía el encargo de la respuesta por el flujo completo de Guardian (sin salir del chat). */
  protected applyTask(m: ChatMessageDto, task: string): void {
    const controls = m.review?.cited.length ? `\n\nControles y reglas indicados en el chat: ${m.review.cited.join(', ')}` : '';
    const files = [this.contextFileFor(m), ...(m.review?.blocks.map((b) => b.file) ?? [])];
    void this.submit(this.msgKey(m), `${task}${controls}`, files);
  }

  /** ¿El bloque dice exactamente qué hacer (archivo completo o reemplazos exactos)? Entonces se aplica tal cual. */
  protected isDirect(code: string): boolean {
    return /^[ \t]*(?:\/\/|#|<!--|\/\*)[ \t]*archivo:[ \t]*\S+[ \t]*\((completo|reemplazar)\)/i.test(code);
  }

  /**
   * Aplica el bloque TAL CUAL: Guardian lo convierte en propuesta sin volver a llamar a la IA
   * (rápido y sin reinterpretar el código). Si no se puede (fragmento, reemplazo que no cuadra,
   * algo marcado con ⚠), ofrece que la IA lo integre.
   */
  protected async applyCode(m: ChatMessageDto, _i: number, p: Part): Promise<void> {
    const chatId = this.session()?.id;
    const stateKey = this.key(-1, m, p.block);
    if (!chatId || !this.isDirect(p.text)) return this.integrate(m, p);
    this.apply.update((a) => ({ ...a, [stateKey]: { status: 'running', detail: 'Guardian valida el bloque tal cual (sin IA)…' } }));
    const done = this.mood.begin(`aplicar:${stateKey}`);
    const integrate = () => this.integrate(m, p);
    try {
      const r = await this.client.chatApplyBlock({ chatId, at: m.at, block: p.block! });
      if (r.status === 'pending_approval') {
        this.apply.update((a) => ({ ...a, [stateKey]: { status: 'ok', taskId: r.taskId } }));
        await this.refreshProposals();
        this.mood.celebrate();
      } else if (r.status === 'rejected_by_guardian') {
        const first = r.violations.slice(0, 2).map((v) => `${v.message}`).join(' · ');
        this.apply.update((a) => ({ ...a, [stateKey]: { status: 'bad', taskId: r.taskId, detail: `Guardian no lo acepta tal cual (${r.violations.length} problema(s)): ${first}`, integrate } }));
        this.mood.fail();
      } else {
        this.apply.update((a) => ({ ...a, [stateKey]: { status: 'bad', detail: r.message, integrate } }));
        this.mood.fail();
      }
    } catch (e) {
      this.apply.update((a) => ({ ...a, [stateKey]: { status: 'error', detail: (e as Error).message, integrate } }));
      this.mood.fail();
    } finally {
      done();
    }
  }

  /** La IA integra el bloque en el archivo (flujo de tarea completo, con reintentos). */
  protected integrate(m: ChatMessageDto, p: Part): void {
    const rv = this.blockReview(m, p.block!);
    const file = rv?.file ?? this.contextFileFor(m);
    const task = [
      `Aplica este cambio${file ? ` en ${file}` : ''} tal como se acordó en el chat de desarrollo.`,
      '',
      '```' + (p.lang ?? ''),
      p.text,
      '```',
      '',
      `Contexto: ${this.taskOf(m.content) ?? this.display(m).split('\n').slice(0, 6).join(' ')}`,
      m.review?.cited.length ? `Controles: ${m.review.cited.join(', ')}` : '',
    ].join('\n');
    void this.submit(this.key(-1, m, p.block), task, [file]);
  }

  protected openProposal(id?: string): void {
    if (id) void this.router.navigate(['/propuestas', id]);
  }

  private forceNext = false;
  /** La persona decide repetir una tarea ya hecha (p. ej. quiere otra versión). */
  protected sendAnyway(): void {
    this.forceNext = true;
    this.doneBefore.set(undefined);
    void this.sendTask();
  }

  /** «Pedir un cambio»: la tarea va a la cola de la IA y queda registrada en esta conversación. */
  private async sendTask(): Promise<void> {
    const text = this.draft().trim();
    if (this.busy() || text.length < 3) return;
    this.busy.set(true);
    this.error.set('');
    try {
      if (this.session()?.id) this.conversations.select(this.session()!.id);
      const ctx = this.withContext() && !this.page() ? this.ctx() : {};
      const files = await this.filesFor([ctx.file]);
      const shots = this.pending();
      const images = shots.map((p) => ({ name: p.name, mediaType: p.mediaType, base64: p.base64 }));
      const note = shots.length ? `\n\n(${shots.length} captura(s) adjunta(s): ${shots.map((p) => p.name).join(', ')})` : '';
      await this.runner.start({ task: withAgent(text + note, this.agentId()), files, ...(images.length ? { images } : {}) }, undefined, { force: this.forceNext });
      this.pending.set([]);
      this.forceNext = false;
      this.doneBefore.set(undefined);
      this.busyElsewhere.set(undefined);
      this.draft.set('');
      this.agentId.set(undefined);
      this.grow();
    } catch (e) {
      if (e instanceof TaskAlreadyDone) this.doneBefore.set({ taskId: e.reuse.taskId, at: e.reuse.at });
      else if (e instanceof TaskInProgress) this.busyElsewhere.set({ text: e.message, taskId: e.status.taskId });
      else this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  /** Tarea en marcha de un mensaje (para mostrar «en cola» / «la IA trabaja»). */
  protected liveJob(jobId?: string) {
    return jobId ? this.runner.jobs().find((j) => j.id === jobId && (j.status === 'running' || j.status === 'queued')) : undefined;
  }

  /** El encargo original (mensaje anterior) para ajustarlo y reintentar. */
  protected taskTextBefore(i: number): string | undefined {
    const prev = this.messages()[i - 1];
    return prev?.role === 'user' && prev.task ? this.display(prev) : undefined;
  }

  protected retryTask(text: string): void {
    this.mode.set('cambio');
    this.draft.set(text);
    setTimeout(() => {
      this.grow();
      this.box()?.nativeElement.focus();
    }, 30);
  }

  /** «Editar como tarea»: se ajusta aquí mismo, en la misma conversación, en modo «Pedir un cambio». */
  protected toTask(task: string): void {
    this.retryTask(task);
  }

  protected async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* portapapeles no disponible */
    }
  }

  protected grow(): void {
    const el = this.box()?.nativeElement;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }

  protected onEnter(e: KeyboardEvent): void {
    if (e.shiftKey || e.isComposing) return;
    e.preventDefault();
    void this.send();
  }

  // ── imágenes ─────────────────────────────────────────────────────────
  private async addFiles(files: Iterable<File>): Promise<void> {
    for (const f of files) {
      if (!IMAGE_TYPES.includes(f.type)) {
        this.error.set(`Solo imágenes PNG, JPG, GIF o WebP (${f.name}).`);
        continue;
      }
      if (f.size > MAX_IMAGE) {
        this.error.set(`${f.name} supera 5 MB.`);
        continue;
      }
      if (this.pending().length >= 6) break;
      const base64 = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
        r.onerror = () => reject(r.error);
        r.readAsDataURL(f);
      });
      // data: y no blob: — la política de contenido de la app solo permite imágenes data:.
      this.pending.update((list) => [...list, { name: f.name || 'imagen.png', mediaType: f.type, base64, url: `data:${f.type};base64,${base64}` }]);
    }
  }

  protected onFiles(e: Event): void {
    const input = e.target as HTMLInputElement;
    void this.addFiles(Array.from(input.files ?? []));
    input.value = '';
  }

  protected onPaste(e: ClipboardEvent): void {
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (files.length) {
      e.preventDefault();
      void this.addFiles(files);
    }
  }

  protected onDrop(e: DragEvent): void {
    e.preventDefault();
    void this.addFiles(Array.from(e.dataTransfer?.files ?? []));
  }

  protected removeImage(p: PendingImage): void {
    URL.revokeObjectURL(p.url);
    this.pending.update((list) => list.filter((x) => x !== p));
  }

  // ── voz ──────────────────────────────────────────────────────────────
  protected toggleVoice(): void {
    if (this.listening()) {
      this.recognizer?.stop();
      return;
    }
    const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    const mac = navigator.userAgent.includes('Mac');
    const fallback = mac
      ? 'Usa el dictado de macOS: con el cursor en el mensaje pulsa dos veces la tecla Fn (o 🎤) y habla.'
      : 'Usa el dictado de tu sistema (Windows: tecla Windows + H) con el cursor en el mensaje.';
    if (!Ctor) {
      this.voiceTip.set(fallback);
      this.box()?.nativeElement.focus();
      return;
    }
    const rec = new Ctor();
    rec.lang = 'es-DO';
    rec.interimResults = true;
    rec.continuous = true;
    const base = this.draft() ? `${this.draft().trimEnd()} ` : '';
    rec.onresult = (ev) => {
      let text = '';
      for (let i = 0; i < ev.results.length; i++) text += ev.results[i]![0]!.transcript;
      this.draft.set(base + text);
      this.grow();
    };
    rec.onerror = (ev) => {
      this.voiceTip.set(ev.error === 'not-allowed' ? 'Permite el micrófono para dictar.' : fallback);
      this.listening.set(false);
    };
    rec.onend = () => this.listening.set(false);
    this.recognizer = rec;
    this.voiceTip.set('');
    this.listening.set(true);
    rec.start();
  }

  // ── enviar ───────────────────────────────────────────────────────────
  protected isShell(lang?: string): boolean {
    return !!lang && /^(bash|sh|shell|zsh|console|terminal|shell-session)$/i.test(lang);
  }

  /** Primera orden del bloque → terminal del IDE (no se ejecuta sola). */
  protected toTerminal(text: string): void {
    const lines = text.split('\n').map((l) => l.replace(/^\s*\$\s+/, '').trim()).filter((l) => l && !l.startsWith('#'));
    if (!lines[0]) return;
    this.term.suggest(lines[0], /^sudo\s/.test(lines[0]));
    void this.router.navigate(['/archivos']);
  }

  protected openPath(path: string): void {
    void this.router.navigate(['/archivos'], { queryParams: { ruta: path } });
  }

  /** Mensaje para la IA de la terminal: se escribe en su terminal y queda en esta conversación. */
  private async sendTerminal(): Promise<void> {
    const t = this.aiTerm();
    const text = this.draft().trim();
    if (!t || !text) return;
    this.term.sendToAi(t.ptyId, text);
    this.draft.set('');
    this.grow();
    this.error.set('');
    try {
      if (!t.sessionId) return;
      const s = await this.client.chatTerminalMessage({ chatId: this.session()?.id || undefined, sessionId: t.sessionId, tool: t.tool, text });
      if (s) {
        this.session.set(s);
        this.conversations.select(s.id);
        void this.refreshList();
      }
    } catch (e) {
      this.error.set(`Se envió a ${t.tool}, pero no se pudo guardar en la conversación: ${(e as Error).message}`);
    }
    setTimeout(() => this.term.aiLive().length && this.termScreen.set(this.term.screenOf(t.ptyId, 16).join('\n')), 800);
  }

  protected async send(contextOverride?: ChatContextDto): Promise<void> {
    if (this.mode() === 'terminal') return this.sendTerminal();
    if (this.mode() === 'cambio') return this.sendTask();
    const text = this.draft().trim();
    const images = this.pending();
    if (this.busy() || (!text && !images.length)) return;
    this.recognizer?.stop();
    this.busy.set(true);
    const done = this.mood.begin('chat');
    this.error.set('');
    const index = this.messages().length;
    // En el teléfono la ruta de la PWA no dice nada del proyecto: sin contexto de pantalla.
    const context = contextOverride ? { ...contextOverride, route: this.url().split('?')[0] } : this.withContext() && !this.page() ? { ...this.ctx(), route: this.url().split('?')[0] } : undefined;

    // Muestra el mensaje enseguida, antes de la respuesta.
    const optimistic: ChatMessageDto = { role: 'user', content: text, at: new Date().toISOString(), context };
    const prev = this.session();
    this.session.set({
      id: prev?.id ?? '',
      title: prev?.title ?? (text || 'Imagen').slice(0, 70),
      createdAt: prev?.createdAt ?? optimistic.at,
      updatedAt: optimistic.at,
      providerSession: prev?.providerSession,
      messages: [...(prev?.messages ?? []), optimistic],
    });
    if (images.length) this.localImages.update((m) => ({ ...m, [index]: images.map((i) => i.url) }));
    this.draft.set('');
    this.pending.set([]);
    this.grow();

    try {
      const r = await this.client.chatSend({
        sessionId: prev?.id || undefined,
        text,
        images: images.map(({ name, mediaType, base64 }) => ({ name, mediaType, base64 })),
        context,
      });
      this.session.set(r.session);
      this.conversations.select(r.session.id);
      void this.refreshList();
    } catch (e) {
      this.session.set(prev);
      this.draft.set(text);
      this.pending.set(images);
      this.error.set((e as Error).message);
      this.mood.fail();
    } finally {
      this.busy.set(false);
      done();
    }
  }
}

function readLocal(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function writeLocal(k: string, v: string): void {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* sin almacenamiento */
  }
}
