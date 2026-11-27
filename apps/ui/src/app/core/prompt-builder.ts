import { DEFAULTS, FLOW, type BusinessTemplate } from './templates.generated';

export interface PromptParams {
  plataforma: string;
  alcance: string;
  /** Entidad principal del negocio (reemplaza {recurso}). */
  recurso?: string;
  /** Notas propias del usuario que se añaden al encargo. */
  notas?: string;
}

const list = (v: string | readonly string[] | undefined): string[] => (v === undefined ? [] : typeof v === 'string' ? [v] : [...v]);

/**
 * Arma el encargo profesional con el MISMO flujo para cualquier negocio:
 * parámetros → objetivo → usuarios → reglas → datos → seguridad → diseño → entregables → aceptación.
 * Seguridad y aceptación incluyen siempre los mínimos del proyecto (DEFAULTS).
 */
/** Requisitos de pase a producción (para encargos libres con el interruptor Producción). */
export function productionSection(): string {
  const items = (DEFAULTS.secciones as Readonly<Record<string, readonly string[]>>)['produccion'] ?? [];
  const title = FLOW.find((f) => f.id === 'produccion')?.title ?? 'Pase a producción';
  return items.length ? [`## ${title}`, ...items.map((i) => `- ${i}`)].join('\n') : '';
}

export function buildPrompt(t: BusinessTemplate, p: PromptParams): string {
  const recurso = p.recurso?.trim() || t.recurso || DEFAULTS.parameters.recurso;
  const fill = (s: string): string => s.replaceAll('{recurso}', recurso);
  const shared = DEFAULTS.secciones as Readonly<Record<string, readonly string[]>>;
  const out: string[] = [`# ${t.title}: ${fill(t.summary)}`, ''];
  out.push('## Parámetros', `- Plataforma: ${p.plataforma}`, `- Alcance: ${p.alcance}`, `- Stack: ${DEFAULTS.stack}`);
  out.push(`- Recurso principal: ${recurso}`);
  out.push('');

  const production = p.alcance === DEFAULTS.parameters.alcance[1];
  for (const step of FLOW) {
    // Los requisitos de pase a producción solo se piden con alcance "Listo para producción".
    if (step.id === 'produccion' && !production) continue;
    const items = [...list(t.sections[step.id]), ...(shared[step.id] ?? [])].map(fill);
    if (!items.length) continue;
    out.push(`## ${step.title}`);
    if (step.id === 'objetivo' && items.length === 1) out.push(items[0]!);
    else out.push(...items.map((i) => `- ${i}`));
    out.push('');
  }

  if (p.notas?.trim()) out.push('## Notas adicionales', p.notas.trim(), '');
  out.push('Entrega el plan, los riesgos y los cambios siguiendo el formato de Guardian.');
  return out.join('\n');
}
