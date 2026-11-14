import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './migrator.js';

// Needs a PostgreSQL login that may CREATE DATABASE and CREATE ROLE (docker-compose's `sme`
// user and the CI service user are superusers). Each test migrates a fresh throw-away database.
const adminUrl = process.env.TEST_DATABASE_URL;
if (!adminUrl && process.env.CI) {
  throw new Error('TEST_DATABASE_URL must be set in CI so integration tests cannot be skipped');
}

const realMigrations = fileURLToPath(new URL('../../../../db/migrations', import.meta.url));

async function withFreshDatabase(fn: (url: string) => Promise<void>): Promise<void> {
  const name = `sme_mig_${randomBytes(6).toString('hex')}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  const url = new URL(adminUrl as string);
  url.pathname = `/${name}`;
  try {
    await fn(url.toString());
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  }
}

async function query<T extends object>(url: string, sql: string): Promise<T[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

const tempDirs: string[] = [];
async function migrationsDir(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mig-int-'));
  tempDirs.push(dir);
  for (const [name, sql] of Object.entries(files)) await writeFile(path.join(dir, name), sql);
  return dir;
}
afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.skipIf(!adminUrl)('migrator against PostgreSQL', () => {
  beforeAll(() => {
    expect(adminUrl).toBeTruthy();
  });

  it('applies 0001_baseline to an empty database', async () => {
    await withFreshDatabase(async (url) => {
      const result = await migrate({ connectionString: url, directory: realMigrations });
      expect(result.applied).toEqual(['0001']);

      const extensions = await query<{ extname: string }>(url, 'SELECT extname FROM pg_extension');
      expect(extensions.map((e) => e.extname)).toEqual(
        expect.arrayContaining(['pgcrypto', 'pg_trgm']),
      );

      const sql = await readFile(path.join(realMigrations, '0001_baseline.sql'), 'utf8');
      const [row] = await query<{ version: string; name: string; checksum: string }>(
        url,
        'SELECT version, name, checksum FROM schema_migrations',
      );
      expect(row).toEqual({
        version: '0001',
        name: 'baseline',
        checksum: createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex'),
      });
    });
  });

  it('creates an app_user role that cannot bypass row-level security or change the schema', async () => {
    await withFreshDatabase(async (url) => {
      await migrate({ connectionString: url, directory: realMigrations });
      const [role] = await query<Record<string, boolean>>(
        url,
        `SELECT rolsuper, rolbypassrls, rolcanlogin, rolcreatedb, rolcreaterole, rolreplication
           FROM pg_roles WHERE rolname = 'app_user'`,
      );
      expect(role).toEqual({
        rolsuper: false,
        rolbypassrls: false,
        rolcanlogin: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
      });

      const [privileges] = await query<Record<string, boolean>>(
        url,
        `SELECT has_schema_privilege('app_user', 'public', 'USAGE')  AS usage,
                has_schema_privilege('app_user', 'public', 'CREATE') AS create,
                has_table_privilege('app_user', 'schema_migrations', 'SELECT') AS read_migrations,
                has_table_privilege('app_user', 'schema_migrations', 'INSERT') AS write_migrations`,
      );
      expect(privileges).toEqual({
        usage: true,
        create: false,
        read_migrations: false,
        write_migrations: false,
      });
    });
  });

  it('is idempotent: a second run applies nothing', async () => {
    await withFreshDatabase(async (url) => {
      await migrate({ connectionString: url, directory: realMigrations });
      const second = await migrate({ connectionString: url, directory: realMigrations });
      expect(second).toEqual({ applied: [], alreadyApplied: 1 });
      const rows = await query(url, 'SELECT 1 FROM schema_migrations');
      expect(rows).toHaveLength(1);
    });
  });

  it('gives app_user access to tables created by later migrations (default privileges)', async () => {
    await withFreshDatabase(async (url) => {
      const baseline = await readFile(path.join(realMigrations, '0001_baseline.sql'), 'utf8');
      const dir = await migrationsDir({
        '0001_baseline.sql': baseline,
        '0002_things.sql': 'CREATE TABLE things (id serial PRIMARY KEY, name text);',
      });
      await migrate({ connectionString: url, directory: dir });
      const [p] = await query<Record<string, boolean>>(
        url,
        `SELECT has_table_privilege('app_user', 'things', 'SELECT')  AS sel,
                has_table_privilege('app_user', 'things', 'INSERT')  AS ins,
                has_table_privilege('app_user', 'things', 'TRUNCATE') AS trunc,
                has_sequence_privilege('app_user', 'things_id_seq', 'USAGE') AS seq`,
      );
      expect(p).toEqual({ sel: true, ins: true, trunc: false, seq: true });
    });
  });

  it('rejects a migration edited after it was applied', async () => {
    await withFreshDatabase(async (url) => {
      const dir = await migrationsDir({ '0001_a.sql': 'CREATE TABLE a (id int);' });
      await migrate({ connectionString: url, directory: dir });
      await writeFile(path.join(dir, '0001_a.sql'), 'CREATE TABLE a (id int, extra int);');
      await expect(migrate({ connectionString: url, directory: dir })).rejects.toThrow(
        /modified after it was applied/,
      );
    });
  });

  it('rejects an applied migration whose file was deleted', async () => {
    await withFreshDatabase(async (url) => {
      const dir = await migrationsDir({ '0001_a.sql': 'CREATE TABLE a (id int);' });
      await migrate({ connectionString: url, directory: dir });
      const empty = await migrationsDir({});
      await expect(migrate({ connectionString: url, directory: empty })).rejects.toThrow(
        /file is missing/,
      );
    });
  });

  it('rejects a pending migration older than the latest applied one', async () => {
    await withFreshDatabase(async (url) => {
      const dir = await migrationsDir({
        '0001_a.sql': 'CREATE TABLE a (id int);',
        '0002_b.sql': 'CREATE TABLE b (id int);',
      });
      await migrate({ connectionString: url, directory: dir });
      await query(url, "DELETE FROM schema_migrations WHERE version = '0001'");
      await expect(migrate({ connectionString: url, directory: dir })).rejects.toThrow(
        /older than the latest applied/,
      );
    });
  });

  it('rolls a failing migration back completely and keeps earlier ones', async () => {
    await withFreshDatabase(async (url) => {
      const dir = await migrationsDir({
        '0001_a.sql': 'CREATE TABLE a (id int);',
        '0002_broken.sql': 'CREATE TABLE b (id int); INSERT INTO a VALUES (1/0);',
        '0003_c.sql': 'CREATE TABLE c (id int);',
      });
      await expect(migrate({ connectionString: url, directory: dir })).rejects.toThrow(
        /0002_broken\.sql failed and was rolled back/,
      );

      const tables = await query<{ tablename: string }>(
        url,
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
      );
      expect(tables.map((t) => t.tablename)).toEqual(['a', 'schema_migrations']);
      const applied = await query<{ version: string }>(
        url,
        'SELECT version FROM schema_migrations',
      );
      expect(applied.map((r) => r.version)).toEqual(['0001']);

      // After fixing the broken migration the run completes from where it stopped.
      await writeFile(path.join(dir, '0002_broken.sql'), 'CREATE TABLE b (id int);');
      const retry = await migrate({ connectionString: url, directory: dir });
      expect(retry.applied).toEqual(['0002', '0003']);
    });
  });

  it('serialises concurrent runners so each migration is applied exactly once', async () => {
    await withFreshDatabase(async (url) => {
      // CREATE TABLE without IF NOT EXISTS fails if a second runner ever re-applies it.
      const dir = await migrationsDir({
        '0001_a.sql': 'CREATE TABLE a (id int); SELECT pg_sleep(0.3);',
        '0002_b.sql': 'CREATE TABLE b (id int);',
      });
      const results = await Promise.all(
        Array.from({ length: 4 }, () => migrate({ connectionString: url, directory: dir })),
      );
      const allApplied = results.flatMap((r) => r.applied).sort();
      expect(allApplied).toEqual(['0001', '0002']);
      const rows = await query(url, 'SELECT 1 FROM schema_migrations');
      expect(rows).toHaveLength(2);
    });
  });

  it('copying the real migrations elsewhere yields the same checksum (location independent)', async () => {
    await withFreshDatabase(async (url) => {
      const copy = await mkdtemp(path.join(tmpdir(), 'mig-copy-'));
      tempDirs.push(copy);
      await cp(realMigrations, copy, { recursive: true });
      await migrate({ connectionString: url, directory: realMigrations });
      const second = await migrate({ connectionString: url, directory: copy });
      expect(second.applied).toEqual([]);
    });
  });
});
