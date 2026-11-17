import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { TenantContextError, assertTenantContext } from '@sme/kernel';
import type {
  SqlExecutor,
  TenantContext,
  TenantExecutor,
  TenantTransactionRunner,
  TransactionRunner,
} from '@sme/kernel';
import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import type { Env } from '../config/env.js';
import { currentTenant, currentTransaction, runInTransaction } from './transaction-context.js';

export const ENV = Symbol('ENV');
export const DATABASE = Symbol('DATABASE');

/** Minimal readiness view of the database, so controllers do not depend on `pg`. */
export interface DatabaseHealth {
  ping(): Promise<boolean>;
}

export interface Database extends DatabaseHealth, TransactionRunner, TenantTransactionRunner {
  /**
   * The ambient transaction when inside `transaction()`/`tenantTransaction()`, otherwise an
   * autocommit executor that has NO tenant context (it sees no tenant rows).
   */
  executor(): SqlExecutor;
  /** The ambient tenant transaction. Throws TenantContextError when there is none (fail closed). */
  tenantExecutor(): TenantExecutor;
  /**
   * Runs `fn` inside the open transaction acting for ANOTHER organisation, then restores the
   * previous one. Only for self-service registration, which creates a brand-new organisation
   * inside the public idempotency transaction. The id must be server-generated, never client input.
   */
  withOrganization<T>(organizationId: string, fn: (tx: TenantExecutor) => Promise<T>): Promise<T>;
}

/** The only role requests act as inside a tenant transaction (see migration 0005). */
export const APP_ROLE = 'app_user';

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

  tenantExecutor(): TenantExecutor {
    const tx = currentTransaction();
    const tenant = currentTenant();
    if (!tx || !tenant) {
      throw new TenantContextError(
        'Tenant context is required here but this code is not running in a tenant transaction.',
      );
    }
    return tx as TenantExecutor;
  }

  /**
   * Commit on success, roll back on any throw. The transaction is ambient (see
   * `executor()`). A nested call joins the outer transaction instead of opening another, so
   * one request is always exactly one atomic unit.
   */
  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const existing = currentTransaction();
    if (existing) return fn(existing);
    return this.run(async () => undefined, undefined, fn);
  }

  /**
   * A transaction that acts as `app_user` for one organisation: `SET LOCAL ROLE` drops every
   * privilege the login role has (including superuser/BYPASSRLS), and `SET LOCAL` settings are
   * discarded at COMMIT/ROLLBACK, so a pooled connection cannot carry the tenant to the next
   * request. Row-level security then limits every statement to the organisation.
   */
  async tenantTransaction<T>(
    context: TenantContext,
    fn: (tx: TenantExecutor) => Promise<T>,
  ): Promise<T> {
    assertTenantContext(context);
    const existing = currentTransaction();
    if (existing) {
      const tenant = currentTenant();
      if (!tenant) {
        throw new TenantContextError(
          'A tenant transaction cannot start inside a transaction that has no tenant context.',
        );
      }
      if (tenant.organizationId !== context.organizationId) {
        throw new TenantContextError('Tenant context differs from the open transaction.');
      }
      return fn(existing as TenantExecutor);
    }

    const frozen: TenantContext = Object.freeze({ ...context });
    return this.run(
      async (client) => {
        await client.query(`SET LOCAL ROLE ${APP_ROLE}`);
        await client.query(
          `SELECT set_config('app.org_id', $1, true),
                  set_config('app.user_id', $2, true),
                  set_config('app.request_id', $3, true)`,
          [frozen.organizationId, frozen.userId ?? '', frozen.requestId ?? ''],
        );
      },
      frozen,
      fn as (tx: SqlExecutor) => Promise<T>,
    );
  }

  async withOrganization<T>(
    organizationId: string,
    fn: (tx: TenantExecutor) => Promise<T>,
  ): Promise<T> {
    const tx = currentTransaction();
    const tenant = currentTenant();
    if (!tx || !tenant) {
      throw new TenantContextError('withOrganization requires an open tenant transaction.');
    }
    const next: TenantContext = Object.freeze({ ...tenant, organizationId });
    assertTenantContext(next);
    const setOrg = (id: string) => tx.query(`SELECT set_config('app.org_id', $1, true)`, [id]);
    await setOrg(organizationId);
    try {
      return await fn(Object.freeze({ query: tx.query, tenant: next }));
    } finally {
      // After a failure the transaction is aborted and will roll back; restoring is best effort.
      await setOrg(tenant.organizationId).catch(() => undefined);
    }
  }

  /** Shared transaction driver: BEGIN, optional setup, body, COMMIT; ROLLBACK on any throw. */
  private async run<T>(
    setup: (client: PoolClient) => Promise<void>,
    tenant: TenantContext | undefined,
    fn: (tx: SqlExecutor) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    const base = toExecutor(client);
    const tx: SqlExecutor = tenant ? Object.freeze({ query: base.query, tenant }) : base;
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
      await setup(client);
      const result = await runInTransaction(tx, () => fn(tx), tenant);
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
