# Phase 0 and Phase 1 Leaf-Node Specifications

Each card follows the 16-field template from the master prompt. Execution order is by dependency (see `docs/LEAF_NODE_REGISTER.md`), not by numeric ID. Test names use the convention `<node>/<case>`.

Common to every node (not repeated): tenant isolation test, permission-denied test, audit and event emission verified, documentation updated in the same change.

---

## Phase 0 summary
Nodes P0-LN01–P0-LN09 are the documents in this repository (architecture, ADRs, database, domain, events, API, security, testing, deployment, roadmap, register). Their acceptance criterion is review. **P0-LN10 (human review and sign-off)** records decisions on the open items listed in `docs/DEVELOPMENT_ROADMAP.md` section 6.

---

## P1-LN00 Repository scaffold and tooling
1. **ID:** P1-LN00
2. **Name:** Repository scaffold and tooling
3. **Objective:** pnpm monorepo per ADR-0011, strict TypeScript, ESLint boundary rules, Prettier, Vitest, Docker Compose PostgreSQL 16, GitHub Actions CI, `.env.example`, empty `apps/api`, `apps/web`, `packages/*` that build and test green.
4. **Business justification:** everything later depends on a reproducible build that enforces architecture rules automatically.
5. **Dependencies:** P0-LN10.
6. **Database changes:** none (compose file only; migration runner arrives in P1-LN11).
7. **Backend:** NestJS/Fastify bootstrap with `/health` and `/ready`.
8. **Frontend:** Vite React placeholder page.
9. **API contracts:** `GET /health` → `{status:"ok"}`; `GET /ready` checks DB connectivity.
10. **Domain events:** none.
11. **Security:** secret scanning in CI, `.gitignore` for env files, dependency audit step.
12. **Validation rules:** env validation schema fails boot on missing variables.
13. **Unit tests:** env schema; health controller.
14. **Integration tests:** API boots against PostgreSQL given by `TEST_DATABASE_URL` (service container in CI; see ADR-0002 implementation notes); `/ready` returns 503 when the DB is unreachable; CI fails if `TEST_DATABASE_URL` is unset.
15. **Acceptance criteria:** `pnpm install && pnpm lint && pnpm typecheck && pnpm test && pnpm build` green locally and in CI; an import of another module's internal file fails lint; README quick start works from a clean clone.
16. **Documentation:** README quick start, DEPLOYMENT_GUIDE local section confirmed.

## P1-LN11 Platform kernel
1. P1-LN11 2. Platform kernel
3. **Objective:** `packages/kernel`: validated config, structured logger with redaction, `Money` (bigint minor units), id generator (UUIDv7), `Clock`, `Result` helpers, domain error types, central exception filter producing the standard error envelope, Zod validation pipe, request-id middleware, SQL migration runner and base migration (extensions, `app_user` role). *As built (2026-11-14): the runner lives in `apps/api/src/database` (not in the kernel) so the kernel stays free of database dependencies; `@sme/kernel` holds the framework-free primitives and the Nest-specific filter, pipe and request-id wiring live in `apps/api/src/http`.*
4. **Justification:** ADR-0006 and API conventions must exist once, not be re-invented per module.
5. **Dependencies:** P1-LN00.
6. **DB:** migration `0001_baseline`: extensions `pgcrypto`, `pg_trgm`; role `app_user` (NOLOGIN, NOSUPERUSER, NOBYPASSRLS); default privileges for later tables; `schema_migrations` bookkeeping table created by the runner. *As built: there is no `migrator` role object. "Migrator" is whichever privileged login runs `pnpm db:migrate` (`DATABASE_MIGRATOR_URL`); operators grant `app_user` to the application's login role (see DEPLOYMENT_GUIDE).*
7. **Backend:** kernel package, filters, pipes, logging module.
8. **Frontend:** shared contracts package consumed by web (error type).
9. **API:** error envelope per API_SPECIFICATION §5.
10. **Events:** none.
11. **Security:** log redaction list (password, token, authorization, cookies); no stack traces in responses.
12. **Validation:** Money rejects floats, NaN, overflow; currency exponent from table.
13. **Unit tests:** Money add/subtract/allocate (no lost minor unit), rounding modes, id ordering, redaction, error mapping for every domain error.
14. **Integration tests:** migration runner idempotent; app role cannot BYPASSRLS.
15. **Acceptance:** all errors return envelope with `requestId`; Money property tests (allocation always sums to total) pass; migrations apply to an empty DB and re-run safely.
16. **Docs:** API_SPECIFICATION error codes, DATABASE_DESIGN conventions confirmed.

