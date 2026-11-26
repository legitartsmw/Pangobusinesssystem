import { z } from 'zod';
import { Address, PartyFields } from './customer.js';
import { MoneyDto } from './money.js';

export const BankDetails = z.strictObject({
  bankName: z.string().trim().min(1).max(80),
  accountName: z.string().trim().min(1).max(120),
  /** Checked against the organisation's `bank_account_pattern` setting. */
  accountNumber: z.string().trim().min(1).max(34),
  branchCode: z.string().trim().max(20).default(''),
});
export type BankDetails = z.infer<typeof BankDetails>;

const Days = z.number().int().min(0).max(365);

export const NewSupplier = z.strictObject({
  displayName: PartyFields.displayName,
  legalName: PartyFields.legalName.default(null),
  taxId: PartyFields.taxId.default(null),
  email: PartyFields.email.default(null),
  phones: PartyFields.phones.default([]),
  addresses: PartyFields.addresses.default([]),
  paymentTermsDays: Days.default(0),
  leadTimeDays: Days.default(0),
  bankDetails: BankDetails.nullable().default(null),
});
export type NewSupplier = z.infer<typeof NewSupplier>;

export const SupplierPatch = z
  .strictObject({
    displayName: PartyFields.displayName,
    legalName: PartyFields.legalName,
    taxId: PartyFields.taxId,
    email: PartyFields.email,
    phones: PartyFields.phones,
    addresses: PartyFields.addresses,
    paymentTermsDays: Days,
    leadTimeDays: Days,
    bankDetails: BankDetails.nullable(),
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0, 'Send at least one field to change.');
export type SupplierPatch = z.infer<typeof SupplierPatch>;

export const SupplierQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  after: z.uuid().optional(),
});
export type SupplierQuery = z.infer<typeof SupplierQuery>;

export const SupplierDto = z.object({
  id: z.uuid(),
  partyId: z.uuid(),
  displayName: z.string(),
  legalName: z.string().nullable(),
  taxId: z.string().nullable(),
  email: z.string().nullable(),
  phones: z.array(z.string()),
  addresses: z.array(Address),
  paymentTermsDays: z.number(),
  leadTimeDays: z.number(),
  status: z.enum(['active', 'archived']),
  /** Masked summary, visible to everyone who can see suppliers. */
  bank: z.object({
    configured: z.boolean(),
    bankName: z.string().nullable(),
    accountLast4: z.string().nullable(),
  }),
  /** Full details: only for holders of `suppliers.bank.read`. Absent otherwise. */
  bankDetails: BankDetails.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  warnings: z.array(z.unknown()).optional(),
});
export type SupplierDto = z.infer<typeof SupplierDto>;

/** Link an existing party to a role it does not have yet (one party, many roles). */
export const PartyRoleRequest = z.discriminatedUnion('role', [
  z.strictObject({
    role: z.literal('customer'),
    paymentTermsDays: Days.default(0),
    creditLimit: MoneyDto.nullable().default(null),
    tags: z.array(z.string().trim().toLowerCase().min(1).max(30)).max(10).default([]),
  }),
  z.strictObject({
    role: z.literal('supplier'),
    paymentTermsDays: Days.default(0),
    leadTimeDays: Days.default(0),
  }),
]);
export type PartyRoleRequest = z.infer<typeof PartyRoleRequest>;

export const SupplierCreatedPayload = z.object({ supplierId: z.uuid(), partyId: z.uuid() });
export type SupplierCreatedPayload = z.infer<typeof SupplierCreatedPayload>;
export const SupplierUpdatedPayload = z.object({
  supplierId: z.uuid(),
  changed: z.array(z.string()),
});
export type SupplierUpdatedPayload = z.infer<typeof SupplierUpdatedPayload>;
export const SupplierArchivedPayload = z.object({ supplierId: z.uuid() });
export type SupplierArchivedPayload = z.infer<typeof SupplierArchivedPayload>;
