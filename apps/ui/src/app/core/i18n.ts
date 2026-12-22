import { Injectable, inject, signal } from '@angular/core';
import { GuardianClient } from './guardian-client';

/** Español (predeterminado, República Dominicana), inglés y 8 idiomas más. */
export const LANGS = ['es', 'en', 'zh', 'ru', 'fr', 'it', 'ja', 'de', 'ar', 'hi'] as const;
export type Lang = (typeof LANGS)[number];
/** Idiomas que se escriben de derecha a izquierda. */
export const RTL = new Set<Lang>(['ar']);
const KEY = 'guardian.lang';
const isLang = (v: unknown): v is Lang => typeof v === 'string' && (LANGS as readonly string[]).includes(v);
const SKIP = new Set(['CODE', 'PRE', 'SCRIPT', 'STYLE', 'TEXTAREA', 'KBD', 'SAMP']);
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];

function stored(): Lang {
  try {
    const v = localStorage.getItem(KEY);
    return isLang(v) ? v : 'es';
  } catch {
    return 'es';
  }
}

/**
 * Idioma de la interfaz. El español es el original y el predeterminado; el inglés se aplica
 * sobre lo que se ve en pantalla con el diccionario public/i18n/en.json (texto exacto o patrón
 * con {0}, {1}… para las partes variables). Así las plantillas no cambian y lo nuevo que no
 * esté traducido se sigue viendo en español (nunca en blanco).
 * scripts/i18n-extract.mjs mantiene la lista de textos y avisa de los que faltan.
 */
@Injectable({ providedIn: 'root' })
export class I18n {
  readonly lang = signal<Lang>(stored());
  private readonly client = inject(GuardianClient);
  private exact = new Map<string, string>();
  private patterns: { re: RegExp; en: string; head: string }[] = [];
  private observer?: MutationObserver;
  private loaded = false;
  /** Texto original de cada nodo traducido (para no traducir dos veces). */
  private done = new WeakMap<Node, string>();

  constructor() {
    if (typeof document === 'undefined') return;
    this.applyDir(this.lang());
    // La IA responde en el idioma de la persona.
    this.syncServer();
    if (this.lang() !== 'es') void this.start();
  }

  private applyDir(lang: Lang): void {
    document.documentElement.lang = lang;
    document.documentElement.dir = RTL.has(lang) ? 'rtl' : 'ltr';
  }

  async set(lang: Lang): Promise<void> {
    if (lang === this.lang()) return;
    try {
      localStorage.setItem(KEY, lang);
    } catch {
      /* sin almacenamiento: solo esta sesión */
    }
    const from = this.lang();
    this.lang.set(lang);
    this.applyDir(lang);
    this.syncServer();
    // Volver al original o cambiar entre dos traducciones: se recarga para partir del español.
    if (lang === 'es' || from !== 'es') return void location.reload();
    await this.start();
  }

  private syncServer(): void {
    if (!this.client.connected()) return;
    this.client.setLanguage(this.lang()).catch(() => undefined);
  }

  /** Traducción de un texto suelto desde código (avisos, diálogos nativos…). */
  t(text: string): string {
    return this.lang() !== 'es' ? (this.translate(text) ?? text) : text;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    const base = document.baseURI;
    const get = (l: string) => fetch(new URL(`i18n/${l}.json`, base)).then((r) => (r.ok ? r.json() : {})).catch(() => ({})) as Promise<Record<string, string>>;
    // Lo que aún no esté traducido a este idioma se muestra en inglés (y si tampoco, en español).
    const lang = this.lang();
    const dict = lang === 'en' ? await get('en') : { ...(await get('en')), ...Object.fromEntries(Object.entries(await get(lang)).filter(([, v]) => !!v)) };
    const ent = (t: string) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#64;/g, '@').replace(/&#10;/g, '\n').replace(/&amp;/g, '&');
    for (const [rawEs, rawEn] of Object.entries(dict)) {
      if (!rawEn) continue;
      const es = ent(rawEs).replace(/\s+/g, ' ').trim();
      const en = ent(rawEn);
      if (/\{\d+\}/.test(es)) {
        const head = es.split(/\{\d+\}/)[0]!.trim().slice(0, 12);
        const re = new RegExp(`^${es.split(/(\{\d+\})/).map((p) => (/^\{\d+\}$/.test(p) ? '(.+?)' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`, 's');
        this.patterns.push({ re, en, head });
      } else this.exact.set(es, en);
    }
    // Los patrones más largos primero (más específicos).
    this.patterns.sort((a, b) => b.re.source.length - a.re.source.length);
    this.loaded = true;
  }

