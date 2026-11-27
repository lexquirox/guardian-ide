#!/usr/bin/env node
/**
 * Extrae los textos visibles en español de la interfaz (plantillas y cadenas de TypeScript)
 * a apps/ui/src/i18n/es.json y comprueba qué falta en en.json.
 *   node scripts/i18n-extract.mjs          → escribe es.json y muestra cuántos faltan
 *   node scripts/i18n-extract.mjs --check  → falla si falta alguna traducción
 *   node scripts/i18n-extract.mjs --missing → imprime los que faltan (JSON)
 * Los textos con {{ … }} o ${ … } se guardan como patrones con {0}, {1}…
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'apps/ui/src/app');
const out = join(root, 'apps/ui/src/i18n');
const SPANISH = /[áéíóúñ¿¡]|\b(el|la|los|las|de|del|que|con|para|por|una?|sin|tu|tus|se|es|no|y|o|en|al|lo|más|ya|hay|ver|cada)\b/i;
const LETTERS = /[A-Za-zÁÉÍÓÚáéíóúñÑ]{2,}/;

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? walk(f) : /\.(ts|html)$/.test(n) && !/\.spec\.ts$|templates\.generated\.ts$/.test(n) ? [f] : [];
  });
}

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const found = new Set();
const add = (raw) => {
  const s = norm(raw);
  if (!s || s.length < 2 || !LETTERS.test(s) || s.length > 400) return;
  if (/^[\w.-]+\.(ts|html|json|md|ya?ml|sh)$|^https?:|^\/|^[a-z0-9-]+$|^var\(|^[#.]|=>|^\{0\}$/.test(s)) return;
  if (/^[A-Z_]+$/.test(s)) return;
  // Restos de código que no son texto visible.
  if (/'\s*[:}),]|[:(]\s*'|\$\{|\\n|=>|\|\||&&|\?\.|\bthis\.|\(\)|^[,;:)\].]|[({]$/.test(s.replace(/\{\d+\}/g, ''))) return;
  if (/[{}]/.test(s.replace(/\{\d+\}/g, ''))) return;
  // Instrucciones para la IA (Markdown): no se muestran como interfaz.
  if (/^(- |\d+\. |\| |\*\*)|`|\*\*/.test(s)) return;
  found.add(s);
};

