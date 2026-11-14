# P1-LN11 Platform kernel

**Status:** Tested, awaiting review · **Commit:** 8bb68dd · **Date:** 2026-11-14

## Summary
The shared foundations every later module relies on: money arithmetic that cannot silently lose a cent, ordered ids, a uniform error format, safe logging and a controlled way to change the database.

## What was built
- **Money** (`packages/kernel`): integer minor units, explicit rounding modes, largest-remainder allocation that always sums to the total, BIGINT range checks, wire format `{amount: "<integer string>", currency}`.
- **Ids and clock:** UUIDv7, monotonic within a process; injectable clock.
- **Errors:** `AppError` hierarchy mapped to one HTTP status table in `packages/contracts`; every API error returns the standard envelope with `requestId`; unknown errors become a generic 500 with no leaks.
- **Request context:** `x-request-id` honoured or generated, available to every log line.
- **Logger:** JSON, redacts secret-looking keys and URL credentials.
- **Validation:** Zod pipe returning field-level errors.
- **Migration runner** (`pnpm db:migrate`): ordered SQL files, checksums, advisory lock, one transaction per migration; refuses edited, deleted or out-of-order migrations.
- **Baseline migration:** `app_user` role (no login, no BYPASSRLS, DML only).

## Run and verify
```
DATABASE_MIGRATOR_URL=postgres://… pnpm db:migrate
CI=true TEST_DATABASE_URL=postgres://… pnpm test      # 141 tests at this node
```

## Evidence
141 tests passed from a clean clone (21 before); migration CLI exercised end to end including tamper detection and password-safe error output; audit clean. Criterion-by-criterion table: register.

## Deviations
Migration runner lives in `apps/api`, not `packages/kernel`; no separate `migrator` role object. See ADR-0002.

## Known limitations
Web app does not consume the error envelope yet (P1-LN15); logger writes to stdout only; login-role provisioning documented, not automated; local test database uses trust authentication.

## Next
P1-LN12 (outbox and idempotency).
