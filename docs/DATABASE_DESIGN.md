# Database Design

PostgreSQL 16. Schema changes are SQL migrations only (`db/migrations/NNNN_name.sql`), forward-only with a documented rollback note. Decisions: ADR-0003 (tenancy), ADR-0005 (ledger), ADR-0006 (money), ADR-0007 (inventory).

## 1. Conventions

| Topic | Rule |
|---|---|
| Primary keys | `uuid` (UUIDv7, time-ordered); client-generated allowed for POS-origin records |
| Tenant column | `organization_id uuid NOT NULL` on every tenant table; RLS enabled **and forced** |
| Tenant FKs | composite `(organization_id, id)` references |
| Timestamps | `created_at`, `updated_at timestamptz`; `created_by`, `updated_by` user ids |
| Soft delete | `archived_at` on master data only; transactional and ledger rows are never deleted |
| Money | `bigint` minor units + `currency_code` |
| Quantities | `numeric(18,4)`; unit cost `numeric(19,6)` |
| Status fields | `text` with `CHECK` constraint (enums via check so migrations stay simple) |
| Optimistic locking | `version int` on mutable aggregates |
| Naming | `snake_case`, plural table names, `_id` suffix for FKs |
| Indexing | every FK; `(organization_id, <lookup>)` composite for tenant queries; partial indexes for open items |
| Extensions | `pgcrypto`, `pg_trgm` (search), `btree_gist` where needed |
| Roles | `app_user` (no BYPASSRLS), `migrator`, `readonly_reporting` |

### Migrations and roles (as implemented in P1-LN11)
- Migrations are `db/migrations/NNNN_snake_case.sql`, consecutive from 0001, applied by `pnpm db:migrate` using the privileged `DATABASE_MIGRATOR_URL`. Applied files are checksummed; editing, deleting or reordering an applied migration is an error. Each migration runs in one transaction.
- `app_user` is a NOLOGIN, non-superuser, non-BYPASSRLS role created by `0001_baseline`. Each environment creates a login role and runs `GRANT app_user TO <login>`; the application connects as that login. Default privileges give `app_user` DML (not TRUNCATE, not DDL) on tables created by later migrations; `schema_migrations` is not accessible to it.

Document numbers are issued by `document_sequences` under row lock, per organisation, branch and period (gap-free for legal documents, e.g. invoices; gaps allowed for internal references).

## 2. Entity-relationship diagram (core)

```mermaid
erDiagram
  ORGANIZATIONS ||--o{ BRANCHES : has
  ORGANIZATIONS ||--o{ MEMBERSHIPS : has
  USERS ||--o{ MEMBERSHIPS : joins
  MEMBERSHIPS }o--o{ ROLES : assigned
  ROLES }o--o{ PERMISSIONS : grants
  ORGANIZATIONS ||--o{ PARTIES : owns
  PARTIES ||--o{ CUSTOMERS : "role"
  PARTIES ||--o{ SUPPLIERS : "role"
  ORGANIZATIONS ||--o{ PRODUCTS : catalogues
  PRODUCTS }o--|| UNITS : "base unit"

  PRODUCTS ||--o{ STOCK_MOVEMENTS : moves
  LOCATIONS ||--o{ STOCK_MOVEMENTS : at
  PRODUCTS ||--o{ STOCK_BALANCES : balance
  STOCK_MOVEMENTS }o--o| COST_LAYERS : consumes

  SALES ||--|{ SALE_LINES : contains
  SALES ||--o{ SALE_PAYMENTS : settled_by
  SALE_LINES }o--|| PRODUCTS : sells
  SALES }o--o| CUSTOMERS : for
  SALES }o--|| BRANCHES : at
  SHIFTS ||--o{ SALES : includes

  INVOICES ||--|{ INVOICE_LINES : contains
  INVOICES ||--o{ PAYMENT_ALLOCATIONS : receives
  PAYMENTS ||--o{ PAYMENT_ALLOCATIONS : allocates

  PURCHASE_ORDERS ||--|{ PO_LINES : contains
  PURCHASE_ORDERS ||--o{ GOODS_RECEIVED_NOTES : fulfilled_by
  GOODS_RECEIVED_NOTES ||--|{ GRN_LINES : contains
  SUPPLIER_INVOICES }o--o{ GOODS_RECEIVED_NOTES : matches
  SUPPLIERS ||--o{ PURCHASE_ORDERS : receives

  ACCOUNTS ||--o{ JOURNAL_LINES : posted_to
  JOURNAL_ENTRIES ||--|{ JOURNAL_LINES : contains
  JOURNAL_ENTRIES }o--o| JOURNAL_ENTRIES : reversal_of
  FISCAL_PERIODS ||--o{ JOURNAL_ENTRIES : contains
  ACCOUNT_MAPPINGS }o--|| ACCOUNTS : resolves

  OUTBOX_EVENTS ||--o{ PROCESSED_EVENTS : consumed_by
  AUDIT_EVENTS }o--|| ORGANIZATIONS : within
```

