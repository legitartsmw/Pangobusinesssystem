import { fileURLToPath } from 'node:url';
import { MigrationError, migrate } from './migrator.js';

// CLI: `pnpm db:migrate`. Uses DATABASE_MIGRATOR_URL (the privileged migrator login), never the
// application's own DATABASE_URL, so the running app does not need schema-changing rights.
async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_MIGRATOR_URL;
  if (!connectionString) {
    console.error('DATABASE_MIGRATOR_URL is required to run migrations');
    process.exit(1);
  }
  const directory =
    process.env.MIGRATIONS_DIR ??
    fileURLToPath(new URL('../../../../db/migrations', import.meta.url));

  try {
    await migrate({ connectionString, directory, log: (message) => console.log(message) });
  } catch (error) {
    // MigrationError messages describe the file and SQL error, not connection secrets.
    console.error(error instanceof MigrationError ? error.message : 'Migration failed');
    if (!(error instanceof MigrationError))
      console.error((error as Error).message.replace(/:\/\/[^@\s]*@/g, '://[REDACTED]@'));
    process.exit(1);
  }
}

void main();
