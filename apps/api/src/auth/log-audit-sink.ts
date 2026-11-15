import type { Logger } from '@sme/kernel';
import type { AuthAuditEvent, AuthAuditSink } from '@sme/foundation';

/** Interim audit adapter: structured log lines until audit_events exists (P1-LN10). */
export class LogAuthAuditSink implements AuthAuditSink {
  constructor(private readonly logger: Logger) {}

  record(event: AuthAuditEvent): void {
    const { type, ...fields } = event;
    const failed = type === 'UserLoginFailed' || type === 'PasswordChangeFailed';
    (failed ? this.logger.warn : this.logger.info).call(this.logger, `auth: ${type}`, {
      audit: true,
      ...fields,
    });
  }
}
