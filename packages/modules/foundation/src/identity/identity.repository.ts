import type { SqlExecutor, TenantExecutor } from '@sme/kernel';
import type { PermissionScope } from '@sme/contracts';
import type { MembershipChecker } from '../auth/ports.js';
import { widestScope } from './scope.js';

export interface RoleRecord {
  id: string;
  name: string;
  description: string;
  isSystem: boolean;
}
export interface MemberRecord {
  id: string;
  userId: string;
  email: string;
  status: 'active' | 'suspended';
  roles: Array<{ id: string; name: string }>;
}
export interface InvitationRecord {
  id: string;
  email: string;
  roleIds: string[];
  invitedBy: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
}

const INVITATION_COLUMNS = 'id, email, role_ids, invited_by, expires_at, accepted_at, revoked_at';
interface InvitationRow {
  id: string;
  email: string;
  role_ids: string[];
  invited_by: string;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
}
const toInvitation = (r: InvitationRow): InvitationRecord => ({
  id: r.id,
  email: r.email,
  roleIds: r.role_ids,
  invitedBy: r.invited_by,
  expiresAt: r.expires_at,
  acceptedAt: r.accepted_at,
  revokedAt: r.revoked_at,
});

const toRole = (r: {
  id: string;
  name: string;
  description: string;
  is_system: boolean;
}): RoleRecord => ({
  id: r.id,
  name: r.name,
  description: r.description,
  isSystem: r.is_system,
});

/** SQL for memberships, roles and invitations. Stateless; runs in the caller's tenant transaction. */
export class IdentityRepository {
  // --- catalogue ---------------------------------------------------------------------------
  async catalogue(
    tx: SqlExecutor,
  ): Promise<Array<{ code: string; module: string; description: string }>> {
    return (
      await tx.query<{ code: string; module: string; description: string }>(
        'SELECT code, module, description FROM permissions ORDER BY code',
      )
    ).rows;
  }

  // --- roles -------------------------------------------------------------------------------
  async insertRole(
    tx: TenantExecutor,
    role: RoleRecord,
    permissions: readonly string[],
  ): Promise<void> {
    await tx.query(
      `INSERT INTO roles (id, organization_id, name, description, is_system) VALUES ($1, $2, $3, $4, $5)`,
      [role.id, tx.tenant.organizationId, role.name, role.description, role.isSystem],
    );
    await this.replaceRolePermissions(tx, role.id, permissions, false);
  }

  async replaceRolePermissions(
    tx: TenantExecutor,
    roleId: string,
    permissions: readonly string[],
    clear = true,
  ): Promise<void> {
    if (clear) await tx.query('DELETE FROM role_permissions WHERE role_id = $1', [roleId]);
    if (permissions.length === 0) return;
    await tx.query(
      `INSERT INTO role_permissions (organization_id, role_id, permission_code)
       SELECT $1, $2, unnest($3::text[])`,
      [tx.tenant.organizationId, roleId, [...permissions]],
    );
  }

  async findRole(tx: TenantExecutor, id: string): Promise<RoleRecord | undefined> {
    const row = (
      await tx.query<{ id: string; name: string; description: string; is_system: boolean }>(
        'SELECT id, name, description, is_system FROM roles WHERE id = $1',
        [id],
      )
    ).rows[0];
    return row && toRole(row);
  }

  async findRoles(tx: TenantExecutor, ids: readonly string[]): Promise<RoleRecord[]> {
    const { rows } = await tx.query<{
      id: string;
      name: string;
      description: string;
      is_system: boolean;
    }>('SELECT id, name, description, is_system FROM roles WHERE id = ANY($1::uuid[])', [[...ids]]);
    return rows.map(toRole);
  }

  async listRoles(tx: TenantExecutor): Promise<Array<RoleRecord & { permissions: string[] }>> {
    const { rows } = await tx.query<{
      id: string;
      name: string;
      description: string;
      is_system: boolean;
      permissions: string[];
    }>(
      `SELECT r.id, r.name, r.description, r.is_system,
              coalesce(array_agg(rp.permission_code ORDER BY rp.permission_code)
                       FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions
         FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id
        GROUP BY r.id ORDER BY r.is_system DESC, r.name`,
    );
    return rows.map((r) => ({ ...toRole(r), permissions: r.permissions }));
  }

