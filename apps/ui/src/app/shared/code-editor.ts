import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, afterNextRender, effect, input, output, viewChild } from '@angular/core';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { indentationMarkers } from '@replit/codemirror-indentation-markers';
import { showMinimap } from '@replit/codemirror-minimap';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { sql } from '@codemirror/lang-sql';
import { yaml } from '@codemirror/lang-yaml';
import { HighlightStyle, StreamLanguage, bracketMatching, foldGutter, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { c, cpp, csharp, dart, java, kotlin } from '@codemirror/legacy-modes/mode/clike';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { go } from '@codemirror/legacy-modes/mode/go';
import { python } from '@codemirror/legacy-modes/mode/python';
import { ruby } from '@codemirror/legacy-modes/mode/ruby';
import { rust } from '@codemirror/legacy-modes/mode/rust';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { swift } from '@codemirror/legacy-modes/mode/swift';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { xml } from '@codemirror/legacy-modes/mode/xml';
import { tags as t } from '@lezer/highlight';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, StateField, type Extension } from '@codemirror/state';
import {
  EditorView,
  crosshairCursor,
  highlightSpecialChars,
  scrollPastEnd,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
  showTooltip,
  type Tooltip,
} from '@codemirror/view';
import type { DiagnosticDto } from '@guardian/contracts';

/** Hallazgos que impiden guardar (igual que en Guardian). */
const BLOCKING = new Set(['secreto-detectado', 'ruta-prohibida']);

function languageFor(lang: string): Extension {
  switch (lang) {
    case 'typescript':
      return javascript({ typescript: true, jsx: true });
    case 'javascript':
      return javascript({ jsx: true });
    case 'html':
      return html();
    case 'css':
      return css();
    case 'json':
      return json();
    case 'markdown':
      return markdown();
    case 'yaml':
      return yaml();
    case 'sql':
      return sql();
    // Lenguajes sin paquete propio de CodeMirror: modos clásicos (Flutter/Dart, móvil, backend).
    case 'dart':
      return StreamLanguage.define(dart);
    case 'kotlin':
      return StreamLanguage.define(kotlin);
    case 'java':
      return StreamLanguage.define(java);
    case 'swift':
      return StreamLanguage.define(swift);
    case 'python':
      return StreamLanguage.define(python);
    case 'go':
      return StreamLanguage.define(go);
    case 'ruby':
      return StreamLanguage.define(ruby);
    case 'rust':
      return StreamLanguage.define(rust);
    case 'shell':
      return StreamLanguage.define(shell);
    case 'xml':
      return StreamLanguage.define(xml);
    case 'toml':
      return StreamLanguage.define(toml);
    case 'dockerfile':
      return StreamLanguage.define(dockerFile);
    case 'c':
      return StreamLanguage.define(c);
    case 'cpp':
      return StreamLanguage.define(cpp);
    case 'csharp':
      return StreamLanguage.define(csharp);
    default:
      return [];
  }
}

/** Resaltado con los colores del sistema de diseño: funciona en temas claros y oscuros. */
const guardianHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword], color: 'var(--color-accent)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--color-success)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--color-warning)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))], color: 'var(--color-info)' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: 'var(--color-primary)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--color-text)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--color-text-muted)', fontStyle: 'italic' },
  { tag: [t.meta, t.annotation, t.processingInstruction], color: 'var(--color-primary-strong)' },
  { tag: t.heading, fontWeight: '700', color: 'var(--color-ink)' },
  { tag: t.invalid, color: 'var(--color-danger)' },
]);

/** Fragmento seleccionado, en líneas completas (para analizarlo con Guardian). */
export interface EditorSelection {
  text: string;
  startLine: number;
  endLine: number;
}

/** Selección expandida a líneas completas; undefined si no hay nada seleccionado. */
function selectionOf(state: EditorState): EditorSelection | undefined {
  const sel = state.selection.main;
  if (sel.empty || !state.sliceDoc(sel.from, sel.to).trim()) return undefined;
  const first = state.doc.lineAt(sel.from);
  // Si la selección termina al inicio de una línea, esa línea no cuenta.
  const last = state.doc.lineAt(sel.to > sel.from && state.doc.lineAt(sel.to).from === sel.to ? sel.to - 1 : sel.to);
  return { text: state.sliceDoc(first.from, last.to), startLine: first.number, endLine: last.number };
}

