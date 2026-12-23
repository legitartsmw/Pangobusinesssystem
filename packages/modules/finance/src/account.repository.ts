import type { AccountQuery, AccountRole, AccountType } from '@sme/contracts';
import type { TenantExecutor } from '@sme/kernel';

export interface AccountRecord {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  normalSide: 'debit' | 'credit';
  parentId: string | null;
  isPostable: boolean;
  isControl: boolean;
  status: 'active' | 'archived';
}
export type AccountWrite = Omit<AccountRecord, 'normalSide' | 'status'>;
export interface MappingRecord {
  id: string;
  role: AccountRole;
  accountId: string;
  branchId: string | null;
  categoryId: string | null;
}

interface AccountRow {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  normal_side: 'debit' | 'credit';
  parent_id: string | null;
  is_postable: boolean;
  is_control: boolean;
  status: 'active' | 'archived';
}
const COLUMNS = 'id, code, name, type, normal_side, parent_id, is_postable, is_control, status';
const toAccount = (r: AccountRow): AccountRecord => ({
  id: r.id,
  code: r.code,
  name: r.name,
  type: r.type,
  normalSide: r.normal_side,
  parentId: r.parent_id,
  isPostable: r.is_postable,
  isControl: r.is_control,
  status: r.status,
});

interface MappingRow {
  id: string;
  role: AccountRole;
  account_id: string;
  branch_id: string | null;
  category_id: string | null;
}
const toMapping = (r: MappingRow): MappingRecord => ({
  id: r.id,
  role: r.role,
  accountId: r.account_id,
  branchId: r.branch_id,
  categoryId: r.category_id,
});

