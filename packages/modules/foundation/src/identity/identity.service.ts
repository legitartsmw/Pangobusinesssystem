import type { AuditService, AuditEntry } from '../audit/audit.service.js';
import {
  AcceptInvitationNewUser,
  InviteUserRequest,
  NewRole,
  RolePatch,
  SetMemberRoles,
  SetMemberStatus,
  SetRolePermissions,
} from '@sme/contracts';
import type {
  EffectivePermission,
  PermissionScope,
  EventActor,
  RoleChangedPayload,
  UserActivatedPayload,
  UserInvitedPayload,
} from '@sme/contracts';
import {
  BusinessRuleViolation,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  parseOrThrow,
  systemClock,
  uuidv7,
} from '@sme/kernel';
import type { Clock, OutboxWriter, TenantExecutor } from '@sme/kernel';
import type { AuthService } from '../auth/auth.service.js';
import { generateToken, hashToken, normalizeEmail } from '../auth/tokens.js';
import type {
  IdentityRepository,
  InvitationRecord,
  MemberRecord,
  RoleRecord,
} from './identity.repository.js';
import { OWNER_ROLE_NAME, SYSTEM_ROLES } from './system-roles.js';

export const INVITATION_TTL_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';
export interface RoleView extends RoleRecord {
  permissions: string[];
}

export interface IdentityServiceOptions {
  /** Audit trail; absent in unit tests that do not need it. */
  audit?: AuditService;
  clock?: Clock;
  newId?: () => string;
  newToken?: () => string;
}

const rule = (code: string, message: string): BusinessRuleViolation =>
  new BusinessRuleViolation(message, [{ path: '', code, message }]);

/**
 * Memberships, roles and invitations (SECURITY_MODEL §4). Every method runs in the caller's
 * tenant transaction, so rows and events commit together and row-level security confines it to
 * one organisation: another organisation's role or membership id is simply "not found".
 *
 * Authorisation lives here, not in controllers, so imports, jobs and AI tools hit the same rules.
 * Escalation rule: nobody can hand out, or take away, a permission they do not hold themselves.
 */
export class IdentityService {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private readonly newToken: () => string;
  private readonly auditTrail: AuditService | undefined;

