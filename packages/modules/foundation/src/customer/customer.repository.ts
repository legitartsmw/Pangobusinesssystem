import type { Address, CustomerQuery } from '@sme/contracts';
import type { TenantExecutor } from '@sme/kernel';

export interface CustomerRecord {
  id: string;
  partyId: string;
  status: 'active' | 'archived';
  paymentTermsDays: number;
  /** Minor units of the organisation's functional currency; null = no limit. */
  creditLimitMinor: bigint | null;
  tags: string[];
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
  credit_limit_minor: string | null;
  tags: string[];
  created_at: Date;
  updated_at: Date;
  display_name: string;
  legal_name: string | null;
  tax_id: string | null;
  email: string | null;
  phones: string[];
  addresses: Address[];
}

const SELECT = `SELECT c.id, c.party_id, c.status, c.payment_terms_days, c.credit_limit_minor, c.tags,
       c.created_at, c.updated_at, p.display_name, p.legal_name, p.tax_id, p.email, p.phones, p.addresses
  FROM customers c JOIN parties p ON p.id = c.party_id AND p.organization_id = c.organization_id`;

const toRecord = (r: Row): CustomerRecord => ({
  id: r.id,
  partyId: r.party_id,
  status: r.status,
  paymentTermsDays: r.payment_terms_days,
  creditLimitMinor: r.credit_limit_minor === null ? null : BigInt(r.credit_limit_minor),
  tags: r.tags,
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

/** SQL for customers (the party columns come from the shared party master). */
export class CustomerRepository {
  async insert(
    tx: TenantExecutor,
    c: Pick<CustomerRecord, 'id' | 'partyId' | 'paymentTermsDays' | 'creditLimitMinor' | 'tags'>,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO customers (id, organization_id, party_id, payment_terms_days, credit_limit_minor, tags)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        c.id,
        tx.tenant.organizationId,
        c.partyId,
        c.paymentTermsDays,
        c.creditLimitMinor?.toString() ?? null,
        c.tags,
      ],
    );
  }

  async find(tx: TenantExecutor, id: string): Promise<CustomerRecord | undefined> {
    const row = (await tx.query<Row>(`${SELECT} WHERE c.id = $1`, [id])).rows[0];
    return row && toRecord(row);
  }

  async findByParty(tx: TenantExecutor, partyId: string): Promise<CustomerRecord | undefined> {
    const row = (await tx.query<Row>(`${SELECT} WHERE c.party_id = $1`, [partyId])).rows[0];
    return row && toRecord(row);
  }

  async update(
    tx: TenantExecutor,
    c: Pick<CustomerRecord, 'id' | 'paymentTermsDays' | 'creditLimitMinor' | 'tags'>,
  ): Promise<void> {
    await tx.query(
      `UPDATE customers SET payment_terms_days = $2, credit_limit_minor = $3, tags = $4, updated_at = now() WHERE id = $1`,
      [c.id, c.paymentTermsDays, c.creditLimitMinor?.toString() ?? null, c.tags],
    );
  }

  async archive(tx: TenantExecutor, id: string): Promise<void> {
    await tx.query(`UPDATE customers SET status = 'archived', updated_at = now() WHERE id = $1`, [
      id,
    ]);
  }

  /** Name, legal name, email, tax id, phone digits and (typo-tolerant) trigram name match. */
  async search(tx: TenantExecutor, query: CustomerQuery): Promise<CustomerRecord[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, ...values: unknown[]) => {
      let sqlOut = sql;
      for (const v of values) {
        params.push(v);
        sqlOut = sqlOut.replace('?', `$${params.length}`);
      }
      where.push(sqlOut);
    };
    if (query.status !== 'all') add('c.status = ?', query.status);
    if (query.tag) add('? = ANY (c.tags)', query.tag);
    if (query.q) {
      const like = `%${escapeLike(query.q)}%`;
      const digits = query.q.replace(/\D/g, '');
      const phone = digits.length >= 3 ? `%${digits}%` : null;
      params.push(like, query.q, phone);
      const [l, q, ph] = [params.length - 2, params.length - 1, params.length];
      where.push(
        `(p.display_name ILIKE $${l} OR p.legal_name ILIKE $${l} OR p.email ILIKE $${l} OR p.tax_id ILIKE $${l}
          OR p.display_name % $${q}
          OR ($${ph}::text IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.phones) x WHERE x LIKE $${ph})))`,
      );
    }
    if (query.after) {
      add(
        `(p.display_name, c.id) > (SELECT p2.display_name, c2.id FROM customers c2 JOIN parties p2 ON p2.id = c2.party_id WHERE c2.id = ?)`,
        query.after,
      );
    }
    params.push(query.limit);
    const rows = (
      await tx.query<Row>(
        `${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.display_name, c.id LIMIT $${params.length}`,
        params,
      )
    ).rows;
    return rows.map(toRecord);
  }
}
