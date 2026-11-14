import { AsyncLocalStorage } from 'node:async_hooks';
import type { SqlExecutor } from '@sme/kernel';

interface TransactionScope {
  readonly tx: SqlExecutor;
}

const storage = new AsyncLocalStorage<TransactionScope>();

/** Runs `fn` with `tx` as the ambient transaction: code deeper in the call chain can reach it. */
export function runInTransaction<T>(tx: SqlExecutor, fn: () => T): T {
  return storage.run({ tx }, fn);
}

/** The transaction of the current request/job, if one is open. */
export function currentTransaction(): SqlExecutor | undefined {
  return storage.getStore()?.tx;
}
