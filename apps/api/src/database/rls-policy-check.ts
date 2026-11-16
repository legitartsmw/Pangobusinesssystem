import type { SqlExecutor } from '@sme/kernel';

/**
 * CI guard for ADR-0003: every table that holds tenant data must have row-level security
 * enabled AND forced, with at least one policy. A table is a tenant table when it has an
 * `organization_id` column (or is `organizations` itself). Tenant tables can never be
 * allow-listed; only tables that are genuinely global are, each with a written reason.
 */
export const GLOBAL_TABLES: Readonly<Record<string, string>> = {
  users: 'Identity is global; membership (P1-LN05) links a user to organisations.',
  sessions: 'Looked up by token hash before any organisation is known.',
  login_attempts: 'Throttling happens before authentication, so before a tenant exists.',
  permissions: 'Permission catalogue: reference data, read-only for the application role.',
  currencies: 'Reference data, read-only for the application role.',
  countries: 'Reference data, read-only for the application role.',
  processed_events: 'Relay-only consumer bookkeeping; the application role has no access.',
};

export interface TableRls {
  table: string;
  hasOrganizationId: boolean;
  rlsEnabled: boolean;
  rlsForced: boolean;
  policyCount: number;
}

export interface RlsFinding {
  table: string;
  problem: string;
}

export function isTenantTable(row: TableRls): boolean {
  return row.hasOrganizationId || row.table === 'organizations';
}

export function evaluateRls(
  rows: readonly TableRls[],
  globalTables: Readonly<Record<string, string>> = GLOBAL_TABLES,
): RlsFinding[] {
  const findings: RlsFinding[] = [];
  for (const row of rows) {
    if (isTenantTable(row)) {
      if (row.table in globalTables) {
        findings.push({
          table: row.table,
          problem: 'holds tenant data but is allow-listed as global',
        });
      }
      if (!row.rlsEnabled)
        findings.push({ table: row.table, problem: 'row-level security is not enabled' });
      if (!row.rlsForced)
        findings.push({ table: row.table, problem: 'row-level security is not forced' });
      if (row.policyCount === 0) findings.push({ table: row.table, problem: 'has no policy' });
    } else if (!(row.table in globalTables)) {
      findings.push({
        table: row.table,
        problem:
          'has no organization_id and is not on the global allow-list; add the column and call enable_tenant_rls(), or allow-list it with a reason',
      });
    }
  }
  const present = new Set(rows.map((row) => row.table));
  for (const table of Object.keys(globalTables)) {
    if (!present.has(table))
      findings.push({ table, problem: 'is allow-listed but does not exist (stale entry)' });
  }
  return findings;
}

export async function loadTableRls(db: SqlExecutor): Promise<TableRls[]> {
  const { rows } = await db.query<{
    table: string;
    has_org: boolean;
    enabled: boolean;
    forced: boolean;
    policies: string;
  }>(`
    SELECT c.relname AS "table",
           EXISTS (SELECT 1 FROM pg_attribute a
                    WHERE a.attrelid = c.oid AND a.attname = 'organization_id'
                      AND a.attnum > 0 AND NOT a.attisdropped) AS has_org,
           c.relrowsecurity AS enabled,
           c.relforcerowsecurity AS forced,
           (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
       AND c.relname <> 'schema_migrations'
     ORDER BY c.relname`);
  return rows.map((row) => ({
    table: row.table,
    hasOrganizationId: row.has_org,
    rlsEnabled: row.enabled,
    rlsForced: row.forced,
    policyCount: Number(row.policies),
  }));
}

/** The application role must be subject to RLS: neither superuser nor BYPASSRLS. */
export async function checkAppRoleSubjectToRls(
  db: SqlExecutor,
  role = 'app_user',
): Promise<RlsFinding[]> {
  const { rows } = await db.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
    'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1',
    [role],
  );
  const row = rows[0];
  if (!row) return [{ table: `role ${role}`, problem: 'does not exist' }];
  return row.rolsuper || row.rolbypassrls
    ? [{ table: `role ${role}`, problem: 'bypasses row-level security' }]
    : [];
}
