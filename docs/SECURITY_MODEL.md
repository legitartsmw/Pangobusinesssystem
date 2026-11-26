# Security Model

## 1. Principles
Defence in depth; deny by default; least privilege; every automated or human action attributable; secrets never in source.

## 2. Identity and sessions (ADR-0008)
Argon2id passwords, server-side sessions in PostgreSQL, `HttpOnly`/`Secure`/`SameSite=Lax` cookies, CSRF protection, login throttling, session revocation, MFA-ready schema.

Implemented in P1-LN03 (details in `API_SPECIFICATION.md` §6):
- **Passwords:** Argon2id (19 MiB, 2 iterations, 1 lane, the OWASP minimum) through a `PasswordHasher` port; parameters live in each hash and weaker hashes are upgraded at the next login. Policy: 12–128 characters, no e-mail-derived or single-character passwords, breached/common check behind a pluggable hook (built-in list only; a k-anonymity service such as Have I Been Pwned can be plugged in).
- **Sessions:** opaque random token; only its SHA-256 is stored, so a database leak yields no usable cookies. Sliding 8 h idle expiry, 7-day absolute expiry, revocation on logout, "log out everywhere", and on password change (all sessions revoked, fresh one issued). A disabled user's sessions stop working immediately.
- **Request protection:** default-deny guard, per-session CSRF token compared in constant time, `Origin` allow-list on state-changing requests, `Secure` cookie required in production (boot fails otherwise).
- **Abuse:** per-account and per-IP failure throttling that also covers unknown accounts and password-change guessing; identical response for every kind of failed login; one hash verification is spent even for unknown accounts so timing does not reveal them.
- **Audit:** `UserLoggedIn`, `UserLoginFailed`, `PasswordChanged`, `PasswordChangeFailed`, `SessionRevoked`, `AllSessionsRevoked` are logged as structured audit lines (accounts identified by user id or a hash, never by raw e-mail for unknown accounts, never with passwords or tokens) until `audit_events` exists (P1-LN10).
- **Limits to know:** throttle counters are read-then-write, so a burst of parallel guesses can overshoot the limit by a few attempts; the client IP is only trustworthy when `TRUST_PROXY` is set correctly behind a real proxy; MFA columns exist but are unused until Phase 5.

## 3. Multi-tenancy (ADR-0003)
Authoritative isolation is PostgreSQL RLS (forced) keyed by `app.org_id`, set per transaction from the authenticated session. Application-layer tenant context and composite FKs add independent layers. Cross-tenant requests behave as `404`, not `403`.

As implemented (P1-LN04): every request with an active organisation runs in one tenant transaction (`SET LOCAL ROLE app_user` + `app.org_id`/`app.user_id`/`app.request_id`); the organisation comes only from the server-side session and changes only through `POST /api/v1/auth/switch-organization`, which requires membership and rotates the session and CSRF tokens. No tenant set means zero rows visible. The API login is refused in production if it is a superuser or BYPASSRLS. CI runs `pnpm db:check-rls` and the isolation suite, which fails when a tenant table has no isolation test.

## 4. Authorisation
- **RBAC with permission codes.** Roles are bundles of permissions per organisation. System roles (Owner, Admin, Accountant, Sales, Cashier, Storekeeper, Procurement, HR, Viewer) are seeded and cloneable.
- **Branches.** `branches.view` is held by every system role; `branches.manage` by Owner and Admin. Branch-scoped holders see only assigned branches (unassigned = 404).
- **Scope:** permissions are granted with a scope — `own`, `branch`, or `organization`. Membership has branch assignments.
- **Approval hierarchies:** thresholds per action type and branch (e.g. adjustment value > MWK X requires Manager; > Y requires Owner). The requester can never approve their own request.
- Enforced in application services (not just controllers) so jobs, imports and AI tools cannot bypass it. Every permission check has a test (permission matrix tests).

### Permission catalogue and system roles (P1-LN05)
Codes are `module.action[.detail]` in the global `permissions` table (read-only for the application). New features add codes in their own migration **and** must grant them to the system roles that need them (Owner does not receive new codes automatically).

| Role | Permissions |
|---|---|
| Owner | every code in the catalogue |
| Admin | everything except `org.update` |
| Accountant | all `*.view` codes and `accounting.post` |
| Sales | `org.view`, `customers.view`/`manage`, `products.view`, `inventory.view`, `sales.view`/`create` |
| Cashier | `org.view`, `customers.view`, `products.view`, `sales.view`/`create`/`complete`, `pos.operate` |
| Storekeeper | `org.view`, `products.view`, `inventory.view`/`adjust`, `purchasing.view` |
| Procurement | `org.view`, `suppliers.view`/`manage`, `products.view`, `inventory.view`, `purchasing.view`/`create` |
| HR | `org.view`, `users.view`, `hr.view`/`manage` |
| Viewer | all `*.view` codes (including `branches.view`) (no `users`, `roles` or `hr`) |

