import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { migrate } from '../database/migrator.js';

/**
 * Integration-test support (not shipped: excluded from the build). Each caller gets a
 * throw-away database so tests never see each other's data. TEST_DATABASE_URL must point at a
 * PostgreSQL login that may CREATE DATABASE and CREATE ROLE (superuser in compose and CI).
 */
export const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl && process.env.CI) {
  throw new Error('TEST_DATABASE_URL must be set in CI so integration tests cannot be skipped');
}

export const realMigrationsDir = fileURLToPath(
  new URL('../../../../db/migrations', import.meta.url),
);

export interface TestDatabase {
  url: string;
  drop(): Promise<void>;
}

export async function createFreshDatabase(
  options: { migrated?: boolean } = {},
): Promise<TestDatabase> {
  if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is not set');
  const name = `sme_test_${randomBytes(6).toString('hex')}`;
  const admin = new Client({ connectionString: testDatabaseUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(testDatabaseUrl);
  url.pathname = `/${name}`;

  const database: TestDatabase = {
    url: url.toString(),
    async drop() {
      const client = new Client({ connectionString: testDatabaseUrl });
      await client.connect();
      try {
        await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await client.end();
      }
    },
  };
  if (options.migrated) {
    try {
      await migrate({ connectionString: database.url, directory: realMigrationsDir });
    } catch (error) {
      await database.drop();
      throw error;
    }
  }
  return database;
}