Source documents (sales, GRNs, adjustments, ...) link to their effects by `(source_type, source_id)` on `journal_entries` and `stock_movements`; there are no foreign keys from the ledgers back to modules, preserving module boundaries.

## 3. Platform tables (kernel)

| Table | Purpose | Key constraints |
|---|---|---|
| `outbox_events` | reliable event delivery | `(organization_id, id)` pk; status; attempts; `available_at`; `aggregate_type/id/sequence` |
| `processed_events` | consumer idempotency | unique `(consumer, event_id)` |
| `idempotency_keys` | command replay | unique `(organization_id, key, endpoint)`; request hash; response body/status; expiry |
| `audit_events` | who changed what | append-only (update/delete blocked by trigger); `actor_type`, `actor_id`, `entity_type`, `entity_id`, `action`, `before`, `after` (jsonb), `request_id`, `ip` |
| `reconciliation_issues` | detected inconsistencies | kind, subject, status, detected_at, resolved_by |
| `sessions` | server-side sessions | hashed token; org; expiry; revoked_at |

## 4. Foundation tables (Phase 1)

- `organizations` (id, name, legal_name, country_code → `countries`, functional_currency → `currencies`, timezone, fiscal_year_start_month 1–12, status active/suspended/closed, `version`, timestamps). Tenant root, never deleted. A trigger enforces a valid IANA time zone, immutable id/country/functional currency, and version +1 per update.
- `currencies` (code, name, minor_unit_exponent 0–6, active) and `countries` (code, name, default_currency_code, default_timezone, active): global reference data, read-only for `app_user`; seeded with MWK, USD, ZAR, ZMW, TZS and Malawi; more are added by migration
- `branches` (organization_id, code, name, address, is_head_office, status)
**Tenant table checklist (P1-LN04):** add `organization_id uuid NOT NULL REFERENCES organizations(id)`, then `SELECT enable_tenant_rls('table')` in the same migration; grant `app_user` only what it needs; add the table to the isolation test's covered list. `pnpm db:check-rls` fails CI otherwise. Reference or pre-tenant tables must be allow-listed with a reason in `rls-policy-check.ts`.

- `users` (email unique and always lower-case, password_hash Argon2id, status active/disabled, mfa fields reserved) — global table, **not** tenant-scoped, RLS not applied; exposure limited by service layer; the application role cannot delete users. `sessions` (token_hash, csrf_token, user_id, active_org_id nullable, expiry, absolute expiry, revoked_at/reason, ip, user_agent) and `login_attempts` (hashed account key, ip, succeeded, time) are global too. The CI policy check allow-lists `users`, `sessions`, `login_attempts`, `currencies`, `countries` and `processed_events`.
- `branches` (code unique per org, one head office via partial unique index, status active/archived) and `membership_branches` (migration 0007, both tenant-RLS). No `default_branch_id` on memberships: assignment is many-to-many.
- `audit_events` (migration 0008): append-only (privileges revoked plus trigger), tenant RLS, indexes by entity, actor and time.
- `organization_settings`, `organization_modules`, `document_sequences`, `sequence_counters` (migration 0009; the counter row lock gives gap-free numbers per sequence, branch and period). Settings catalogue: `date_format`, `number_format`, `default_tax_class`, `approval_thresholds`, `notifications`.
- `parties` (shared master: display/legal name, tax id unique per org, email, E.164 phones, addresses jsonb) and `customers` (party role: status, payment terms, credit limit in minor units, tags), migration 0010. Trigram index on party name. `countries.calling_code` added for phone normalisation. A party is a customer at most once; suppliers (P1-LN08) will reference the same party.
- `suppliers` (migration 0011): party role with payment terms, lead time and `bank_details_encrypted` (AES-256-GCM, context `supplier.bank:<org>:<supplier>`), plus readable `bank_name` and `bank_account_last4`.
- Catalogue (migration 0012): `units`, `unit_conversions` (1 from = factor to, factor numeric(18,8) > 0, one row per pair), `product_categories` (tree, name unique per parent), `products` (sku unique per org, kind good/service, tracking flags with CHECKs, prices as minor-unit bigints), `product_barcodes` (unique `(organization_id, barcode)`, the lookup index).
- `memberships` (user_id, organization_id, status active/suspended; `default_branch_id` arrives with branches in P1-LN13). Implemented in migration 0006 with `roles`, `role_permissions` (with `scope`), `membership_roles`, `invitations` (hashed token, `role_ids`) and the global `permissions` catalogue. Three narrow SECURITY DEFINER functions (`user_is_active_member`, `user_active_organizations`, `invitation_organization`) serve the lookups that happen before a tenant is known; they require the migrator to be superuser/BYPASSRLS, as already documented.
- (original design note) memberships (user_id, organization_id, status, default_branch_id)
- `roles` (organization_id, name, is_system), `permissions` (code catalogue), `role_permissions`, `membership_roles`, `membership_branches` (branch scope)
- `parties` (organization_id, display_name, tax_id, phones, email, addresses jsonb), `customers` / `suppliers` (party_id, payment terms, credit limit, status)
- `products` (sku, barcode(s), name, type goods|service, category_id, base_unit_id, tax_class, track_stock, track_batch, track_expiry, status), `product_categories`, `units`, `unit_conversions`, `price_lists` (Phase 2)
- `document_sequences` (organization_id, branch_id, doc_type, prefix, next_number, period_reset, padding)
- `organization_settings` (key/value jsonb with schema-validated keys), `organization_modules` (module, enabled)