  async rolePermissions(
    tx: TenantExecutor,
    roleIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    const { rows } = await tx.query<{ role_id: string; permission_code: string }>(
      'SELECT role_id, permission_code FROM role_permissions WHERE role_id = ANY($1::uuid[])',
      [[...roleIds]],
    );
    const map = new Map<string, string[]>(roleIds.map((id) => [id, []]));
    for (const row of rows) map.get(row.role_id)?.push(row.permission_code);
    return map;
  }

  async updateRole(
    tx: TenantExecutor,
    id: string,
    patch: { name?: string; description?: string },
  ): Promise<void> {
    await tx.query(
      `UPDATE roles SET name = coalesce($2, name), description = coalesce($3, description),
                        updated_at = now() WHERE id = $1`,
      [id, patch.name ?? null, patch.description ?? null],
    );
  }

  // --- memberships ---------------------------------------------------------------------------
  async insertMembership(tx: TenantExecutor, id: string, userId: string): Promise<void> {
    await tx.query('INSERT INTO memberships (id, organization_id, user_id) VALUES ($1, $2, $3)', [
      id,
      tx.tenant.organizationId,
      userId,
    ]);
  }

  async findMembershipByUser(
    tx: TenantExecutor,
    userId: string,
  ): Promise<{ id: string; status: 'active' | 'suspended' } | undefined> {
    return (
      await tx.query<{ id: string; status: 'active' | 'suspended' }>(
        'SELECT id, status FROM memberships WHERE user_id = $1',
        [userId],
      )
    ).rows[0];
  }

