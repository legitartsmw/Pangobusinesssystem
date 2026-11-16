import type { InvitationDto, MemberDto, RoleDto } from '@sme/contracts';
import { NotFoundError } from '@sme/kernel';
import type { InvitationRecord, InvitationStatus, MemberRecord, RoleView } from '@sme/foundation';

export const toMemberDto = (m: MemberRecord): MemberDto => ({
  id: m.id,
  userId: m.userId,
  email: m.email,
  status: m.status,
  roles: m.roles,
});

export const toRoleDto = (r: RoleView): RoleDto => ({
  id: r.id,
  name: r.name,
  description: r.description,
  isSystem: r.isSystem,
  permissions: r.permissions,
});

export const toInvitationDto = (
  i: InvitationRecord,
  status: InvitationStatus = 'pending',
): InvitationDto => ({
  id: i.id,
  email: i.email,
  roleIds: i.roleIds,
  expiresAt: i.expiresAt.toISOString(),
  status,
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A malformed id can match nothing: 404, the same as an id from another organisation. */
export function idParam(value: string): string {
  if (!UUID.test(value)) throw new NotFoundError();
  return value.toLowerCase();
}
