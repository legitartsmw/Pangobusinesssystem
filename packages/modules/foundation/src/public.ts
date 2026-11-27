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

// Memberships, roles and invitations (P1-LN05)
export {
  IdentityRepository,
  SqlMembershipChecker,
  invitationOrganization,
  listUserOrganizations,
} from './identity/identity.repository.js';
export type { InvitationRecord, MemberRecord, RoleRecord } from './identity/identity.repository.js';
export { IdentityService, INVITATION_TTL_DAYS } from './identity/identity.service.js';
export type {
  IdentityServiceOptions,
  InvitationStatus,
  RoleView,
} from './identity/identity.service.js';
export { OWNER_ROLE_NAME, SYSTEM_ROLES } from './identity/system-roles.js';
export type { SystemRoleDefinition } from './identity/system-roles.js';

// Self-service registration (P1-LN02)
export { RegistrationService } from './registration/registration.service.js';
export type { AsOrganization } from './registration/registration.service.js';
export { scopeAllows, widestScope } from './identity/scope.js';
export type { ScopeActor, ScopedRecord } from './identity/scope.js';

// Branches (P1-LN13)
export { BranchRepository } from './branch/branch.repository.js';
export type { BranchRecord } from './branch/branch.repository.js';
export { BranchService, HEAD_OFFICE_CODE } from './branch/branch.service.js';

// Audit trail (P1-LN10)
export { AuditQueryService, AuditService } from './audit/audit.service.js';
export type { AuditEntry } from './audit/audit.service.js';
export { diffRecords, redact } from './audit/diff.js';

// Settings, modules and document numbering (P1-LN14)
export { SettingsRepository } from './settings/settings.repository.js';
export { SettingsService } from './settings/settings.service.js';
export { counterKey, formatDocumentNumber } from './settings/numbering.js';

// Parties and customers (P1-LN07)
export { PartyRepository } from './party/party.repository.js';
export type { PartyRecord, OrgDefaults } from './party/party.repository.js';
export { PartyService } from './party/party.service.js';
export { normaliseEmail, normalisePhone, normaliseTaxId } from './party/normalise.js';
export { CustomerRepository } from './customer/customer.repository.js';
export type { CustomerRecord } from './customer/customer.repository.js';
export { CustomerService, toCustomerDto } from './customer/customer.service.js';

// Suppliers (P1-LN08)
export { SupplierRepository } from './supplier/supplier.repository.js';
export type { SupplierRecord } from './supplier/supplier.repository.js';
export { SupplierService } from './supplier/supplier.service.js';

// Catalogue: units, categories, products (P1-LN09)
export { CatalogueRepository } from './catalogue/catalogue.repository.js';
export type { ProductRecord } from './catalogue/catalogue.repository.js';
export { CatalogueService, toProductDto } from './catalogue/catalogue.service.js';
export { UnitService, DEFAULT_UNITS, DEFAULT_CONVERSIONS } from './catalogue/unit.service.js';
export { divideDecimal, multiplyDecimal } from './catalogue/decimal.js';
