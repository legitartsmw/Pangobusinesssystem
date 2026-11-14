import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import type { SqlExecutor, TransactionRunner } from '@sme/kernel';
import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import type { Env } from '../config/env.js';
import { currentTransaction, runInTransaction } from './transaction-context.js';

export const ENV = Symbol('ENV');
export const DATABASE = Symbol('DATABASE');

/** Minimal readiness view of the database, so controllers do not depend on `pg`. */
export interface DatabaseHealth {
  ping(): Promise<boolean>;
}

export interface Database extends DatabaseHealth, TransactionRunner {
  /** The ambient transaction when inside `transaction()`, otherwise an autocommit executor. */
  executor(): SqlExecutor;
}

const toExecutor = (queryable: Pick<Pool | PoolClient, 'query'>): SqlExecutor => ({
  query: <R extends object>(text: string, values?: readonly unknown[]) =>
    queryable.query(text, values as unknown[] | undefined) as unknown as Promise<{
      rows: R[];
      rowCount: number | null;
    }>,
});

@Injectable()
export class DatabaseService implements Database, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool: Pool;
  private readonly poolExecutor: SqlExecutor;

  constructor(@Inject(ENV) env: Env) {
    this.pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: env.DATABASE_POOL_MAX,
      connectionTimeoutMillis: 2000,
      // Server-side guards: a runaway statement or a forgotten open transaction (which would
      // hold row locks, e.g. on an idempotency key) is terminated by PostgreSQL itself.
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 60_000,
    });
    // An idle client error must never crash the process.
    this.pool.on('error', (error) =>
      this.logger.warn(`Idle database client error: ${error.message}`),
    );
    this.poolExecutor = toExecutor(this.pool);
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch (error) {
      this.logger.warn(`Database ping failed: ${(error as Error).message}`);
      return false;
    }
  }

  executor(): SqlExecutor {
    return currentTransaction() ?? this.poolExecutor;
  }

  /**
   * Commit on success, roll back on any throw. The transaction is ambient (see
   * `executor()`). A nested call joins the outer transaction instead of opening another, so
   * one request is always exactly one atomic unit.
   */
  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const existing = currentTransaction();
    if (existing) return fn(existing);

    const client = await this.pool.connect();
    const tx = toExecutor(client);
    let discard = false;
    // A connection killed mid-transaction emits 'error' on the checked-out client; without a
    // listener that is an uncaught exception. The in-flight query rejects on its own, so we only
    // need to make sure the dead connection is destroyed instead of returned to the pool.
    const onClientError = (error: Error): void => {
      discard = true;
      this.logger.warn(`Database client error during transaction: ${error.message}`);
    };
    client.on('error', onClientError);
    try {
      await client.query('BEGIN');
      const result = await runInTransaction(tx, () => fn(tx));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {
        discard = true; // connection is unusable: destroy it rather than return it to the pool
      });
      throw error;
    } finally {
      client.off('error', onClientError);
      client.release(discard);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