## 5. Finance tables (Phase 2)

- `accounts` (migration 0013: code unique case-insensitively, name, type, `normal_side` generated from type, parent_id, is_postable, is_control, status). Roles live in `account_mappings`, not on the account.
- `account_mappings` (migration 0013: role → account per organisation, optionally narrowed to a branch and/or product category; one row per role and scope; most specific wins)
- `fiscal_years`, `fiscal_periods` (migration 0014; status open|closed|locked; exclusion constraints forbid overlapping ranges), `period_reopenings` (append-only: who, when, why). Function `fiscal_period_for(org, date)` returns the open period or raises; the journal trigger (P2-LN03) calls it.
- Payment methods (migration 0017): `payment_methods` (code, kind, `account_id` composite FK to accounts, optional `branch_id`, `gives_change` only for cash).
- Tax (migration 0016): `tax_rates` (code, kind, `rate_bps`; trigger `tax_rate_frozen` blocks changes to code/kind/rate) and `tax_rules` (`tax_class` NULL = default, rate, date range; gist exclusion on (org, class, range)). Rounding: half away from zero, once per line.
- Ledger (migration 0015, see ADR-0005 addendum): `journal_entries` and `journal_lines`; constraints and triggers listed in the migration header. `journal_entries` (entry_no, date, period_id, source_type, source_id, purpose, reversal_of, status posted, origin, created_by) with unique `(organization_id, source_type, source_id, purpose)` where `reversal_of IS NULL`
- `journal_lines` (entry_id, account_id, debit, credit, currency, party_id?, cost_centre_id?, branch_id, memo) with `CHECK (debit >= 0 AND credit >= 0 AND (debit = 0 OR credit = 0))`
- `tax_rates`, `tax_rules`, `cash_bank_accounts`, `ar_items`, `ap_items`

## 6. Inventory tables (Phase 2)

`locations`, `stock_movements`, `stock_balances` (unique `(organization_id, product_id, location_id, batch_id)`), `stock_cost_layers`, `stock_reservations`, `stock_adjustments` (+ lines, approval link), `stock_transfers`.

`stock_movements` unique key for idempotency: `(organization_id, source_type, source_id, source_line_id, purpose)`; `quantity` signed; `unit_cost`, `total_cost`; never updated.

## 7. Integrity mechanisms

| Guarantee | Mechanism |
|---|---|
| Cross-tenant isolation | RLS forced + composite FKs + CI policy check |
| Balanced journals | deferred constraint trigger on `journal_entries` |
| Immutable posted ledger | `BEFORE UPDATE/DELETE` triggers raising exceptions |
| No double posting | unique constraints on source + purpose |
| No double stock movement | unique constraint on source line + purpose |
| Stock balance = movement sum | updated under row lock in same tx; reconciliation job verifies |
| Closed periods | trigger rejects journal inserts into closed/locked periods unless flagged by reopening record |
| Document number uniqueness | unique `(organization_id, doc_type, number)` |

## 8. Performance and growth

Large append-only tables (`journal_lines`, `stock_movements`, `audit_events`, `outbox_events`) are designed for range partitioning by month once volumes justify it (P5-LN13). Reporting uses materialised views / read models refreshed by Tier-2 consumers; ad hoc reporting must not hit write-path tables under load.

## 9. Backup and recovery

Daily full backup plus continuous WAL archiving (point-in-time recovery), restore drill every quarter, per-tenant export tool for portability. Details in `DEPLOYMENT_GUIDE.md`.
