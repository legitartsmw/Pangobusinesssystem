import type { SqlExecutor } from './sql.js';

/**
 * Who a database transaction acts for. The organisation id is NEVER taken from client input: it
 * comes from the authenticated session (or, for the outbox relay, from the event being handled).
 */
export interface TenantContext {
  readonly organizationId: string;
  readonly userId: string | null;
  readonly requestId: string | null;
}

/**
 * An executor bound to a tenant transaction: PostgreSQL row-level security already restricts
 * every statement to `tenant.organizationId`. Repositories of tenant data accept only this type,
 * so a call without tenant context does not compile.
 */
export interface TenantExecutor extends SqlExecutor {
  readonly tenant: TenantContext;
}

export interface TenantTransactionRunner {
  /**
   * Runs `fn` in one transaction acting as the application role for `context` (role switch and
   * `SET LOCAL` settings, so a pooled connection can never carry a tenant to the next request).
   * A nested call joins the outer transaction if the tenant is the same, and throws otherwise.
   */
  tenantTransaction<T>(context: TenantContext, fn: (tx: TenantExecutor) => Promise<T>): Promise<T>;
}

/**
 * Tenant context was required but absent or inconsistent. This is a programming or
 * configuration error, deliberately NOT an AppError: it surfaces as a logged 500 (fail closed).
 */
export class TenantContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantContextError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertTenantContext(context: TenantContext): void {
  if (!UUID.test(context.organizationId)) {
    throw new TenantContextError('Tenant context requires a valid organization id.');
  }
  if (context.userId !== null && !UUID.test(context.userId)) {
    throw new TenantContextError('Tenant context user id must be a UUID or null.');
  }
}