## P1-LN12 Outbox, idempotency and event primitives
1. P1-LN12 2. Outbox, idempotency and event primitives
3. **Objective:** `outbox_events`, `processed_events`, `idempotency_keys`; `OutboxWriter` usable inside any transaction; relay worker (plain `SKIP LOCKED` polling loop; pg-boss deferred, see ADR-0002 P1-LN12 notes) with retry, backoff and dead-letter; `IdempotencyInterceptor`; in-process subscriber registry; `EventEnvelope` type in contracts.
4. **Justification:** prerequisite for safe automation and for never double-processing (ADR-0004).
5. **Dependencies:** P1-LN11.
6. **DB:** migrations for the three tables, indexes on `(status, available_at)`, unique `(consumer, event_id)`, unique `(organization_id, key, endpoint)`. RLS added when P1-LN04 lands (tables created tenant-aware now).
7. **Backend:** kernel outbox module, relay worker command, idempotency interceptor.
8. **Frontend:** none (ops screen later).
9. **API:** `Idempotency-Key` header semantics; `409 idempotency_key_reuse`.
10. **Events:** envelope defined; no business events yet.
11. **Security:** event payload schema forbids secrets; dead-letter view requires `platform.ops` permission.
12. **Validation:** key is UUID; request hash computed over canonical body.
13. **Unit tests:** backoff schedule; canonical hashing; envelope schema.
14. **Integration tests:** event written in a transaction that rolls back is not delivered; two relays never deliver the same row concurrently; consumer handling the same event twice applies effect once; same idempotency key returns stored response; different body with same key rejected; poison event reaches dead letter after N attempts and can be replayed.
15. **Acceptance:** all above tests pass; 1,000 events drain in order per aggregate with two workers running.
16. **Docs:** EVENT_CATALOGUE consumer contract confirmed; runbook stub "replay dead letters".

## P1-LN01 Organisation data model
1. P1-LN01 2. Organisation data model
3. **Objective:** `organizations` table and domain model with country, legal name, functional currency, timezone, fiscal-year start, status; `currencies` and `countries` reference tables (MWK seeded, others addable).
4. **Justification:** root of tenancy and of country/currency configurability without hardcoding Malawi.
5. **Dependencies:** P1-LN11.
6. **DB:** `organizations`, `currencies` (code, name, minor_unit_exponent), `countries`; seed MWK, USD, ZAR, ZMW, TZS, plus Malawi country record.
7. **Backend:** organisation repository and domain entity (no public create endpoint yet).
8. **Frontend:** none.
9. **API:** `GET /organization` (current tenant), `PATCH /organization` (settings subset). **Deferred to P1-LN04:** both need the authenticated tenant context, and the organisation id must never come from a client-supplied header or body. P1-LN01 delivers the service they will call (`OrganizationService.get` / `updateSettings` with the `If-Match` version check) and the wire schemas (`OrganizationDto`, `OrganizationSettingsPatch`).
10. **Events:** `OrganizationUpdated` (payload: the settings that changed, `{from, to}`).
11. **Security:** `organization.manage` permission for PATCH (wired when P1-LN06 lands).
12. **Validation:** currency must exist; timezone is a valid IANA zone; fiscal-year start month 1–12; legal name 2–200 chars.
13. **Unit:** entity invariants. 14. **Integration:** migration + seed; the service rejects a stale version (the HTTP `If-Match` mapping is tested in P1-LN04).
15. **Acceptance:** organisation can be created via service with MWK and `Africa/Blantyre`; invalid currency rejected; no Malawi-specific rule appears in code (grep check).
16. **Docs:** DATABASE_DESIGN organisation section.
    **Decisions recorded:** country and functional currency are immutable after creation (database trigger), because every posted amount depends on them; the PATCH settings subset is name, legal name, time zone and fiscal-year start month; reference data is read-only for the application role and changes through migrations; organisations are never deleted.

