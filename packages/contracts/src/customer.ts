import { z } from 'zod';
import { MoneyDto } from './money.js';

export const Address = z.strictObject({
  label: z.string().trim().max(30).default(''),
  line1: z.string().trim().min(1).max(120),
  line2: z.string().trim().max(120).default(''),
  city: z.string().trim().max(80).default(''),
  region: z.string().trim().max(80).default(''),
  postalCode: z.string().trim().max(20).default(''),
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .optional(),
});
export type Address = z.infer<typeof Address>;

/** Contact and identity fields shared by every party role (customer, later supplier). */
export const PartyFields = {
  displayName: z.string().trim().min(1).max(200),
  legalName: z.string().trim().min(1).max(200).nullable(),
  taxId: z.string().trim().min(1).max(40).nullable(),
  email: z.string().trim().max(254).nullable(),
  phones: z.array(z.string().trim().min(1).max(30)).max(5),
  addresses: z.array(Address).max(5),
};

const Tags = z.array(z.string().trim().toLowerCase().min(1).max(30)).max(10);

export const NewCustomer = z.strictObject({
  displayName: PartyFields.displayName,
  legalName: PartyFields.legalName.default(null),
  taxId: PartyFields.taxId.default(null),
  email: PartyFields.email.default(null),
  phones: PartyFields.phones.default([]),
  addresses: PartyFields.addresses.default([]),
  paymentTermsDays: z.number().int().min(0).max(365).default(0),
  creditLimit: MoneyDto.nullable().default(null),
  tags: Tags.default([]),
});
export type NewCustomer = z.infer<typeof NewCustomer>;

export const CustomerPatch = z
  .strictObject({
    displayName: PartyFields.displayName,
    legalName: PartyFields.legalName,
    taxId: PartyFields.taxId,
    email: PartyFields.email,
    phones: PartyFields.phones,
    addresses: PartyFields.addresses,
    paymentTermsDays: z.number().int().min(0).max(365),
    creditLimit: MoneyDto.nullable(),
    tags: Tags,
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0, 'Send at least one field to change.');
export type CustomerPatch = z.infer<typeof CustomerPatch>;

export const CustomerQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  tag: z.string().trim().toLowerCase().min(1).max(30).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Cursor: the `id` of the last customer of the previous page. */
  after: z.uuid().optional(),
});
export type CustomerQuery = z.infer<typeof CustomerQuery>;

export const DuplicateWarning = z.object({
  code: z.literal('possible_duplicate'),
  field: z.enum(['email', 'phone']),
  matches: z.array(
    z.object({
      partyId: z.uuid(),
      customerId: z.uuid().nullable(),
      displayName: z.string(),
    }),
  ),
});
export type DuplicateWarning = z.infer<typeof DuplicateWarning>;

export const CustomerDto = z.object({
  id: z.uuid(),
  partyId: z.uuid(),
  displayName: z.string(),
  legalName: z.string().nullable(),
  taxId: z.string().nullable(),
  email: z.string().nullable(),
  phones: z.array(z.string()),
  addresses: z.array(Address),
  paymentTermsDays: z.number(),
  creditLimit: MoneyDto.nullable(),
  tags: z.array(z.string()),
  status: z.enum(['active', 'archived']),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Present on create and update responses only. */
  warnings: z.array(DuplicateWarning).optional(),
});
export type CustomerDto = z.infer<typeof CustomerDto>;

export const CustomerCreatedPayload = z.object({ customerId: z.uuid(), partyId: z.uuid() });
export type CustomerCreatedPayload = z.infer<typeof CustomerCreatedPayload>;
export const CustomerUpdatedPayload = z.object({
  customerId: z.uuid(),
  changed: z.array(z.string()),
});
export type CustomerUpdatedPayload = z.infer<typeof CustomerUpdatedPayload>;
export const CustomerArchivedPayload = z.object({ customerId: z.uuid() });
export type CustomerArchivedPayload = z.infer<typeof CustomerArchivedPayload>;
