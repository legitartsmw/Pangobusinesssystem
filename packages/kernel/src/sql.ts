/**
 * The smallest database surface the kernel needs. It is structurally satisfied by `pg`'s
 * Pool, Client and PoolClient, so modules can write to the outbox inside the caller's
 * transaction without depending on the driver.
 */
export interface SqlExecutor {
  query<R extends object = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: R[]; rowCount: number | null }>;
}

/** Runs `fn` inside one database transaction: commit on success, roll back on any throw. */
export interface TransactionRunner {
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}
