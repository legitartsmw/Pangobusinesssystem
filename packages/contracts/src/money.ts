import { z } from 'zod';

/**
 * Money on the wire (ADR-0006): an integer string in the currency's minor unit plus an
 * ISO 4217 code. Never a JSON number, so no precision is lost in any client.
 */
export const MoneyDto = z.object({
  amount: z.string().regex(/^-?\d+$/, 'must be an integer string in minor units'),
  currency: z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code'),
});
export type MoneyDto = z.infer<typeof MoneyDto>;
