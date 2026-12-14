import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { applicableControls, mergeControls, type ControlReason } from './controls.js';
import { checkDesignReferences, checkLoadingSkeletons, scanDesign, type DesignSystem } from './design.js';
import { applyEdits } from './edits.js';
import { checkEndpointTests, type EndpointCoverage } from './endpoints.js';
import { hasIgnoreMarker, scanFile } from './file-scan.js';
import { isSafeRelativePath, matchesAny, normalizePath } from './paths.js';
import { redactSecrets } from './secrets.js';
import { isStrictRule, rulesForPaths } from './rules.js';
import type { BusinessRule, SecurityPolicy, Violation } from './types.js';

/**
 * Comprobación determinista de que una solicitud siguiente quedó completa.
 * Guardian la evalúa leyendo el proyecto, sin llamar a la IA.
 */
export const FollowUpCheckSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('file-exists'), path: z.string().min(1).max(300) }).strict(),
  z.object({ kind: z.literal('endpoint-tested'), endpoint: z.string().regex(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ALL) \/\S*$/, 'Usa "MÉTODO /ruta"') }).strict(),
  z.object({ kind: z.literal('progress-done'), id: z.string().min(3).max(200) }).strict(),
  z.object({ kind: z.literal('skill-step'), skill: z.string().min(2).max(60), step: z.string().min(2).max(60) }).strict(),
]);
export type FollowUpCheck = z.infer<typeof FollowUpCheckSchema>;

/** Solicitud siguiente que la IA deja planificada: Guardian la ejecuta cuando la anterior se completa. */
export const FollowUpSchema = z
  .object({
    title: z.string().min(3).max(140),
    task: z.string().min(10).max(4000),
    check: z.array(FollowUpCheckSchema).max(5).default([]),
  })
  .strict();
export type FollowUp = z.infer<typeof FollowUpSchema>;

/** Formato obligatorio de toda respuesta del modelo. */
export const ProposalSchema = z
  .object({
    plan: z.string().min(10),
    reasoning: z.string().min(10),
    businessImpact: z.string().min(10),
    rulesAffected: z.array(z.string()),
    securityRisks: z.array(z.object({ risk: z.string().min(3), mitigation: z.string().min(3) }).strict()),
    changes: z.array(
      z
        .object({
          file: z.string().min(1),
          action: z.enum(['create', 'modify', 'delete']),
          content: z.string().optional(),
          /** Solo en modify: cambios de búsqueda/reemplazo sobre el archivo actual (Guardian arma el contenido). */
          edits: z.array(z.object({ find: z.string().min(1), replace: z.string() }).strict()).max(60).optional(),
          explanation: z.string().min(3),
        })
        .strict(),
    ),
    tests: z.array(z.object({ file: z.string().min(1), covers: z.array(z.string()) }).strict()),
    securityChecklist: z.array(
      z
        .object({
          control: z.string(),
          status: z.enum(['cumple', 'no-aplica', 'riesgo-aceptado']),
          evidence: z.string().min(10),
        })
        .strict(),
    ),
    designReferences: z
      .array(z.object({ component: z.string(), file: z.string(), reference: z.string() }).strict())
      .default([]),
    requiresApproval: z.boolean(),
    /** Solicitudes siguientes (opcional): se ejecutan una a una cuando la anterior se completa. */
    followUps: z.array(FollowUpSchema).max(8).default([]),
    /**
     * La tarea ya está hecha en el código: changes vacío y la evidencia (archivos y qué lo cumple).
     * Guardian no reintenta; la persona lo confirma y queda registrado para todas las secciones.
     */
    alreadyDone: z.object({ evidence: z.string().min(20), files: z.array(z.string().min(1)).min(1).max(20) }).strict().optional(),
  })
  .strict();

export type Proposal = z.infer<typeof ProposalSchema>;
export type ApprovalLevel = 'standard' | 'elevated';

