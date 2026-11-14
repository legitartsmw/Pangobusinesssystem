import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';

/**
 * Forward-only SQL migrations.
 *
 *  - Files are `NNNN_snake_case.sql`, numbered consecutively from 0001.
 *  - Each migration runs in its own transaction together with its bookkeeping row, so a
 *    failure leaves nothing half-applied and earlier migrations intact.
 *  - A session-level advisory lock serialises concurrent runners (e.g. two deploy nodes).
 *  - Applied files are protected by SHA-256 checksum: editing a migration that already ran,
 *    deleting it, or inserting one out of order is an error, never silently ignored.
 */
export class MigrationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'MigrationError';
  }
}

export interface MigrationFile {
  version: string;
  name: string;
  filename: string;
  sql: string;
  checksum: string;
}

export interface MigrateOptions {
  connectionString: string;
  directory: string;
  log?: (message: string) => void;
}

export interface MigrateResult {
  applied: string[];
  alreadyApplied: number;
}

const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;
// Arbitrary constant identifying "the SME OS migration lock" among advisory locks.
const ADVISORY_LOCK_KEY = 7_240_601;

export async function loadMigrationFiles(directory: string): Promise<MigrationFile[]> {
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch (cause) {
    throw new MigrationError(`Cannot read migrations directory ${directory}`, { cause });
  }

  const filenames = entries.filter((entry) => entry.endsWith('.sql')).sort();
  const files: MigrationFile[] = [];
  for (const filename of filenames) {
    const match = FILE_PATTERN.exec(filename);
    if (!match) {
      throw new MigrationError(
        `Invalid migration file name "${filename}" (expected NNNN_snake_case.sql)`,
      );
    }
    const [, version = '', name = ''] = match;
    // Normalise line endings so a checkout on Windows does not change the checksum.
    const sql = (await readFile(path.join(directory, filename), 'utf8')).replace(/\r\n/g, '\n');
    files.push({
      version,
      name,
      filename,
      sql,
      checksum: createHash('sha256').update(sql).digest('hex'),
    });
  }

  files.forEach((file, index) => {
    const expected = String(index + 1).padStart(4, '0');
    if (file.version !== expected) {
      const duplicate = files[index - 1]?.version === file.version;
      throw new MigrationError(
        duplicate
          ? `Duplicate migration version ${file.version}`
          : `Migration versions must be consecutive: expected ${expected}, found ${file.version} (${file.filename})`,
      );
    }
  });
  return files;
}

interface AppliedRow {
  version: string;
  checksum: string;
}

export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const log = options.log ?? (() => undefined);
  const files = await loadMigrationFiles(options.directory);

  const client = new Client({ connectionString: options.connectionString });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version    text PRIMARY KEY,
          name       text NOT NULL,
          checksum   text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now()
        )`);

      const { rows } = await client.query<AppliedRow>(
        'SELECT version, checksum FROM schema_migrations ORDER BY version',
      );
      const applied = new Map(rows.map((row) => [row.version, row.checksum]));
      const byVersion = new Map(files.map((file) => [file.version, file]));

      for (const [version, checksum] of applied) {
        const file = byVersion.get(version);
        if (!file) {
          throw new MigrationError(
            `Migration ${version} was applied but its file is missing; migrations must never be deleted`,
          );
        }
        if (file.checksum !== checksum) {
          throw new MigrationError(
            `Migration ${file.filename} was modified after it was applied (checksum mismatch). ` +
              'Create a new migration instead of editing an applied one.',
          );
        }
      }

      const highestApplied = [...applied.keys()].sort().at(-1) ?? '0000';
      const pending = files.filter((file) => !applied.has(file.version));
      const outOfOrder = pending.find((file) => file.version < highestApplied);
      if (outOfOrder) {
        throw new MigrationError(
          `Migration ${outOfOrder.filename} is older than the latest applied migration ${highestApplied}`,
        );
      }

      const done: string[] = [];
      for (const file of pending) {
        log(`Applying ${file.filename}`);
        try {
          await client.query('BEGIN');
          await client.query(file.sql);
          await client.query(
            'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
            [file.version, file.name, file.checksum],
          );
          await client.query('COMMIT');
        } catch (cause) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw new MigrationError(
            `Migration ${file.filename} failed and was rolled back: ${(cause as Error).message}`,
            { cause },
          );
        }
        done.push(file.version);
      }

      log(done.length === 0 ? 'Database is up to date' : `Applied ${done.length} migration(s)`);
      return { applied: done, alreadyApplied: applied.size };
    } finally {
      await client
        .query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY])
        .catch(() => undefined);
    }
  } finally {
    await client.end();
  }
}
