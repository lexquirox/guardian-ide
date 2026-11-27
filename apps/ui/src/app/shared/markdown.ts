import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Icon } from './icon';

/**
 * Markdown seguro para las respuestas del chat: títulos, secciones, listas, tablas,
 * citas, negrita, cursiva, código en línea y controles (SEC-…, BR-…) como etiquetas.
 * No usa innerHTML: todo se pinta como texto con plantillas de Angular.
 * Las secciones conocidas (Resumen, Recomendación, Opciones, Controles y reglas,
 * Riesgos, Pasos, Encargo) tienen su propio estilo para decidir de un vistazo.
 */
export type Inline = { t: 'text' | 'b' | 'i' | 'code' | 'ctrl'; v: string };
export type Block =
  | { k: 'h'; level: number; inl: Inline[] }
  | { k: 'p'; inl: Inline[] }
  | { k: 'ul'; items: { inl: Inline[]; warn: boolean }[] }
  | { k: 'ol'; items: { inl: Inline[]; warn: boolean }[] }
  | { k: 'table'; head: Inline[][]; labels: string[]; rows: Inline[][][] }
  | { k: 'quote'; inl: Inline[] }
  | { k: 'controls'; ids: string[] }
  | { k: 'hr' };
export type Tone = 'plain' | 'summary' | 'decision' | 'options' | 'controls' | 'risks' | 'steps' | 'task';
export interface Section {
  title?: Inline[];
  titleText?: string;
  tone: Tone;
  blocks: Block[];
}

const CTRL = /^(?:SEC|BR|PROD)-[A-Z0-9-]*[A-Z0-9]$/;
const TOKEN = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\s][^*\n]*\*)|\b((?:SEC|BR|PROD)-[A-Z0-9-]*[A-Z0-9])\b/g;

export function inline(src: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(src); m; m = TOKEN.exec(src)) {
    if (m.index > last) out.push({ t: 'text', v: src.slice(last, m.index) });
    if (m[1]) out.push({ t: 'code', v: m[1].slice(1, -1) });
    else if (m[2]) {
      const v = m[2].slice(2, -2);
      out.push(CTRL.test(v) ? { t: 'ctrl', v } : { t: 'b', v });
    } else if (m[3]) out.push({ t: 'i', v: m[3].slice(1, -1) });
    else if (m[4]) out.push({ t: 'ctrl', v: m[4] });
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push({ t: 'text', v: src.slice(last) });
  return out;
}

function cells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
}

function plain(inl: Inline[]): string {
  return inl.map((x) => x.v).join('');
}

export function toneOf(title: string): Tone {
  const t = title.toLowerCase();
  if (/resumen|conclusi/.test(t)) return 'summary';
  if (/recomendaci|decisi/.test(t)) return 'decision';
  if (/opcion|alternativ/.test(t)) return 'options';
  if (/control|regla/.test(t)) return 'controls';
  if (/riesgo/.test(t)) return 'risks';
  if (/paso|siguiente|plan/.test(t)) return 'steps';
  if (/encargo/.test(t)) return 'task';
  return 'plain';
}