## P1-LN03 Authentication foundation
1. P1-LN03 2. Authentication foundation
3. **Objective:** `users`, `sessions`; Argon2id hashing; login, logout, logout-everywhere, change password; session cookie handling; CSRF protection; login throttling; password policy; audit hooks (events emitted to log until P1-LN10).
4. **Justification:** secure access is a prerequisite for every feature; first-party auth avoids provider lock-in (ADR-0008).
5. **Dependencies:** P1-LN11.
6. **DB:** `users` (global), `sessions` (token hash, user_id, active_org_id nullable, expires_at, absolute_expires_at, revoked_at, ip, user_agent), `login_attempts`.
7. **Backend:** AuthModule, session guard, CSRF guard, password hasher port.
8. **Frontend:** (UI in P1-LN15).
9. **API:** `POST /auth/login`, `POST /auth/logout`, `POST /auth/logout-all`, `POST /auth/password/change`, `GET /auth/me`.
10. **Events:** `UserLoggedIn`, `UserLoginFailed`, `PasswordChanged` (audit-bound).
11. **Security:** uniform login error; throttle per account and IP; token stored hashed; cookie flags; session rotation on password change; constant-time comparison.
12. **Validation:** email normalised and validated; password ≥ 12 chars with breached-password check hook.
13. **Unit:** hasher parameters, throttle policy, token generation entropy. 14. **Integration:** login/logout flows; expired and revoked sessions rejected; CSRF missing → 403; throttle triggers 429 after threshold; password change revokes other sessions.
15. **Acceptance:** all above pass; no endpoint except login/registration is reachable unauthenticated (route inventory test).
16. **Docs:** SECURITY_MODEL §2 confirmed.
    **Decisions recorded:** routes are protected by default (a `@Public()` opt-out, enforced by a route-inventory test) instead of opting in to a guard; the CSRF token is per session and returned by login and `GET /auth/me`; an `Origin` allow-list also protects the unauthenticated login; password change revokes *all* sessions including the caller's and issues a new one; throttling counts failures only and does not record blocked attempts. `@node-rs/argon2` (prebuilt binaries, no compiler) is used because Node 22 has no built-in Argon2; `@fastify/cookie` handles cookies. There is no registration endpoint: users are created through `AuthService.createUser` (P1-LN02 exposes it).

