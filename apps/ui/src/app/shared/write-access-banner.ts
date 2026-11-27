import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import type { WriteAccessDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { Icon } from './icon';

/**
 * Aviso de permisos al abrir un proyecto: si Guardian no puede escribir donde aplica los
 * cambios (archivos de root tras un `sudo npm install`, carpetas de solo lectura), lo dice
 * antes de aprobar nada y ofrece el comando exacto. Con administrador, macOS pide tu
 * contraseña en su propio diálogo; Guardian no la ve ni la guarda, y queda en la auditoría.
 */
@Component({
  selector: 'app-write-access-banner',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible(); as wa) {
      <section class="wa" [class.wa--soft]="wa.onlyGenerated" role="alert" aria-live="polite">
        <span class="wa__icon"><app-icon name="shield" [size]="20" /></span>
        <div class="wa__body">
          <strong>{{ title(wa) }}</strong>
          <p class="small">{{ detail(wa) }}</p>
          <ul class="wa__list">
            @for (b of wa.blocked.slice(0, 8); track b.path) {
              <li>
                <code>{{ b.path === '.' ? '(carpeta del proyecto)' : b.path }}</code>
                @if (b.count && b.count > 1) { <span class="muted"> · {{ b.count }} archivos</span> }
                @if (b.owner) { <span class="muted"> · de {{ b.owner }}</span> }
                @if (b.generated) { <span class="tag">generado</span> }
              </li>
            }
            @if (wa.blocked.length > 8) { <li class="muted">y {{ wa.blocked.length - 8 }} más…</li> }
          </ul>
          @if (note()) { <p class="small wa__note">{{ note() }}</p> }
          <div class="wa__actions">
            @for (f of wa.fixes; track f.command) {
              <button type="button" class="btn btn-sm" [class.btn-primary]="f.admin" [disabled]="busy()" (click)="fix(f.command, f.admin)" [title]="f.command">
                {{ busy() ? 'Esperando…' : f.admin ? 'Corregir permisos (administrador)' : 'Quitar solo lectura' }}
              </button>
            }
            @if (busy()) { <button type="button" class="btn btn-sm" (click)="stopWaiting()">Dejar de esperar</button> }
            @if (wa.fixes.length) { <button type="button" class="btn btn-sm" (click)="copy(wa.fixes[0]!.command)">{{ copied() ? 'Copiado' : 'Copiar comando' }}</button> }
            <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="check()">Volver a comprobar</button>
            <button type="button" class="link small" (click)="hidden.set(true)">Ocultar</button>
          </div>
          @for (f of wa.fixes; track f.command) { <code class="wa__cmd small">{{ f.command }}</code> }
          <p class="small muted">También puedes pegarlo en tu Terminal; luego pulsa «Volver a comprobar».</p>
        </div>
      </section>
    }
  `,
  styles: `
    .wa { display: flex; gap: var(--space-3); margin-bottom: var(--space-4); padding: var(--space-4); border: 1px solid var(--color-warning); border-radius: var(--radius-lg); background: var(--color-warning-soft); }
    .wa--soft { border-color: var(--color-border); background: var(--color-surface-alt); }
    .wa--soft .wa__icon { color: var(--color-text-muted); }
    .muted { color: var(--color-text-muted); }
    .tag { margin-left: var(--space-1); padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text-muted); font-size: var(--font-xs); }
    .wa__icon { flex: none; display: grid; place-items: center; width: 36px; height: 36px; border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-warning); }
    .wa__body { flex: 1; min-width: 0; display: grid; gap: var(--space-2); }
    .wa__body p { margin: 0; }
    .small { font-size: var(--font-xs); }
    .wa__list { margin: 0; padding-left: var(--space-4); font-size: var(--font-xs); }
    .wa__note { color: var(--color-text-muted); }
    .wa__actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    .wa__cmd { overflow-wrap: anywhere; color: var(--color-text-muted); }
    .btn-sm { min-height: 34px; padding: 0 var(--space-3); font-size: var(--font-sm); }
    .link { border: 0; background: none; color: var(--color-text-muted); text-decoration: underline; font: inherit; cursor: pointer; }
  `,
})
export class WriteAccessBanner {
  private readonly client = inject(GuardianClient);
  protected readonly access = signal<WriteAccessDto | undefined>(undefined);
  protected readonly hidden = signal(false);
  protected readonly busy = signal(false);
  protected readonly note = signal('');
  protected readonly copied = signal(false);
  protected readonly visible = computed(() => {
    const a = this.access();
    return a && !a.ok && !this.hidden() ? a : undefined;
  });
  private waiting = '';

  constructor() {
    if (!this.client.isDesktop) return;
    // Al abrir o cambiar de proyecto.
    effect(() => {
      this.client.projectVersion();
      untracked(() => {
        this.hidden.set(false);
        void this.check();
      });
    });
    const off = this.client.terminal.onEvent((ev) => {
      if (ev.type !== 'exit' || ev.id !== this.waiting) return;
      this.waiting = '';
      this.busy.set(false);
      this.note.set(ev.code === 0 ? 'Permisos corregidos.' : (ev.note ?? `El comando terminó con código ${ev.code}.`));
      void this.check();
    });
    inject(DestroyRef).onDestroy(off);
  }

  protected async check(): Promise<void> {
    try {
      const a = await window.guardian?.projectWriteAccess();
      this.access.set(a);
      if (a?.ok) this.note.set('');
    } catch {
      this.access.set(undefined); // sin proyecto abierto
    }
  }

  protected title(wa: WriteAccessDto): string {
    if (wa.onlyGenerated) return wa.needsAdmin ? 'Algunos archivos generados pertenecen a otro usuario' : 'Algunos archivos generados están en solo lectura';
    return wa.needsAdmin ? 'Algunos archivos pertenecen a otro usuario' : 'Hay archivos del proyecto en solo lectura';
  }

  protected detail(wa: WriteAccessDto): string {
    const n = wa.total ?? wa.blocked.length;
    const what = `${n} elemento${n === 1 ? '' : 's'}`;
    if (wa.onlyGenerated)
      return `Puedes seguir cambiando el código con normalidad. Son ${what} de compilación o de ejecución (dist, logs, correos de prueba…), creados con sudo: Guardian no podrá regenerarlos ni borrarlos hasta devolverte la propiedad.`;
    return wa.needsAdmin
      ? `El resto del proyecto se puede cambiar; estos ${what} pertenecen a otro usuario (suele pasar tras usar sudo con npm) y Guardian no podrá aplicar cambios ni instalar dependencias en ellos hasta corregirlo.`
      : `Guardian no puede escribir en estos ${what}, así que no podrá aplicar cambios sobre ellos. El resto del proyecto no se ve afectado.`;
  }

  protected async copy(command: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(command);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2000);
    } catch {
      this.note.set('No se pudo copiar: selecciona el comando y cópialo a mano.');
    }
  }

  /** Si el diálogo del sistema quedó detrás o lo cerraste, no se queda bloqueado esperando. */
  protected stopWaiting(): void {
    this.waiting = '';
    this.busy.set(false);
    void this.check();
  }

  protected async fix(command: string, admin: boolean): Promise<void> {
    this.busy.set(true);
    this.note.set('');
    let r: Awaited<ReturnType<GuardianClient['terminal']['run']>>;
    try {
      r = await this.client.terminal.run(command, '', admin);
    } catch (e) {
      // Antes el error (p. ej. un comando demasiado largo) dejaba el botón en «Esperando…» para siempre.
      this.busy.set(false);
      this.note.set(`No se pudo ejecutar: ${e instanceof Error ? e.message : String(e)} Copia el comando y ejecútalo en tu Terminal.`);
      return;
    }
    if (r.kind === 'started') {
      this.waiting = r.id;
      if (admin) this.note.set('macOS te pedirá tu contraseña de administrador.');
      return;
    }
    this.busy.set(false);
    this.note.set(r.kind === 'denied' ? 'No se ejecutó: cancelaste el permiso.' : r.kind === 'blocked' ? r.reasons.join(' ') : r.kind === 'error' ? r.message : '');
  }
}