  constructor(
    private readonly repository: IdentityRepository,
    private readonly outbox: OutboxWriter,
    private readonly auth: AuthService,
    options: IdentityServiceOptions = {},
  ) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? uuidv7;
    this.auditTrail = options.audit;
    this.newToken = options.newToken ?? (() => generateToken());
  }

  // --- permissions -----------------------------------------------------------------------------

  /** Permission codes the user holds in the current organisation (empty if not an active member). */
  async permissionsOf(tx: TenantExecutor, userId: string): Promise<Set<string>> {
    return this.repository.permissionsOfUser(tx, userId);
  }

  /** Effective permissions with their scope (code -> widest scope across the user's roles). */
  async effectivePermissions(tx: TenantExecutor, userId: string): Promise<EffectivePermission[]> {
    const map = await this.repository.effectivePermissionsOfUser(tx, userId);
    return [...map]
      .map(([code, scope]) => ({ code, scope }))
      .sort((a, b) => a.code.localeCompare(b.code));
  }

  /** The scope at which the user holds a permission here, or undefined when they do not hold it. */
  async scopeOf(
    tx: TenantExecutor,
    userId: string,
    code: string,
  ): Promise<PermissionScope | undefined> {
    return (await this.repository.effectivePermissionsOfUser(tx, userId)).get(code);
  }

  async requirePermission(tx: TenantExecutor, userId: string, code: string): Promise<Set<string>> {
    const held = await this.permissionsOf(tx, userId);
    if (!held.has(code)) throw new ForbiddenError();
    return held;
  }

  catalogue(tx: TenantExecutor) {
    return this.repository.catalogue(tx);
  }

  // --- bootstrap -------------------------------------------------------------------------------

  /** Creates the system roles for the organisation of `tx`. Registration (P1-LN02) calls this. */
  async seedSystemRoles(tx: TenantExecutor): Promise<void> {
    const catalogue = (await this.repository.catalogue(tx)).map((p) => p.code);
    for (const definition of SYSTEM_ROLES) {
      const permissions = definition.permissions === 'ALL' ? catalogue : definition.permissions;
      const unknown = permissions.filter((code) => !catalogue.includes(code));
      if (unknown.length > 0) {
        throw new Error(`System role ${definition.name} names unknown permissions: ${unknown}`);
      }
      await this.repository.insertRole(
        tx,
        {
          id: this.newId(),
          name: definition.name,
          description: definition.description,
          isSystem: true,
        },
        permissions,
      );
    }
  }

  /** Seeds the system roles and makes `userId` the first Owner. Used once per organisation. */
  async bootstrapOwner(tx: TenantExecutor, userId: string): Promise<string> {
    await this.seedSystemRoles(tx);
    const owner = (await this.repository.listRoles(tx)).find(
      (r) => r.isSystem && r.name === OWNER_ROLE_NAME,
    );
    if (!owner) throw new Error('Owner role was not seeded');
    return this.addMember(tx, userId, [owner.id], null, { type: 'user', id: userId });
  }

  // --- roles -----------------------------------------------------------------------------------

  async listRoles(tx: TenantExecutor, actorId: string): Promise<RoleView[]> {
    await this.requirePermission(tx, actorId, 'roles.view');
    return this.repository.listRoles(tx);
  }

  async createRole(tx: TenantExecutor, actorId: string, input: unknown): Promise<RoleView> {
    const data = parseOrThrow(NewRole, input);
    const held = await this.requirePermission(tx, actorId, 'roles.manage');
    const permissions = await this.validCodes(tx, data.permissions);
    this.assertCanGrant(held, permissions);
    await this.assertNameFree(tx, data.name);

    const role = {
      id: this.newId(),
      name: data.name,
      description: data.description,
      isSystem: false,
    };
    await this.repository.insertRole(tx, role, permissions);
    await this.emitRoleChanged(tx, actorId, {
      change: 'role_created',
      roleId: role.id,
      membershipId: null,
      added: permissions,
      removed: [],
    });
    await this.audit(tx, {
      entityType: 'role',
      entityId: role.id,
      action: 'created',
      after: { name: role.name, description: role.description, permissions },
    });
    return { ...role, permissions };
  }

  async updateRole(
    tx: TenantExecutor,
    actorId: string,
    roleId: string,
    input: unknown,
  ): Promise<RoleView> {
    const patch = parseOrThrow(RolePatch, input);
    await this.requirePermission(tx, actorId, 'roles.manage');
    const role = await this.mutableRole(tx, roleId);
    if (patch.name !== undefined && patch.name.toLowerCase() !== role.name.toLowerCase()) {
      await this.assertNameFree(tx, patch.name);
    }
    await this.repository.updateRole(tx, roleId, patch);
    await this.emitRoleChanged(tx, actorId, {
      change: 'role_updated',
      roleId,
      membershipId: null,
      added: [],
      removed: [],
    });
    const updated = await this.roleView(tx, roleId);
    await this.audit(tx, {
      entityType: 'role',
      entityId: roleId,
      action: 'updated',
      before: { name: role.name, description: role.description },
      after: { name: updated.name, description: updated.description },
    });
    return updated;
  }

  async setRolePermissions(
    tx: TenantExecutor,
    actorId: string,
    roleId: string,
    input: unknown,
  ): Promise<RoleView> {
    const data = parseOrThrow(SetRolePermissions, input);
    const held = await this.requirePermission(tx, actorId, 'roles.manage');
    await this.mutableRole(tx, roleId);
    const next = await this.validCodes(tx, data.permissions);
    const current = (await this.repository.rolePermissions(tx, [roleId])).get(roleId) ?? [];
    const added = next.filter((code) => !current.includes(code));
    const removed = current.filter((code) => !next.includes(code));
    this.assertCanGrant(held, [...added, ...removed]);
    await this.repository.replaceRolePermissions(tx, roleId, next);
    if (added.length > 0 || removed.length > 0) {
      await this.emitRoleChanged(tx, actorId, {
        change: 'permissions_changed',
        roleId,
        membershipId: null,
        added,
        removed,
      });
      await this.audit(tx, {
        entityType: 'role',
        entityId: roleId,
        action: 'permissions_changed',
        before: { permissions: [...current].sort() },
        after: { permissions: [...next].sort() },
      });
    }
    return this.roleView(tx, roleId);
  }

  // --- members -----------------------------------------------------------------------------------

  async listMembers(tx: TenantExecutor, actorId: string): Promise<MemberRecord[]> {
    await this.requirePermission(tx, actorId, 'users.view');
    return this.repository.listMembers(tx);
  }

  async setMemberRoles(
    tx: TenantExecutor,
    actorId: string,
    membershipId: string,
    input: unknown,
  ): Promise<MemberRecord> {
    const data = parseOrThrow(SetMemberRoles, input);
    const held = await this.requirePermission(tx, actorId, 'users.assign_roles');
    const member = await this.member(tx, membershipId);
    const nextIds = [...new Set(data.roleIds)];
    const next = await this.rolesOrNotFound(tx, nextIds);
    const currentIds = await this.repository.membershipRoleIds(tx, membershipId);
    const changedIds = [
      ...nextIds.filter((id) => !currentIds.includes(id)),
      ...currentIds.filter((id) => !nextIds.includes(id)),
    ];
    if (changedIds.length === 0) return member;

    const permissionsByRole = await this.repository.rolePermissions(tx, changedIds);
    for (const id of changedIds) this.assertCanGrant(held, permissionsByRole.get(id) ?? []);

    const ownerRole = next.find((r) => r.isSystem && r.name === OWNER_ROLE_NAME);
    const losesOwner = !ownerRole && (await this.holdsOwner(tx, currentIds));
    if (losesOwner && member.status === 'active') await this.assertNotLastOwner(tx, membershipId);

    await this.repository.replaceMembershipRoles(tx, membershipId, nextIds);
    await this.emitRoleChanged(tx, actorId, {
      change: 'membership_roles_changed',
      roleId: null,
      membershipId,
      added: nextIds.filter((id) => !currentIds.includes(id)),
      removed: currentIds.filter((id) => !nextIds.includes(id)),
    });
    await this.audit(tx, {
      entityType: 'membership',
      entityId: membershipId,
      action: 'roles_changed',
      before: { roleIds: [...currentIds].sort() },
      after: { roleIds: [...nextIds].sort() },
    });
    return this.member(tx, membershipId);
  }

  async setMemberStatus(
    tx: TenantExecutor,
    actorId: string,
    membershipId: string,
    input: unknown,
  ): Promise<MemberRecord> {
    const data = parseOrThrow(SetMemberStatus, input);
    await this.requirePermission(tx, actorId, 'users.update');
    const member = await this.member(tx, membershipId);
    if (member.status === data.status) return member;
    if (data.status === 'suspended') {
      if (member.userId === actorId) {
        throw rule('cannot_suspend_self', 'You cannot suspend your own membership.');
      }
      if (await this.holdsOwner(tx, await this.repository.membershipRoleIds(tx, membershipId))) {
        await this.assertNotLastOwner(tx, membershipId);
      }
    }
    await this.repository.setMembershipStatus(tx, membershipId, data.status);
    await this.audit(tx, {
      entityType: 'membership',
      entityId: membershipId,
      action: 'status_changed',
      before: { status: member.status },
      after: { status: data.status },
    });
    return this.member(tx, membershipId);
  }

  // --- invitations ---------------------------------------------------------------------------------

  /**
   * Creates a single-use invitation. Only a hash of the secret is stored; the secret is returned
   * once so the inviter can share the link (e-mail delivery is a later node).
   */
  async invite(
    tx: TenantExecutor,
    actorId: string,
    input: unknown,
  ): Promise<{ invitation: InvitationRecord; token: string }> {
    const data = parseOrThrow(InviteUserRequest, input);
    const held = await this.requirePermission(tx, actorId, 'users.invite');
    const roleIds = [...new Set(data.roleIds)];
    await this.rolesOrNotFound(tx, roleIds);
    const permissionsByRole = await this.repository.rolePermissions(tx, roleIds);
    for (const id of roleIds) this.assertCanGrant(held, permissionsByRole.get(id) ?? []);

    const now = this.clock.now();
    await this.repository.revokePendingFor(tx, data.email, now);
    const token = this.newToken();
    const invitation: InvitationRecord = {
      id: this.newId(),
      email: data.email,
      roleIds,
      invitedBy: actorId,
      expiresAt: new Date(now.getTime() + INVITATION_TTL_DAYS * DAY_MS),
      acceptedAt: null,
      revokedAt: null,
    };
    await this.repository.insertInvitation(tx, invitation, hashToken(token));
    const payload: UserInvitedPayload = {
      invitationId: invitation.id,
      email: invitation.email,
      roleIds,
      expiresAt: invitation.expiresAt.toISOString(),
    };
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type: 'UserInvited',
      aggregate: { type: 'Invitation', id: invitation.id },
      payload,
      actor: { type: 'user', id: actorId },
    });
    await this.audit(tx, {
      entityType: 'invitation',
      entityId: invitation.id,
      action: 'created',
      after: { email: invitation.email, roleIds, expiresAt: invitation.expiresAt.toISOString() },
    });
    return { invitation, token };
  }

  async listInvitations(
    tx: TenantExecutor,
    actorId: string,
  ): Promise<Array<InvitationRecord & { status: InvitationStatus }>> {
    await this.requirePermission(tx, actorId, 'users.view');
    const now = this.clock.now();
    return (await this.repository.listInvitations(tx)).map((i) => ({
      ...i,
      status: this.statusOf(i, now),
    }));
  }

  async revokeInvitation(tx: TenantExecutor, actorId: string, id: string): Promise<void> {
    await this.requirePermission(tx, actorId, 'users.invite');
    if (!(await this.repository.findInvitation(tx, id))) {
      throw new NotFoundError('The invitation was not found.');
    }
    if (!(await this.repository.revokeInvitation(tx, id, this.clock.now()))) {
      throw rule('invitation_not_pending', 'Only a pending invitation can be revoked.');
    }
    await this.audit(tx, { entityType: 'invitation', entityId: id, action: 'revoked' });
  }

  /** A person without an account accepts: the account is created from the invited address. */
  async acceptAsNewUser(tx: TenantExecutor, input: unknown): Promise<{ userId: string }> {
    const data = parseOrThrow(AcceptInvitationNewUser, input);
    const invitation = await this.pendingInvitation(tx, data.token);
    const user = await this.auth.createUser(tx, {
      email: invitation.email,
      password: data.password,
    });
    await this.activate(tx, invitation, user.id);
    return { userId: user.id };
  }

  /** A signed-in user accepts; the invitation must be for their own e-mail address. */
  async acceptAsExistingUser(
    tx: TenantExecutor,
    user: { id: string; email: string },
    token: string,
  ): Promise<void> {
    const invitation = await this.pendingInvitation(tx, token);
    if (normalizeEmail(user.email) !== invitation.email) throw this.invalidInvitation();
    if (await this.repository.findMembershipByUser(tx, user.id)) {
      throw new ConflictError('You are already a member of this organization.');
    }
    await this.activate(tx, invitation, user.id);
  }

  // --- internals -----------------------------------------------------------------------------------

  private statusOf(invitation: InvitationRecord, now: Date): InvitationStatus {
    if (invitation.acceptedAt) return 'accepted';
    if (invitation.revokedAt) return 'revoked';
    return invitation.expiresAt <= now ? 'expired' : 'pending';
  }

  /** One uniform error for unknown, used, revoked and expired tokens (no oracle). */
  private invalidInvitation(): NotFoundError {
    return new NotFoundError('The invitation is invalid or has expired.');
  }

  private async pendingInvitation(tx: TenantExecutor, token: string): Promise<InvitationRecord> {
    const invitation = await this.repository.findInvitationByHash(tx, hashToken(token));
    if (!invitation || this.statusOf(invitation, this.clock.now()) !== 'pending') {
      throw this.invalidInvitation();
    }
    return invitation;
  }

  /**
   * Re-checks the inviter's authority at acceptance time: an invitation cannot outlive the
   * rights of the person who issued it (suspended, demoted, or the roles grew since).
   */
  private async activate(
    tx: TenantExecutor,
    invitation: InvitationRecord,
    userId: string,
  ): Promise<void> {
    const inviterHeld = await this.permissionsOf(tx, invitation.invitedBy);
    const roles = await this.repository.findRoles(tx, invitation.roleIds);
    const permissionsByRole = await this.repository.rolePermissions(
      tx,
      roles.map((r) => r.id),
    );
    const stillAllowed =
      inviterHeld.has('users.invite') &&
      roles.length > 0 &&
      roles.every((r) =>
        (permissionsByRole.get(r.id) ?? []).every((code) => inviterHeld.has(code)),
      );
    if (!stillAllowed) throw this.invalidInvitation();

    await this.repository.markInvitationAccepted(tx, invitation.id, this.clock.now());
    await this.addMember(
      tx,
      userId,
      roles.map((r) => r.id),
      invitation.id,
      { type: 'user', id: userId },
    );
  }

  private async addMember(
    tx: TenantExecutor,
    userId: string,
    roleIds: readonly string[],
    invitationId: string | null,
    actor: EventActor,
  ): Promise<string> {
    const membershipId = this.newId();
    await this.repository.insertMembership(tx, membershipId, userId);
    await this.repository.replaceMembershipRoles(tx, membershipId, roleIds);
    const payload: UserActivatedPayload = { membershipId, userId, invitationId };
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type: 'UserActivated',
      aggregate: { type: 'Membership', id: membershipId },
      payload,
      actor,
    });
    await this.audit(tx, {
      entityType: 'membership',
      entityId: membershipId,
      action: invitationId ? 'accepted' : 'created',
      after: { userId, roleIds: [...roleIds].sort(), invitationId },
      actor: { type: 'user', id: userId },
    });
    return membershipId;
  }

  private assertCanGrant(held: ReadonlySet<string>, codes: readonly string[]): void {
    const missing = codes.filter((code) => !held.has(code));
    if (missing.length > 0) {
      throw new ForbiddenError(
        'You cannot grant or remove permissions that you do not hold yourself.',
        'forbidden',
        missing.map((code) => ({
          path: 'permissions',
          code: 'privilege_escalation',
          message: `You do not hold ${code}.`,
        })),
      );
    }
  }

  private async validCodes(tx: TenantExecutor, codes: readonly string[]): Promise<string[]> {
    const unique = [...new Set(codes)].sort();
    const known = new Set((await this.repository.catalogue(tx)).map((p) => p.code));
    const unknown = unique.filter((code) => !known.has(code));
    if (unknown.length > 0) {
      throw new ValidationError(
        'Some permission codes are not in the catalogue.',
        unknown.map((code) => ({
          path: 'permissions',
          code: 'unknown_permission',
          message: `Unknown permission ${code}`,
        })),
      );
    }
    return unique;
  }

  private async assertNameFree(tx: TenantExecutor, name: string): Promise<void> {
    const taken = (await this.repository.listRoles(tx)).some(
      (r) => r.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) throw new ConflictError('A role with this name already exists.');
  }

  private async mutableRole(tx: TenantExecutor, roleId: string): Promise<RoleRecord> {
    const role = await this.repository.findRole(tx, roleId);
    if (!role) throw new NotFoundError('The role was not found.');
    if (role.isSystem) {
      throw rule('system_role_immutable', 'System roles cannot be changed; create a custom role.');
    }
    return role;
  }

  private async roleView(tx: TenantExecutor, roleId: string): Promise<RoleView> {
    const view = (await this.repository.listRoles(tx)).find((r) => r.id === roleId);
    if (!view) throw new NotFoundError('The role was not found.');
    return view;
  }

  private async rolesOrNotFound(tx: TenantExecutor, ids: readonly string[]): Promise<RoleRecord[]> {
    const roles = await this.repository.findRoles(tx, ids);
    if (roles.length !== ids.length) throw new NotFoundError('The role was not found.');
    return roles;
  }

  private async member(tx: TenantExecutor, membershipId: string): Promise<MemberRecord> {
    const member = (await this.repository.listMembers(tx, membershipId))[0];
    if (!member) throw new NotFoundError('The user was not found.');
    return member;
  }

  private async holdsOwner(tx: TenantExecutor, roleIds: readonly string[]): Promise<boolean> {
    if (roleIds.length === 0) return false;
    return (await this.repository.findRoles(tx, roleIds)).some(
      (r) => r.isSystem && r.name === OWNER_ROLE_NAME,
    );
  }

  private async assertNotLastOwner(tx: TenantExecutor, membershipId: string): Promise<void> {
    if ((await this.repository.countOtherActiveOwners(tx, membershipId)) === 0) {
      throw rule('last_owner', 'The organization must keep at least one active Owner.');
    }
  }

  private async audit(tx: TenantExecutor, entry: AuditEntry): Promise<void> {
    await this.auditTrail?.record(tx, entry);
  }

  private async emitRoleChanged(
    tx: TenantExecutor,
    actorId: string,
    payload: RoleChangedPayload,
  ): Promise<void> {
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type: 'RoleChanged',
      aggregate: {
        type: 'Role',
        id: payload.roleId ?? payload.membershipId ?? tx.tenant.organizationId,
      },
      payload,
      actor: { type: 'user', id: actorId },
    });
  }
}
