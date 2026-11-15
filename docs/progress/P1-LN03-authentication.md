# P1-LN03 Authentication foundation

**Status:** Tested, awaiting review · **Date:** 2026-11-15

## Summary
People can now sign in, stay signed in safely, and sign out everywhere. Every endpoint is locked by default: nothing is reachable without a session unless it was deliberately marked public, and a test proves the full list.

## What was built
- **Database (migration 0004):** `users` (global, MFA-ready columns), `sessions` (only a hash of the cookie token is stored), `login_attempts` (accounts identified by hash).
- **Passwords:** Argon2id at the OWASP minimum, with a hasher port; old hashes upgrade at next login. Policy: 12–128 characters, no e-mail-derived or repeated-character passwords, breached/common-password hook.
- **Sessions:** opaque cookie (`HttpOnly`, `SameSite=Lax`, `Secure` in production), 8 h sliding and 7-day absolute expiry, revoked on logout, "log out everywhere" and password change.
- **Protection:** default-deny guard; per-session CSRF token (403 when missing); `Origin` allow-list (also blocks login CSRF); login throttling per account (5) and per IP (20) per 15 minutes with `Retry-After`; identical error for unknown, wrong-password and disabled accounts.
- **Endpoints:** `POST /api/v1/auth/login`, `GET /api/v1/auth/me`, `POST /api/v1/auth/logout`, `POST /api/v1/auth/logout-all`, `POST /api/v1/auth/password/change`.
- **Audit hooks:** six auth events logged as structured audit lines without secrets, until `audit_events` (P1-LN10).
- **Code:** domain in `packages/modules/foundation/src/auth`; Argon2 adapter, guard, controller in `apps/api/src/auth`; wire types in `packages/contracts/src/auth.ts`.

## Run and verify
```
DATABASE_MIGRATOR_URL=postgres://… pnpm db:migrate
CI=true TEST_DATABASE_URL=postgres://… pnpm test
```
New settings (`APP_ORIGINS`, `SESSION_*`, `COOKIE_SECURE`, `TRUST_PROXY`) are documented in `.env.example` and the deployment guide. There is no sign-up endpoint yet: users come from registration (P1-LN02).

## Acceptance → evidence
| Criterion | Evidence |
|---|---|
| Login and logout flows | `auth.integration.test.ts` "login and session cookie", "session lifecycle" |
| Expired and revoked sessions rejected | Idle expiry, absolute expiry (a continuously active session still dies at 7 days), sliding extension, revoked and disabled-user cases |
| CSRF missing → 403 | Missing and wrong token on all three mutating endpoints, another session's token, foreign `Origin` |
| Throttle triggers 429 | Account (5), IP (20), unknown account, `Retry-After`, window expiry, blocked attempts do not extend the block, separate accounts independent |
| Password change revokes other sessions | All other sessions dead, old cookie dead, rotated cookie works, old password fails, new works; stolen session cannot brute-force the current password |
| Uniform login error | Three failure kinds return identical status and message |
| Token stored hashed; Argon2id parameters | Database inspection in tests; hasher unit tests (parameters, salt, malformed hash, rehash) |
| Entropy | 1,000 generated tokens unique, 43 base64url characters |
| No endpoint reachable unauthenticated except login | Route-inventory test enumerates every registered route and expects exactly `GET /health`, `GET /ready`, `POST /api/v1/auth/login` |
| No secrets in logs | Test scans log output for passwords, tokens, hash prefix, unknown e-mails |

## Deviations
- Argon2 comes from `@node-rs/argon2` because Node 22 has no built-in Argon2.
- Registration is not exposed (P1-LN02); `AuthService.createUser` is used by tests and will be used by registration.

## Known limitations
- Throttle counters are read-then-write: a burst of parallel guesses can exceed the limit by a few attempts.
- The built-in breached-password list is small; plug in a k-anonymity service before launch.
- Client IP is reliable only with `TRUST_PROXY` set correctly behind a real proxy.
- Expired sessions and old login attempts are purged by `AuthService.purge`, which is not scheduled yet.
- No password reset or e-mail verification yet (needs notifications); MFA columns are unused until Phase 5.
- The session guard reads and extends sessions outside a transaction; P1-LN04 must set tenant context from it.

## Carry-overs
P1-LN04: set `active_org_id` and `app.user_id` from the session, allow-list the global tables in the RLS check, begin the tenant transaction after the guard (recorded on that card).

## Next
P1-LN04 (tenant isolation). It also delivers `GET`/`PATCH /organization` from P1-LN01.
