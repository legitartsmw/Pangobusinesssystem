# ADR-0003: Multi-tenancy with shared schema and PostgreSQL row-level security

- Status: Proposed (awaiting Phase 0 review); implemented in P1-LN04 (see 'Implementation notes')
- Date: 2026-11-13

## Decision
All tenants share one schema. Every tenant-owned table has `organization_id uuid NOT NULL`. Isolation is enforced in **two independent layers**:

1. **Database layer (authoritative):** RLS enabled and forced on every tenant table. Policy: `organization_id = current_setting('app.org_id')::uuid`. The application connects with a role that is not a superuser and does not have `BYPASSRLS`. Each request runs inside a transaction that executes `SET LOCAL app.org_id = ...` (and `app.user_id`, `app.actor_type`, `app.request_id` for audit).
2. **Application layer:** tenant context middleware derives `org_id` from the authenticated session, never from request bodies or URLs. Repositories require a `TenantContext` argument.

Composite foreign keys `(organization_id, id)` are used for tenant-owned references so a row can never point at another tenant's row even by mistake.

Branch scoping is a second, softer boundary: `branch_id` columns plus permission scopes (`own_branch`, `all_branches`), enforced in services and, for sensitive tables, by additional RLS predicates.

## Platform operations
A separate `platform_admin` role (not used by the tenant API) runs migrations and support tooling. Cross-tenant reads for support are explicit, audited and out of scope until needed.

## Consequences
- A bug in application code cannot leak data across organisations because the database rejects it.
- Connection pooling must be transaction-mode safe: context is set with `SET LOCAL` inside each transaction.
- Every new table needs the RLS policy; a CI check fails the build if a table with `organization_id` lacks RLS.

## Alternatives rejected
Schema-per-tenant (migration fan-out, poor fit for hundreds of small SMEs) and database-per-tenant (cost). Revisit for enterprise customers who contractually require physical isolation.

## Implementation notes (P1-LN04, 2026-11-16)
- **Context is set with `SET LOCAL ROLE app_user` plus `set_config('app.org_id' | 'app.user_id' | 'app.request_id', …, true)`** at the start of every tenant transaction. Dropping to `app_user` means RLS applies even when the login is a superuser, and `LOCAL` settings vanish at COMMIT/ROLLBACK, so pooled connections cannot carry a tenant between requests.
- **Fail closed:** `current_org_id()` returns NULL when unset, so a query outside a tenant transaction sees zero rows. Tenant code outside a tenant transaction throws `TenantContextError` (a logged 500, never a data leak).
- **Policies** are installed by `enable_tenant_rls(regclass)`: enable + force RLS, policy `tenant_isolation` on `organization_id = current_org_id()`, and `UNIQUE (organization_id, id)` for composite-FK parents. `organizations` uses `id = current_org_id()`.
- **Worker:** the outbox relay claims events as a separate NOLOGIN role `outbox_relay` with narrow grants (column-limited UPDATE, no INSERT), then runs each consumer as `app_user` inside the event's organisation, in a savepoint.
- **Global tables** (allow-listed in the CI check, each with a reason): `users`, `sessions`, `login_attempts`, `currencies`, `countries`, `processed_events`. Tables with `organization_id` can never be allow-listed.
- **Login role rule:** the API login must not be superuser/BYPASSRLS (startup check; refuses in production). The migrator must be a superuser or BYPASSRLS because FORCE RLS also binds table owners.
- **CI:** `pnpm db:check-rls` fails the build for a tenant table without enabled + forced RLS and a policy.
