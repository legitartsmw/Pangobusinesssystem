import { z } from 'zod';

export const SESSION_COOKIE_NAME = 'sme_session';
/** Header carrying the per-session CSRF token on cookie-authenticated mutations. */
export const CSRF_HEADER = 'x-csrf-token';

export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

/** Login accepts any password up to a sane size: the policy applies when one is *set*. */
export const LoginRequest = z.strictObject({
  email: Email,
  password: z.string().min(1).max(1024),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

export const ChangePasswordRequest = z.strictObject({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().max(1024),
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

export const SwitchOrganizationRequest = z.strictObject({ organizationId: z.uuid() });
export type SwitchOrganizationRequest = z.infer<typeof SwitchOrganizationRequest>;

export const AuthUser = z.object({ id: z.uuid(), email: z.string() });
export type AuthUser = z.infer<typeof AuthUser>;

/** Returned by login, password change and GET /auth/me. */
export const SessionInfo = z.object({
  user: AuthUser,
  activeOrganizationId: z.uuid().nullable(),
  /** Send in the `x-csrf-token` header on every POST/PUT/PATCH/DELETE. */
  csrfToken: z.string(),
  expiresAt: z.iso.datetime(),
});
export type SessionInfo = z.infer<typeof SessionInfo>;
