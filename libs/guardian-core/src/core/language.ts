/**
 * Idioma de la persona (interfaz de Guardian): español por defecto, inglés opcional.
 * Lo fija la interfaz; las respuestas de la IA para la persona siguen ese idioma.
 * Los formatos que Guardian valida (encabezados y claves JSON) no cambian.
 */
export type UiLanguage = 'es' | 'en';
let current: UiLanguage = 'es';

export function setUiLanguage(lang: unknown): UiLanguage {
  current = lang === 'en' ? 'en' : 'es';
  return current;
}

export function uiLanguage(): UiLanguage {
  return current;
}

/** Bloque para la IA (vacío en español, que es el idioma base de las instrucciones). */
export function languagePromptBlock(): string {
  if (current !== 'en') return '';
  return [
    '## Language',
    'The person uses Guardian in ENGLISH. Write every explanation, plan, reasoning, risk, summary and message for the person in English.',
    'Keep exactly as required: the JSON keys, the section headings Guardian validates (e.g. "## Resumen", "## Controles y reglas", "Controles: …"), control and rule ids, code, file paths and identifiers.',
    "Code comments and user-facing texts of the app being built follow the project's own language and its i18n rules, not this setting.",
  ].join('\n');
}