/** Colores del editor tomados de los tokens (cambian con el tema). */
const guardianTheme = EditorView.theme({
  '&': { height: '100%', color: 'var(--color-text)', backgroundColor: 'var(--color-surface)', fontSize: 'var(--font-sm)' },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', lineHeight: '1.6' },
  '.cm-content': { caretColor: 'var(--color-primary)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--color-primary)' },
  '.cm-gutters': { backgroundColor: 'var(--color-surface-alt)', color: 'var(--color-text-muted)', border: 'none' },
  '.cm-activeLine': { backgroundColor: 'var(--color-surface-alt)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--color-primary-soft)', color: 'var(--color-text)' },
  // Selección legible: un tono del color principal mezclado con el fondo, sin lavar el texto (como WebStorm).
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'color-mix(in srgb, var(--color-primary) 32%, var(--color-surface))' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--color-primary) 16%, transparent)' },
  '.cm-tooltip': { backgroundColor: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)' },
  '.cm-panels': { backgroundColor: 'var(--color-surface-alt)', color: 'var(--color-text)', borderColor: 'var(--color-border)' },
  // Buscador (⌘F): compacto y legible en ambos temas. Anula los estilos globales de input/label
  // (ancho 100 %, 44 px de alto) y el degradado claro de los botones de CodeMirror.
  '.cm-panel.cm-search': { position: 'relative', padding: 'var(--space-2) var(--space-8) var(--space-2) var(--space-3)', fontSize: 'var(--font-xs)', lineHeight: '2.4', borderBottom: '1px solid var(--color-border)' },
  '.cm-panel.cm-search input.cm-textfield': {
    display: 'inline-block', width: 'min(260px, 42%)', minHeight: '0', height: '28px', margin: '0 var(--space-2) 0 0', padding: '0 var(--space-2)',
    verticalAlign: 'middle', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--color-surface)',
    color: 'var(--color-text)', fontSize: 'var(--font-xs)', fontFamily: 'inherit',
  },
  '.cm-panel.cm-search input.cm-textfield:focus': { outline: 'none', borderColor: 'var(--color-primary)', boxShadow: '0 0 0 2px var(--color-primary-soft)' },
  '.cm-panel.cm-search input.cm-textfield::placeholder': { color: 'var(--color-text-muted)' },
  '.cm-panel.cm-search button.cm-button': {
    display: 'inline-flex', alignItems: 'center', height: '28px', margin: '0 var(--space-1) 0 0', padding: '0 var(--space-3)', verticalAlign: 'middle',
    border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--color-surface)', backgroundImage: 'none',
    color: 'var(--color-text)', fontSize: 'var(--font-xs)', fontFamily: 'inherit', cursor: 'pointer',
  },
  '.cm-panel.cm-search button.cm-button:hover': { borderColor: 'var(--color-primary)', color: 'var(--color-primary)' },
  '.cm-panel.cm-search button.cm-button:active': { backgroundImage: 'none', backgroundColor: 'var(--color-primary-soft)' },
  '.cm-panel.cm-search label': {
    display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)', margin: '0 var(--space-3) 0 var(--space-1)', verticalAlign: 'middle',
    color: 'var(--color-text-muted)', fontSize: 'var(--font-xs)', whiteSpace: 'nowrap', cursor: 'pointer',
  },
  '.cm-panel.cm-search input[type=checkbox]': {
    width: '14px', height: '14px', minHeight: '0', margin: '0', padding: '0', flex: 'none', accentColor: 'var(--color-primary)', cursor: 'pointer',
  },
  '.cm-panel.cm-search button[name=close]': {
    position: 'absolute', top: 'var(--space-2)', right: 'var(--space-2)', width: '24px', height: '24px', minHeight: '0', padding: '0',
    border: 'none', borderRadius: 'var(--radius-sm)', background: 'none', color: 'var(--color-text-muted)', fontSize: 'var(--font-base)', lineHeight: '24px', cursor: 'pointer',
  },
  '.cm-panel.cm-search button[name=close]:hover': { backgroundColor: 'var(--color-surface)', color: 'var(--color-text)' },
  '.cm-matchingBracket': { backgroundColor: 'var(--color-primary-soft)', outline: '1px solid var(--color-primary)' },
  '.cm-searchMatch': { backgroundColor: 'var(--color-warning-soft)' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--color-primary)', color: 'var(--color-primary-contrast)' },
  '.cm-completionIcon': { opacity: '0.8' },
  '.cm-foldGutter span': { color: 'var(--color-text-muted)' },
  '.cm-minimap-gutter': { borderLeft: '1px solid var(--color-border)' },
  '.cm-lintRange-warning': { backgroundImage: 'none', textDecoration: 'underline wavy var(--color-warning)', textUnderlineOffset: '3px' },
  '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy var(--color-danger)', textUnderlineOffset: '3px' },
  '.cm-tooltip.cm-guardian-ask': { border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', boxShadow: 'var(--shadow-md)', padding: '2px' },
  '.cm-guardian-ask button': { display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', minHeight: '28px', padding: '0 var(--space-3)', border: '0', borderRadius: 'var(--radius-sm)', background: 'var(--color-primary)', color: 'var(--color-primary-contrast)', font: 'inherit', fontSize: 'var(--font-xs)', fontWeight: '600', cursor: 'pointer' },
  '.cm-guardian-ask button:hover': { background: 'var(--color-primary-strong)' },
  '.cm-guardian-ask kbd': { fontFamily: 'inherit', fontSize: 'var(--font-xs)', opacity: '0.8' },
});