  async listMembers(tx: TenantExecutor, membershipId?: string): Promise<MemberRecord[]> {
    const { rows } = await tx.query<{
      id: string;
      user_id: string;
      email: string;
      status: 'active' | 'suspended';
      roles: Array<{ id: string; name: string }>;
    }>(
      `SELECT m.id, m.user_id, u.email, m.status,
              coalesce(json_agg(json_build_object('id', r.id, 'name', r.name) ORDER BY r.name)
                       FILTER (WHERE r.id IS NOT NULL), '[]') AS roles
         FROM memberships m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_roles mr ON mr.membership_id = m.id
         LEFT JOIN roles r ON r.id = mr.role_id
        WHERE ($1::uuid IS NULL OR m.id = $1)
        GROUP BY m.id, u.email ORDER BY u.email`,
      [membershipId ?? null],
    );
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      email: r.email,
      status: r.status,
      roles: r.roles,
    }));
  }

  async setMembershipStatus(
    tx: TenantExecutor,
    id: string,
    status: 'active' | 'suspended',
  ): Promise<void> {
    await tx.query('UPDATE memberships SET status = $2, updated_at = now() WHERE id = $1', [
      id,
      status,
    ]);
  }

  async membershipRoleIds(tx: TenantExecutor, membershipId: string): Promise<string[]> {
    return (
      await tx.query<{ role_id: string }>(
        'SELECT role_id FROM membership_roles WHERE membership_id = $1',
        [membershipId],
      )
    ).rows.map((r) => r.role_id);
  }

  async replaceMembershipRoles(
    tx: TenantExecutor,
    membershipId: string,
    roleIds: readonly string[],
  ): Promise<void> {
    await tx.query('DELETE FROM membership_roles WHERE membership_id = $1', [membershipId]);
    await tx.query(
      `INSERT INTO membership_roles (organization_id, membership_id, role_id)
       SELECT $1, $2, unnest($3::uuid[])`,
      [tx.tenant.organizationId, membershipId, [...roleIds]],
    );
  }

  /** Permission codes the user holds here through an ACTIVE membership. */
  async permissionsOfUser(tx: TenantExecutor, userId: string): Promise<Set<string>> {
    const { rows } = await tx.query<{ code: string }>(
      `SELECT DISTINCT rp.permission_code AS code
         FROM memberships m
         JOIN membership_roles mr ON mr.membership_id = m.id
         JOIN role_permissions rp ON rp.role_id = mr.role_id
        WHERE m.user_id = $1 AND m.status = 'active'`,
      [userId],
    );
    return new Set(rows.map((r) => r.code));
  }

  /** Effective permissions of the user here: code -> widest scope across their roles. */
  async effectivePermissionsOfUser(
    tx: TenantExecutor,
    userId: string,
  ): Promise<Map<string, PermissionScope>> {
    const { rows } = await tx.query<{ code: string; scope: PermissionScope }>(
      `SELECT rp.permission_code AS code, rp.scope
         FROM memberships m
         JOIN membership_roles mr ON mr.membership_id = m.id
         JOIN role_permissions rp ON rp.role_id = mr.role_id
        WHERE m.user_id = $1 AND m.status = 'active'`,
      [userId],
    );
    const byCode = new Map<string, PermissionScope[]>();
    for (const row of rows) byCode.set(row.code, [...(byCode.get(row.code) ?? []), row.scope]);
    return new Map(
      [...byCode].map(([code, scopes]) => [code, widestScope(scopes) as PermissionScope]),
    );
  }

  /** Active memberships holding the Owner system role, other than `exceptMembershipId`. */
  async countOtherActiveOwners(tx: TenantExecutor, exceptMembershipId: string): Promise<number> {
    const { rows } = await tx.query<{ n: string }>(
      `SELECT count(DISTINCT m.id) AS n
         FROM memberships m
         JOIN membership_roles mr ON mr.membership_id = m.id
         JOIN roles r ON r.id = mr.role_id AND r.is_system AND r.name = 'Owner'
        WHERE m.status = 'active' AND m.id <> $1`,
      [exceptMembershipId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  // --- invitations ---------------------------------------------------------------------------
  async insertInvitation(
    tx: TenantExecutor,
    invitation: InvitationRecord,
    tokenHash: Buffer,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO invitations (id, organization_id, email, token_hash, role_ids, invited_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        invitation.id,
        tx.tenant.organizationId,
        invitation.email,
        tokenHash,
        invitation.roleIds,
        invitation.invitedBy,
        invitation.expiresAt,
      ],
    );
  }

  async revokePendingFor(tx: TenantExecutor, email: string, now: Date): Promise<void> {
    await tx.query(
      `UPDATE invitations SET revoked_at = $2
        WHERE email = $1 AND accepted_at IS NULL AND revoked_at IS NULL`,
      [email, now],
    );
  }

  async findInvitationByHash(
    tx: TenantExecutor,
    tokenHash: Buffer,
  ): Promise<InvitationRecord | undefined> {
    const row = (
      await tx.query<InvitationRow>(
        `SELECT ${INVITATION_COLUMNS} FROM invitations WHERE token_hash = $1 FOR UPDATE`,
        [tokenHash],
      )
    ).rows[0];
    return row && toInvitation(row);
  }

  async findInvitation(tx: TenantExecutor, id: string): Promise<InvitationRecord | undefined> {
    const row = (
      await tx.query<InvitationRow>(`SELECT ${INVITATION_COLUMNS} FROM invitations WHERE id = $1`, [
        id,
      ])
    ).rows[0];
    return row && toInvitation(row);
  }

  async listInvitations(tx: TenantExecutor): Promise<InvitationRecord[]> {
    return (
      await tx.query<InvitationRow>(
        `SELECT ${INVITATION_COLUMNS} FROM invitations ORDER BY created_at DESC LIMIT 200`,
      )
    ).rows.map(toInvitation);
  }

  async markInvitationAccepted(tx: TenantExecutor, id: string, now: Date): Promise<void> {
    await tx.query('UPDATE invitations SET accepted_at = $2 WHERE id = $1', [id, now]);
  }

  async revokeInvitation(tx: TenantExecutor, id: string, now: Date): Promise<boolean> {
    const result = await tx.query(
      `UPDATE invitations SET revoked_at = $2 WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL`,
      [id, now],
    );
    return (result.rowCount ?? 0) > 0;
  }
}

/** Membership check used before a tenant is known (organisation switching). */
export class SqlMembershipChecker implements MembershipChecker {
  async isMember(tx: SqlExecutor, userId: string, organizationId: string): Promise<boolean> {
    const { rows } = await tx.query<{ ok: boolean }>('SELECT user_is_active_member($1, $2) AS ok', [
      userId,
      organizationId,
    ]);
    return rows[0]?.ok === true;
  }
}

/** The organisations a user may switch into (for the organisation picker). */
export async function listUserOrganizations(
  tx: SqlExecutor,
  userId: string,
): Promise<Array<{ organizationId: string; name: string }>> {
  const { rows } = await tx.query<{ organization_id: string; name: string }>(
    'SELECT organization_id, name FROM user_active_organizations($1)',
    [userId],
  );
  return rows.map((r) => ({ organizationId: r.organization_id, name: r.name }));
}

/** Which organisation an invitation token belongs to (caller already holds the secret). */
export async function invitationOrganization(
  tx: SqlExecutor,
  tokenHash: Buffer,
): Promise<string | undefined> {
  const { rows } = await tx.query<{ id: string | null }>(
    'SELECT invitation_organization($1) AS id',
    [tokenHash],
  );
  return rows[0]?.id ?? undefined;
}
