import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GuardianClient } from '../core/guardian-client';
import { PREVIEWS } from '../core/design.generated';
import { Icon } from '../shared/icon';

type Mode = 'web' | 'mobile' | 'both';

/** Solo http(s). No usamos bypassSecurityTrust* (regla SEC-XSS): el src se asigna tras validar. */
function safeUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Vista previa del proyecto en desarrollo: web y móvil lado a lado, con el
 * mismo código. En escritorio puede abrirse como ventana emergente.
 */
@Component({
  selector: 'app-vista-previa',
  imports: [FormsModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Vista previa</h1>
    <form class="card toolbar" (submit)="$event.preventDefault(); load()">
      <input [(ngModel)]="draft" name="url" placeholder="http://localhost:4200" aria-label="URL a previsualizar" />
      <div class="seg" role="group" aria-label="Modo">
        <button type="button" class="btn" [class.btn-primary]="currentMode() === 'web'" (click)="currentMode.set('web')"><app-icon name="monitor" [size]="18" /> Web</button>
        <button type="button" class="btn" [class.btn-primary]="currentMode() === 'mobile'" (click)="currentMode.set('mobile')"><app-icon name="phone" [size]="18" /> Móvil</button>
        <button type="button" class="btn" [class.btn-primary]="currentMode() === 'both'" (click)="currentMode.set('both')">Ambas</button>
      </div>
      <button class="btn btn-primary" type="submit">Cargar</button>
      <button class="btn" type="button" (click)="popout()" [disabled]="!src()"><app-icon name="external" [size]="18" /> Ventana</button>
    </form>
    @if (invalid()) { <p class="badge badge-danger">URL no válida (solo http/https).</p> }

    <div class="stage" [class.stage--both]="currentMode() === 'both'">
      @if (currentMode() !== 'mobile') {
        <section class="frame-web" #webBox>
          <div class="frame-web__scaler" [style.width.px]="previews.web.width" [style.height.px]="previews.web.height" [style.transform]="'scale(' + webScale() + ')'">
            <iframe #webFrame title="Vista web" sandbox="allow-scripts allow-same-origin allow-forms" [style.width.px]="previews.web.width" [style.height.px]="previews.web.height"></iframe>
          </div>
        </section>
      }
      @if (currentMode() !== 'web') {
        <section class="device" [attr.aria-label]="previews.mobile.label">
          <div class="device__screen" [style.width.px]="previews.mobile.width" [style.height.px]="previews.mobile.height">
            <iframe #mobileFrame title="Vista móvil" sandbox="allow-scripts allow-same-origin allow-forms" [style.width.px]="previews.mobile.width" [style.height.px]="previews.mobile.height"></iframe>
          </div>
          <p class="muted">{{ previews.mobile.label }} · {{ previews.mobile.width }}×{{ previews.mobile.height }}</p>
        </section>
      }
    </div>
  `,
  styles: `
    .toolbar { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; margin-bottom: var(--space-4); }
    .toolbar input { flex: 1 1 240px; }
    .seg { display: flex; gap: var(--space-1); }
    .stage { display: grid; gap: var(--space-6); }
    .stage--both { grid-template-columns: 1fr auto; align-items: start; }
    .frame-web { overflow: hidden; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); min-height: 240px; }
    .frame-web__scaler { transform-origin: top left; }
    iframe { border: 0; display: block; background: var(--color-surface); }
    .device { display: grid; justify-items: center; gap: var(--space-2); }
    .device__screen {
      overflow: hidden;
      border: 12px solid var(--color-text);
      border-radius: var(--radius-lg);
      box-sizing: content-box;
    }
    @media (max-width: 960px) { .stage--both { grid-template-columns: 1fr; } }
  `,
})
export class VistaPrevia {
  readonly url = input<string>('');
  readonly modo = input<Mode>('both');

  private readonly client = inject(GuardianClient);
  protected readonly previews = PREVIEWS;
  protected readonly draft = signal('');
  protected readonly src = signal<string | undefined>(undefined);
  protected readonly invalid = signal(false);
  protected readonly currentMode = signal<Mode>('both');
  protected readonly webWidth = signal(0);
  protected readonly webScale = computed(() => (this.webWidth() ? Math.min(1, this.webWidth() / this.previews.web.width) : 0.5));

  private readonly webBox = viewChild<ElementRef<HTMLElement>>('webBox');
  private readonly webFrame = viewChild<ElementRef<HTMLIFrameElement>>('webFrame');
  private readonly mobileFrame = viewChild<ElementRef<HTMLIFrameElement>>('mobileFrame');

  constructor() {
    effect(() => {
      const fromQuery = this.url();
      if (fromQuery) {
        this.draft.set(fromQuery);
        this.load();
      }
      this.currentMode.set(this.modo() ?? 'both');
    });
    // El src se asigna en el DOM solo con URLs validadas.
    effect(() => {
      const s = this.src();
      for (const f of [this.webFrame(), this.mobileFrame()]) if (f && s && f.nativeElement.src !== s) f.nativeElement.src = s;
    });
    effect((onCleanup) => {
      const box = this.webBox()?.nativeElement;
      if (!box) return;
      const ro = new ResizeObserver(([e]) => this.webWidth.set(e?.contentRect.width ?? 0));
      ro.observe(box);
      onCleanup(() => ro.disconnect());
    });
  }

  load() {
    const s = safeUrl(this.draft());
    this.invalid.set(!s);
    this.src.set(s);
  }

  popout() {
    const s = this.src();
    if (s) void this.client.openPreview(s, this.currentMode());
  }
}
