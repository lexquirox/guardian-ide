import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

interface Tok {
  t: string;
  k: 'key' | 'str' | 'num' | 'lit' | 'p';
}

/** Visor JSON con números de línea y colores del tema (claves violeta, strings verdes). */
@Component({
  selector: 'app-json-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="json" role="group" [attr.aria-label]="label()">
      @for (line of lines(); track $index) {
        <div class="row"><span class="ln">{{ $index + 1 }}</span><span class="code">@for (tok of line; track $index) {<span [class]="'t-' + tok.k">{{ tok.t }}</span>}</span></div>
      }
    </div>
  `,
  styles: `
    .json {
      padding: var(--space-3) var(--space-3) var(--space-3) 0;
      overflow: auto;
      border-radius: var(--radius-md);
      background: var(--color-surface-alt);
      font: var(--font-sm) / 1.7 ui-monospace, SFMono-Regular, Menlo, monospace;
      color: var(--color-text);
    }
    .row { display: flex; white-space: pre; }
    .ln { flex: none; display: inline-block; width: 36px; padding-right: var(--space-3); text-align: right; color: var(--color-text-muted); user-select: none; }
    .t-key { color: var(--color-accent); }
    .t-str { color: var(--color-success); }
    .t-num { color: var(--color-warning); }
    .t-lit { color: var(--color-info); }
  `,
})
export class JsonView {
  readonly value = input<unknown>();
  readonly label = input('JSON');

  protected readonly lines = computed<Tok[][]>(() => {
    const text = JSON.stringify(this.value() ?? {}, null, 2) ?? '';
    return text.split('\n').map((line) => {
      const out: Tok[] = [];
      const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?)|(true|false|null)|([^"\d\-tfn]+|.)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        if (m[1] && m[2]) out.push({ t: m[1], k: 'key' }, { t: m[2], k: 'p' });
        else if (m[1]) out.push({ t: m[1], k: 'str' });
        else if (m[3]) out.push({ t: m[3], k: 'num' });
        else if (m[4]) out.push({ t: m[4], k: 'lit' });
        else out.push({ t: m[0], k: 'p' });
      }
      return out;
    });
  });
}
