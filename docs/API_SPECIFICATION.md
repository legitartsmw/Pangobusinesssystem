# API Specification (conventions)

Initial conventions for Phase 0. Concrete endpoint contracts are defined per leaf node in `packages/contracts` (Zod) and an OpenAPI 3.1 document is generated from them.

## 1. Basics

- Base path: `/api/v1`. JSON only (`application/json`). UTF-8.
- Resource-oriented URLs, plural nouns, kebab-case: `/api/v1/purchase-orders/{id}`.
- Tenant is derived from the session or API key. **Organisation id never appears as a client-trusted parameter.**
- IDs are UUID strings. Timestamps are ISO 8601 UTC. Dates (no time) are `YYYY-MM-DD`.
- Money: `{ "amount": "125000", "currency": "MWK" }` where `amount` is an integer string in minor units. Quantities are decimal strings.
- Versioning: URL major version; additive changes only within a version; deprecations announced with `Deprecation` and `Sunset` headers.

## 2. Methods

| Method | Use |
|---|---|
| GET | read; never mutates |
| POST | create, and domain commands as sub-resources: `POST /sales/{id}/complete`, `POST /invoices/{id}/payments`, `POST /journal-entries/{id}/reverse` |
| PATCH | partial update of mutable master data (with `If-Match: <version>`) |
| DELETE | archive master data only; never for posted/transactional/ledger records |

Business operations are explicit commands, not generic status edits.

## 3. Idempotency and concurrency

- All non-GET requests accept `Idempotency-Key` (UUID). Required for money/stock-affecting commands (endpoints opt in with `@Idempotent()`; a missing key is `400 validation_failed` with detail code `idempotency_key_required`, a malformed one `idempotency_key_invalid`). Same key + same request → the stored response, with the header `Idempotent-Replayed: true`; same key + different request (method, URL, canonical body) → `409 idempotency_key_reuse`.
  - Keys are scoped per organisation and per endpoint (`METHOD /route/:template`); the same UUID on another endpoint is independent. Unauthenticated endpoints use a shared public scope until P1-LN04.
  - Only successful (2xx) responses are stored, and the stored response commits atomically with the business effect. A failed command leaves no trace, so the client may retry with the same key.
  - A duplicate that arrives while the original is still running waits for it (up to 10 s) and then replays; if the original is still running after that, `409 conflict` "still being processed" is returned and the client retries.
  - Records expire after 24 h; after that the key can be reused.
- Mutable resources return `version`; updates send `If-Match`. Mismatch → `412 version_conflict`.

## 4. Pagination, filtering, sorting

- Cursor pagination: `?limit=50&cursor=...` → `{ "data": [...], "page": { "nextCursor": "...", "limit": 50 } }`. Max limit 200.
- Filters: `?filter[status]=open&filter[createdFrom]=2026-01-01`. Sort: `?sort=-createdAt`.
- Search: `?q=` for text search where supported.

## 5. Response envelope

Success:
```json
{ "data": { }, "meta": { "requestId": "req_01..." } }
```
Error (all errors, from the central exception filter):
```json
{
  "error": {
    "code": "validation_failed",
    "message": "One or more fields are invalid.",
    "details": [{ "path": "lines[0].quantity", "code": "too_small", "message": "Must be greater than 0" }],
    "requestId": "req_01..."
  }
}
```