Rules enforced in `IdentityService`: nobody can grant or remove a permission they do not hold; system roles are immutable (clone to customise); the organisation always keeps an active Owner; you cannot suspend yourself; role edits apply on the next request (permissions are read per request, no cache); a suspended membership holds no permissions and cannot switch in; invitations are single-use, expire after 7 days, are stored as hashes, fail uniformly, and are re-checked against the inviter's current rights when accepted. Scopes (`own`, `branch`) are stored but enforced in P1-LN06/P1-LN13.

### Enforcement (P1-LN06)
Every route declares exactly one access rule: `@Public()`, `@AuthenticatedOnly()` (concerns only the signed-in user) or `@RequirePermission(PERMISSIONS.X)`. The check runs inside the request's tenant transaction before the handler and reads current roles (no cache), and services check again. A route with no rule, or two, fails the route-inventory test. The matrix test sends every protected route as each of the nine system roles and an anonymous caller and requires 403/401 exactly where the role lacks the permission. `GET /api/v1/permissions/mine` returns effective permissions with scope. Scope evaluation (`own`, `branch`, `organization`) is a tested pure function; branch data arrives with P1-LN13, so every grant is organisation-wide for now. Denials are logged (no audit rows until P1-LN10).

## 5. Audit
- `audit_events` append-only: actor type (user, system, automation, ai_approved), actor id, entity, action, before/after, request id, IP, user agent.
- Ledger and stock tables carry `created_by`, `origin`, `request_id`; automation runs have `rule_run_id` and the authorising user/rule owner.
- Field encryption: sensitive fields (supplier bank details) are encrypted in the application with AES-256-GCM (`FieldCipher`). Keys come from `FIELD_ENCRYPTION_KEYS` (`id:base64`, first key encrypts, all decrypt; generate with `openssl rand -base64 32`), live only in the platform secret store, and are required in production. Ciphertext is bound to organisation and record. To rotate: add a new key first in the list, deploy, re-encrypt rows where `needsRotation` is true (job pending), then drop the old key. Losing every key makes the encrypted fields unrecoverable.
- Audit rows cannot be updated or deleted by the application role, nor by any role (trigger). Rows are written in the same transaction as the change; permission denials are written in their own. Origin (request id, IP, user agent) comes from the request context. Keys named like password/token/secret/hash are never stored. `audit.read` (Owner, Admin) gates the query API. Auth events (login, password change) are still structured log lines.

## 6. Data protection
- TLS everywhere; HSTS.
- Encryption at rest via the database/storage provider; application-level encryption for integration credentials (envelope encryption with a key from the secret manager).
- PII minimisation in logs; redaction library for structured logs.
- Backups encrypted; restore access limited and audited.
- Data export/deletion procedures to support data-protection obligations (Malawi's data protection regime to be confirmed with counsel before launch).

## 7. Application security checklist (enforced in CI/review)
Input validation with Zod on every boundary; parameterised queries only (Kysely); output encoding in the web client; no `dangerouslySetInnerHTML` without review; file-upload type/size limits and malware scanning hook; SSRF protection on outbound webhooks; rate limiting; secure headers (CSP, X-Content-Type-Options, frame-ancestors); dependency audit and lockfile review; secret scanning; least-privilege DB roles.

## 8. Secrets
Environment variables injected by the host secret store; `.env.example` contains names only. Boot fails if required secrets are missing. Rotation procedure documented in the deployment guide.

## 9. Threat model (initial)

| Threat | Mitigation |
|---|---|
| Tenant A reads Tenant B | RLS forced, composite FKs, 404 semantics, tenant isolation test suite (P1-LN16) |
| Privilege escalation by editing request IDs | permission + scope checks in services; ids validated against tenant context |
| Replay / double submit of payments | idempotency keys + unique posting constraints |
| Ledger tampering | immutability triggers, reversal-only corrections, audit |
| Insider fraud (cash/stock) | approvals, variance alerts, anomaly detection, separation of duties |
| Stolen session | short sliding expiry, rotation, revocation, MFA (Phase 5) |
| Malicious import file | size/type limits, parsing in worker, row-level validation, no formula execution |
| Prompt injection via data fields (AI) | AI acts through typed, permission-checked tools; no execution authority (ADR-0009) |
| Webhook forgery | HMAC signatures with timestamp window |

## 10. Backup and recovery
See `DEPLOYMENT_GUIDE.md`: PITR, tested restores, RPO ≤ 15 min, RTO ≤ 4 h targets (to be confirmed by the owner).

## 11. Compliance note
Payroll, tax and data-protection rules are configuration plus professional verification; none is asserted as compliant by this document.