/** Row-level security scopes every statement to the request's organisation. */
export class AccountRepository {
  async list(tx: TenantExecutor, query: AccountQuery): Promise<AccountRecord[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.type) where.push(`type = $${params.push(query.type)}`);
    if (query.status) where.push(`status = $${params.push(query.status)}`);
    if (query.q) {
      const n = params.push(`%${query.q.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(code ILIKE $${n} OR name ILIKE $${n})`);
    }
    const sql = `SELECT ${COLUMNS} FROM accounts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY code`;
    return (await tx.query<AccountRow>(sql, params)).rows.map(toAccount);
  }

  async find(tx: TenantExecutor, id: string): Promise<AccountRecord | undefined> {
    const row = (await tx.query<AccountRow>(`SELECT ${COLUMNS} FROM accounts WHERE id = $1`, [id]))
      .rows[0];
    return row && toAccount(row);
  }

  async count(tx: TenantExecutor): Promise<number> {
    return Number((await tx.query<{ n: string }>('SELECT count(*) AS n FROM accounts')).rows[0]?.n);
  }

  async codeTaken(tx: TenantExecutor, code: string, exceptId?: string): Promise<boolean> {
    return (
      (
        await tx.query(
          'SELECT 1 FROM accounts WHERE lower(code) = lower($1) AND id IS DISTINCT FROM $2',
          [code, exceptId ?? null],
        )
      ).rowCount === 1
    );
  }

  async insert(tx: TenantExecutor, a: AccountWrite): Promise<void> {
    await tx.query(
      `INSERT INTO accounts (id, organization_id, code, name, type, parent_id, is_postable, is_control)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        a.id,
        tx.tenant.organizationId,
        a.code,
        a.name,
        a.type,
        a.parentId,
        a.isPostable,
        a.isControl,
      ],
    );
  }

  async update(tx: TenantExecutor, a: AccountWrite): Promise<void> {
    await tx.query(
      `UPDATE accounts SET code = $2, name = $3, parent_id = $4, is_postable = $5, is_control = $6,
              updated_at = now() WHERE id = $1`,
      [a.id, a.code, a.name, a.parentId, a.isPostable, a.isControl],
    );
  }

  async archive(tx: TenantExecutor, id: string): Promise<void> {
    await tx.query(`UPDATE accounts SET status = 'archived', updated_at = now() WHERE id = $1`, [
      id,
    ]);
  }

  async activeChildCount(tx: TenantExecutor, id: string): Promise<number> {
    return Number(
      (
        await tx.query<{ n: string }>(
          `SELECT count(*) AS n FROM accounts WHERE parent_id = $1 AND status = 'active'`,
          [id],
        )
      ).rows[0]?.n,
    );
  }

  async anyChildCount(tx: TenantExecutor, id: string): Promise<number> {
    return Number(
      (
        await tx.query<{ n: string }>('SELECT count(*) AS n FROM accounts WHERE parent_id = $1', [
          id,
        ])
      ).rows[0]?.n,
    );
  }

  /** Ancestors from the parent up to the root (cycle-safe: the walk stops at 20 levels). */
  async ancestors(tx: TenantExecutor, id: string): Promise<AccountRecord[]> {
    const rows = (
      await tx.query<AccountRow & { depth: number }>(
        `WITH RECURSIVE up AS (
           SELECT ${COLUMNS}, 1 AS depth FROM accounts WHERE id = $1
           UNION ALL
           SELECT ${COLUMNS.split(', ')
             .map((c) => `a.${c}`)
             .join(', ')}, up.depth + 1
             FROM accounts a JOIN up ON a.id = up.parent_id WHERE up.depth < 20)
         SELECT * FROM up ORDER BY depth`,
        [id],
      )
    ).rows;
    return rows.map(toAccount);
  }

  async hasPostings(tx: TenantExecutor, accountId: string): Promise<boolean> {
    return (
      (await tx.query('SELECT 1 FROM journal_lines WHERE account_id = $1 LIMIT 1', [accountId]))
        .rowCount === 1
    );
  }

  async mappings(tx: TenantExecutor): Promise<MappingRecord[]> {
    return (
      await tx.query<MappingRow>(
        'SELECT id, role, account_id, branch_id, category_id FROM account_mappings ORDER BY role',
      )
    ).rows.map(toMapping);
  }

  async mappingCountForAccount(tx: TenantExecutor, accountId: string): Promise<number> {
    return Number(
      (
        await tx.query<{ n: string }>(
          `SELECT (SELECT count(*) FROM account_mappings WHERE account_id = $1)
                + (SELECT count(*) FROM payment_methods WHERE account_id = $1) AS n`,
          [accountId],
        )
      ).rows[0]?.n,
    );
  }

  /** Inserts or replaces the mapping for exactly this role and scope. */
  async upsertMapping(
    tx: TenantExecutor,
    id: string,
    role: AccountRole,
    accountId: string,
    branchId: string | null,
    categoryId: string | null,
  ): Promise<MappingRecord> {
    const row = (
      await tx.query<MappingRow>(
        `INSERT INTO account_mappings (id, organization_id, role, account_id, branch_id, category_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (organization_id, role,
                      COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'),
                      COALESCE(category_id, '00000000-0000-0000-0000-000000000000'))
         DO UPDATE SET account_id = EXCLUDED.account_id
         RETURNING id, role, account_id, branch_id, category_id`,
        [id, tx.tenant.organizationId, role, accountId, branchId, categoryId],
      )
    ).rows[0] as MappingRow;
    return toMapping(row);
  }

  async deleteMapping(
    tx: TenantExecutor,
    role: AccountRole,
    branchId: string | null,
    categoryId: string | null,
  ): Promise<MappingRecord | undefined> {
    const row = (
      await tx.query<MappingRow>(
        `DELETE FROM account_mappings
          WHERE role = $1 AND branch_id IS NOT DISTINCT FROM $2 AND category_id IS NOT DISTINCT FROM $3
          RETURNING id, role, account_id, branch_id, category_id`,
        [role, branchId, categoryId],
      )
    ).rows[0];
    return row && toMapping(row);
  }

  /** Most specific active mapping: category and branch, then category, then branch, then default. */
  async resolve(
    tx: TenantExecutor,
    role: AccountRole,
    branchId: string | null,
    categoryId: string | null,
  ): Promise<AccountRecord | undefined> {
    const row = (
      await tx.query<AccountRow>(
        `SELECT ${COLUMNS.split(', ')
          .map((c) => `a.${c}`)
          .join(', ')}
           FROM account_mappings m JOIN accounts a ON a.id = m.account_id
          WHERE m.role = $1 AND a.status = 'active'
            AND (m.branch_id IS NULL OR m.branch_id = $2)
            AND (m.category_id IS NULL OR m.category_id = $3)
          ORDER BY (m.category_id IS NOT NULL) DESC, (m.branch_id IS NOT NULL) DESC
          LIMIT 1`,
        [role, branchId, categoryId],
      )
    ).rows[0];
    return row && toAccount(row);
  }
}
