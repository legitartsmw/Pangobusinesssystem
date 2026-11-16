import { AsyncLocalStorage } from 'node:async_hooks';
import type { SqlExecutor, TenantContext } from '@sme/kernel';

interface TransactionScope {
  readonly tx: SqlExecutor;
  /** Present only inside a tenant transaction. */
  readonly tenant?: TenantContext;
}

const storage = new AsyncLocalStorage<TransactionScope>();

/** Runs `fn` with `tx` as the ambient transaction: code deeper in the call chain can reach it. */
export function runInTransaction<T>(tx: SqlExecutor, fn: () => T, tenant?: TenantContext): T {
  return storage.run(tenant ? { tx, tenant } : { tx }, fn);
}

/** The transaction of the current request/job, if one is open. */
export function currentTransaction(): SqlExecutor | undefined {
  return storage.getStore()?.tx;
}

/** The tenant of the ambient transaction, if it is a tenant transaction. */
export function currentTenant(): TenantContext | undefined {
  return storage.getStore()?.tenant;
}
