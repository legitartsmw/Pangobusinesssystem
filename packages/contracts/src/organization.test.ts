import { describe, expect, it } from 'vitest';
import {
  NewOrganization,
  OrganizationDto,
  OrganizationSettingsPatch,
  canonicalTimeZone,
} from './organization.js';

const valid = { name: 'Acme Traders', legalName: 'Acme Traders Ltd', countryCode: 'MW' };

describe('canonicalTimeZone', () => {
  it('accepts IANA zones and normalises casing', () => {
    expect(canonicalTimeZone('Africa/Blantyre')).toBe('Africa/Blantyre');
    expect(canonicalTimeZone('africa/blantyre')).toBe('Africa/Blantyre');
    expect(canonicalTimeZone('UTC')).toBe('UTC');
  });

  it('rejects unknown zones, offsets and junk', () => {
    for (const bad of ['Mars/Base', '+02:00', '', 'Africa', "x'; DROP TABLE organizations;--"]) {
      expect(canonicalTimeZone(bad), bad).toBeNull();
    }
  });
});

describe('NewOrganization', () => {
  it('trims names and applies the fiscal-year default', () => {
    const parsed = NewOrganization.parse({ ...valid, name: '  Acme Traders  ' });
    expect(parsed.name).toBe('Acme Traders');
    expect(parsed.fiscalYearStartMonth).toBe(1);
  });

  it('enforces name length 2–200', () => {
    expect(NewOrganization.safeParse({ ...valid, legalName: 'A' }).success).toBe(false);
    expect(NewOrganization.safeParse({ ...valid, legalName: ' A ' }).success).toBe(false);
    expect(NewOrganization.safeParse({ ...valid, legalName: 'x'.repeat(200) }).success).toBe(true);
    expect(NewOrganization.safeParse({ ...valid, legalName: 'x'.repeat(201) }).success).toBe(false);
  });

  it('checks code formats, fiscal month range and unknown keys', () => {
    expect(NewOrganization.safeParse({ ...valid, countryCode: 'mw' }).success).toBe(false);
    expect(NewOrganization.safeParse({ ...valid, functionalCurrency: 'MK' }).success).toBe(false);
    expect(NewOrganization.safeParse({ ...valid, fiscalYearStartMonth: 0 }).success).toBe(false);
    expect(NewOrganization.safeParse({ ...valid, fiscalYearStartMonth: 13 }).success).toBe(false);
    expect(NewOrganization.safeParse({ ...valid, fiscalYearStartMonth: 1.5 }).success).toBe(false);
    expect(NewOrganization.safeParse({ ...valid, status: 'closed' }).success).toBe(false);
  });
});

describe('OrganizationSettingsPatch', () => {
  it('requires at least one setting', () => {
    expect(OrganizationSettingsPatch.safeParse({}).success).toBe(false);
    expect(OrganizationSettingsPatch.safeParse({ name: 'New Name' }).success).toBe(true);
  });

  it('cannot touch country or currency', () => {
    expect(OrganizationSettingsPatch.safeParse({ countryCode: 'ZA' }).success).toBe(false);
    expect(OrganizationSettingsPatch.safeParse({ functionalCurrency: 'USD' }).success).toBe(false);
  });

  it('validates the time zone', () => {
    expect(OrganizationSettingsPatch.safeParse({ timezone: 'Nowhere/Land' }).success).toBe(false);
  });
});

describe('OrganizationDto', () => {
  it('describes the wire format', () => {
    const dto = {
      id: '0198a2c4-7d30-7000-8000-000000000001',
      ...valid,
      functionalCurrency: 'MWK',
      timezone: 'Africa/Blantyre',
      fiscalYearStartMonth: 7,
      status: 'active',
      version: 1,
      createdAt: '2026-11-14T10:00:00.000Z',
      updatedAt: '2026-11-14T10:00:00.000Z',
    };
    expect(() => OrganizationDto.parse(dto)).not.toThrow();
  });
});
