import { parseTemplate } from '@sme/contracts';
import type { SequenceConfig } from '@sme/contracts';

export type PeriodReset = SequenceConfig['periodReset'];

/** The counter a number belongs to: one per branch (if scoped) and period (if it resets). */
export function counterKey(
  config: { periodReset: PeriodReset; branchScoped: boolean },
  branchId: string | null,
  date: Date,
): string {
  const y = String(date.getUTCFullYear());
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const period =
    config.periodReset === 'yearly' ? y : config.periodReset === 'monthly' ? `${y}-${m}` : '';
  return `${config.branchScoped ? (branchId ?? '') : ''}|${period}`;
}

/** Renders a template. Dates are read in UTC: callers pass the business date they mean. */
export function formatDocumentNumber(
  config: Pick<SequenceConfig, 'prefix' | 'template' | 'padding'>,
  input: { sequence: number; branchCode?: string | null; date: Date },
): string {
  const parsed = parseTemplate(config.template);
  if ('error' in parsed) throw new Error(parsed.error);
  const y = String(input.date.getUTCFullYear());
  const values = {
    PREFIX: config.prefix,
    BRANCH: input.branchCode ?? '',
    YYYY: y,
    YY: y.slice(2),
    MM: String(input.date.getUTCMonth() + 1).padStart(2, '0'),
    SEQ: String(input.sequence).padStart(config.padding, '0'),
  };
  return parsed.parts.map((p) => ('literal' in p ? p.literal : values[p.token])).join('');
}
