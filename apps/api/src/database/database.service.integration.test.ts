import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEnv } from '../config/env.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { DatabaseService } from './database.service.js';

describe.skipIf(!testDatabaseUrl)('DatabaseService transactions', () => {
  let database: TestDatabase;
  let db: DatabaseService;

  const count = async () =>
    Number((await db.executor().query<{ n: string }>('SELECT count(*) AS n FROM t')).rows[0]?.n);

  beforeAll(async () => {
    database = await createFreshDatabase();
    // A deliberately tiny pool: any leaked connection would hang the suite.
    db = new DatabaseService(loadEnv({ DATABASE_URL: database.url, DATABASE_POOL_MAX: '2' }));
    await db.executor().query('CREATE TABLE t (id int)');
  });
  afterAll(async () => {
    await db.onModuleDestroy();
    await database.drop();
  });

  it('commits on success and returns the callback result', async () => {
    const result = await db.transaction(async (tx) => {
      await tx.query('INSERT INTO t VALUES (1)');
      return 'done';
    });
    expect(result).toBe('done');
    expect(await count()).toBe(1);
  });

  it('rolls everything back when the callback throws, and rethrows the same error', async () => {
    const boom = new Error('boom');
    await expect(
      db.transaction(async (tx) => {
        await tx.query('INSERT INTO t VALUES (2)');
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(await count()).toBe(1);
  });

  it('rolls back on a SQL error and the connection is reusable afterwards', async () => {
    await expect(
      db.transaction(async (tx) => {
        await tx.query('INSERT INTO t VALUES (3)');
        await tx.query('SELECT 1/0');
      }),
    ).rejects.toThrow(/division by zero/);
    expect(await count()).toBe(1);
  });

  it('does not leak connections: 20 failing transactions on a pool of 2 still complete', async () => {
    for (let i = 0; i < 20; i++) {
      await db
        .transaction(async () => {
          throw new Error('x');
        })
        .catch(() => undefined);
    }
    expect(await db.ping()).toBe(true);
  });

  it('exposes the ambient transaction through executor() and an autocommit executor outside', async () => {
    let inside: unknown;
    await db.transaction(async (tx) => {
      inside = db.executor();
      expect(db.executor()).toBe(tx);
    });
    expect(inside).toBeDefined();
    expect(db.executor()).not.toBe(inside);
  });

  it('joins a nested transaction call: the outer rollback also undoes the inner work', async () => {
    await expect(
      db.transaction(async () => {
        await db.transaction(async (inner) => {
          await inner.query('INSERT INTO t VALUES (4)');
        });
        throw new Error('outer fails');
      }),
    ).rejects.toThrow('outer fails');
    expect(await count()).toBe(1);
  });

  it('keeps concurrent transactions isolated from each other', async () => {
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        db.transaction(async () => {
          await db.executor().query('INSERT INTO t VALUES ($1)', [100 + i]);
          await new Promise((resolve) => setTimeout(resolve, 5));
        }),
      ),
    );
    expect(await count()).toBe(7);
  });
});
