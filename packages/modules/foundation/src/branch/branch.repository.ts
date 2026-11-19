import type { TenantExecutor } from '@sme/kernel';

export interface BranchRecord {
  id: string;
  code: string;
  name: string;
  address: string;
  isHeadOffice: boolean;
  status: 'active' | 'archived';
}

interface BranchRow {
  id: string;
  code: string;
  name: string;
  address: string;
  is_head_office: boolean;
  status: 'active' | 'archived';
}
const COLUMNS = 'id, code, name, address, is_head_office, status';
const toBranch = (r: BranchRow): BranchRecord => ({
  id: r.id,
  code: r.code,
  name: r.name,
  address: r.address,
  isHeadOffice: r.is_head_office,
  status: r.status,
});

/** SQL for branches and user-branch assignment. Runs in the caller's tenant transaction. */
export class BranchRepository {
  async insert(tx: TenantExecutor, branch: BranchRecord): Promise<void> {
    await tx.query(
      `INSERT INTO branches (id, organization_id, code, name, address, is_head_office, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        branch.id,
        tx.tenant.organizationId,
        branch.code,
        branch.name,
        branch.address,
        branch.isHeadOffice,
        branch.status,
      ],
    );
  }

  async find(tx: TenantExecutor, id: string): Promise<BranchRecord | undefined> {
    const row = (await tx.query<BranchRow>(`SELECT ${COLUMNS} FROM branches WHERE id = $1`, [id]))
      .rows[0];
    return row && toBranch(row);
  }

  /** `onlyIds` restricts the list (branch-scoped callers); `undefined` means every branch. */
  async list(tx: TenantExecutor, onlyIds?: readonly string[]): Promise<BranchRecord[]> {
    const { rows } = await tx.query<BranchRow>(
      `SELECT ${COLUMNS} FROM branches
        WHERE ($1::uuid[] IS NULL OR id = ANY($1::uuid[]))
        ORDER BY is_head_office DESC, status, code`,
      [onlyIds === undefined ? null : [...onlyIds]],
    );
    return rows.map(toBranch);
  }

  async findHeadOffice(tx: TenantExecutor): Promise<BranchRecord | undefined> {
    const row = (await tx.query<BranchRow>(`SELECT ${COLUMNS} FROM branches WHERE is_head_office`))
      .rows[0];
    return row && toBranch(row);
  }

  async codeTaken(tx: TenantExecutor, code: string, exceptId?: string): Promise<boolean> {
    const { rows } = await tx.query(
      'SELECT 1 FROM branches WHERE code = $1 AND ($2::uuid IS NULL OR id <> $2)',
      [code, exceptId ?? null],
    );
    return rows.length > 0;
  }

  async update(
    tx: TenantExecutor,
    id: string,
    patch: { code?: string; name?: string; address?: string },
  ): Promise<void> {
    await tx.query(
      `UPDATE branches SET code = coalesce($2, code), name = coalesce($3, name),
                           address = coalesce($4, address), updated_at = now() WHERE id = $1`,
      [id, patch.code ?? null, patch.name ?? null, patch.address ?? null],
    );
  }

  async setHeadOffice(tx: TenantExecutor, id: string, value: boolean): Promise<void> {
    await tx.query('UPDATE branches SET is_head_office = $2, updated_at = now() WHERE id = $1', [
      id,
      value,
    ]);
  }

  async archive(tx: TenantExecutor, id: string): Promise<void> {
    await tx.query(`UPDATE branches SET status = 'archived', updated_at = now() WHERE id = $1`, [
      id,
    ]);
  }

  /** Active members currently assigned to the branch. */
  async countActiveMembers(tx: TenantExecutor, branchId: string): Promise<number> {
    const { rows } = await tx.query<{ n: string }>(
      `SELECT count(*) AS n FROM membership_branches mb
         JOIN memberships m ON m.id = mb.membership_id
        WHERE mb.branch_id = $1 AND m.status = 'active'`,
      [branchId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async findMembership(
    tx: TenantExecutor,
    membershipId: string,
  ): Promise<{ id: string; userId: string } | undefined> {
    const row = (
      await tx.query<{ id: string; user_id: string }>(
        'SELECT id, user_id FROM memberships WHERE id = $1',
        [membershipId],
      )
    ).rows[0];
    return row && { id: row.id, userId: row.user_id };
  }

  async branchIdsOfUser(tx: TenantExecutor, userId: string): Promise<string[]> {
    const { rows } = await tx.query<{ branch_id: string }>(
      `SELECT mb.branch_id FROM membership_branches mb
         JOIN memberships m ON m.id = mb.membership_id
         JOIN branches b ON b.id = mb.branch_id
        WHERE m.user_id = $1 AND m.status = 'active' AND b.status = 'active'`,
      [userId],
    );
    return rows.map((r) => r.branch_id);
  }

  async branchIdsOfMembership(tx: TenantExecutor, membershipId: string): Promise<string[]> {
    return (
      await tx.query<{ branch_id: string }>(
        'SELECT branch_id FROM membership_branches WHERE membership_id = $1',
        [membershipId],
      )
    ).rows.map((r) => r.branch_id);
  }

  async replaceMembershipBranches(
    tx: TenantExecutor,
    membershipId: string,
    branchIds: readonly string[],
  ): Promise<void> {
    await tx.query('DELETE FROM membership_branches WHERE membership_id = $1', [membershipId]);
    if (branchIds.length === 0) return;
    await tx.query(
      `INSERT INTO membership_branches (organization_id, membership_id, branch_id)
       SELECT $1, $2, unnest($3::uuid[])`,
      [tx.tenant.organizationId, membershipId, [...branchIds]],
    );
  }
}