export function parseMarkdown(src: string): Section[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const sections: Section[] = [{ tone: 'plain', blocks: [] }];
  const cur = () => sections[sections.length - 1]!;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }
    // Línea final "Controles: SEC-…, BR-…" → etiquetas.
    const ctrlLine = /^controles:\s*(.+)$/i.exec(trimmed);
    if (ctrlLine) {
      const ids = [...ctrlLine[1]!.matchAll(/\b((?:SEC|BR|PROD)-[A-Z0-9-]*[A-Z0-9])\b/g)].map((m) => m[1]!);
      cur().blocks.push(ids.length ? { k: 'controls', ids } : { k: 'p', inl: inline(trimmed) });
      i++;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (h) {
      const level = h[1]!.length;
      const text = h[2]!.replace(/\s+#+$/, '');
      if (level <= 3) sections.push({ title: inline(text), titleText: text, tone: toneOf(text), blocks: [] });
      else cur().blocks.push({ k: 'h', level, inl: inline(text) });
      i++;
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      cur().blocks.push({ k: 'hr' });
      i++;
      continue;
    }
    if (trimmed.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('|')) {
        const c = cells(lines[i]!);
        if (!c.every((x) => /^:?-{2,}:?$/.test(x))) rows.push(c);
        i++;
      }
      if (rows.length) {
        const [head, ...body] = rows;
        cur().blocks.push({ k: 'table', head: head!.map(inline), labels: head!.map((x) => plain(inline(x))), rows: body.map((r) => r.map(inline)) });
      }
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) buf.push(lines[i]!.trim().replace(/^>\s?/, '')), i++;
      cur().blocks.push({ k: 'quote', inl: inline(buf.join(' ')) });
      continue;
    }
    const isUl = (l: string) => /^\s*[-*•]\s+/.test(l);
    const isOl = (l: string) => /^\s*\d+[.)]\s+/.test(l);
    if (isUl(line) || isOl(line)) {
      const ordered = isOl(line);
      const items: { inl: Inline[]; warn: boolean }[] = [];
      let buf = '';
      const flush = () => {
        if (!buf) return;
        const warn = /^(⚠️?|❌|✗)\s*/.test(buf);
        items.push({ inl: inline(buf.replace(/^(⚠️?|❌|✗|✅|✓)\s*/, '')), warn });
        buf = '';
      };
      while (i < lines.length) {
        const l = lines[i]!;
        if ((ordered ? isOl(l) : isUl(l)) && !/^\s{4,}/.test(l)) {
          flush();
          buf = l.replace(ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/, '');
        } else if (l.trim() && /^\s+/.test(l)) {
          buf += ` ${l.trim().replace(/^[-*•]\s+/, '— ')}`;
        } else break;
        i++;
      }
      flush();
      cur().blocks.push(ordered ? { k: 'ol', items } : { k: 'ul', items });
      continue;
    }
    // Párrafo: hasta línea vacía o un bloque distinto.
    const buf: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const l = lines[i]!.trim();
      if (!l || /^(#{1,6}\s|\||>|[-*•]\s|\d+[.)]\s|controles:)/i.test(l)) break;
      buf.push(l);
      i++;
    }
    cur().blocks.push({ k: 'p', inl: inline(buf.join(' ')) });
  }
  return sections.filter((s) => s.title || s.blocks.length);
}

const ICON: Record<Tone, string> = { plain: 'chevron', summary: 'spark', decision: 'check', options: 'layers', controls: 'shield', risks: 'alert', steps: 'flag', task: 'inbox' };

