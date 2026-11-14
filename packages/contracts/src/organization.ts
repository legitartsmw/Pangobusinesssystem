import { z } from 'zod';

/**
 * Canonical IANA name for a time zone, or null when it is not a valid zone. Pure JS (Intl), so
 * the same check runs in the API and in the web client. Offset-style values ("+02:00") are not
 * IANA zones and are rejected.
 */
export function canonicalTimeZone(value: string): string | null {
  try {
    const resolved = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions()
      .timeZone;
    return /^[A-Za-z]/.test(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

const DisplayName = z.string().trim().min(2).max(200);
const TimeZone = z.string().transform((value, ctx) => {
  const canonical = canonicalTimeZone(value);
  if (canonical === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Must be a valid IANA time zone, e.g. Region/City',
    });
    return z.NEVER;
  }
  return canonical;
});
const FiscalYearStartMonth = z.number().int().min(1).max(12);

export const ORGANIZATION_STATUSES = ['active', 'suspended', 'closed'] as const;
export const OrganizationStatus = z.enum(ORGANIZATION_STATUSES);
export type OrganizationStatus = z.infer<typeof OrganizationStatus>;

/**
 * Input for creating an organisation. Country and currency are data (rows in `countries` and
 * `currencies`), never code: when currency or time zone are omitted they default from the
 * country record.
 */
export const NewOrganization = z.strictObject({
  name: DisplayName,
  legalName: DisplayName,
  countryCode: z.string().regex(/^[A-Z]{2}$/, 'Must be an ISO 3166-1 alpha-2 code'),
  functionalCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/, 'Must be an ISO 4217 code')
    .optional(),
  timezone: TimeZone.optional(),
  fiscalYearStartMonth: FiscalYearStartMonth.default(1),
});
export type NewOrganization = z.input<typeof NewOrganization>;

/**
 * The settings an organisation may change after creation. Country and functional currency are
 * deliberately absent: changing them would invalidate every posted amount (enforced in the
 * database as well).
 */
export const OrganizationSettingsPatch = z
  .strictObject({
    name: DisplayName.optional(),
    legalName: DisplayName.optional(),
    timezone: TimeZone.optional(),
    fiscalYearStartMonth: FiscalYearStartMonth.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: 'At least one setting must be provided',
  });
export type OrganizationSettingsPatch = z.input<typeof OrganizationSettingsPatch>;

export const OrganizationDto = z.object({
  id: z.uuid(),
  name: z.string(),
  legalName: z.string(),
  countryCode: z.string(),
  functionalCurrency: z.string(),
  timezone: z.string(),
  fiscalYearStartMonth: z.number().int(),
  status: OrganizationStatus,
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type OrganizationDto = z.infer<typeof OrganizationDto>;

/** Payload of the `OrganizationUpdated` event: only the settings that actually changed. */
export const OrganizationUpdatedPayload = z.object({
  changes: z.record(z.string(), z.object({ from: z.unknown(), to: z.unknown() })),
});
export type OrganizationUpdatedPayload = z.infer<typeof OrganizationUpdatedPayload>;
