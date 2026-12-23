import type { PaymentKind } from '@sme/contracts';
import type { TenantExecutor } from '@sme/kernel';

export interface PaymentMethodRecord {
  id: string;
  code: string;
  name: string;
  kind: PaymentKind;
  accountId: string;
  branchId: string | null;
  givesChange: boolean;
  status: 'active' | 'archived';
}
interface Row {
  id: string;
  code: string;
  name: string;
  kind: PaymentKind;
  account_id: string;
  branch_id: string | null;
  gives_change: boolean;
  status: 'active' | 'archived';
}
const COLUMNS = 'id, code, name, kind, account_id, branch_id, gives_change, status';
const toRecord = (r: Row): PaymentMethodRecord => ({
  id: r.id,
  code: r.code,
  name: r.name,
  kind: r.kind,
  accountId: r.account_id,
  branchId: r.branch_id,
  givesChange: r.gives_change,
  status: r.status,
});

/** Row-level security scopes every statement to the request's organisation. */
export class PaymentMethodRepository {
  async list(
    tx: TenantExecutor,
    q: { kind?: string; branchId?: string; status?: string },
  ): Promise<PaymentMethodRecord[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.kind) where.push(`kind = $${params.push(q.kind)}`);
    if (q.status) where.push(`status = $${params.push(q.status)}`);
    // a branch sees its own methods and the all-branch ones
    if (q.branchId) where.push(`(branch_id IS NULL OR branch_id = $${params.push(q.branchId)})`);
    const sql = `SELECT ${COLUMNS} FROM payment_methods ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY kind, code`;
    return (await tx.query<Row>(sql, params)).rows.map(toRecord);
  }
  async find(tx: TenantExecutor, id: string): Promise<PaymentMethodRecord | undefined> {
    const r = (await tx.query<Row>(`SELECT ${COLUMNS} FROM payment_methods WHERE id = $1`, [id]))
      .rows[0];
    return r && toRecord(r);
  }
  async codeTaken(tx: TenantExecutor, code: string): Promise<boolean> {
    return (
      (await tx.query('SELECT 1 FROM payment_methods WHERE lower(code) = lower($1)', [code]))
        .rowCount === 1
    );
  }
  async insert(tx: TenantExecutor, m: PaymentMethodRecord): Promise<void> {
    await tx.query(
      `INSERT INTO payment_methods (id, organization_id, code, name, kind, account_id, branch_id, gives_change)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        m.id,
        tx.tenant.organizationId,
        m.code,
        m.name,
        m.kind,
        m.accountId,
        m.branchId,
        m.givesChange,
      ],
    );
  }
  async update(tx: TenantExecutor, m: PaymentMethodRecord): Promise<void> {
    await tx.query(
      `UPDATE payment_methods SET name = $2, account_id = $3, branch_id = $4, gives_change = $5,
              updated_at = now() WHERE id = $1`,
      [m.id, m.name, m.accountId, m.branchId, m.givesChange],
    );
  }
  async archive(tx: TenantExecutor, id: string): Promise<void> {
    await tx.query(
      `UPDATE payment_methods SET status = 'archived', updated_at = now() WHERE id = $1`,
      [id],
    );
  }
}
