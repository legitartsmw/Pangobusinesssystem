// Public entry point of the foundation module (ADR-0001, ADR-0011).
// Only what is exported here may be used by other modules.
export type {
  Country,
  Currency,
  Organization,
  SettingChanges,
  SettingKey,
} from './organization/organization.js';
export { SETTING_KEYS, diffSettings, toOrganizationDto } from './organization/organization.js';
export { OrganizationRepository } from './organization/organization.repository.js';
export { OrganizationService } from './organization/organization.service.js';
export type { UpdateSettingsCommand } from './organization/organization.service.js';

// Authentication (P1-LN03)
export { AuthRepository } from './auth/auth.repository.js';
export type { SessionRecord, UserRecord } from './auth/auth.repository.js';
export { AuthService, DEFAULT_SESSION_POLICY } from './auth/auth.service.js';
export type {
  AuthenticatedSession,
  AuthServiceOptions,
  ChangePasswordResult,
  ClientInfo,
  IssuedSession,
  LoginResult,
  SessionCheck,
  SessionPolicy,
} from './auth/auth.service.js';
export {
  CommonPasswordChecker,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  checkPasswordPolicy,
} from './auth/password-policy.js';
export type { PasswordBreachChecker } from './auth/password-policy.js';
export type {
  AuthAuditEvent,
  AuthAuditEventType,
  AuthAuditSink,
  PasswordHasher,
} from './auth/ports.js';
export { DEFAULT_THROTTLE_POLICY, evaluateThrottle } from './auth/throttle.js';
export type { ThrottleDecision, ThrottlePolicy } from './auth/throttle.js';
export {
  accountKey,
  constantTimeEqual,
  generateToken,
  hashToken,
  normalizeEmail,
} from './auth/tokens.js';
