import { z } from 'zod';

export const PAYMENT_KINDS = ['cash', 'bank', 'mobile_money', 'card', 'other'] as const;
export const PaymentKind = z.enum(PAYMENT_KINDS);
export type PaymentKind = z.infer<typeof PaymentKind>;

const Code = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/, 'Use letters, digits, dots, hyphens (max 20).');
const Name = z.string().trim().min(1).max(80);

/** `accountId` is the asset account that holds the money (cash drawer, bank, wallet). */
export const NewPaymentMethod = z
  .strictObject({
    code: Code,
    name: Name,
    kind: PaymentKind,
    accountId: z.uuid(),
    branchId: z.uuid().nullable().default(null),
    givesChange: z.boolean().default(false),
  })
  .refine((v) => !v.givesChange || v.kind === 'cash', {
    path: ['givesChange'],
    message: 'Only cash can give change.',
  });
export type NewPaymentMethod = z.infer<typeof NewPaymentMethod>;

/** The kind and code never change: documents that used the method keep their meaning. */
export const PaymentMethodPatch = z.strictObject({
  name: Name,
  accountId: z.uuid(),
  branchId: z.uuid().nullable(),
  givesChange: z.boolean(),
});

export const PaymentMethodQuery = z.strictObject({
  kind: PaymentKind.optional(),
  branchId: z.uuid().optional(),
  status: z.enum(['active', 'archived']).optional(),
});

export const PaymentMethodDto = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  kind: PaymentKind,
  accountId: z.uuid(),
  branchId: z.uuid().nullable(),
  givesChange: z.boolean(),
  status: z.enum(['active', 'archived']),
});
export type PaymentMethodDto = z.infer<typeof PaymentMethodDto>;
