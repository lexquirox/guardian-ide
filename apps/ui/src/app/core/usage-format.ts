import type { UsageSummaryDto } from '@guardian/contracts';

/** «18,4 k tokens · US$ 0,0832» para mostrar lo que costó una tarea o propuesta. */
export function usageLabel(u: UsageSummaryDto | undefined): string {
  if (!u?.calls) return '';
  const tokens = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens + u.outputTokens;
  const t = tokens >= 10_000 ? `${(tokens / 1000).toLocaleString('es', { maximumFractionDigits: 1 })} k` : tokens.toLocaleString('es');
  const priced = u.calls > u.unpriced;
  const digits = u.costUsd > 0 && u.costUsd < 1 ? 4 : 2;
  const cost = priced ? ` · US$ ${u.costUsd.toLocaleString('es', { minimumFractionDigits: digits, maximumFractionDigits: digits })}` : '';
  return `${t} tokens${cost}`;
}