export interface ControlResult {
  id: string;
  title: string;
  reason: ControlReason;
  status?: 'cumple' | 'no-aplica' | 'riesgo-aceptado';
  evidence?: string;
}

export interface ProposalCheck {
  proposal?: Proposal;
  /** Controles de seguridad que aplican y cómo los respondió la IA. */
  controls: ControlResult[];
  /** Componentes de UI detectados y la referencia de diseño que siguió cada uno. */
  design: { file: string; component: string; reference?: string }[];
  violations: Violation[];
  approvalLevel: ApprovalLevel;
  /** Archivos cambiados que no pertenecen a ninguna regla de negocio. */
  uncoveredFiles: string[];
  /** Endpoints creados o modificados y qué prueba los llama. */
  endpoints?: EndpointCoverage[];
  /** Efectos en el resto del app que la tarea sí pidió (cambio de permisos, reescritura…): no bloquean, pero exigen aprobación reforzada. */
  impact?: { code: string; message: string; file?: string; line?: number }[];
}

export interface CheckOptions {
  /** Pruebas existentes en el proyecto, para no exigir reescribirlas. */
  existingTests?: { file: string; content: string }[];
  /** Lee un archivo existente del proyecto (relativo a la raíz), p. ej. la plantilla .html de un componente. */
  readFile?: (file: string) => string | undefined;
}

/** Lector de archivos del proyecto para CheckOptions.readFile (solo rutas relativas seguras, máx. 256 KB). */
export function projectReader(root: string): (file: string) => string | undefined {
  return (file) => {
    if (!isSafeRelativePath(file)) return undefined;
    const full = join(root, file);
    try {
      if (!existsSync(full) || statSync(full).size > 256 * 1024) return undefined;
      return readFileSync(full, 'utf8');
    } catch {
      return undefined;
    }
  };
}

/**
 * Quita de `found` los avisos de diseño que ya tenía el archivo antes del cambio (mismo código y
 * mismo mensaje, contando repeticiones). Los demás avisos no se tocan.
 */
function onlyNewDesignIssues(found: Violation[], before: Violation[]): Violation[] {
  const left = new Map<string, number>();
  for (const v of before) left.set(`${v.code}|${v.message}`, (left.get(`${v.code}|${v.message}`) ?? 0) + 1);
  return found.filter((v) => {
    if (!v.code.startsWith('design:')) return true;
    const k = `${v.code}|${v.message}`;
    const n = left.get(k) ?? 0;
    if (n > 0) {
      left.set(k, n - 1);
      return false;
    }
    return true;
  });
}

/** Extrae el objeto JSON aunque el modelo lo envuelva en ```json ... ```. */
export function extractJson(raw: string): unknown {
  const trimmed = raw.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const body = fence?.[1] ?? trimmed;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('No se encontró un objeto JSON en la respuesta.');
  return JSON.parse(body.slice(start, end + 1));
}

/**
 * Punto de control 3: valida la respuesta del modelo de forma determinista.
 * Todo lo que no pase vuelve al modelo con el motivo, o se rechaza.
 */