## P1-LN04 Tenant isolation
1. P1-LN04 2. Tenant isolation: RLS and middleware
3. **Objective:** tenant context middleware; per-request transaction wrapper setting `app.org_id`, `app.user_id`, `app.request_id`; RLS policies on every tenant table created so far (including outbox/idempotency); composite FK helper; CI check that fails if a tenant table lacks forced RLS; `TenantContext` required by repositories.
4. **Justification:** the single most important acceptance criterion: organisations cannot see each other's data.
5. **Dependencies:** P1-LN01, P1-LN03.
6. **DB:** policies and `FORCE ROW LEVEL SECURITY`; `memberships` skeleton comes in P1-LN05; helper SQL function `current_org_id()`.
7. **Backend:** `TenantContextMiddleware`, `TransactionalRequestInterceptor`, repository base class.
8. **Frontend:** none.
9. **API:** `GET /organization` and `PATCH /organization` (moved here from P1-LN01; `If-Match` → `OrganizationService.updateSettings`, 412 `version_conflict` on mismatch); `GET /auth/me` returns active organisation; `POST /auth/switch-organization` (validates membership once P1-LN05 exists).
10. **Events:** none.
11. **Security:** org id never read from body/query/headers supplied by client; cross-tenant ids return 404; app role has no BYPASSRLS; `SET LOCAL` only (pool-safe).
12. **Validation:** missing tenant context aborts the request with 500-class internal error that is logged (fail closed).
13. **Unit:** context builder; policy-check script parser. 14. **Integration:** two organisations, same IDs probed via API and raw SQL as `app_user`: zero rows visible/writable across tenants; forgetting `SET LOCAL` returns zero rows; pooled connection reuse does not leak context.
15. **Acceptance:** isolation suite passes for every existing table; CI policy check demonstrably fails on a table without RLS.
    **Carry-overs from P1-LN03:** (d) set `sessions.active_org_id` and `app.user_id` from the session; (e) allow-list the global tables `users`, `sessions`, `login_attempts` in the RLS policy check; (f) the session guard currently authenticates outside any transaction; the tenant wrapper must begin its transaction after the guard and set the context from `request.auth`.
    **Carry-overs from P1-LN12:** (a) `outbox_events`, `outbox_sequences`, `processed_events`, `idempotency_keys` get RLS, but the relay is cross-tenant by nature: it needs a dedicated role or policy (e.g. a `relay` role with a narrowly scoped bypass for those four tables only) and handlers must then run with the event's organisation set via `SET LOCAL app.org_id`; (b) replace the default `IDEMPOTENCY_SCOPE` resolver (nil UUID) with the authenticated organisation; unauthenticated endpoints keep the public scope; (c) `idempotency_keys` and `outbox_*` writes happen inside the per-request transaction, so confirm the tenant wrapper and `IdempotencyInterceptor` share one transaction (they do via `DatabaseService.transaction()` joining the ambient one).
16. **Docs:** ADR-0003 status update, SECURITY_MODEL §3.

## P1-LN10 Audit event recording
1. P1-LN10 2. Audit event recording
3. **Objective:** append-only `audit_events`; `AuditService.record()` called by use cases; decorators for standard CRUD auditing; before/after diff with field redaction; query API for authorised users.
4. **Justification:** traceability of every change is a stated acceptance requirement.
5. **Dependencies:** P1-LN04.
6. **DB:** `audit_events` + triggers rejecting UPDATE/DELETE; indexes by entity and by actor/time; RLS.
7. **Backend:** AuditModule, diff utility, redaction rules.
8. **Frontend:** (history panel in later nodes).
9. **API:** `GET /audit-events?filter[entityType]=&filter[entityId]=` (permission `audit.read`).
10. **Events:** none.
11. **Security:** cannot update/delete even as app role; sensitive fields (password hashes, tokens) never stored.
12. **Validation:** action from a closed list; entity type registered.
13. **Unit:** diff and redaction. 14. **Integration:** change on a record produces audit row in the same transaction; rollback removes it; UPDATE/DELETE on audit table fails; cross-tenant read denied.
15. **Acceptance:** a configured entity update records actor, origin, request id, before/after.
16. **Docs:** SECURITY_MODEL §5, API docs for the audit endpoint.

## P1-LN05 Memberships and roles
1. P1-LN05 2. Memberships and roles
3. **Objective:** memberships linking users to organisations; roles, permission catalogue, role-permission and membership-role assignments; seeded system roles (Owner, Admin, Accountant, Sales, Cashier, Storekeeper, Procurement, HR, Viewer); custom roles; user invitation and activation flow.
4. **Justification:** governance and separation of duties.
5. **Dependencies:** P1-LN04.
6. **DB:** `memberships`, `roles`, `permissions`, `role_permissions`, `membership_roles`, `membership_branches` (FK added with P1-LN13), `invitations`.
7. **Backend:** IdentityAccess module services.
8. **Frontend:** (screens in P1-LN15 scope: users and roles pages minimal).
9. **API:** `GET/POST /users` (invite), `PATCH /users/{id}`, `GET/POST/PATCH /roles`, `PUT /roles/{id}/permissions`, `PUT /users/{id}/roles`.
10. **Events:** `UserInvited`, `UserActivated`, `RoleChanged`.
11. **Security:** cannot remove the last Owner; cannot grant permissions you do not hold; invitations are single-use, expiring, hashed tokens.
12. **Validation:** role names unique per org; permission codes must exist in the catalogue.
13. **Unit:** privilege-escalation rules. 14. **Integration:** invitation flow; last-owner protection; role edits take effect on next request; cross-org role id → 404.
15. **Acceptance:** system roles seeded for a new org with documented permission sets; custom role works end to end.
16. **Docs:** permission catalogue table in SECURITY_MODEL.

