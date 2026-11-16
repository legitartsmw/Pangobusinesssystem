import type { SqlExecutor } from '@sme/kernel';

export interface RoleCheckOptions {
  /** Refuse (instead of warn about) a superuser or BYPASSRLS login. Always true in production. */
  strict: boolean;
  /** Roles the login must be able to SET ROLE to, e.g. ['app_user'] or + 'outbox_relay'. */
  mustBeMemberOf: readonly string[];
}

export interface RoleCheckResult {
  login: string;
  problems: string[];
  warnings: string[];
}

/**
 * Startup safety check of the database login (fail closed). Row-level security binds `app_user`,
 * but a login that is itself a superuser or has BYPASSRLS defeats it for any code path that runs
 * outside a tenant transaction, so production must not run with one. The login must also be a
 * member of the roles the process switches to, or every request would fail later and obscurely.
 */
export async function checkDatabaseRoles(
  db: SqlExecutor,
  options: RoleCheckOptions,
): Promise<RoleCheckResult> {
  const { rows } = await db.query<{
    login: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
  }>(
    `SELECT session_user AS login, rolsuper, rolbypassrls
       FROM pg_roles WHERE rolname = session_user`,
  );
  const me = rows[0];
  if (!me)
    return {
      login: 'unknown',
      problems: ['Cannot determine the database login role.'],
      warnings: [],
    };

  const problems: string[] = [];
  const warnings: string[] = [];
  const privileged = me.rolsuper || me.rolbypassrls;
  if (privileged) {
    const message = `Database login "${me.login}" is ${me.rolsuper ? 'a superuser' : 'BYPASSRLS'}: use a login that is only a member of app_user (docs/DEPLOYMENT_GUIDE.md).`;
    (options.strict ? problems : warnings).push(message);
  }

  for (const role of options.mustBeMemberOf) {
    const { rows: member } = await db.query<{ ok: boolean }>(
      `SELECT pg_has_role(session_user, $1, 'member') AS ok FROM pg_roles WHERE rolname = $1`,
      [role],
    );
    if (!member[0]?.ok) {
      problems.push(
        `Database login "${me.login}" is not a member of role "${role}" (GRANT ${role} TO ${me.login}).`,
      );
    }
  }
  return { login: me.login, problems, warnings };
}