export function checkProposal(
  raw: string,
  policy: SecurityPolicy,
  rules: BusinessRule[],
  design?: DesignSystem,
  opts: CheckOptions = {},
): ProposalCheck {
  const violations: Violation[] = [];

  let parsed: unknown;
  try {
    parsed = extractJson(raw);
  } catch (e) {
    return {
      violations: [{ code: 'formato-invalido', message: `La respuesta no es JSON válido: ${(e as Error).message}` }],
      approvalLevel: 'elevated',
      uncoveredFiles: [],
      controls: [],
      design: [],
    };
  }

  const result = ProposalSchema.safeParse(parsed);
  if (!result.success) {
    return {
      violations: result.error.issues.map((i) => ({
        code: 'esquema-invalido',
        message: `${i.path.join('.') || '(raíz)'}: ${i.message}`,
      })),
      approvalLevel: 'elevated',
      uncoveredFiles: [],
      controls: [],
      design: [],
    };
  }

  const proposal = result.data;
  // Ediciones (modify): Guardian arma el contenido completo con el archivo actual ANTES de revisar,
  // así todos los controles ven el archivo final, igual que con "content".
  for (const change of proposal.changes) {
    if (!change.edits) continue;
    const file = normalizePath(change.file);
    if (change.action !== 'modify') {
      violations.push({ code: 'edicion-invalida', message: '"edits" solo vale con action "modify"; en create usa "content".', file });
    } else if (change.content !== undefined) {
      violations.push({ code: 'edicion-invalida', message: 'Usa "edits" o "content", no los dos.', file });
    } else {
      const current = opts.readFile?.(file);
      if (current === undefined) {
        violations.push({ code: 'edicion-invalida', message: 'No se puede editar: el archivo no existe o es muy grande. Entrega "content" completo.', file });
      } else {
        const r = applyEdits(current, change.edits);
        if ('error' in r) violations.push({ code: 'edicion-no-aplica', message: r.error, file });
        else change.content = r.content;
      }
    }
    delete change.edits;
  }
  const knownIds = new Set(rules.map((r) => r.id));
  const declared = new Set(proposal.rulesAffected);
  let elevated = proposal.requiresApproval;
  const uncoveredFiles: string[] = [];

  if (proposal.changes.length === 0) {
    if (proposal.alreadyDone) {
      // «Ya está hecho»: la evidencia debe apuntar a archivos que existen (si no, no se cree).
      const missing = proposal.alreadyDone.files.filter((f) => !isSafeRelativePath(f) || (opts.readFile ? opts.readFile(f) === undefined : false));
      if (missing.length) {
        violations.push({ code: 'ya-hecho-sin-evidencia', message: `alreadyDone cita archivos que no existen: ${missing.join(', ')}. Cita los archivos reales que ya cumplen la tarea, o entrega los cambios.` });
      }
    } else {
      violations.push({
        code: 'sin-cambios',
        message: 'La propuesta no incluye cambios. Si la tarea YA está hecha en el código, entrega changes vacío y "alreadyDone": { "evidence": "qué lo cumple", "files": ["ruta"] }. Si no, usa el contenido de los archivos de contexto y entrega los cambios completos.',
      });
    }
  }

  // Solicitudes siguientes: sin secretos y con comprobaciones que Guardian pueda verificar.
  for (const [n, f] of proposal.followUps.entries()) {
    if (redactSecrets(`${f.title}\n${f.task}`).text !== `${f.title}\n${f.task}`) {
      violations.push({ code: 'seguimiento-invalido', message: `followUps[${n}] contiene un secreto. Quítalo.` });
    }
    for (const c of f.check) {
      if (c.kind === 'file-exists' && (!isSafeRelativePath(c.path) || matchesAny(c.path, policy.forbiddenPaths))) {
        violations.push({ code: 'seguimiento-invalido', message: `followUps[${n}].check: la ruta ${c.path} no es válida o está prohibida.` });
      }
    }
  }

  for (const id of proposal.rulesAffected) {
    if (!knownIds.has(id)) violations.push({ code: 'regla-desconocida', message: `La regla ${id} no existe en .guardian/rules.` });
  }

  for (const change of proposal.changes) {
    const file = normalizePath(change.file);
    if (change.action !== 'delete' && change.content === undefined) {
      if (!violations.some((v) => v.file === file && v.code.startsWith('edicion-'))) {
        violations.push({ code: 'contenido-faltante', message: 'create debe incluir "content" completo; modify, "content" o "edits".', file });
      }
    }
    if (change.content !== undefined && hasIgnoreMarker(change.content)) {
      violations.push({ code: 'excepcion-reservada', message: 'Solo una persona puede marcar excepciones (guardian-ignore). Corrige el código en lugar de ignorar la regla.', file });
    }
    const found = scanFile(file, change.action === 'delete' ? undefined : change.content, policy, design);
    // Diseño: al modificar, lo que YA estaba fuera de los tokens no bloquea este cambio (solo lo que
    // el cambio agrega). Seguridad y patrones bloqueados se revisan siempre sobre el archivo completo.
    const before = design && change.action === 'modify' && change.content !== undefined ? opts.readFile?.(file) : undefined;
    violations.push(...(before === undefined ? found : onlyNewDesignIssues(found, scanDesign(file, before, design!))));

    if (matchesAny(file, policy.approvalRequiredPaths)) elevated = true;

    const fileRules = rulesForPaths(rules, [file]);
    if (fileRules.length === 0) uncoveredFiles.push(file);
    for (const rule of fileRules) {
      if (!declared.has(rule.id)) {
        violations.push({
          code: 'regla-no-declarada',
          message: `El cambio toca código de la regla ${rule.id} (${rule.title}) pero no la declara en rulesAffected.`,
          file,
        });
      }
    }
  }

  for (const rule of rules.filter((r) => declared.has(r.id))) {
    if (!isStrictRule(rule)) continue;
    elevated = true;
    if (!proposal.tests.some((t) => t.covers.includes(rule.id))) {
      violations.push({
        code: 'test-faltante',
        message: `La regla ${rule.id} es de criticidad ${rule.criticality}: se requiere al menos un test que la cubra.`,
      });
    }
  }

  // Controles de seguridad: Guardian decide cuáles aplican; la IA debe responder todos.
  const matches = mergeControls(
    proposal.changes
      .filter((c) => c.action !== 'delete')
      .flatMap((c) => applicableControls(normalizePath(c.file), c.content, policy)),
  );
  const knownControls = new Set((policy.catalog ?? policy.securityControls).map((c) => c.id));
  const answers = new Map(proposal.securityChecklist.map((a) => [a.control, a]));
  for (const a of proposal.securityChecklist) {
    if (!knownControls.has(a.control)) violations.push({ code: 'control-desconocido', message: `El control ${a.control} no existe en la política.` });
  }
  const controls: ControlResult[] = matches.map((m) => {
    const a = answers.get(m.control.id);
    if (!a) {
      violations.push({
        code: 'control-sin-evaluar',
        message: `Falta evaluar ${m.control.id} (${m.control.title}) en securityChecklist; aplica por: ${m.reason}.`,
      });
    } else if (a.status === 'no-aplica' && m.reason === 'detectado') {
      violations.push({
        code: 'control-mal-descartado',
        message: `${m.control.id} se detectó en el código propuesto; no puede marcarse como no-aplica.`,
      });
    } else if (a.status === 'riesgo-aceptado') {
      elevated = true;
    }
    return { id: m.control.id, title: m.control.title, reason: m.reason, status: a?.status, evidence: a?.evidence };
  });

  if (elevated && proposal.changes.length > 0 && proposal.securityRisks.length === 0) {
    violations.push({
      code: 'riesgos-no-analizados',
      message: 'El cambio toca zonas sensibles y no incluye análisis de riesgos (securityRisks).',
    });
  }

  let designUsed: ProposalCheck['design'] = [];
  if (design) {
    const d = checkDesignReferences(
      proposal.changes.filter((c) => c.action !== 'delete'),
      proposal.designReferences,
      design,
      opts.readFile,
    );
    violations.push(...d.violations);
    designUsed = d.used;
    violations.push(...checkLoadingSkeletons(proposal.changes, design, opts.readFile));
  }

  // Pruebas de endpoints: se verifica el CONTENIDO de las pruebas, no lo que la IA declara.
  const ep = checkEndpointTests({
    changes: proposal.changes,
    declaredTests: proposal.tests,
    existingTests: opts.existingTests,
    policy: policy.endpointTesting,
  });
  violations.push(...ep.violations);

  return {
    proposal,
    violations,
    approvalLevel: elevated ? 'elevated' : 'standard',
    uncoveredFiles,
    controls,
    design: designUsed,
    endpoints: ep.coverage,
  };
}