## P1-LN06 Permission enforcement
1. P1-LN06 2. Permission enforcement
3. **Objective:** `@RequirePermission('code')` guard plus service-level `authorize(ctx, permission, scope)`; scope evaluation (own/branch/organisation); permission matrix test harness that enumerates every route.
4. **Justification:** permissions enforced on the backend is a Phase 1 acceptance requirement.
5. **Dependencies:** P1-LN05, P1-LN10.
6. **DB:** none (uses P1-LN05 tables); permission cache keyed by session version.
7. **Backend:** guard, authorizer, route registry, denied-access audit.
8. **Frontend:** `usePermission` hook (UI hint only; backend is authoritative).
9. **API:** `GET /auth/permissions` returns effective permissions and scopes.
10. **Events:** none (denials audited).
11. **Security:** default deny — a route without a declared permission fails the build/route inventory test; denial responses reveal nothing.
12. **Validation:** permission codes typed constants.
13. **Unit:** scope evaluation truth tables. 14. **Integration:** matrix test (roles × endpoints) auto-generated; direct service call without authorisation context rejected; branch-scoped user cannot read another branch's records.
15. **Acceptance:** route inventory shows 100% of routes declare a permission or are explicitly public; matrix green.
16. **Docs:** permission catalogue updated.

## P1-LN02 Organisation registration API
1. P1-LN02 2. Organisation registration API
3. **Objective:** public endpoint to register an organisation and its owner in one transaction: create org, head-office branch placeholder, owner user/membership with Owner role, seed system roles, default settings, document sequences placeholders; email verification token.
4. **Justification:** self-service onboarding of SMEs.
5. **Dependencies:** P1-LN01, P1-LN03, P1-LN05, P1-LN12.
6. **DB:** none new beyond prior nodes; registration uses the migrator-privileged service path for bootstrap inside a controlled transaction.
7. **Backend:** RegistrationService, bootstrap seeding.
8. **Frontend:** registration form (P1-LN15).
9. **API:** `POST /public/organizations` (Idempotency-Key required) → org id, verification pending.
10. **Events:** `OrganizationRegistered`.
11. **Security:** rate limited and bot-protection hook; email enumeration safe; org slug collisions handled; no partial state on failure.
12. **Validation:** org name, country, currency, owner email, password policy; terms accepted flag.
13. **Unit:** seeding plan. 14. **Integration:** full registration creates exactly the expected rows; retry with same key returns same result; failure mid-way leaves nothing; two registrations are isolated.
15. **Acceptance:** after registration the owner can log in and read only their organisation; defaults match Malawi configuration via data, not code.
16. **Docs:** API spec; runbook "onboard a tenant".

## P1-LN13 Branch management
1. P1-LN13 2. Branch management
3. **Objective:** branches CRUD (archive), head-office flag, assignment of users to branches, branch scope in `TenantContext`.
4. **Justification:** organisation and branch boundaries are a security requirement and a prerequisite for stock locations.
5. **Dependencies:** P1-LN06.
6. **DB:** `branches`; FK from `membership_branches`; RLS plus branch-scope policies on sensitive tables.
7. **Backend:** BranchService; scope resolver.
8. **Frontend:** branch list and form.
9. **API:** `GET/POST/PATCH /branches`, `POST /branches/{id}/archive`.
10. **Events:** `BranchCreated`, `BranchArchived`.
11. **Security:** `branches.manage`; users restricted to assigned branches.
12. **Validation:** unique code per org; exactly one head office; cannot archive a branch with active users until reassigned.
13. **Unit:** invariants. 14. **Integration:** branch-scoped user sees only assigned branches; archive rules.
15. **Acceptance:** scope enforced on list and read; audit trail present.
16. **Docs:** DATABASE_DESIGN, permission catalogue.

