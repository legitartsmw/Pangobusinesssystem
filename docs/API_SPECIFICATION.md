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

## 7. Authorisation

Each endpoint declares a required permission code (e.g. `sales.complete`, `inventory.adjust.approve`). The check runs in the application layer, not only the controller, so background jobs and AI tools hit the same enforcement.

## 8. Webhooks (Phase 5)

Outbox events delivered as signed POSTs (HMAC-SHA256 header with timestamp, replay window), retries with backoff, delivery log visible to the tenant.

## 9. Documentation

OpenAPI is generated in CI from contracts, published at `/api/v1/openapi.json`, and diffed on every pull request to detect breaking changes.
