import type { Address, SupplierQuery } from '@sme/contracts';
import type { TenantExecutor } from '@sme/kernel';

export interface SupplierRecord {
  id: string;
  partyId: string;
  status: 'active' | 'archived';
  paymentTermsDays: number;
  leadTimeDays: number;
  bankDetailsEncrypted: string | null;
  bankName: string | null;
  bankAccountLast4: string | null;
  createdAt: Date;
  updatedAt: Date;
  displayName: string;
  legalName: string | null;
  taxId: string | null;
  email: string | null;
  phones: string[];
  addresses: Address[];
}

interface Row {
  id: string;
  party_id: string;
  status: 'active' | 'archived';
  payment_terms_days: number;
  lead_time_days: number;
  bank_details_encrypted: string | null;
  bank_name: string | null;
  bank_account_last4: string | null;
  created_at: Date;
  updated_at: Date;
  display_name: string;
  legal_name: string | null;
  tax_id: string | null;
  email: string | null;
  phones: string[];
  addresses: Address[];
}

const SELECT = `SELECT s.id, s.party_id, s.status, s.payment_terms_days, s.lead_time_days,
       s.bank_details_encrypted, s.bank_name, s.bank_account_last4, s.created_at, s.updated_at,
       p.display_name, p.legal_name, p.tax_id, p.email, p.phones, p.addresses
  FROM suppliers s JOIN parties p ON p.id = s.party_id AND p.organization_id = s.organization_id`;

const toRecord = (r: Row): SupplierRecord => ({
  id: r.id,
  partyId: r.party_id,
  status: r.status,
  paymentTermsDays: r.payment_terms_days,
  leadTimeDays: r.lead_time_days,
  bankDetailsEncrypted: r.bank_details_encrypted,
  bankName: r.bank_name,
  bankAccountLast4: r.bank_account_last4,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  displayName: r.display_name,
  legalName: r.legal_name,
  taxId: r.tax_id,
  email: r.email,
  phones: r.phones,
  addresses: r.addresses,
});

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (m) => `\\${m}`);

type Writable = Pick<
  SupplierRecord,
  | 'id'
  | 'paymentTermsDays'
  | 'leadTimeDays'
  | 'bankDetailsEncrypted'
  | 'bankName'
  | 'bankAccountLast4'
>;

export class SupplierRepository {
  async insert(tx: TenantExecutor, s: Writable & { partyId: string }): Promise<void> {
    await tx.query(
      `INSERT INTO suppliers (id, organization_id, party_id, payment_terms_days, lead_time_days,
                              bank_details_encrypted, bank_name, bank_account_last4)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        s.id,
        tx.tenant.organizationId,
        s.partyId,
        s.paymentTermsDays,
        s.leadTimeDays,
        s.bankDetailsEncrypted,
        s.bankName,
        s.bankAccountLast4,
      ],
    );
  }

  async find(tx: TenantExecutor, id: string): Promise<SupplierRecord | undefined> {
    const row = (await tx.query<Row>(`${SELECT} WHERE s.id = $1`, [id])).rows[0];
    return row && toRecord(row);
  }

  async findByParty(tx: TenantExecutor, partyId: string): Promise<SupplierRecord | undefined> {
    const row = (await tx.query<Row>(`${SELECT} WHERE s.party_id = $1`, [partyId])).rows[0];
    return row && toRecord(row);
  }

  async update(tx: TenantExecutor, s: Writable): Promise<void> {
    await tx.query(
      `UPDATE suppliers SET payment_terms_days = $2, lead_time_days = $3, bank_details_encrypted = $4,
              bank_name = $5, bank_account_last4 = $6, updated_at = now() WHERE id = $1`,
      [
        s.id,
        s.paymentTermsDays,
        s.leadTimeDays,
        s.bankDetailsEncrypted,
        s.bankName,
        s.bankAccountLast4,
      ],
    );
  }

  async archive(tx: TenantExecutor, id: string): Promise<void> {
    await tx.query(`UPDATE suppliers SET status = 'archived', updated_at = now() WHERE id = $1`, [
      id,
    ]);
  }

  async search(tx: TenantExecutor, query: SupplierQuery): Promise<SupplierRecord[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.status !== 'all') {
      params.push(query.status);
      where.push(`s.status = $${params.length}`);
    }
    if (query.q) {
      const digits = query.q.replace(/\D/g, '');
      params.push(`%${escapeLike(query.q)}%`, query.q, digits.length >= 3 ? `%${digits}%` : null);
      const [l, q, ph] = [params.length - 2, params.length - 1, params.length];
      where.push(
        `(p.display_name ILIKE $${l} OR p.legal_name ILIKE $${l} OR p.email ILIKE $${l} OR p.tax_id ILIKE $${l}
          OR p.display_name % $${q}
          OR ($${ph}::text IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.phones) x WHERE x LIKE $${ph})))`,
      );
    }
    if (query.after) {
      params.push(query.after);
      where.push(
        `(p.display_name, s.id) > (SELECT p2.display_name, s2.id FROM suppliers s2 JOIN parties p2 ON p2.id = s2.party_id WHERE s2.id = $${params.length})`,
      );
    }
    params.push(query.limit);
    const rows = (
      await tx.query<Row>(
        `${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.display_name, s.id LIMIT $${params.length}`,
        params,
      )
    ).rows;
    return rows.map(toRecord);
  }
}