@Component({
  selector: 'app-md',
  imports: [Icon, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #inl let-parts>
      @for (x of parts; track $index) {
        @switch (x.t) {
          @case ('b') { <strong>{{ x.v }}</strong> }
          @case ('i') { <em>{{ x.v }}</em> }
          @case ('code') { <code class="ic">{{ x.v }}</code> }
          @case ('ctrl') { <span class="ctrl" [class.ctrl--br]="x.v.startsWith('BR-')" [class.ctrl--bad]="unknown().includes(x.v)" [title]="unknown().includes(x.v) ? 'No existe en la política' : x.v">{{ x.v }}</span> }
          @default { {{ x.v }} }
        }
      }
    </ng-template>

    @for (s of sections(); track $index) {
      <section class="sec" [class]="'sec sec--' + s.tone">
        @if (s.title) {
          <h4 class="sec__title"><app-icon [name]="icon(s.tone)" [size]="12" /><span><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: s.title }" /></span></h4>
        }
        @for (b of s.blocks; track $index) {
          @switch (b.k) {
            @case ('p') { <p><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: b.inl }" /></p> }
            @case ('h') { <h5><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: b.inl }" /></h5> }
            @case ('quote') { <blockquote><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: b.inl }" /></blockquote> }
            @case ('hr') { <hr /> }
            @case ('ul') {
              <ul>@for (it of b.items; track $index) { <li [class.warn]="it.warn">@if (it.warn) { <app-icon name="alert" [size]="12" class="li-ic" /> }<span><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: it.inl }" /></span></li> }</ul>
            }
            @case ('ol') {
              <ol>@for (it of b.items; track $index; let n = $index) { <li [class.warn]="it.warn"><span class="num">{{ n + 1 }}</span><span><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: it.inl }" /></span></li> }</ol>
            }
            @case ('table') {
              <div class="tbl">
                <table>
                  <thead><tr>@for (c of b.head; track $index) { <th><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: c }" /></th> }</tr></thead>
                  <tbody>
                    @for (r of b.rows; track $index) {
                      <tr>@for (c of r; track $index; let ci = $index) { <td [attr.data-label]="b.labels[ci] ?? ''"><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: c }" /></td> }</tr>
                    }
                  </tbody>
                </table>
              </div>
            }
            @case ('controls') {
              <p class="ctrls"><span class="muted">Controles aplicados</span>@for (id of b.ids; track id) { <span class="ctrl" [class.ctrl--br]="id.startsWith('BR-')" [class.ctrl--bad]="unknown().includes(id)">{{ id }}</span> }</p>
            }
          }
        }
      </section>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--space-3); container-type: inline-size; font-size: var(--font-sm); line-height: 1.55; }
    p { margin: 0; overflow-wrap: anywhere; }
    .sec { display: grid; gap: var(--space-2); }
    .sec__title { display: flex; align-items: center; gap: var(--space-2); margin: 0; color: var(--color-text-muted); font-size: var(--font-xs); font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
    .sec--summary p:first-of-type { font-size: var(--font-base); font-weight: 500; }
    .sec--decision { padding: var(--space-3); border: 1px solid var(--color-primary); border-radius: var(--radius-md); background: var(--color-primary-soft); }
    .sec--decision .sec__title { color: var(--color-primary); }
    .sec--risks { padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-warning-soft); }
    .sec--risks .sec__title { color: var(--color-warning); }
    .sec--controls .sec__title { color: var(--color-success); }
    .sec--task { padding: var(--space-3); border: 1px dashed var(--color-border); border-radius: var(--radius-md); }
    h5 { margin: var(--space-1) 0 0; font-size: var(--font-sm); }
    ul, ol { display: grid; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
    ul li { position: relative; display: flex; gap: var(--space-2); padding-left: var(--space-3); }
    ul li:not(.warn)::before { content: ''; position: absolute; left: 2px; top: 0.65em; width: 5px; height: 5px; border-radius: var(--radius-full); background: var(--color-text-muted); }
    .sec--controls ul li:not(.warn)::before { background: var(--color-success); }
    li.warn { padding-left: 0; color: var(--color-warning); }
    .li-ic { flex: none; margin-top: 3px; }
    ol li { display: flex; gap: var(--space-2); align-items: flex-start; }
    .num { display: grid; place-items: center; flex: none; width: 20px; height: 20px; margin-top: 1px; border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-primary); font-size: var(--font-xs); font-weight: 700; }
    blockquote { margin: 0; padding-left: var(--space-3); border-left: 3px solid var(--color-border); color: var(--color-text-muted); }
    hr { width: 100%; border: 0; border-top: 1px solid var(--color-border); }
    .ic { padding: 0 var(--space-1); border-radius: var(--radius-sm); background: var(--color-surface); font: 0.92em ui-monospace, SFMono-Regular, Menlo, monospace; }
    .ctrl { display: inline-block; padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); font: 600 var(--font-xs) ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; }
    .ctrl--br { background: var(--color-info-soft); color: var(--color-info); }
    .ctrl--bad { background: var(--color-warning-soft); color: var(--color-danger); text-decoration: line-through; }
    .ctrls { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); padding-top: var(--space-2); border-top: 1px solid var(--color-border); }
    .muted { margin-right: var(--space-1); color: var(--color-text-muted); font-size: var(--font-xs); }
    .tbl { max-width: 100%; overflow-x: auto; border: 1px solid var(--color-border); border-radius: var(--radius-md); }
    table { width: 100%; border-collapse: collapse; font-size: var(--font-xs); }
    th, td { padding: var(--space-2); border-bottom: 1px solid var(--color-border); text-align: left; vertical-align: top; }
    th { background: var(--color-surface); color: var(--color-text-muted); font-weight: 600; }
    tr:last-child td { border-bottom: 0; }
    /* Panel estrecho: cada fila como tarjeta con su etiqueta. */
    @container (max-width: 480px) {
      .tbl { border: 0; }
      table, tbody, tr, td { display: block; width: 100%; }
      thead { display: none; }
      tr { margin-bottom: var(--space-2); padding: var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); }
      td { padding: var(--space-1) 0; border: 0; }
      td::before { content: attr(data-label); display: block; color: var(--color-text-muted); font-size: var(--font-xs); font-weight: 600; }
      td:first-child { font-size: var(--font-sm); font-weight: 600; }
      td:first-child::before { display: none; }
    }
  `,
})
export class Markdown {
  readonly text = input('');
  /** Ids que Guardian marcó como inexistentes (se tachan). */
  readonly unknown = input<string[]>([]);
  protected readonly sections = computed(() => parseMarkdown(this.text()));
  protected icon(t: Tone): string {
    return ICON[t];
  }
}
