import { describe, expect, it } from 'vitest';
import { diffSettings, toOrganizationDto } from './organization.js';
import type { Organization } from './organization.js';

const org: Organization = {
  id: '0198a2c4-7d30-7000-8000-000000000001',
  name: 'Acme',
  legalName: 'Acme Ltd',
  countryCode: 'MW',
  functionalCurrency: 'MWK',
  timezone: 'Africa/Blantyre',
  fiscalYearStartMonth: 1,
  status: 'active',
  version: 3,
  createdAt: new Date('2026-11-14T10:00:00Z'),
  updatedAt: new Date('2026-11-14T11:00:00Z'),
};

describe('diffSettings', () => {
  it('reports only settings that really change', () => {
    expect(diffSettings(org, { name: 'Acme', fiscalYearStartMonth: 7 })).toEqual({
      fiscalYearStartMonth: { from: 1, to: 7 },
    });
  });

  it('is empty for an empty or identical patch', () => {
    expect(diffSettings(org, {})).toEqual({});
    expect(diffSettings(org, { name: 'Acme', timezone: 'Africa/Blantyre' })).toEqual({});
  });

  it('ignores undefined values', () => {
    expect(diffSettings(org, { name: undefined })).toEqual({});
  });
});

describe('toOrganizationDto', () => {
  it('serialises dates as ISO strings and keeps the version', () => {
    expect(toOrganizationDto(org)).toMatchObject({
      version: 3,
      createdAt: '2026-11-14T10:00:00.000Z',
      updatedAt: '2026-11-14T11:00:00.000Z',
    });
  });
});
