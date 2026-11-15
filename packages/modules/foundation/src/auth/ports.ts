/** Password hashing port; the Argon2id adapter lives in apps/api. */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
  /** True when the stored hash uses weaker parameters than the current ones. */
  needsRehash(hash: string): boolean;
}

export type AuthAuditEventType =
  | 'UserLoggedIn'
  | 'UserLoginFailed'
  | 'PasswordChanged'
  | 'PasswordChangeFailed'
  | 'SessionRevoked'
  | 'AllSessionsRevoked';

/**
 * Audit-bound auth events. Until P1-LN10 (audit_events) the adapter writes them to the log.
 * Never carries passwords, tokens or raw e-mail addresses of unknown accounts.
 */
export interface AuthAuditEvent {
  type: AuthAuditEventType;
  userId?: string;
  sessionId?: string;
  /** Throttle key (hash) of the account involved. */
  accountKey?: string;
  ip?: string | null;
  userAgent?: string | null;
  reason?: string;
}

export interface AuthAuditSink {
  record(event: AuthAuditEvent): void;
}