/** Texto de plantilla: interpolaciones → {n}; bloques de control fuera. */
function templateTexts(tpl) {
  let t = tpl.replace(/<!--[\s\S]*?-->/g, ' ');
  // Atributos traducibles
  for (const m of t.matchAll(/\s(?:placeholder|title|aria-label|alt|label)="([^"]*)"/g)) if (!m[1].includes('{{')) add(m[1]);
  // Atributos con binding de cadenas literales: [title]="'texto'" o "cond ? 'a' : 'b'"
  for (const m of t.matchAll(/\s\[?(?:attr\.)?(?:placeholder|title|aria-label|label)\]?="([^"]*)"/g)) for (const q of m[1].matchAll(/'([^'\\]*(?:\\.[^'\\]*)*)'/g)) add(q[1]);
  // Literales dentro de interpolaciones {{ a ? 'texto' : 'otro' }}
  for (const m of t.matchAll(/\{\{([\s\S]*?)\}\}/g)) for (const q of m[1].matchAll(/'([^'\\]*(?:\\.[^'\\]*)*)'/g)) add(q[1]);
  t = t.replace(/<[^>]+>/g, '\u0000'); // etiquetas → separador
  for (const seg of t.split('\u0000')) {
    // Partes de texto separadas por bloques @if/@for/@else y llaves de cierre.
    let k = 0;
    const withPh = seg.replace(/\{\{[\s\S]*?\}\}/g, () => `\u0001${k++}\u0001`);
    for (const part of withPh.split(/@(?:if|else if|else|for|switch|case|default|empty|defer|placeholder|loading|let)\b[^{]*\{|[{}]/)) {
      let i = 0;
      const p = part.replace(/\u0001\d+\u0001/g, () => `{${i++}}`);
      if (p.replace(/\{\d+\}/g, '').trim().length > 1) add(p);
    }
  }
}

for (const f of walk(app)) {
  const src = readFileSync(f, 'utf8');
  if (f.endsWith('.html')) templateTexts(src);
  else {
    for (const m of src.matchAll(/template:\s*`([\s\S]*?)`,\s*\n\s*(?:styles|styleUrl|host|providers)/g)) templateTexts(m[1]);
    const code = src.replace(/template:\s*`[\s\S]*?`,\s*\n\s*(?=styles|styleUrl|host|providers)/g, '').replace(/styles:\s*`[\s\S]*?`/g, '').replace(/^\s*import .*$/gm, '').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    for (const m of code.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) if (SPANISH.test(m[1]) && /\s/.test(m[1])) add(m[1].replace(/\\'/g, "'"));
    for (const m of code.matchAll(/`((?:[^`\\]|\\.)*)`/g)) {
      if (!SPANISH.test(m[1]) || !/\s/.test(m[1]) || /[<>]/.test(m[1])) continue;
      let i = 0;
      add(m[1].replace(/\$\{[^}]*\}/g, () => `{${i++}}`));
    }
    // Textos sueltos de una palabra en mapas de etiquetas: { label: 'Activa' }
    for (const m of code.matchAll(/\b(?:label|title|text|hint|summary|description)\s*:\s*'([^'\\\n]+)'/g)) add(m[1]);
  }
}

// Textos que el servidor y el escritorio muestran en la interfaz (títulos, avisos, errores,
// bitácoras). No incluye los encargos para la IA (van con saltos de línea).
const SERVER_DIRS = ['libs/guardian-core/src/core', 'apps/desktop/src', 'apps/server/src/guardian'];
const UI_KEYS = /\b(?:title|detail|action|summary|description|message|label|note|reason|standards|text|fix|evidence|hint)\s*:\s*/;
for (const d of SERVER_DIRS) {
  for (const f of walk(join(root, d)).filter((x) => x.endsWith('.ts') && !x.endsWith('.d.ts'))) {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
    const lit = /(['`])((?:(?!\1)[^\\\n]|\\.)*)\1/g.source;
    const grab = (re) => {
      for (const m of src.matchAll(re)) {
        const q = m[m.length - 2];
        let t = m[m.length - 1];
        if (!SPANISH.test(t) || !/\s/.test(t) || /\\n|<\w/.test(t)) continue;
        let i = 0;
        if (q === '`') t = t.replace(/\$\{[^}]*\}/g, () => `{${i++}}`);
        add(t.replace(/\\'/g, "'").replace(/\\`/g, '`'));
      }
    };
    grab(new RegExp(UI_KEYS.source + lit, 'g'));
    grab(new RegExp(String.raw`new \w*Error\(\s*` + lit, 'g'));
    grab(new RegExp(String.raw`\b(?:log|block|push|fail|reject|warn)\(\s*` + lit, 'g'));
    grab(new RegExp(String.raw`\?\s*` + lit + String.raw`\s*:`, 'g'));
    // Textos fijos que se muestran tal cual (p. ej. AUTH_STD: el estándar de una fase).
    grab(new RegExp(String.raw`const [A-Z][A-Z0-9_]*_STD\s*=\s*` + lit, 'g'));
    // Rama «si no» de un ternario y elementos de listas de textos (no en catálogos que solo
    // alimentan los encargos de la IA: sus reglas, pruebas y convenciones no se muestran).
    if (/skills-catalog|architecture|business-templates|templates\.generated/.test(f)) continue;
    grab(new RegExp(String.raw`:\s*` + lit + String.raw`\s*[,)\]}]`, 'g'));
    grab(new RegExp(String.raw`(?:^|[\[,])\s*` + lit + String.raw`\s*(?=,|\])`, 'gm'));
  }
}

const es = [...found].sort((a, b) => a.localeCompare(b, 'es'));
writeFileSync(join(out, 'es.json'), JSON.stringify(es, null, 0).replace(/","/g, '",\n"') + '\n');
const enFile = join(root, 'apps/ui/public/i18n/en.json');
const en = existsSync(enFile) ? JSON.parse(readFileSync(enFile, 'utf8')) : {};
const missing = es.filter((s) => !(s in en));
if (process.argv.includes('--missing')) console.log(JSON.stringify(missing, null, 1));
else console.log(`${es.length} textos · ${missing.length} sin traducir`);
if (process.argv.includes('--check') && missing.length) process.exit(1);