## P1-LN14 Settings and document numbering
1. P1-LN14 2. Settings and document numbering
3. **Objective:** typed organisation settings registry (number formats, date format, default tax class placeholder, approval thresholds placeholder, notification preferences), module activation flags, document sequences with prefix, padding, period reset, branch scoping, gap-free allocation under row lock.
4. **Justification:** configurability and legal document numbering.
5. **Dependencies:** P1-LN06, P1-LN10.
6. **DB:** `organization_settings`, `organization_modules`, `document_sequences`.
7. **Backend:** SettingsService with schema per key, `SequenceService.next(ctx, docType, branch)`.
8. **Frontend:** settings pages.
9. **API:** `GET/PUT /settings/{key}`, `GET/PUT /modules`, `GET/PUT /document-sequences/{docType}`.
10. **Events:** `SettingChanged`, `ModuleToggled`.
11. **Security:** `settings.manage`; module guard returns `module_not_enabled`.
12. **Validation:** each setting key has a Zod schema; sequence template tokens validated.
13. **Unit:** number formatting, token parser. 14. **Integration:** 50 concurrent allocations yield a gap-free unique series; rollback of the using transaction releases the number for gap-free types; module guard blocks disabled module routes.
15. **Acceptance:** concurrency test green; settings changes audited.
16. **Docs:** settings catalogue.

## P1-LN07 Customers
1. P1-LN07 2. Customers
3. **Objective:** `parties` and `customers` with contact info, tax id, addresses, payment terms, credit limit, status, tags; duplicate detection warning (phone/email/tax id); customer search.
4. **Justification:** shared customer master referenced by CRM, POS, invoicing (no duplicate copies).
5. **Dependencies:** P1-LN06, P1-LN10, P1-LN12.
6. **DB:** `parties`, `customers`, indexes (trigram on name), unique partial indexes for tax id per org.
7. **Backend:** PartyService, CustomerService.
8. **Frontend:** customer list, detail and form.
9. **API:** `GET/POST /customers`, `GET/PATCH /customers/{id}`, `POST /customers/{id}/archive`, `GET /customers?q=`.
10. **Events:** `CustomerCreated`, `CustomerUpdated`, `CustomerArchived`.
11. **Security:** `customers.read/write`; PII not logged.
12. **Validation:** name required; phone normalised to E.164 with country default from org; email format; credit limit ≥ 0 in org currency.
13. **Unit:** phone normalisation, duplicate rules. 14. **Integration:** CRUD, search, archive semantics, duplicate warning, event written, cross-tenant 404.
15. **Acceptance:** record created once is referenceable by id from other modules; changes audited.
16. **Docs:** API and domain model party section.

## P1-LN08 Suppliers
1. P1-LN08 2. Suppliers
3. **Objective:** supplier records on the shared party model (a party can be both customer and supplier), payment terms, bank details (encrypted), lead time, status.
4. **Justification:** procurement and payables foundation.
5. **Dependencies:** P1-LN07.
6. **DB:** `suppliers`; bank details column encrypted with application key.
7. **Backend:** SupplierService.
8. **Frontend:** supplier list/detail/form.
9. **API:** `GET/POST /suppliers`, `GET/PATCH /suppliers/{id}`, archive, `POST /parties/{id}/roles` (link existing party as supplier).
10. **Events:** `SupplierCreated`, `SupplierUpdated`, `SupplierArchived`.
11. **Security:** `suppliers.read/write`; bank fields restricted to `suppliers.bank.read`, masked in logs and audit.
12. **Validation:** as customers plus bank account format per configurable pattern.
13. **Unit:** encryption wrapper, masking. 14. **Integration:** party shared across roles without duplication; bank details not visible to unauthorised role; audit redaction verified.
15. **Acceptance:** one party record serves customer and supplier roles.
16. **Docs:** API and security notes.