  private translate(raw: string): string | undefined {
    const key = raw.replace(/\s+/g, ' ').trim();
    if (!key || !/[A-Za-zÁÉÍÓÚáéíóúñ]/.test(key)) return undefined;
    const hit = this.exact.get(key) ?? this.exact.get(key.charAt(0).toUpperCase() + key.slice(1))?.replace(/^./, (c) => c.toLowerCase());
    if (hit !== undefined) return hit;
    for (const p of this.patterns) {
      if (p.head && !key.startsWith(p.head)) continue;
      const m = p.re.exec(key);
      if (!m) continue;
      return p.en.replace(/\{(\d+)\}/g, (_, i: string) => {
        const v = m[Number(i) + 1] ?? '';
        return this.translate(v) ?? v;
      });
    }
    // Etiquetas compuestas («Despliegue · En curso»): se traduce cada parte.
    if (key.includes(' · ')) {
      const parts = key.split(' · ');
      const out = parts.map((p) => this.translate(p) ?? p);
      if (out.some((p, i) => p !== parts[i])) return out.join(' · ');
    }
    return undefined;
  }

  private skip(el: Element | null): boolean {
    for (let e = el; e; e = e.parentElement) {
      if (SKIP.has(e.tagName) || e.hasAttribute('data-no-i18n') || (e as HTMLElement).isContentEditable) return true;
    }
    return false;
  }

  private text(node: Text): void {
    const cur = node.data;
    if (this.done.get(node) === cur) return; // ya es nuestra traducción
    if (this.skip(node.parentElement)) return;
    const en = this.translate(cur);
    if (en === undefined) return;
    const lead = /^\s*/.exec(cur)![0];
    const trail = /\s*$/.exec(cur)![0];
    const next = `${lead}${en}${trail}`;
    this.done.set(node, next);
    if (next !== cur) node.data = next;
  }

  private attrs(el: Element): void {
    if (this.skip(el)) return;
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (!v) continue;
      const en = this.translate(v);
      if (en !== undefined && en !== v) el.setAttribute(a, en);
    }
  }

  private walk(root: Node): void {
    if (root.nodeType === Node.TEXT_NODE) return this.text(root as Text);
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    if (root.nodeType === Node.ELEMENT_NODE) {
      if (this.skip(root as Element)) return;
      this.attrs(root as Element);
    }
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (n.nodeType === Node.TEXT_NODE) this.text(n as Text);
      else this.attrs(n as Element);
    }
  }

  private async start(): Promise<void> {
    await this.load();
    this.walk(document.body);
    document.title = this.translate(document.title) ?? document.title;
    if (this.observer) return;
    this.observer = new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'characterData') this.text(m.target as Text);
        else if (m.type === 'attributes') this.attrs(m.target as Element);
        else m.addedNodes.forEach((n) => this.walk(n));
      }
    });
    this.observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    // El título de la pestaña lo cambia el router.
    new MutationObserver(() => {
      const en = this.translate(document.title);
      if (en && en !== document.title) document.title = en;
    }).observe(document.querySelector('title') ?? document.head, { childList: true, characterData: true, subtree: true });
  }
}
