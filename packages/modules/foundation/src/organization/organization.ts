import type { OrganizationDto, OrganizationStatus } from '@sme/contracts';

/** The tenant root. Plain data: behaviour lives in OrganizationService. */
export interface Organization {
  id: string;
  name: string;
  legalName: string;
  countryCode: string;
  functionalCurrency: string;
  timezone: string;
  fiscalYearStartMonth: number;
  status: OrganizationStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Reference data row. Comes from the database, never from constants. */
export interface Currency {
  code: string;
  name: string;
  minorUnitExponent: number;
  active: boolean;
}

export interface Country {
  code: string;
  name: string;
  defaultCurrencyCode: string;
  defaultTimezone: string;
  active: boolean;
}

/** The mutable settings (see OrganizationSettingsPatch in @sme/contracts). */
export const SETTING_KEYS = ['name', 'legalName', 'timezone', 'fiscalYearStartMonth'] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];
export type SettingChanges = Partial<Record<SettingKey, { from: unknown; to: unknown }>>;

/** Which settings of `current` would actually change if `patch` were applied. */
export function diffSettings(
  current: Organization,
  patch: Partial<Pick<Organization, SettingKey>>,
): SettingChanges {
  const changes: SettingChanges = {};
  for (const key of SETTING_KEYS) {
    const next = patch[key];
    if (next !== undefined && next !== current[key]) {
      changes[key] = { from: current[key], to: next };
    }
  }
  return changes;
}

export function toOrganizationDto(organization: Organization): OrganizationDto {
  return {
    id: organization.id,
    name: organization.name,
    legalName: organization.legalName,
    countryCode: organization.countryCode,
    functionalCurrency: organization.functionalCurrency,
    timezone: organization.timezone,
    fiscalYearStartMonth: organization.fiscalYearStartMonth,
    status: organization.status,
    version: organization.version,
    createdAt: organization.createdAt.toISOString(),
    updatedAt: organization.updatedAt.toISOString(),
  };
}
