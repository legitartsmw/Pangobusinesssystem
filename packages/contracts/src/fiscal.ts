import { z } from 'zod';

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');

/** A fiscal year starts on the first of a month and is split into twelve monthly periods. */
export const NewFiscalYear = z.strictObject({
  startDate: IsoDate.regex(/-01$/, 'A fiscal year starts on the first of a month.'),
  name: z.string().trim().min(1).max(40).optional(),
});
export type NewFiscalYear = z.infer<typeof NewFiscalYear>;

export const ReopenPeriod = z.strictObject({ reason: z.string().trim().min(10).max(500) });
export type ReopenPeriod = z.infer<typeof ReopenPeriod>;

export const PeriodLookupQuery = z.strictObject({ date: IsoDate.optional() });
export type PeriodLookupQuery = z.infer<typeof PeriodLookupQuery>;

export const PERIOD_STATUSES = ['open', 'closed', 'locked'] as const;
export const FiscalPeriodDto = z.object({
  id: z.uuid(),
  fiscalYearId: z.uuid(),
  periodNo: z.number().int(),
  name: z.string(),
  startDate: IsoDate,
  endDate: IsoDate,
  status: z.enum(PERIOD_STATUSES),
  closedAt: z.string().nullable(),
});
export type FiscalPeriodDto = z.infer<typeof FiscalPeriodDto>;

export const FiscalYearDto = z.object({
  id: z.uuid(),
  name: z.string(),
  startDate: IsoDate,
  endDate: IsoDate,
  periods: z.array(FiscalPeriodDto),
});
export type FiscalYearDto = z.infer<typeof FiscalYearDto>;

export const FiscalYearCreatedPayload = z.object({ fiscalYearId: z.uuid(), name: z.string() });
export const PeriodStatusPayload = z.object({ periodId: z.uuid(), name: z.string() });
export const PeriodReopenedPayload = PeriodStatusPayload.extend({ reason: z.string() });
