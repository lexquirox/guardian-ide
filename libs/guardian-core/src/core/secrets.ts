export interface SecretPattern {
  id: string;
  regex: RegExp;
}

/**
 * Patrones de secretos conocidos. Es una primera barrera: en commits se
 * complementa con gitleaks. Nunca se guarda ni se devuelve el valor detectado.
 */
export const SECRET_PATTERNS: SecretPattern[] = [
  { id: 'private-key', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { id: 'anthropic-key', regex: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  { id: 'openai-key', regex: /\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{32,}/g },
  { id: 'stripe-key', regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { id: 'aws-access-key', regex: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { id: 'github-token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{50,}/g },
  { id: 'slack-token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { id: 'google-api-key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: 'jwt', regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { id: 'connection-string-password', regex: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:[^\s@/'"]{3,}@[^\s'"]+/gi },
  {
    id: 'generic-secret-assignment',
    regex: /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["'][^"'\s]{8,}["']/gi,
  },
];

export interface SecretFinding {
  id: string;
  line: number;
}

function fresh(p: SecretPattern): RegExp {
  return new RegExp(p.regex.source, p.regex.flags);
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** Devuelve dónde hay secretos, sin incluir nunca el valor. */
export function scanSecrets(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const p of SECRET_PATTERNS) {
    const re = fresh(p);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      findings.push({ id: p.id, line: lineOf(text, m.index) });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return findings;
}

export interface RedactionResult {
  text: string;
  redactions: Record<string, number>;
}

/** Reemplaza cada secreto por [REDACTED:tipo] antes de enviar algo al modelo. */
export function redactSecrets(text: string): RedactionResult {
  let out = text;
  const redactions: Record<string, number> = {};
  for (const p of SECRET_PATTERNS) {
    out = out.replace(fresh(p), () => {
      redactions[p.id] = (redactions[p.id] ?? 0) + 1;
      return `[REDACTED:${p.id}]`;
    });
  }
  return { text: out, redactions };
}
