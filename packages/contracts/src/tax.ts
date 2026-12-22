import { z } from 'zod';
import { MinorUnits } from './journal.js';

export const TAX_KINDS = ['standard', 'zero_rated', 'exempt'] as const;
export const TaxKind = z.enum(TAX_KINDS);
export type TaxKind = z.infer<typeof TaxKind>;

/** Rate in basis points: 1650 = 16.5%. Only `standard` rates may be above zero. */
export const NewTaxRate = z
  .strictObject({
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/, 'Use letters, digits, dots, hyphens (max 20).'),
    name: z.string().trim().min(1).max(80),
    kind: TaxKind.default('standard'),
    rateBps: z.number().int().min(0).max(100000),
  })
  .refine((v) => v.kind === 'standard' || v.rateBps === 0, {
    path: ['rateBps'],
    message: 'Zero-rated and exempt rates must be 0.',
  });
export type NewTaxRate = z.infer<typeof NewTaxRate>;

export const TaxRatePatch = z.strictObject({ name: z.string().trim().min(1).max(80) });

export const TaxRateDto = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  kind: TaxKind,
  rateBps: z.number().int(),
  status: z.enum(['active', 'archived']),
});
export type TaxRateDto = z.infer<typeof TaxRateDto>;

const IsoDate = z.iso.date();

/** `taxClass` null makes the default rule, used when a product's class has no rule of its own. */
export const NewTaxRule = z
  .strictObject({
    taxClass: z.string().trim().min(1).max(40).nullable().default(null),
    taxRateId: z.uuid(),
    effectiveFrom: IsoDate,
    effectiveTo: IsoDate.nullable().default(null),
  })
  .refine((v) => v.effectiveTo === null || v.effectiveTo >= v.effectiveFrom, {
    path: ['effectiveTo'],
    message: 'The end date cannot be before the start date.',
  });
export type NewTaxRule = z.infer<typeof NewTaxRule>;

export const EndTaxRule = z.strictObject({ effectiveTo: IsoDate });

export const TaxRuleDto = z.object({
  id: z.uuid(),
  taxClass: z.string().nullable(),
  taxRateId: z.uuid(),
  effectiveFrom: z.string(),
  effectiveTo: z.string().nullable(),
});
export type TaxRuleDto = z.infer<typeof TaxRuleDto>;

export const TAX_PRICING = ['exclusive', 'inclusive'] as const;

/** `amount` is the line total in minor units: net when exclusive, gross when inclusive. */
export const TaxCalcLine = z.strictObject({
  amount: MinorUnits,
  taxClass: z.string().trim().min(1).max(40).nullable().default(null),
  pricing: z.enum(TAX_PRICING).default('exclusive'),
});
export const TaxCalcRequest = z.strictObject({
  date: IsoDate,
  lines: z.array(TaxCalcLine).min(1).max(500),
});
export type TaxCalcRequest = z.infer<typeof TaxCalcRequest>;

export interface TaxLineResult {
  taxRateId: string | null;
  taxRateCode: string | null;
  kind: TaxKind | null;
  rateBps: number;
  net: string;
  tax: string;
  gross: string;
}
export interface TaxCalcResult {
  lines: TaxLineResult[];
  byRate: { taxRateId: string | null; taxRateCode: string | null; net: string; tax: string }[];
  totals: { net: string; tax: string; gross: string };
}

export interface TaxRateRegisteredPayload {
  taxRateId: string;
  code: string;
  rateBps: number;
}
