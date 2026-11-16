import type { TenantExecutor } from '@sme/kernel';
import type { Country, Currency, Organization, SettingKey } from './organization.js';

interface OrganizationRow {
  id: string;
  name: string;
  legal_name: string;
  country_code: string;
  functional_currency: string;
  timezone: string;
  fiscal_year_start_month: number;
  status: Organization['status'];
  version: number;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `id, name, legal_name, country_code, functional_currency, timezone,
                 fiscal_year_start_month, status, version, created_at, updated_at`;

function toOrganization(row: OrganizationRow): Organization {
  return {
    id: row.id,
    name: row.name,
    legalName: row.legal_name,
    countryCode: row.country_code,
    functionalCurrency: row.functional_currency,
    timezone: row.timezone,
    fiscalYearStartMonth: row.fiscal_year_start_month,
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SETTING_COLUMNS: Record<SettingKey, string> = {
  name: 'name',
  legalName: 'legal_name',
  timezone: 'timezone',
  fiscalYearStartMonth: 'fiscal_year_start_month',
};

/**
 * SQL for the foundation module's own tables; stateless, runs in the caller's tenant
 * transaction. Methods take a TenantExecutor, so calling them without tenant context does not
 * compile, and row-level security confines every statement to that tenant.
 */
export class OrganizationRepository {
  async insert(
    tx: TenantExecutor,
    organization: Pick<
      Organization,
      | 'id'
      | 'name'
      | 'legalName'
      | 'countryCode'
      | 'functionalCurrency'
      | 'timezone'
      | 'fiscalYearStartMonth'
    >,
  ): Promise<Organization> {
    const { rows } = await tx.query<OrganizationRow>(
      `INSERT INTO organizations
         (id, name, legal_name, country_code, functional_currency, timezone, fiscal_year_start_month)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${COLUMNS}`,
      [
        organization.id,
        organization.name,
        organization.legalName,
        organization.countryCode,
        organization.functionalCurrency,
        organization.timezone,
        organization.fiscalYearStartMonth,
      ],
    );
    return toOrganization(rows[0] as OrganizationRow);
  }

  async findById(tx: TenantExecutor, id: string): Promise<Organization | null> {
    const { rows } = await tx.query<OrganizationRow>(
      `SELECT ${COLUMNS} FROM organizations WHERE id = $1`,
      [id],
    );
    return rows[0] ? toOrganization(rows[0]) : null;
  }

  /**
   * Compare-and-swap: applies `values` and bumps the version only if the stored version is still
   * `expectedVersion`. Returns null when it is not (someone else changed the row first).
   */
  async updateSettings(
    tx: TenantExecutor,
    id: string,
    expectedVersion: number,
    values: Partial<Record<SettingKey, string | number>>,
  ): Promise<Organization | null> {
    const assignments: string[] = [];
    const params: unknown[] = [id, expectedVersion];
    for (const [key, value] of Object.entries(values) as Array<[SettingKey, string | number]>) {
      params.push(value);
      assignments.push(`${SETTING_COLUMNS[key]} = $${params.length}`);
    }
    const { rows } = await tx.query<OrganizationRow>(
      `UPDATE organizations SET ${assignments.join(', ')}, version = version + 1
        WHERE id = $1 AND version = $2
        RETURNING ${COLUMNS}`,
      params,
    );
    return rows[0] ? toOrganization(rows[0]) : null;
  }

  async findCurrency(tx: TenantExecutor, code: string): Promise<Currency | null> {
    const { rows } = await tx.query<{
      code: string;
      name: string;
      minor_unit_exponent: number;
      active: boolean;
    }>('SELECT code, name, minor_unit_exponent, active FROM currencies WHERE code = $1', [code]);
    const row = rows[0];
    return row
      ? {
          code: row.code,
          name: row.name,
          minorUnitExponent: row.minor_unit_exponent,
          active: row.active,
        }
      : null;
  }

  async findCountry(tx: TenantExecutor, code: string): Promise<Country | null> {
    const { rows } = await tx.query<{
      code: string;
      name: string;
      default_currency_code: string;
      default_timezone: string;
      active: boolean;
    }>(
      `SELECT code, name, default_currency_code, default_timezone, active
         FROM countries WHERE code = $1`,
      [code],
    );
    const row = rows[0];
    return row
      ? {
          code: row.code,
          name: row.name,
          defaultCurrencyCode: row.default_currency_code,
          defaultTimezone: row.default_timezone,
          active: row.active,
        }
      : null;
  }
}
