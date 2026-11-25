import type { Address } from '@sme/contracts';
import type { TenantExecutor } from '@sme/kernel';

export interface PartyRecord {
  id: string;
  displayName: string;
  legalName: string | null;
  taxId: string | null;
  email: string | null;
  phones: string[];
  addresses: Address[];
}

export interface PartyMatch {
  partyId: string;
  customerId: string | null;
  displayName: string;
}

export interface OrgDefaults {
  currency: string;
  currencyExponent: number;
  callingCode: string | null;
}

interface PartyRow {
  id: string;
  display_name: string;
  legal_name: string | null;
  tax_id: string | null;
  email: string | null;
  phones: string[];
  addresses: Address[];
}
export const PARTY_COLUMNS = 'id, display_name, legal_name, tax_id, email, phones, addresses';
const toParty = (r: PartyRow): PartyRecord => ({
  id: r.id,
  displayName: r.display_name,
  legalName: r.legal_name,
  taxId: r.tax_id,
  email: r.email,
  phones: r.phones,
  addresses: r.addresses,
});

/** SQL for the shared party master. Runs in the caller's tenant transaction. */
export class PartyRepository {
  async orgDefaults(tx: TenantExecutor): Promise<OrgDefaults> {
    const row = (
      await tx.query<{ currency: string; exponent: number; calling_code: string | null }>(
        `SELECT o.functional_currency AS currency, cur.minor_unit_exponent AS exponent, c.calling_code
           FROM organizations o
           JOIN currencies cur ON cur.code = o.functional_currency
           JOIN countries c ON c.code = o.country_code
          WHERE o.id = $1`,
        [tx.tenant.organizationId],
      )
    ).rows[0];
    if (!row) throw new Error('Organisation not found in tenant context');
    return {
      currency: row.currency,
      currencyExponent: row.exponent,
      callingCode: row.calling_code,
    };
  }

  async insert(tx: TenantExecutor, p: PartyRecord): Promise<void> {
    await tx.query(
      `INSERT INTO parties (id, organization_id, display_name, legal_name, tax_id, email, phones, addresses)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        p.id,
        tx.tenant.organizationId,
        p.displayName,
        p.legalName,
        p.taxId,
        p.email,
        p.phones,
        JSON.stringify(p.addresses),
      ],
    );
  }

  async find(tx: TenantExecutor, id: string): Promise<PartyRecord | undefined> {
    const row = (
      await tx.query<PartyRow>(`SELECT ${PARTY_COLUMNS} FROM parties WHERE id = $1`, [id])
    ).rows[0];
    return row && toParty(row);
  }

  async update(tx: TenantExecutor, p: PartyRecord): Promise<void> {
    await tx.query(
      `UPDATE parties SET display_name = $2, legal_name = $3, tax_id = $4, email = $5, phones = $6,
              addresses = $7, updated_at = now() WHERE id = $1`,
      [p.id, p.displayName, p.legalName, p.taxId, p.email, p.phones, JSON.stringify(p.addresses)],
    );
  }

  async findByTaxId(
    tx: TenantExecutor,
    taxId: string,
    exceptId?: string,
  ): Promise<string | undefined> {
    return (
      await tx.query<{ id: string }>(
        'SELECT id FROM parties WHERE tax_id = $1 AND ($2::uuid IS NULL OR id <> $2) LIMIT 1',
        [taxId, exceptId ?? null],
      )
    ).rows[0]?.id;
  }

  /** Other parties sharing the email or any of the phones; `customerId` when they are customers. */
  async duplicates(
    tx: TenantExecutor,
    p: { id: string; email: string | null; phones: string[] },
  ): Promise<{ email: PartyMatch[]; phone: PartyMatch[] }> {
    const query = async (where: string, value: unknown): Promise<PartyMatch[]> =>
      (
        await tx.query<{ id: string; display_name: string; customer_id: string | null }>(
          `SELECT p.id, p.display_name, c.id AS customer_id
             FROM parties p LEFT JOIN customers c ON c.party_id = p.id AND c.organization_id = p.organization_id
            WHERE p.id <> $1 AND ${where} ORDER BY p.display_name, p.id LIMIT 5`,
          [p.id, value],
        )
      ).rows.map((r) => ({
        partyId: r.id,
        customerId: r.customer_id,
        displayName: r.display_name,
      }));
    return {
      email: p.email ? await query('p.email = $2', p.email) : [],
      phone: p.phones.length > 0 ? await query('p.phones && $2::text[]', p.phones) : [],
    };
  }
}
