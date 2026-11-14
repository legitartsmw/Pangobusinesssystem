import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MigrationError, loadMigrationFiles } from './migrator.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'migrations-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const write = (name: string, sql = 'SELECT 1;') => writeFile(path.join(dir, name), sql);

describe('loadMigrationFiles', () => {
  it('returns an empty list for an empty directory', async () => {
    expect(await loadMigrationFiles(dir)).toEqual([]);
  });

  it('loads files in order with version, name and checksum', async () => {
    await write('0002_second.sql');
    await write('0001_first.sql');
    await write('notes.txt'); // non-SQL files are ignored
    const files = await loadMigrationFiles(dir);
    expect(files.map((f) => [f.version, f.name])).toEqual([
      ['0001', 'first'],
      ['0002', 'second'],
    ]);
    expect(files[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('computes the same checksum regardless of line endings', async () => {
    await write('0001_a.sql', 'SELECT 1;\nSELECT 2;\n');
    const unix = (await loadMigrationFiles(dir))[0]?.checksum;
    await write('0001_a.sql', 'SELECT 1;\r\nSELECT 2;\r\n');
    const windows = (await loadMigrationFiles(dir))[0]?.checksum;
    expect(windows).toBe(unix);
  });

  it('changes the checksum when the content changes', async () => {
    await write('0001_a.sql', 'SELECT 1;');
    const before = (await loadMigrationFiles(dir))[0]?.checksum;
    await write('0001_a.sql', 'SELECT 2;');
    expect((await loadMigrationFiles(dir))[0]?.checksum).not.toBe(before);
  });

  it.each(['1_short.sql', '0001-dash.sql', '0001_Upper.sql', 'init.sql', '00001_five.sql'])(
    'rejects the invalid file name %s',
    async (name) => {
      await write(name);
      await expect(loadMigrationFiles(dir)).rejects.toThrow(/Invalid migration file name/);
    },
  );

  it('rejects a gap in the version sequence', async () => {
    await write('0001_a.sql');
    await write('0003_c.sql');
    await expect(loadMigrationFiles(dir)).rejects.toThrow(/consecutive: expected 0002, found 0003/);
  });

  it('rejects duplicate versions', async () => {
    await write('0001_a.sql');
    await write('0001_b.sql');
    await expect(loadMigrationFiles(dir)).rejects.toThrow(/Duplicate migration version 0001/);
  });

  it('rejects a sequence that does not start at 0001', async () => {
    await write('0002_b.sql');
    await expect(loadMigrationFiles(dir)).rejects.toThrow(/expected 0001, found 0002/);
  });

  it('fails clearly when the directory does not exist', async () => {
    await expect(loadMigrationFiles(path.join(dir, 'missing'))).rejects.toThrow(MigrationError);
  });

  it('accepts the real db/migrations directory', async () => {
    const real = fileURLToPath(new URL('../../../../db/migrations', import.meta.url));
    const files = await loadMigrationFiles(real);
    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(files[0]?.filename).toBe('0001_baseline.sql');
  });
});

describe('migration directory helper', () => {
  it('can create nested temp directories (sanity for the integration suite)', async () => {
    await mkdir(path.join(dir, 'a'));
    expect(await loadMigrationFiles(path.join(dir, 'a'))).toEqual([]);
  });
});
