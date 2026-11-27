import { ChangeDetectionStrategy, Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { PipelineStatusDto, RemoteRunDto, RunPreviewDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from '../shared/icon';

const SIZES = [
  { id: 'normal', label: 'iPhone', width: 390, height: 844 },
  { id: 'chico', label: 'Pequeño', width: 375, height: 667 },
  { id: 'grande', label: 'Grande', width: 430, height: 932 },
] as const;

/**
 * Teléfono → «Mi app»: la app del proyecto que corre en la computadora.
 * Muestra si está en ejecución, una vista a tamaño de teléfono de cada web (captura que
 * genera la computadora), los problemas al ejecutar con su corrección por Guardian
 * y el avance de la construcción. Iniciar la app se aprueba en la computadora.
 */
@Component({
  selector: 'app-mi-app',
  imports: [FormsModule, Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="page">
      <header class="head">
        <div>
          <h1>Mi app</h1>
          <p class="muted">{{ client.project().name ?? 'Proyecto' }} · en tu computadora</p>
        </div>
        <span class="pill" [class.pill--on]="run()?.running">
          <span class="dot" aria-hidden="true"></span>{{ run()?.running ? (run()?.ready ? 'En ejecución' : 'Arrancando…') : 'Detenida' }}
        </span>
      </header>

      @if (!client.isRelay) {
        <p class="note" role="status">«Mi app» muestra desde el teléfono la app que corre en tu computadora. Aquí, en la computadora, usa <a routerLink="/ejecutar">Ejecutar</a>.</p>
      }
      @if (error()) { <p class="note note--bad" role="alert">{{ error() }}</p> }

      @if (run(); as r) {
        @if (!r.running) {
          <div class="note">
            <app-icon name="play" [size]="18" />
            <span>La app no está en ejecución. Por seguridad, iniciarla se aprueba en la computadora: abre Guardian → <strong>Ejecutar</strong>. Esta vista se actualiza sola cuando arranque.</span>
          </div>
        } @else {
          @if (r.webs.length > 1) {
            <div class="chips" role="tablist" aria-label="Web">
              @for (w of r.webs; track w.url) {
                <button type="button" class="chip" role="tab" [class.is-on]="web() === w.url" [attr.aria-selected]="web() === w.url" (click)="pickWeb(w.url)">{{ w.name }}</button>
              }
            </div>
          }
          <form class="tools" (ngSubmit)="shoot()">
            <label class="path">
              <span class="sr">Ruta</span>
              <span class="path__base">{{ host() }}</span>
              <input name="path" [(ngModel)]="path" placeholder="/" autocomplete="off" autocapitalize="off" spellcheck="false" />
            </label>
            <button type="submit" class="btn btn-primary" [disabled]="loading() || !r.ready">
              <app-icon name="refresh" [size]="16" /> {{ loading() ? 'Cargando…' : 'Ver' }}
            </button>
          </form>
          <div class="sizes" role="radiogroup" aria-label="Tamaño">
            @for (s of sizes; track s.id) {
              <button type="button" class="size" role="radio" [class.is-on]="size().id === s.id" [attr.aria-checked]="size().id === s.id" [title]="s.width + '×' + s.height" (click)="pickSize(s.id)">{{ s.label }}</button>
            }
            <label class="auto"><input type="checkbox" [checked]="auto()" (change)="auto.set(!auto())" /> Auto</label>
          </div>

          <figure class="device" [style.aspect-ratio]="size().width + ' / ' + size().height">
            @if (shot(); as s) {
              <img [src]="s.image" [alt]="'Vista de ' + s.url" />
            } @else {
              <span class="device__empty muted">{{ r.ready ? (loading() ? 'Generando la vista…' : 'Pulsa Ver para mostrar la app.') : 'Esperando a que la app responda…' }}</span>
            }
            @if (loading() && shot()) { <span class="device__busy" aria-hidden="true"></span> }
          </figure>
          @if (shot(); as s) { <p class="muted center">{{ s.url }} · {{ time(s.at) }}</p> }
        }

        @if (r.issues.length) {
          <h2>Problemas al ejecutar</h2>
          <ul class="issues">
            @for (i of r.issues; track i.id) {
              <li class="issue" [class.issue--warn]="i.severity === 'warning'">
                <strong>{{ i.title }}</strong>
                <span class="muted">{{ i.detail }}</span>
                @if (i.evidence) { <code>{{ i.evidence }}</code> }
                @if (i.task) {
                  <button type="button" class="btn btn-primary" [disabled]="sent().has(i.id)" (click)="fix(i.id, i.task)">
                    <app-icon name="spark" [size]="16" /> {{ sent().has(i.id) ? 'Encargado a Guardian' : 'Solucionar con Guardian' }}
                  </button>
                }
              </li>
            }
          </ul>
        }
      }

      @if (status(); as st) {
        <h2>Avance</h2>
        <div class="stats">
          @if (st.build?.active) {
            <a class="stat" routerLink="/progreso">
              <span class="stat__n">{{ st.build!.percent }}%</span>
              <span class="stat__l">Construcción</span>
              @if (st.build!.next; as n) { <span class="muted">Siguiente: {{ n.title }}</span> }
            </a>
          }
          @if (st.production; as p) {
            <div class="stat">
              <span class="stat__n">{{ p.score }}</span>
              <span class="stat__l">Producción</span>
              <span class="muted">{{ p.ready ? 'Lista para publicar' : p.failing.length + ' control(es) por resolver' }}</span>
            </div>
          }
          <a class="stat" routerLink="/propuestas">
            <span class="stat__n">{{ st.proposals.pending }}</span>
            <span class="stat__l">Propuestas</span>
            <span class="muted">esperando tu decisión</span>
          </a>
        </div>
      }
    </section>
  `,
  styles: `
    :host { display: block; }
    .page { display: grid; gap: var(--space-4); max-width: 560px; margin: 0 auto; padding: var(--space-4) var(--space-4) calc(var(--space-8) * 3); }
    .head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-3); }
    h1 { margin: 0; font-size: var(--font-2xl); }
    h2 { margin: var(--space-2) 0 0; font-size: var(--font-lg); }
    .head p { margin: var(--space-1) 0 0; }
    .pill { display: inline-flex; align-items: center; gap: var(--space-2); flex: none; padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--color-surface-alt); font-size: var(--font-sm); }
    .dot { width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--color-text-muted); }
    .pill--on .dot { background: var(--color-success); }
    .note { display: flex; gap: var(--space-3); align-items: flex-start; margin: 0; padding: var(--space-3) var(--space-4); border-radius: var(--radius-lg); background: var(--color-info-soft); font-size: var(--font-sm); }
    .note--bad { background: var(--color-warning-soft); }
    .chips { display: flex; gap: var(--space-2); overflow-x: auto; }
    .chip { flex: none; padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .chip.is-on { background: var(--color-primary-soft); border-color: var(--color-primary); color: var(--color-primary); }
    .tools { display: flex; gap: var(--space-2); }
    .path { flex: 1; min-width: 0; display: flex; align-items: center; border: 1px solid var(--color-border); border-radius: var(--radius-full); background: var(--color-surface-alt); padding-left: var(--space-3); }
    .path__base { color: var(--color-text-muted); font-size: var(--font-xs); white-space: nowrap; }
    .path input { flex: 1; min-width: 0; border: 0; background: none; color: var(--color-text); font: inherit; font-size: var(--font-base); padding: var(--space-2) var(--space-3) var(--space-2) 0; outline: none; }
    .path:focus-within { outline: 2px solid var(--color-primary); outline-offset: 1px; }
    .sizes { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
    .size { padding: var(--space-1) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-full); background: none; color: var(--color-text); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .size.is-on { border-color: var(--color-primary); color: var(--color-primary); }
    .auto { display: inline-flex; align-items: center; gap: var(--space-1); margin-left: auto; font-size: var(--font-sm); }
    .device { position: relative; width: min(100%, 320px); margin: 0 auto; padding: var(--space-2); border-radius: var(--radius-xl); background: var(--color-ink); box-shadow: 0 var(--space-4) var(--space-8) var(--color-shadow-soft); box-sizing: content-box; display: grid; place-items: center; overflow: hidden; }
    .device img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top; border-radius: var(--radius-lg); background: var(--color-surface); }
    .device__empty { padding: var(--space-6); text-align: center; color: var(--color-surface-alt); }
    .device__busy { position: absolute; inset: var(--space-2); border-radius: var(--radius-lg); background: var(--color-glow-soft); animation: pulse var(--dur-slow) var(--ease-standard) infinite alternate; }
    @keyframes pulse { from { opacity: 0.2; } to { opacity: 0.6; } }
    .center { text-align: center; margin: 0; overflow-wrap: anywhere; }
    .issues { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-3); }
    .issue { display: grid; gap: var(--space-2); padding: var(--space-3) var(--space-4); border-radius: var(--radius-lg); background: var(--color-warning-soft); }
    .issue--warn { background: var(--color-surface-alt); }
    .issue code { font-size: var(--font-xs); overflow-wrap: anywhere; }
    .issue .btn { justify-self: start; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--space-3); }
    .stat { display: grid; gap: var(--space-1); padding: var(--space-3) var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface-alt); color: var(--color-text); text-decoration: none; }
    .stat__n { font-size: var(--font-2xl); font-weight: 700; }
    .stat__l { font-weight: 600; font-size: var(--font-sm); }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
    @media (prefers-reduced-motion: reduce) { .device__busy { animation: none; } }
  `,
})
export class MiApp implements OnInit, OnDestroy {
  protected readonly client = inject(GuardianClient);
  protected readonly sizes = SIZES;
  protected readonly run = signal<RemoteRunDto | undefined>(undefined);
  protected readonly status = signal<PipelineStatusDto | undefined>(undefined);
  protected readonly shot = signal<RunPreviewDto | undefined>(undefined);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly auto = signal(false);
  protected readonly sent = signal(new Set<string>());
  protected readonly size = signal<(typeof SIZES)[number]>(SIZES[0]);
  private readonly picked = signal('');
  protected path = '/';
  /** Web elegida (o la primera en marcha). */
  protected readonly web = computed(() => {
    const webs = this.run()?.webs ?? [];
    return webs.find((w) => w.url === this.picked())?.url ?? webs[0]?.url ?? '';
  });
  protected readonly host = computed(() => {
    try {
      return new URL(this.web()).host;
    } catch {
      return '';
    }
  });
  private timer: ReturnType<typeof setInterval> | undefined;
  private tick = 0;
  private wasReady = false;

  ngOnInit(): void {
    // Solo tiene sentido desde el teléfono vinculado: en la computadora no se consulta nada.
    if (!this.client.isRelay) return;
    void this.refresh();
    // Estado cada 5 s; con «Auto», la vista cada 15 s (solo con la pantalla visible).
    this.timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void this.refresh();
      if (this.auto() && ++this.tick % 3 === 0) void this.shoot();
    }, 5000);
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
  }

  private async refresh(): Promise<void> {
    try {
      const [r, st] = await Promise.all([this.client.runState(), this.client.pipelineStatus()]);
      this.run.set(r);
      this.status.set(st);
      this.error.set('');
      // La primera vez que la app responde, se muestra sola.
      if (r.running && r.ready && !this.wasReady && !this.shot()) void this.shoot();
      this.wasReady = r.running && r.ready;
      if (!r.running) this.shot.set(undefined);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected pickWeb(url: string): void {
    this.picked.set(url);
    this.shot.set(undefined);
    void this.shoot();
  }

  protected pickSize(id: string): void {
    this.size.set(SIZES.find((s) => s.id === id) ?? SIZES[0]);
    void this.shoot();
  }

  protected async shoot(): Promise<void> {
    if (this.loading() || !this.web()) return;
    this.loading.set(true);
    try {
      const s = this.size();
      this.shot.set(await this.client.runPreview(this.web(), this.path.trim() || '/', { width: s.width, height: s.height }));
      this.error.set('');
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.loading.set(false);
    }
  }

  protected async fix(id: string, task: string): Promise<void> {
    try {
      await this.client.taskStart({ task, files: [] });
      this.sent.update((s) => new Set(s).add(id));
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected time(at: string): string {
    return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
}