| HTTP | Typical `code` |
|---|---|
| 400 | `validation_failed`, `malformed_request` |
| 401 | `unauthenticated`, `session_expired` |
| 403 | `forbidden`, `module_not_enabled`, `branch_scope_violation` |
| 404 | `not_found` (also returned for other tenants' ids — no existence leak) |
| 409 | `conflict`, `idempotency_key_reuse`, `insufficient_stock`, `period_closed`, `already_posted` |
| 412 | `version_conflict` |
| 422 | `business_rule_violation` (with specific `details[].code`) |
| 429 | `rate_limited` |
| 500 | `internal_error` (no internals leaked; logged with `requestId`) |

### Request ids and framework errors (as implemented in P1-LN11)
- Every response carries `x-request-id`. A caller may supply one (8-64 characters of `A-Z a-z 0-9 . _ -`); anything else is replaced with `req_<32 hex>`. The same value appears in `error.requestId` and in every server log line for that request.
- Transport-level client errors that have no dedicated code (unsupported media type 415, body too large 413, method not allowed 405, invalid JSON 400) are returned as **400 `malformed_request`** with a fixed message. Parser or framework messages are never echoed.
- Unhandled exceptions return **500 `internal_error`** with a generic message; the detail (redacted) goes to the server log only.

## 6. Authentication

Cookie session for the web app (CSRF-protected); `Authorization: Bearer sme_live_...` API keys for integrations (Phase 5), scoped to permissions and hashed at rest.

**Default-deny.** Every route requires a live session unless it is explicitly `@Public()`. The reviewed public set is `GET /health`, `GET /ready` and `POST /api/v1/auth/login`; an integration test enumerates all registered routes and fails if another becomes reachable without a session.

| Endpoint | Purpose | Notes |
|---|---|---|
| `POST /api/v1/auth/login` | `{email, password}` → session | Sets cookie `sme_session` (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` in production); returns `{user, activeOrganizationId, csrfToken, expiresAt}`. Unknown account, wrong password and disabled account all return the same `401 unauthenticated` "Invalid email or password." `429 rate_limited` + `Retry-After` when throttled. |
| `GET /api/v1/auth/me` | Current session | Also the way a reloaded SPA recovers its `csrfToken`. |
| `POST /api/v1/auth/logout` | End this session | `204`; session revoked server-side. |
| `POST /api/v1/auth/logout-all` | End every session of the user | `204`. |
| `POST /api/v1/auth/password/change` | `{currentPassword, newPassword}` | Revokes **all** sessions, issues a fresh cookie and CSRF token. Wrong current password → `400` field error (and counts toward throttling). |

- **CSRF:** every `POST/PUT/PATCH/DELETE` with a session must send the session's token in the `x-csrf-token` header, otherwise `403 forbidden`. In addition, any state-changing request carrying a browser `Origin` header must come from `APP_ORIGINS` (this also blocks login CSRF).
- **Sessions:** server-side; the cookie holds an opaque 256-bit token and only its SHA-256 is stored. Idle (sliding) expiry 8 h and absolute expiry 7 days by default (`SESSION_IDLE_MINUTES`, `SESSION_ABSOLUTE_MINUTES`); an expired session answers `401 session_expired` and the cookie is cleared.
- **Throttling:** 5 failed attempts per account or 20 per IP within 15 minutes block further attempts (even with the right password) until enough failures age out. Unknown accounts are throttled identically. Blocked attempts are not recorded, so hammering cannot extend a block.
- **Password policy:** 12–128 characters, not built from the e-mail address, not a single repeated character, not in the breached/common list (pluggable hook).

### Current organisation (P1-LN04)
- `GET /api/v1/organization` returns the session's active organisation with `ETag: "<version>"`. There is no id in the URL; client-supplied organisation headers or body fields are ignored.
- `PATCH /api/v1/organization` requires `If-Match` (missing → 400 `if_match_required`, malformed → `if_match_invalid`, stale → 412) and CSRF. Emits `OrganizationUpdated`. (An RBAC permission is added in P1-LN06.)
- `POST /api/v1/auth/switch-organization` `{ organizationId }` selects the active organisation. Non-member or unknown → 404. Rotates the session cookie and CSRF token. Until memberships exist (P1-LN05) it denies everyone.
- A session with no active organisation gets 403 on tenant endpoints.

### Registration (P1-LN02)
`POST /api/v1/public/organizations` (public, `Idempotency-Key` required, 5 per hour per address in-process) with `{organization, owner: {email, password}, acceptTerms: true}` → `202 {status: "registration_received"}`. The answer is identical when the e-mail already has an account (nothing is created), so addresses cannot be enumerated; the owner signs in, picks the organisation via `GET /auth/organizations`, and switches in. One transaction creates the user, organisation (country/currency defaults from data), nine system roles, Owner membership and `OrganizationRegistered`. E-mail verification is not built yet (no mail system); head-office branch and document sequences wait for P1-LN13 and the sales/finance nodes.

### Users, roles and invitations (P1-LN05)
`id` in `/users` is the membership id. All tenant endpoints check a permission in the service (403 otherwise); other organisations' ids are 404.
- `GET /users` (`users.view`), `POST /users` (`users.invite`; returns the one-time `token` because e-mail delivery is a later node), `PATCH /users/{id}` `{status}` (`users.update`), `PUT /users/{id}/roles` (`users.assign_roles`).
- `GET /branches`, `GET /branches/{id}` (`branches.view`; branch-scoped callers see only assigned branches, others 404), `POST /branches`, `PATCH /branches/{id}` (`isHeadOffice:true` moves the flag), `POST /branches/{id}/archive` (`branches.manage`; 422 for head office or branches with active users). `GET/PUT /users/{id}/branches` (`users.view` / `users.assign_roles`).
- `GET /audit-events?entityType=&entityId=&actorId=&limit=&after=` (`audit.read`): newest first, `after` = id of the last row of the previous page; entity types `branch|role|membership|invitation|access`.
- `GET /settings`, `GET /settings/{key}` (`settings.view`), `PUT /settings/{key}` `{value}` (`settings.manage`). `GET /modules`, `PUT /modules/{module}` `{enabled}`. `GET /document-sequences`, `GET/PUT /document-sequences/{docType}` (prefix, template, padding, periodReset, branchScoped). Routes of a switched-off module answer 403 `module_not_enabled`.
- `GET /customers?q=&status=active|archived|all&tag=&limit=&after=` (`customers.view`), `GET /customers/{id}`, `POST /customers`, `PATCH /customers/{id}`, `POST /customers/{id}/archive` (`customers.manage`). Create and update responses carry `warnings` (`possible_duplicate` on email/phone). Duplicate tax id is a 409.
- `GET /suppliers`, `GET /suppliers/{id}` (`suppliers.view`; `bank` is a masked summary, `bankDetails` appears only for `suppliers.bank.read`), `POST /suppliers`, `PATCH /suppliers/{id}`, `POST /suppliers/{id}/archive` (`suppliers.manage`; bank fields also need `suppliers.bank.read`). `POST /parties/{id}/roles` `{role:'customer'|'supplier', ...}` links an existing party as a further role (409 if it already has it).
- `GET /products?q=&status=&kind=&categoryId=&limit=&after=`, `GET /products/lookup?barcode=` (active only, 404 otherwise), `GET /products/{id}` (`products.view`); `POST /products`, `PATCH /products/{id}`, `POST /products/{id}/archive` (`products.manage`). `GET/POST /categories`, `PATCH /categories/{id}` (tree). `GET/POST /units`, `GET/POST /units/conversions`, `GET /units/convert?from=&to=&quantity=` (exact decimals).
- Chart of accounts (module `accounting` must be on): `GET /accounts?type=&status=&q=`, `GET /accounts/{id}` (`accounting.view`); `POST /accounts`, `PATCH /accounts/{id}`, `POST /accounts/{id}/archive` (`accounting.accounts.manage`). `GET /account-roles` (roles with their mappings); `PUT /account-roles/{role}` `{accountId, branchId?, categoryId?}`; `DELETE /account-roles/{role}?branchId=&categoryId=`. `GET /chart-templates`; `POST /chart-templates/{template}/apply` (empty chart only).
- Fiscal periods (module `accounting`): `GET /fiscal-years` (years with periods), `GET /fiscal-periods?date=` (`accounting.view`); `POST /fiscal-years` `{startDate: first of a month, name?}`, `POST /fiscal-periods/{id}/close`, `POST /fiscal-periods/{id}/lock` (`accounting.periods.manage`); `POST /fiscal-periods/{id}/reopen` `{reason}` (`accounting.periods.reopen`). Errors: `earlier_period_open`, `later_period_closed`, `period_not_closed`, `period_locked`, `year_not_contiguous`.
- Payment methods (module `accounting`): `GET /payment-methods?kind=&branchId=&status=` (`accounting.view`); `POST /payment-methods` `{code, name, kind, accountId, branchId?, givesChange?}`, `PATCH /payment-methods/{id}` `{name, accountId, branchId, givesChange}`, `POST /payment-methods/{id}/archive` (`accounting.accounts.manage`). Errors: `not_asset`, `not_postable`, `account_archived`, `method_archived`, `not_cash`.
- Tax (module `accounting`): `GET /tax-rates`, `GET /tax-rules` (`accounting.view`); `POST /tax-rates` `{code, name, kind?, rateBps}`, `PATCH /tax-rates/{id}` `{name}`, `POST /tax-rates/{id}/archive`, `POST /tax-rules` `{taxClass|null, taxRateId, effectiveFrom, effectiveTo?}`, `POST /tax-rules/{id}/end` `{effectiveTo}` (`accounting.tax.manage`); `POST /tax/calculate` `{date, lines[{amount, taxClass?, pricing: exclusive|inclusive}]}` (preview, writes nothing). Errors: `tax_rule_missing`, `has_live_rules`, `rate_archived`, `cannot_extend`, `bad_range`.
- Ledger (module `accounting`): `GET /journal-entries?from=&to=&accountId=&sourceType=&sourceId=&limit=&after=`, `GET /journal-entries/{id}`, `GET /trial-balance?asOf=` (`accounting.view`); `POST /journal-entries` `{date, description, lines[{accountId, debit|credit (minor units), branchId?, partyId?, memo?}]}`, `POST /journal-entries/{id}/reverse` `{reason, date?}` (`accounting.post`). Errors: `journal_unbalanced`, `line_one_sided`, `account_not_postable`, `account_archived`, `period_not_open`, `no_fiscal_period`, `cannot_reverse_reversal`, `reversal_before_original`. There is no update or delete.
- `GET /roles` (`roles.view`), `POST /roles`, `PATCH /roles/{id}`, `PUT /roles/{id}/permissions` (`roles.manage`), `GET /permissions` (`roles.view`).
- `GET /invitations` (`users.view`), `DELETE /invitations/{id}` (`users.invite`).
- `POST /invitations/accept-new` is public: `{token, password}` creates the account and membership; the organisation comes from the token. `POST /invitations/accept` `{token}` is for a signed-in user whose e-mail matches. Invalid, expired, used and revoked tokens give the same 404.
- `GET /auth/organizations` lists the organisations the user can switch into.
- `GET /organization` needs `org.view`; `PATCH /organization` needs `org.update`.

## 7. Authorisation

Each endpoint declares a required permission code (e.g. `sales.complete`, `inventory.adjust.approve`). The check runs in the application layer, not only the controller, so background jobs and AI tools hit the same enforcement.

## 8. Webhooks (Phase 5)

Outbox events delivered as signed POSTs (HMAC-SHA256 header with timestamp, replay window), retries with backoff, delivery log visible to the tenant.

## 9. Documentation

OpenAPI is generated in CI from contracts, published at `/api/v1/openapi.json`, and diffed on every pull request to detect breaking changes.
