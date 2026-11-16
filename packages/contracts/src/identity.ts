import { z } from 'zod';
import { Email } from './auth.js';

/** `module.action[.detail]`, lower-case; the catalogue lives in the `permissions` table. */
export const PermissionCode = z.string().regex(/^[a-z]+(\.[a-z_]+)+$/);

const roleName = z.string().trim().min(1).max(60);
const permissionList = z.array(PermissionCode).max(200);

export const NewRole = z.strictObject({
  name: roleName,
  description: z.string().trim().max(300).default(''),
  permissions: permissionList,
});
export type NewRole = z.infer<typeof NewRole>;

export const RolePatch = z
  .strictObject({ name: roleName.optional(), description: z.string().trim().max(300).optional() })
  .refine((patch) => Object.keys(patch).length > 0, { message: 'Nothing to change.' });
export type RolePatch = z.infer<typeof RolePatch>;

export const SetRolePermissions = z.strictObject({ permissions: permissionList });
export type SetRolePermissions = z.infer<typeof SetRolePermissions>;

export const RoleDto = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  isSystem: z.boolean(),
  permissions: z.array(PermissionCode),
});
export type RoleDto = z.infer<typeof RoleDto>;

export const PermissionDto = z.object({
  code: PermissionCode,
  module: z.string(),
  description: z.string(),
});
export type PermissionDto = z.infer<typeof PermissionDto>;

export const InviteUserRequest = z.strictObject({
  email: Email,
  roleIds: z.array(z.uuid()).min(1).max(20),
});
export type InviteUserRequest = z.infer<typeof InviteUserRequest>;

export const InvitationDto = z.object({
  id: z.uuid(),
  email: z.string(),
  roleIds: z.array(z.uuid()),
  expiresAt: z.string(),
  status: z.enum(['pending', 'accepted', 'revoked', 'expired']),
});
export type InvitationDto = z.infer<typeof InvitationDto>;

/** Returned once, at creation: e-mail delivery is a later node, so the inviter shares the link. */
export const CreatedInvitationDto = InvitationDto.extend({ token: z.string() });
export type CreatedInvitationDto = z.infer<typeof CreatedInvitationDto>;

export const MemberDto = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  email: z.string(),
  status: z.enum(['active', 'suspended']),
  roles: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type MemberDto = z.infer<typeof MemberDto>;

export const SetMemberRoles = z.strictObject({ roleIds: z.array(z.uuid()).min(1).max(20) });
export type SetMemberRoles = z.infer<typeof SetMemberRoles>;

export const SetMemberStatus = z.strictObject({ status: z.enum(['active', 'suspended']) });
export type SetMemberStatus = z.infer<typeof SetMemberStatus>;

const invitationToken = z.string().min(20).max(100);
export const AcceptInvitationNewUser = z.strictObject({
  token: invitationToken,
  password: z.string().max(1024),
});
export type AcceptInvitationNewUser = z.infer<typeof AcceptInvitationNewUser>;

export const AcceptInvitationExistingUser = z.strictObject({ token: invitationToken });
export type AcceptInvitationExistingUser = z.infer<typeof AcceptInvitationExistingUser>;

export const UserOrganizationDto = z.object({ organizationId: z.uuid(), name: z.string() });
export type UserOrganizationDto = z.infer<typeof UserOrganizationDto>;

// --- Event payloads (docs/EVENT_CATALOGUE.md) -------------------------------------------------
export const UserInvitedPayload = z.object({
  invitationId: z.uuid(),
  email: z.string(),
  roleIds: z.array(z.uuid()),
  expiresAt: z.string(),
});
export type UserInvitedPayload = z.infer<typeof UserInvitedPayload>;

export const UserActivatedPayload = z.object({
  membershipId: z.uuid(),
  userId: z.uuid(),
  invitationId: z.uuid().nullable(),
});
export type UserActivatedPayload = z.infer<typeof UserActivatedPayload>;

export const RoleChangedPayload = z.object({
  change: z.enum([
    'role_created',
    'role_updated',
    'permissions_changed',
    'membership_roles_changed',
  ]),
  roleId: z.uuid().nullable(),
  membershipId: z.uuid().nullable(),
  added: z.array(z.string()),
  removed: z.array(z.string()),
});
export type RoleChangedPayload = z.infer<typeof RoleChangedPayload>;
