/**
 * Idioma de la persona (interfaz de Guardian): español por defecto; inglés, chino, ruso,
 * francés, italiano, japonés, alemán, árabe e hindi opcionales.
 * Lo fija la interfaz; las respuestas de la IA para la persona siguen ese idioma.
 * Los formatos que Guardian valida (encabezados y claves JSON) no cambian.
 */
export const UI_LANGUAGES = ['es', 'en', 'zh', 'ru', 'fr', 'it', 'ja', 'de', 'ar', 'hi'] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];
let current: UiLanguage = 'es';

/** Nombre del idioma en inglés (para las instrucciones de la IA). */
const NAMES: Record<UiLanguage, string> = {
  es: 'Spanish',
  en: 'English',
  zh: 'Simplified Chinese (Mandarin)',
  ru: 'Russian',
  fr: 'French',
  it: 'Italian',
  ja: 'Japanese',
  de: 'German',
  ar: 'Arabic',
  hi: 'Hindi',
};

export function isUiLanguage(v: unknown): v is UiLanguage {
  return typeof v === 'string' && (UI_LANGUAGES as readonly string[]).includes(v);
}

export function setUiLanguage(lang: unknown): UiLanguage {
  current = isUiLanguage(lang) ? lang : 'es';
  return current;
}

export function uiLanguage(): UiLanguage {
  return current;
}

/** Bloque para la IA (vacío en español, que es el idioma base de las instrucciones). */
export function languagePromptBlock(): string {
  if (current === 'es') return '';
  const name = NAMES[current];
  return [
    '## Language',
    `The person uses Guardian in ${name.toUpperCase()}. Write every explanation, plan, reasoning, risk, summary and message for the person in ${name}.`,
    'Keep exactly as required: the JSON keys, the section headings Guardian validates (e.g. "## Resumen", "## Controles y reglas", "Controles: …"), control and rule ids, code, file paths and identifiers.',
    "Code comments and user-facing texts of the app being built follow the project's own language and its i18n rules, not this setting.",
  ].join('\n');
}