/**
 * Editor de código (CodeMirror 6) con diagnósticos de Guardian en el margen.
 * No usa eval ni estilos externos: compatible con la CSP del escritorio.
 */
@Component({
  selector: 'app-code-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div #host class="host"></div>`,
  styles: `
    :host { display: block; min-height: 0; height: 100%; }
    .host { height: 100%; }
  `,
})
export class CodeEditor implements OnDestroy {
  readonly content = input.required<string>();
  /** Identidad del documento: si cambia, se reemplaza el contenido. */
  readonly docId = input.required<string>();
  readonly language = input('text');
  readonly diagnostics = input<DiagnosticDto[]>([]);
  readonly changed = output<string>();
  readonly save = output<void>();
  /** Posición del cursor para la barra de estado (y la selección, para el contexto del chat). */
  readonly cursor = output<{ line: number; col: number; selected: number; selection?: EditorSelection }>();
  /** «Analizar con Guardian» sobre lo seleccionado (botón junto a la selección o ⌘⌥A). */
  readonly analyze = output<EditorSelection>();
  /** Muestra el botón «Analizar con Guardian» al seleccionar. */
  readonly canAnalyze = input(false);
  /** Minimapa a la derecha: apagado por defecto (ocupaba espacio sin aportar). */
  readonly minimap = input(false);
  /** Archivos grandes abiertos por partes: se pueden leer, buscar y copiar, no editar. */
  readonly readOnly = input(false);

  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
  private view?: EditorView;
  private readonly lang = new Compartment();
  private loadedDoc = '';

  constructor() {
    afterNextRender(() => this.create());

    // Cambio de archivo o recarga: reemplaza el documento.
    effect(() => {
      const id = this.docId();
      const text = this.content();
      const lang = this.language();
      const v = this.view;
      if (!v) return;
      if (id !== this.loadedDoc) {
        this.loadedDoc = id;
        v.setState(this.state(text, lang));
      }
    });

    effect(() => {
      const list = this.diagnostics();
      const v = this.view;
      if (v) v.dispatch(setDiagnostics(v.state, this.toCm(list, v.state)));
    });
  }

