import { Client } from 'pg';
import { checkAppRoleSubjectToRls, evaluateRls, loadTableRls } from './rls-policy-check.js';

// CLI: `pnpm db:check-rls`. Run in CI after migrations; exits 1 when any tenant table lacks
// enabled + forced RLS and a policy.
async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_MIGRATOR_URL;
  if (!connectionString) {
    console.error('DATABASE_MIGRATOR_URL is required');
    process.exit(1);
  }
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const executor = {
      query: <R extends object>(text: string, values?: readonly unknown[]) =>
        client.query(text, values as unknown[] | undefined) as unknown as Promise<{
          rows: R[];
          rowCount: number | null;
        }>,
    };
    const rows = await loadTableRls(executor);
    const findings = [...evaluateRls(rows), ...(await checkAppRoleSubjectToRls(executor))];
    if (findings.length > 0) {
      for (const f of findings) console.error(`RLS check failed: ${f.table} ${f.problem}`);
      process.exit(1);
    }
    console.log(`RLS check passed for ${rows.length} tables.`);
  } finally {
    await client.end();
  }
}

main().catch((error: Error) => {
  console.error(error.message.replace(/:\/\/[^@\s]*@/g, '://[REDACTED]@'));
  process.exit(1);
});
