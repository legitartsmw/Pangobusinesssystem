# P1-LN04 Tenant isolation (RLS and middleware)

**Status:** Tested, awaiting review · **Date:** 2026-11-16 · **Commit:** c085452

## Summary
One business can no longer see or change another's data, even if application code has a bug. The database itself refuses cross-tenant access. The organisation a request acts for comes only from the signed-in session, never from anything the client sends.

## What was built
- **Database (migration 0005):** `current_org_id()` / `current_user_id()`; helper `enable_tenant_rls()` (enable + force RLS, `tenant_isolation` policy, composite-FK key); applied to `organizations`, `outbox_events`, `outbox_sequences`, `idempotency_keys`. A separate NOLOGIN role `outbox_relay` with narrow grants for the event relay.
- **Tenant transactions:** each request with an active organisation runs in one transaction as `app_user` with `app.org_id`, `app.user_id`, `app.request_id` set locally. No tenant means zero rows. Context cannot leak across pooled connections.
- **Middleware:** `TenantTransactionInterceptor` (after the session guard), `@RequiresTenant()` (403 when no organisation is selected). Idempotency keys and outbox events now run under RLS for the same organisation.
- **Endpoints:** `GET`/`PATCH /api/v1/organization` (ETag, `If-Match`, 412), `POST /api/v1/auth/switch-organization` (404 for non-members, rotates session and CSRF tokens).
- **Relay:** claims events as `outbox_relay`, runs each consumer as `app_user` inside the event's organisation, in a savepoint.
- **Safety nets:** startup role check (refuses a superuser/BYPASSRLS login in production); CI check `pnpm db:check-rls` for forced RLS plus a policy on every tenant table, with a reasoned global allow-list.

## Run and verify
```
DATABASE_MIGRATOR_URL=postgres://… pnpm db:migrate && pnpm db:check-rls
CI=true TEST_DATABASE_URL=postgres://… pnpm test
```
Deployment: the API login joins `app_user`; the worker login joins `app_user` and `outbox_relay`; the migrator needs superuser or BYPASSRLS (see the deployment guide).

## Acceptance → evidence
| Criterion | Evidence |
|---|---|
| Org A cannot read, update, delete or insert org B rows on any tenant table | `tenant-isolation.integration.test.ts` "database" (raw SQL as `app_user`) |
| No tenant set → nothing visible | "fails closed" test over every tenant table |
| Organisation never taken from headers or body | "never takes the organisation from headers or the body" |
| No context leak across pooled connections | Pool of 1: role and `app.org_id` reset after commit |
| Tenant code outside a tenant transaction fails | `TenantContextError` tests incl. nested transaction for another org |
| Cross-tenant switch → 404; token rotates | "switching to an organisation you are not a member of" |
| ETag, If-Match, 412, 401, 403, CSRF, event emitted | Endpoint tests |
| Consumers run in the event's organisation and cannot cross tenants | Outbox "tenant isolation of consumers" |
| CI fails for a table without forced RLS | Policy-check negative tests; a test fails if a tenant table lacks an isolation test |
| Login role safety | `checkDatabaseRoles` tests |

## Deviations
- The memberships checker denies everyone until P1-LN05, so switching organisations works in tests with a stub only.

## Known limitations
- `PATCH /organization` has no permission check yet (RBAC, P1-LN06).
- Production login-role refusal is startup-only; verify with the deployment guide.

## Carry-overs
P1-LN05: provide the real `MembershipChecker`. P1-LN06: permission on `PATCH /organization`. Every new tenant table must call `enable_tenant_rls()` and join the isolation test list.

## Next
P1-LN05 (memberships) or P1-LN15 (web shell); your call.