  private state(doc: string, lang: string): EditorState {
    return EditorState.create({
      doc,
      extensions: [
        EditorState.readOnly.of(this.readOnly()),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        foldGutter(),
        lintGutter(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        closeBrackets(),
        autocompletion({ activateOnTyping: true, icons: true }),
        indentationMarkers({ thickness: 1, colors: { light: 'var(--color-border)', dark: 'var(--color-border)', activeLight: 'var(--color-text-muted)', activeDark: 'var(--color-text-muted)' } }),
        search({ top: true }),
        EditorState.phrases.of({
          Find: 'Buscar',
          Replace: 'Reemplazar',
          next: 'siguiente',
          previous: 'anterior',
          all: 'todos',
          'match case': 'mayúsculas',
          'by word': 'palabra completa',
          regexp: 'regex',
          replace: 'reemplazar',
          'replace all': 'reemplazar todos',
          close: 'cerrar',
          'current match': 'coincidencia actual',
          'on line': 'en la línea',
          'Go to line': 'Ir a la línea',
          go: 'ir',
        }),
        scrollPastEnd(),
        ...(this.minimap()
          ? [
              showMinimap.compute(['doc'], () => ({
                create: () => {
                  const dom = document.createElement('div');
                  return { dom };
                },
                displayText: 'blocks' as const,
                showOverlay: 'mouse-over' as const,
              })),
            ]
          : []),
        syntaxHighlighting(guardianHighlight),
        EditorState.tabSize.of(2),
        this.lang.of(languageFor(lang)),
        keymap.of([
          { key: 'Mod-s', preventDefault: true, run: () => (this.save.emit(), true) },
          indentWithTab,
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) this.changed.emit(u.state.doc.toString());
          if (u.docChanged || u.selectionSet) {
            const sel = u.state.selection.main;
            const line = u.state.doc.lineAt(sel.head);
            this.cursor.emit({ line: line.number, col: sel.head - line.from + 1, selected: Math.abs(sel.to - sel.from), selection: selectionOf(u.state) });
          }
        }),
        ...(this.canAnalyze() ? [this.askTooltip(), keymap.of([{ key: 'Mod-Alt-a', preventDefault: true, run: (v) => this.ask(v.state) }])] : []),
        guardianTheme,
      ],
    });
  }

  private ask(state: EditorState): boolean {
    const s = selectionOf(state);
    if (!s) return false;
    this.analyze.emit(s);
    return true;
  }

  /** Botón flotante junto a la selección, como en los IDE con asistente. */
  private askTooltip(): Extension {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const make = (state: EditorState): readonly Tooltip[] => {
      const sel = state.selection.main;
      if (sel.empty || !selectionOf(state)) return [];
      return [
        {
          pos: sel.head,
          above: sel.head === sel.from,
          strictSide: false,
          arrow: false,
          create: (view) => {
            const dom = document.createElement('div');
            dom.className = 'cm-guardian-ask';
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.title = 'Guardian explica qué hace, con qué se relaciona en el proyecto y qué impacta';
            const label = document.createElement('span');
            label.textContent = 'Analizar con Guardian';
            const kbd = document.createElement('kbd');
            kbd.textContent = mac ? '⌘⌥A' : 'Ctrl+Alt+A';
            btn.append(label, kbd);
            // mousedown sin foco: la selección no se pierde al pulsar.
            btn.addEventListener('mousedown', (e) => e.preventDefault());
            btn.addEventListener('click', () => this.ask(view.state));
            dom.append(btn);
            return { dom };
          },
        },
      ];
    };
    return StateField.define<readonly Tooltip[]>({
      create: make,
      update: (value, tr) => (tr.docChanged || tr.selection ? make(tr.state) : value),
      provide: (f) => showTooltip.computeN([f], (state) => state.field(f)),
    });
  }

  private create(): void {
    this.loadedDoc = this.docId();
    this.view = new EditorView({ state: this.state(this.content(), this.language()), parent: this.host().nativeElement });
    this.view.dispatch(setDiagnostics(this.view.state, this.toCm(this.diagnostics(), this.view.state)));
  }

  private toCm(list: DiagnosticDto[], state: EditorState): Diagnostic[] {
    return list.map((d) => {
      const n = Math.min(Math.max(d.line ?? 1, 1), state.doc.lines);
      const line = state.doc.line(n);
      return {
        from: line.from,
        to: line.to,
        severity: BLOCKING.has(d.code) ? 'error' : 'warning',
        source: d.code,
        message: d.message,
      };
    });
  }

  /** Lleva el cursor a una línea (desde el panel de problemas). */
  goTo(lineNo: number): void {
    const v = this.view;
    if (!v) return;
    const line = v.state.doc.line(Math.min(Math.max(lineNo, 1), v.state.doc.lines));
    v.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
    v.focus();
  }

  ngOnDestroy(): void {
    this.view?.destroy();
  }
}
