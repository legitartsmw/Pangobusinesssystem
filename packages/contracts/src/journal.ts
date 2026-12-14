import { z } from 'zod';

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
/** Minor units of the organisation's currency as a non-negative integer string (ADR-0006). */
export const MinorUnits = z.string().regex(/^\d{1,18}$/, 'An integer amount in minor units.');

export const JOURNAL_ORIGINS = ['user', 'automation', 'import', 'ai_approved'] as const;

export const JournalLineInput = z.strictObject({
  accountId: z.uuid(),
  debit: MinorUnits.default('0'),
  credit: MinorUnits.default('0'),
  branchId: z.uuid().nullable().default(null),
  partyId: z.uuid().nullable().default(null),
  memo: z.string().trim().max(200).nullable().default(null),
});
export type JournalLineInput = z.infer<typeof JournalLineInput>;

/** A manual entry typed by an accountant. Business modules post through the service, not this. */
export const NewJournalEntry = z.strictObject({
  date: IsoDate,
  description: z.string().trim().min(1).max(500),
  lines: z.array(JournalLineInput).min(2).max(200),
});
export type NewJournalEntry = z.infer<typeof NewJournalEntry>;

export const ReverseEntry = z.strictObject({
  reason: z.string().trim().min(1).max(500),
  date: IsoDate.optional(),
});
export type ReverseEntry = z.infer<typeof ReverseEntry>;

export const JournalQuery = z.strictObject({
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  accountId: z.uuid().optional(),
  sourceType: z.string().max(60).optional(),
  sourceId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  after: z.uuid().optional(),
});
export type JournalQuery = z.infer<typeof JournalQuery>;

export const TrialBalanceQuery = z.strictObject({ asOf: IsoDate.optional() });
export type TrialBalanceQuery = z.infer<typeof TrialBalanceQuery>;

export const JournalLineDto = z.object({
  lineNo: z.number().int(),
  accountId: z.uuid(),
  debit: z.string(),
  credit: z.string(),
  branchId: z.uuid().nullable(),
  partyId: z.uuid().nullable(),
  memo: z.string().nullable(),
});
export type JournalLineDto = z.infer<typeof JournalLineDto>;

export const JournalEntryDto = z.object({
  id: z.uuid(),
  entryNo: z.string(),
  date: IsoDate,
  currency: z.string(),
  description: z.string(),
  sourceType: z.string(),
  sourceId: z.uuid(),
  purpose: z.string(),
  reversalOf: z.uuid().nullable(),
  reversalReason: z.string().nullable(),
  reversedBy: z.uuid().nullable(),
  origin: z.enum(JOURNAL_ORIGINS),
  createdBy: z.uuid().nullable(),
  postedAt: z.string(),
  totalDebit: z.string(),
  lines: z.array(JournalLineDto),
});
export type JournalEntryDto = z.infer<typeof JournalEntryDto>;

export const TrialBalanceRow = z.object({
  accountId: z.uuid(),
  code: z.string(),
  name: z.string(),
  type: z.string(),
  debit: z.string(),
  credit: z.string(),
});
export const TrialBalanceDto = z.object({
  asOf: IsoDate.nullable(),
  currency: z.string(),
  rows: z.array(TrialBalanceRow),
  totalDebit: z.string(),
  totalCredit: z.string(),
});
export type TrialBalanceDto = z.infer<typeof TrialBalanceDto>;

export const JournalPostedPayload = z.object({
  entryId: z.uuid(),
  sourceType: z.string(),
  sourceId: z.uuid(),
  purpose: z.string(),
});
export const JournalReversedPayload = z.object({
  entryId: z.uuid(),
  reversalOf: z.uuid(),
  reason: z.string(),
});