## P1-LN09 Product catalogue and units
1. P1-LN09 2. Product catalogue and units
3. **Objective:** units and conversions, categories (tree), products and services with SKU, barcodes (multiple), tax class, stock tracking flags (stock, batch, expiry), default prices, status; search.
4. **Justification:** shared product master for POS, inventory, procurement; supports goods and services.
5. **Dependencies:** P1-LN06, P1-LN10, P1-LN12.
6. **DB:** `units`, `unit_conversions`, `product_categories`, `products`, `product_barcodes` (unique per org), seeds for common units (piece, kg, g, litre, box, dozen).
7. **Backend:** CatalogueService, UnitService.
8. **Frontend:** product list/form, category tree.
9. **API:** `GET/POST /products`, `GET/PATCH /products/{id}`, `POST /products/{id}/archive`, `GET /products/lookup?barcode=`, `/categories`, `/units`.
10. **Events:** `ProductCreated`, `ProductUpdated`, `ProductArchived`.
11. **Security:** `catalogue.read/write`; price edits audited.
12. **Validation:** SKU unique per org; barcode unique; services cannot track stock; unit conversion factors > 0; archived product cannot be sold.
13. **Unit:** conversion maths (decimal exactness). 14. **Integration:** barcode lookup under 50 ms at 100k products; unique constraints; cross-tenant isolation.
15. **Acceptance:** product can be referenced by id from other modules; archived products excluded from selection.
16. **Docs:** API and domain model.

## P1-LN15 Web shell and authentication UI
1. P1-LN15 2. Web shell and authentication UI
3. **Objective:** React PWA shell: registration, login, logout, org switcher, permission-gated navigation, module-gated menus, error boundary, standard list/form components, offline-installable shell (read-only caching), accessible and mobile-first layout.
4. **Justification:** usable product surface for Phase 1 features and base for POS later (ADR-0010).
5. **Dependencies:** P1-LN02, P1-LN03, P1-LN06.
6. **DB:** none.
7. **Backend:** none.
8. **Frontend:** app shell, router, API client with envelope and idempotency handling, TanStack Query setup, design tokens, form components bound to Zod contracts.
9. **API:** consumes existing endpoints.
10. **Events:** none.
11. **Security:** no tokens in localStorage (cookie session); CSP; logout clears caches; CSRF header wiring.
12. **Validation:** shared Zod schemas used in forms.
13. **Unit:** components and hooks. 14. **Integration:** Playwright: register → login → create branch → create customer → logout; permission-gated menu differs by role.
15. **Acceptance:** E2E journey green; Lighthouse PWA installability passes; keyboard navigable.
16. **Docs:** frontend conventions section in README.

## P1-LN16 Phase 1 acceptance suite
1. P1-LN16 2. Phase 1 acceptance suite
3. **Objective:** consolidated automated proof of Phase 1 acceptance requirements: tenant isolation across all endpoints and tables, backend permission enforcement, shared entity referencing, traceability, validation consistency, API security checks.
4. **Justification:** gate to Phase 2; money and stock modules must not be built on unproven foundations.
5. **Dependencies:** P1-LN07, P1-LN08, P1-LN09, P1-LN13, P1-LN14, P1-LN15.
6. **DB:** none.
7. **Backend:** test harness: generated cross-tenant probe per route, permission matrix, route inventory, schema inventory.
8. **Frontend:** E2E smoke.
9. **API:** none.
10. **Events:** verifies event emission for every Phase 1 mutation.
11. **Security:** runs ZAP baseline; dependency audit; header checks.
12. **Validation:** boundary-value tests for all Phase 1 schemas.
13. **Unit:** n/a. 14. **Integration:** as described.
15. **Acceptance:** all four Phase 1 acceptance bullets from the master prompt demonstrated by named tests; zero tables without RLS; zero routes without permission declaration; results recorded in the evidence log.
16. **Docs:** TESTING_STRATEGY results appendix; update register with evidence; Phase 1 completion report.
