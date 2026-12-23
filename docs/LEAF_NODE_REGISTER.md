# Leaf Node Register

Single source of truth for development progress. Method: master prompt section 7.

**Status values:** Not started (NS) · In progress (IP) · Blocked (BL) · Implemented (IM) · Tested (TE) · Reviewed (RV) · Completed (CO).
A node moves to **Completed** only with recorded evidence (commit, test command and result, mapped acceptance criteria, reviewer). See `docs/TESTING_STRATEGY.md`.

**Detail level:** Phase 0 and Phase 1 nodes have full 16-field specifications in `docs/leaf-nodes/PHASE_1_SPECS.md`. Phase 2–5 nodes are registered here with objective and dependencies; each gets its full 16-field specification when its phase is about to start (so specs reflect what earlier phases actually built rather than guesses). A node cannot move to In progress without its full spec.

**Numbering note:** the master prompt's Phase 1 and Phase 2 IDs are illustrative. Phase 2 is renumbered because the ledger, period, approval and inventory kernels must exist before COGS and payment journals can be built. Mapping of the prompt's examples: P2-LN01→P2-LN13, LN02→LN14, LN03→LN16, LN04→LN15, LN05→LN07, LN06→LN17, LN07→LN18, LN08→LN19, LN09→LN20, LN10→LN21, LN11→LN33, LN12→LN34.

**Progress reports:** every node reaching Tested gets a readable report in `docs/progress/` (index in `docs/progress/README.md`).

Registry table format is machine-checked (IDs unique, dependencies exist, no cycles).

## Summary

| Phase | Nodes | Status |
|---|---|---|
| 0 | 10 | 9 Implemented (documents), 1 Not started (review) |
| 1 | 17 | 17 Tested (P1-LN16, P1-LN15, P1-LN09, P1-LN08, P1-LN07, P1-LN14, P1-LN10, P1-LN13, P1-LN00, P1-LN11, P1-LN12, P1-LN01, P1-LN03, P1-LN04, P1-LN05, P1-LN02, P1-LN06; awaiting review) |
| 2 | 38 | 5 Tested (P2-LN05, P2-LN04, P2-LN03, P2-LN02, P2-LN01; awaiting review), 33 Not started |
| 3 | 28 | Not started |
| 4 | 13 | Not started |
| 5 | 16 | Not started |

## Phase 0: Discovery and architecture

| ID | Name | Objective | Depends on | Status |
|---|---|---|---|---|
| P0-LN01 | Repository inspection | Establish repo state (empty) and runtime baseline | — | IM |
| P0-LN02 | Technology stack decision | Choose stack with ADRs | P0-LN01 | IM |
| P0-LN03 | System architecture and diagram | Modular monolith, layering, request lifecycle | P0-LN02 | IM |
| P0-LN04 | Domain map and event contracts | Module boundaries, dependency rules, event catalogue | P0-LN03 | IM |
| P0-LN05 | Database design and ERD | Conventions, core schema, integrity mechanisms | P0-LN03, P0-LN04 | IM |
| P0-LN06 | Security, authentication and tenancy model | Threat model, RLS tenancy, RBAC, sessions | P0-LN03 | IM |
| P0-LN07 | API conventions | Envelope, errors, idempotency, pagination | P0-LN03 | IM |
| P0-LN08 | Testing strategy and environments | Test pyramid, mandatory suites, environments | P0-LN03 | IM |
| P0-LN09 | Roadmap and leaf-node register | Phase plan and this register | P0-LN04, P0-LN05, P0-LN06, P0-LN07, P0-LN08 | IM |
| P0-LN10 | Phase 0 review and sign-off | Human review of documents and open decisions | P0-LN09 | NS |

## Phase 1: Business foundation

| ID | Name | Objective | Depends on | Status |
|---|---|---|---|---|
| P1-LN00 | Repository scaffold and tooling | Monorepo, TypeScript, lint, boundary checks, CI, local Postgres | P0-LN10 | TE |
| P1-LN11 | Platform kernel | Config, logging, error envelope, validation, Money/ids/clock, migrations runner | P1-LN00 | TE |
| P1-LN12 | Outbox, idempotency and event primitives | Transactional outbox, relay, idempotency keys, processed events | P1-LN11 | TE |
| P1-LN01 | Organisation data model | Organisations with currency, timezone, fiscal settings | P1-LN11 | TE |
| P1-LN03 | Authentication foundation | Users, Argon2id, server sessions, login throttling, CSRF | P1-LN11 | TE |
| P1-LN04 | Tenant isolation | Tenant context, RLS policies, CI policy check | P1-LN01, P1-LN03 | TE |
| P1-LN10 | Audit event recording | Append-only audit events from the application layer | P1-LN04 | TE |
| P1-LN05 | Memberships and roles | Membership, system roles, permission catalogue | P1-LN04 | TE |
| P1-LN06 | Permission enforcement | Permission guards, scopes, service-level checks, permission matrix tests | P1-LN05, P1-LN10 | TE |
| P1-LN02 | Organisation registration API | Public registration creating org, owner, roles, defaults | P1-LN01, P1-LN03, P1-LN05, P1-LN12 | TE |
| P1-LN13 | Branch management | Branches and branch-scoped access | P1-LN06 | TE |
| P1-LN14 | Settings and document numbering | Validated settings, module activation, gap-free sequences | P1-LN06, P1-LN10 | TE |
| P1-LN07 | Customers | Parties and customer records, API, events | P1-LN06, P1-LN10, P1-LN12 | TE |
| P1-LN08 | Suppliers | Supplier records sharing party model | P1-LN07 | NS |
| P1-LN09 | Product catalogue and units | Products, categories, units, conversions, barcodes | P1-LN06, P1-LN10, P1-LN12 | NS |
| P1-LN15 | Web shell and authentication UI | PWA shell, login, org switcher, permission-gated navigation | P1-LN02, P1-LN03, P1-LN06 | TE |
| P1-LN16 | Phase 1 acceptance suite | Tenant isolation, permission and validation suites across all Phase 1 APIs | P1-LN07, P1-LN08, P1-LN09, P1-LN13, P1-LN14, P1-LN15 | TE |

## Phase 2: Core commercial operations

| ID | Name | Objective | Depends on | Status |
|---|---|---|---|---|
| P2-LN01 | Chart of accounts and account roles | Accounts, templates, role→account mapping | P1-LN16 | TE |
| P2-LN02 | Fiscal periods and period guard | Fiscal years, open/closed/locked periods | P2-LN01 | TE |
| P2-LN03 | Journal engine | Balanced, immutable, idempotent posting and reversal | P2-LN01, P2-LN02, P1-LN12 | TE |
| P2-LN04 | Tax configuration | Tax rates and rules, inclusive/exclusive, per-line rounding | P1-LN14, P2-LN01 | TE |
| P2-LN05 | Cash, bank and payment methods | Cash/bank/mobile-money accounts mapped to ledger accounts | P2-LN01 | TE |
| P2-LN06 | Locations and stock ledger model | Locations, stock movements, balances schema | P1-LN09, P1-LN13 | NS |
| P2-LN07 | Inventory movement service | Idempotent, locked movement recording and balance update | P2-LN06, P1-LN12 | NS |
| P2-LN08 | Approval primitive | Threshold-based single/multi-step approvals, no self-approval | P1-LN06, P1-LN12 | NS |
| P2-LN09 | Inventory valuation | Weighted average and FIFO layers, unit cost on movements | P2-LN07 | NS |
| P2-LN10 | Stock adjustments | Adjustment documents with approval and movements | P2-LN07, P2-LN08 | NS |
| P2-LN11 | Stock adjustment accounting | Journals for gains, losses, write-offs | P2-LN10, P2-LN03, P2-LN09 | NS |
| P2-LN12 | Inventory import | CSV/Excel import with validation, dry run, error report | P2-LN07, P2-LN09 | NS |
| P2-LN13 | Sales transaction model | Sales, lines, taxes, discounts, statuses | P1-LN07, P1-LN09, P2-LN04, P1-LN14 | NS |
| P2-LN14 | POS cart | Cart, barcode lookup, discounts, totals | P2-LN13 | NS |
| P2-LN15 | Payment recording | Multiple methods, split payments, change | P2-LN05, P2-LN13 | NS |
| P2-LN16 | POS checkout | Idempotent CompleteSale transaction shell, numbering, outbox | P2-LN14, P2-LN15, P1-LN12, P1-LN14 | NS |
| P2-LN17 | Stock deduction on completed sale | Sale movements valued and linked in checkout transaction | P2-LN16, P2-LN07, P2-LN09 | NS |
| P2-LN18 | COGS journal generation | Cost of goods sold and inventory journal per sale | P2-LN17, P2-LN03 | NS |
| P2-LN19 | Revenue, tax and settlement journals | Revenue, VAT, cash/bank/AR journals per sale | P2-LN16, P2-LN03, P2-LN04, P2-LN05 | NS |
| P2-LN20 | Sales receipt generation | Receipt data and printable output | P2-LN16 | NS |
| P2-LN21 | Sales event propagation | Tier-2 consumers for SaleCompleted, dead letters, replay | P2-LN16, P1-LN12 | NS |
| P2-LN22 | Returns and refunds | Return documents, reversals, stock restored at original cost | P2-LN18, P2-LN19 | NS |
| P2-LN23 | Shifts and daily closing | Cashier shifts, cash counts, variance, daily close | P2-LN16, P2-LN05 | NS |
| P2-LN24 | Leads, opportunities and pipeline | CRM pipeline and communication history | P1-LN07 | NS |
| P2-LN25 | Quotations | Quotation lifecycle and conversion | P2-LN24, P2-LN13, P2-LN04 | NS |
| P2-LN26 | Sales orders and reservations | Orders with stock reservations | P2-LN25, P2-LN07 | NS |
| P2-LN27 | Invoicing | Invoices with AR items and stock/ledger effects | P2-LN13, P2-LN19, P2-LN26 | NS |
| P2-LN28 | Invoice payments and allocation | Payments, allocations, balance updates, journals | P2-LN27, P2-LN15 | NS |
| P2-LN29 | Credit sales, statements and ageing | Customer statements, credit limits, AR ageing | P2-LN28 | NS |
| P2-LN30 | Purchase requisitions | Requisitions with approval | P2-LN08, P1-LN08, P1-LN09 | NS |
| P2-LN31 | Supplier quotations and comparison | Quotes per requisition and comparison | P2-LN30 | NS |
| P2-LN32 | Purchase orders | PO lifecycle with approval and supplier events | P2-LN31 | NS |
| P2-LN33 | Goods received workflow | GRN, stock receipt valuation, GRNI journals | P2-LN32, P2-LN07, P2-LN09, P2-LN03 | NS |
| P2-LN34 | Supplier invoices and matching | Three-way match, AP posting | P2-LN33 | NS |
| P2-LN35 | Supplier payments and payables | AP payments, allocation, supplier balances | P2-LN34, P2-LN05 | NS |
| P2-LN36 | Stock transfers | Inter-location transfers with approval and in-transit | P2-LN07, P2-LN08 | NS |
| P2-LN37 | Reconciliation and recovery | Stock vs ledger, sub-ledger vs control, missing effects, dead letters | P2-LN18, P2-LN19, P2-LN33, P2-LN28 | NS |
| P2-LN38 | Phase 2 acceptance suite | End-to-end integrated workflows and failure injection | P2-LN37, P2-LN29, P2-LN35, P2-LN36, P2-LN23, P2-LN22, P2-LN21, P2-LN20, P2-LN12, P2-LN11 | NS |

## Phase 3: Financial and operational intelligence

| ID | Name | Objective | Depends on | Status |
|---|---|---|---|---|
| P3-LN01 | Trial balance and ledger reports | Trial balance, account ledger, journal listing | P2-LN38 | NS |
| P3-LN02 | Profit and loss | Income statement with comparatives | P3-LN01 | NS |
| P3-LN03 | Balance sheet | Statement of financial position | P3-LN01 | NS |
| P3-LN04 | Cash-flow statement | Cash-flow reporting | P3-LN03 | NS |
| P3-LN05 | Bank reconciliation | Statement matching and reconciliation records | P2-LN05, P3-LN01 | NS |
| P3-LN06 | Cost centres and departments | Dimensions on journal lines and reporting | P2-LN03 | NS |
| P3-LN07 | Expense recording and categorisation | Expenses, categories, approvals, journals | P3-LN06 | NS |
| P3-LN08 | Recurring expenses | Schedules generating expenses | P3-LN07 | NS |
| P3-LN09 | Budgets and monitoring | Budgets per account/cost centre, threshold events | P3-LN06, P3-LN07 | NS |
| P3-LN10 | Configurable approval workflows | Workflow definitions replacing hardcoded thresholds | P2-LN08 | NS |
| P3-LN11 | Automation rules and alerts | Event/schedule triggered rules, notifications | P1-LN12, P3-LN10 | NS |
| P3-LN12 | Duplicate payment detection | Rule-based detection on supplier payments and expenses | P3-LN07, P2-LN35, P3-LN11 | NS |
| P3-LN13 | Unusual expenditure detection | Statistical outlier rules and findings | P3-LN07, P3-LN11 | NS |
| P3-LN14 | Supplier cost comparison and procurement analytics | Price history, comparisons, performance | P2-LN34 | NS |
| P3-LN15 | Reorder levels and inventory forecasting | Reorder alerts and statistical demand forecast | P2-LN09, P3-LN11 | NS |
| P3-LN16 | Stock counts and damaged/lost stock | Count sessions, variance approval, write-off flow | P2-LN11 | NS |
| P3-LN17 | Batch and expiry tracking | Batches, FEFO picking, expiry alerts | P2-LN07 | NS |
| P3-LN18 | Fixed assets and depreciation | Asset register and depreciation journals | P2-LN03, P3-LN06 | NS |
| P3-LN19 | Recurring invoices | Scheduled invoice generation | P2-LN27, P3-LN11 | NS |
| P3-LN20 | Executive and financial dashboards | KPI and financial dashboards from read models | P3-LN02, P3-LN03, P3-LN04 | NS |
| P3-LN21 | Employees and departments | Employee records, departments, documents | P1-LN06, P1-LN13 | NS |
| P3-LN22 | Attendance and leave | Attendance capture, leave policies and requests | P3-LN21 | NS |
| P3-LN23 | Payroll preparation and approval | Configurable payroll, approval, journals; independent verification gate | P3-LN22, P3-LN10, P2-LN03 | NS |
| P3-LN24 | Employee expenses | Claims and reimbursement | P3-LN21, P3-LN07 | NS |
| P3-LN25 | Projects, tasks and resources | Project structure, task tracking, allocation | P3-LN21, P3-LN06 | NS |
| P3-LN26 | Time tracking, materials and job costing | Time entries, material consumption, project profitability | P3-LN25, P2-LN07, P3-LN22 | NS |
| P3-LN27 | Operational analytics | Sales, inventory, customer and procurement analytics | P3-LN20, P2-LN38 | NS |
| P3-LN28 | Phase 3 acceptance suite | Integrated verification of reports, alerts, approvals | P3-LN08, P3-LN09, P3-LN12, P3-LN13, P3-LN14, P3-LN15, P3-LN16, P3-LN17, P3-LN18, P3-LN19, P3-LN23, P3-LN24, P3-LN26, P3-LN27 | NS |

## Phase 4: AI and predictive intelligence

| ID | Name | Objective | Depends on | Status |
|---|---|---|---|---|
| P4-LN01 | AI gateway | Provider adapter, redacted logging, cost controls | P3-LN28 | NS |
| P4-LN02 | Permission-scoped read tools | Typed query tools executed as the user | P4-LN01 | NS |
| P4-LN03 | Conversational business assistant | Chat with cited answers from tools | P4-LN02 | NS |
| P4-LN04 | Natural-language reporting | Template-bound report generation from questions | P4-LN02, P3-LN27 | NS |
| P4-LN05 | AI action proposals | Proposal objects requiring human confirmation and approval policy | P4-LN03, P3-LN10 | NS |
| P4-LN06 | Predictive cash flow | Forecast from receivables, payables, recurring items | P3-LN04, P3-LN20 | NS |
| P4-LN07 | Sales forecasting | Time-series sales forecast with intervals | P3-LN27 | NS |
| P4-LN08 | Expense anomaly detection (learning-assisted) | Model-assisted anomaly scoring over rule findings | P3-LN13 | NS |
| P4-LN09 | Inventory demand forecasting | Demand models feeding reorder suggestions | P3-LN15 | NS |
| P4-LN10 | Savings recommendations | Evidence-based savings opportunities | P3-LN14, P4-LN08 | NS |
| P4-LN11 | Workflow builder and recommendations | Visual workflow builder and suggested automations | P3-LN11, P4-LN05 | NS |
| P4-LN12 | AI evaluation and audit harness | Fixed scenarios, regression gates, audit review | P4-LN04, P4-LN05 | NS |
| P4-LN13 | Phase 4 acceptance suite | Verify no invented data and no unauthorised writes | P4-LN06, P4-LN07, P4-LN09, P4-LN10, P4-LN11, P4-LN12 | NS |

## Phase 5: Extended ecosystem and scale

| ID | Name | Objective | Depends on | Status |
|---|---|---|---|---|
| P5-LN01 | Integration adapter framework and webhooks | Provider ports, credentials vault, signed webhooks | P4-LN13 | NS |
| P5-LN02 | Email and SMS adapters | Notification delivery providers | P5-LN01 | NS |
| P5-LN03 | Mobile money adapters | Local mobile money collection and payout (provider selection to be validated) | P5-LN01 | NS |
| P5-LN04 | Payment gateway adapters | Card/online gateway integration | P5-LN01 | NS |
| P5-LN05 | Banking integration and statement import | Statement ingestion feeding reconciliation | P5-LN01, P3-LN05 | NS |
| P5-LN06 | Public API, keys and rate limiting | Scoped API keys, quotas, developer docs | P5-LN01 | NS |
| P5-LN07 | Offline POS local store and command queue | Local persistence and queued commands | P2-LN16, P2-LN20 | NS |
| P5-LN08 | Sync protocol and conflict handling | Idempotent sync, provisional numbering, conflict issues | P5-LN07 | NS |
| P5-LN09 | Advanced multi-branch operations | Consolidation, inter-branch flows, branch KPIs | P2-LN36, P3-LN20 | NS |
| P5-LN10 | External accounting export | Ledger export to external systems | P5-LN01, P3-LN01 | NS |
| P5-LN11 | Production monitoring and alerting | Metrics, tracing, SLOs, on-call alerts | P4-LN13 | NS |
| P5-LN12 | Tenant export and disaster recovery drills | Per-tenant export, restore drills | P4-LN13 | NS |
| P5-LN13 | Performance and scalability | Partitioning, read replicas/models, load tests | P5-LN11 | NS |
| P5-LN14 | Advanced security | Enforced MFA, SSO option, field-level encryption | P1-LN03 | NS |
| P5-LN15 | Industry extension framework | Pluggable industry packs (retail, services, agribusiness...) | P5-LN06, P5-LN09 | NS |
| P5-LN16 | Phase 5 acceptance suite | Offline, integration and scale verification | P5-LN02, P5-LN03, P5-LN04, P5-LN08, P5-LN10, P5-LN12, P5-LN13, P5-LN14, P5-LN15 | NS |

## Evidence log

| Node | Date | Commit | Test command and result | Reviewer |
|---|---|---|---|---|
| P0-LN01…P0-LN09 | 2026-11-13 | n/a (no git repo yet) | Documents written; automated register check recorded below | pending (P0-LN10) |
| P1-LN00 | 2026-11-13 | 90be7d7 | Clean clone: `pnpm install --frozen-lockfile`, `format:check`, `lint`, `build`, `typecheck` green; `CI=true TEST_DATABASE_URL=… pnpm test` → 6 files, 21 tests passed (env schema 6, health controller 3, contracts 3, boundary lint 4, boot failure 1, API integration 4); CI guard verified to fail when `TEST_DATABASE_URL` unset; live server: `/health` 200, `/ready` 200 with DB and 503 without; `pnpm audit --prod` no known vulnerabilities | pending review |
| P1-LN11 | 2026-11-14 | 8bb68dd | Clean clone: `pnpm install --frozen-lockfile`, `format:check`, `lint` (0 findings), `build`, `typecheck` green; `CI=true TEST_DATABASE_URL=… pnpm test` → 15 files, 141 tests passed (was 21); CI guard verified: both integration files fail when `TEST_DATABASE_URL` is unset; `pnpm audit --prod` no known vulnerabilities; migrate CLI exercised end to end (source and compiled, missing URL, tamper detection, unknown role / unreachable host / malformed URL print no password) | pending review |
| P1-LN12 | 2026-11-14 | d13e1db | Clean clone: `pnpm install --frozen-lockfile`, `format:check`, `lint`, `build`, `typecheck` green; `CI=true TEST_DATABASE_URL=… pnpm test` → 19 files, 211 tests passed (was 141); CI guard verified: outbox and idempotency integration files fail when `TEST_DATABASE_URL` is unset; `pnpm audit --prod` no known vulnerabilities; compiled worker (`node dist/worker.js`) run against a migrated database: event written by a separate process was delivered and SIGTERM exited 0 | pending review |
| P1-LN01 | 2026-11-14 | 7070d44 | Clean clone: `pnpm install --frozen-lockfile`, `format:check`, `lint`, `build`, `typecheck` green; `CI=true TEST_DATABASE_URL=… pnpm test` → 23 files, 245 tests passed (was 211); CI guard verified (foundation integration file fails when `TEST_DATABASE_URL` is unset); `pnpm audit --prod` no known vulnerabilities | pending review |
| P1-LN03 | 2026-11-15 | c37fda7 | Clean clone: `pnpm install --frozen-lockfile`, `format:check`, `lint`, `build`, `typecheck` green; `CI=true TEST_DATABASE_URL=… pnpm test` → 26 files, 292 tests passed (was 245); CI guard verified (auth integration file fails when `TEST_DATABASE_URL` is unset); `pnpm audit --prod` no known vulnerabilities; compiled server run against a migrated database: `/auth/me` 401 without cookie, `/health` 200, bad login uniform 401, login sets `HttpOnly; SameSite=Lax; Path=/` cookie, `/auth/me` 200 with cookie, logout without CSRF token 403, with token 204, `/auth/me` 401 afterwards | pending review |
| P1-LN04 | 2026-11-16 | c085452 | Clean clone: `pnpm install --frozen-lockfile`, `format:check`, `lint`, `build`, `typecheck` green; `CI=true TEST_DATABASE_URL=… pnpm test` → 27 files, 305 tests passed (was 292); CI guard verified (tenant isolation file fails when `TEST_DATABASE_URL` is unset); `pnpm audit --prod` no known vulnerabilities; `pnpm db:migrate && pnpm db:check-rls` passes on a fresh database (10 tables) | pending review |
| P1-LN05 | 2026-11-16 | 8cba044 | Clean clone: `pnpm install --frozen-lockfile`, `format:check`, `lint`, `build`, `typecheck` green; `CI=true TEST_DATABASE_URL=… pnpm test` → 28 files, 321 tests passed (was 305); CI guard verified (identity file fails when `TEST_DATABASE_URL` is unset); `pnpm audit --prod` no known vulnerabilities; `pnpm db:migrate && pnpm db:check-rls` passes on a fresh database (16 tables) | pending review |
| P1-LN02 | 2026-11-17 | see git log | `format:check`, `lint`, `build` green; 29 files, 328 tests passed (was 321). Registration tests: exact rows, owner sign-in sees only own org with MWK/Africa/Blantyre, same-key replay, enumeration-safe answer, nothing left on failure, two-tenant isolation, rate limit. Deviations: no e-mail verification (no mail system), no head-office branch or sequences yet | pending review |
| P1-LN15 | 2026-11-17 | see git log | Real-browser journey `node tools/e2e/journey.mjs` against API + Postgres (non-superuser login): register → sign in → MWK dashboard → invite → accept in second browser → Viewer sees no People/Roles menus → sign out holds after reload → owner suspends viewer: all PASS. Gaps vs card: not run in CI; no Lighthouse run; no branch/customer steps (nodes not built); P1-LN06 guards not built (menus gate on `/permissions/mine`; the API enforces); minimal hash router and fetch client instead of router + TanStack Query (add when list screens grow); icon is SVG only | status Implemented, not Tested |
| P1-LN06 | 2026-11-18 | see git log | Full gate green. Route inventory: every route public, authenticated-only or permissioned (build fails otherwise). Matrix: 9 system roles x every protected route plus anonymous, allowed exactly where the role holds the permission. Typed constants equal the DB catalogue. Scope truth table (unit). Direct service call without permission rejected. Deviations: check lives in the tenant interceptor (guards run before the transaction exists); denials logged, audit rows wait for P1-LN10 (dependency not yet built); branch scope enforced when P1-LN13 lands; endpoint is `/permissions/mine` | pending review |

### P1-LN00 acceptance criteria → evidence
| Criterion | Evidence |
|---|---|
| install/lint/typecheck/test/build green locally and in CI | Local and clean-clone runs above. The GitHub Actions workflow (`.github/workflows/ci.yml`) is written but **has not run**: there is no remote repository yet |
| Import of another module's internal file fails lint | `tools/tests/boundaries.test.ts` (deep import, relative escape, public entry allowed) |
| README quick start works from a clean clone | Same commands executed in a fresh clone (compose step replaced by a local PostgreSQL because Docker is unavailable here, so `docker-compose.yml` is untested) |
| Env validation fails boot on missing variables | `apps/api/src/boot.test.ts` (exit code 1, names variable), `env.test.ts` (no value echoed) |
| `/ready` fails when DB is down | `health.integration.test.ts`, live server check |

Known limitations: CI workflow and `docker-compose.yml` unexercised; no Playwright/E2E yet (P1-LN15); web has no unit tests (placeholder page only).

### P1-LN11 acceptance criteria → evidence
| Criterion | Evidence |
|---|---|
| All errors return the envelope with `requestId` | `apps/api/src/http/http-envelope.test.ts` (domain errors, unknown route, invalid JSON, unsupported media type, oversized body, validation, unhandled 500); `packages/kernel/src/errors.test.ts` iterates every error code through the envelope schema |
| No stack traces or secrets in responses | Same suite: 500 body contains no message, stack, host or password; log line carries the request id with the secret scrubbed |
| Money rejects floats, NaN, overflow | `money.test.ts`: numbers, `1.5`, `NaN`, `Infinity`, malformed strings and out-of-BIGINT-range amounts all throw; excess decimal places are an error, never silent rounding |
| Allocation always sums to the total | `money.test.ts` property test: 2,000 seeded random cases (positive and negative totals, zero weights) sum exactly and stay within one minor unit of the exact share |
| Rounding modes | `money.test.ts` table: half_up, half_even, down, up for positive, negative and negative-divisor cases |
| Id ordering | `ids.test.ts`: 20,000 ids at one instant strictly increasing and unique; monotonic when the clock steps backwards; version and variant bits |
| Log redaction | `logger.test.ts`: keys at any depth and case, URL credentials, circular refs, bigint, depth limit, errors, input not mutated |
| Migrations apply to an empty DB and re-run safely | `migrator.integration.test.ts`: baseline applied, second run applies nothing, 4 concurrent runners apply each migration once, failed migration rolls back and the run resumes after the fix, edited / deleted / out-of-order migrations rejected |
| App role cannot BYPASSRLS | `migrator.integration.test.ts` checks `app_user` flags in `pg_roles` (no superuser, bypassrls, login, createdb, createrole, replication), no CREATE on `public`, no access to `schema_migrations`, DML-only default privileges |

Deviations from the original card (recorded in the card and ADR-0002): the migration runner lives in `apps/api` rather than `packages/kernel`; there is no `migrator` role object (it is the privileged login that runs `pnpm db:migrate`); `app_user` is NOLOGIN and operators grant it to the application's login.

Known limitations: the web app does not yet consume `ErrorEnvelope` (arrives with the API client in P1-LN15); the logger writes to stdout/stderr only; `DATABASE_URL` login-role provisioning is documented but not automated; the local test cluster uses trust authentication, so password checks are not exercised; the GitHub Actions workflow and `docker-compose.yml` remain unexercised (no remote repository, no Docker here).

### P1-LN12 acceptance criteria → evidence
| Criterion | Evidence |
|---|---|
| Event written in a transaction that rolls back is not delivered | `outbox.integration.test.ts`: rollback leaves no event and no sequence gap; `idempotency.integration.test.ts`: handler failure leaves no order, event or key |
| Two relays never deliver the same row | `outbox.integration.test.ts` 1,000-event test: two relays, 1,000 handler calls, 1,000 effects, 1,000 `processed_events` rows |
| Consumer handling the same event twice applies its effect once | Failing consumer forces two redeliveries; the succeeding consumer ran once (`goodCalls = 1`); replay after dead letter does not repeat it |
| Same idempotency key returns stored response | `idempotency.integration.test.ts`: replay returns identical body and status with `Idempotent-Replayed: true`; 10 concurrent requests execute once |
| Different body with same key rejected | Same file: 409 `idempotency_key_reuse`, handler not run again; equal JSON with re-ordered keys counts as the same request |
| Poison event reaches dead letter after N attempts and can be replayed | `outbox.integration.test.ts`: parked at `maxAttempts`, stored error has the connection-string password scrubbed, `requeueDeadLetters` redelivers it |
| 1,000 events drain in order per aggregate with two workers | Same 1,000-event test: 20 aggregates, each observed sequences exactly 1..50 in order |
| Crash safety | Connection killed mid-handler (`pg_terminate_backend`): nothing applied, event redelivered and applied once |
| Unit: backoff, canonical hashing, envelope schema, payload guards | `packages/kernel/src/outbox.test.ts`, `contracts` envelope parsing in the integration suite |
| Event table immutability | Trigger tests: content updates and deleting undelivered events fail; delivered events cannot reopen and may be deleted |

Deviations (recorded in ADR-0002 and ADR-0004): the relay is a plain polling loop, not pg-boss; tables carry `organization_id` but RLS is added in P1-LN04 (carry-overs listed on that card: relay role, tenant-aware idempotency scope).

Known limitations: nothing raises `reconciliation_issues` for dead letters yet (P2-LN37); delivered-event retention and expired-key purge are not scheduled; no dead-letter UI or `platform.ops` permission yet (functions only); the idempotency scope is the shared public scope until authentication exists; handlers run in-process in the worker, and webhook adapters are not built; GitHub Actions workflow and `docker-compose.yml` remain unexercised.

### P1-LN01 acceptance criteria → evidence
Criterion-by-criterion table: `docs/progress/P1-LN01-organisation-data-model.md`. In short: organisation created with MWK and `Africa/Blantyre`; invalid, unknown and inactive currencies rejected; stale `version` rejected and concurrent updates yield one winner; a new country and currency are added with data only; the grep guard `tools/tests/no-country-hardcoding.test.ts` finds no Malawi-specific literal in application code.

Deviation: `GET/PATCH /organization` moved to P1-LN04 (needs tenant context; recorded on both cards). Known limitations: no RLS on `organizations` yet; fiscal-year start is freely changeable until accounting periods exist (Phase 2).

### P1-LN05 acceptance criteria → evidence
Criterion-by-criterion table: `docs/progress/P1-LN05-memberships-roles.md`. In short: nine system roles seeded with documented permission sets; custom roles work end to end and apply on the next request; no privilege escalation; the last Owner cannot be removed or suspended; invitations are single-use, expiring, hashed and fail uniformly; other organisations' ids are 404; suspended members are locked out.

Deviation: no e-mail delivery (the token is returned once to the inviter). Carry-overs: registration calls `bootstrapOwner` (P1-LN02); guards and matrix tests (P1-LN06).

### P1-LN04 acceptance criteria → evidence
Criterion-by-criterion table: `docs/progress/P1-LN04-tenant-isolation.md`. In short: raw SQL as `app_user` shows zero cross-tenant reads or writes on every tenant table; no tenant set means no rows; organisation never read from headers or body; pooled connections do not leak context; non-member switch → 404; `PATCH /organization` needs `If-Match` (412 when stale); relay consumers run as `app_user` in the event's organisation; CI fails a tenant table without forced RLS.

Carry-overs: memberships checker (P1-LN05), `PATCH /organization` permission (P1-LN06).

### P1-LN03 acceptance criteria → evidence
Criterion-by-criterion table: `docs/progress/P1-LN03-authentication.md`. In short: login, logout, logout-everywhere and password change flows; expired (idle and absolute), revoked and disabled-user sessions rejected; missing CSRF token → 403; account and IP throttling → 429 with `Retry-After`; password change revokes every session and rotates the cookie; the route-inventory test shows only `GET /health`, `GET /ready` and `POST /api/v1/auth/login` are reachable without a session.

Deviations: `@node-rs/argon2` instead of a built-in (Node 22 has none); no registration endpoint (P1-LN02). Known limitations: throttle counters are read-then-write (small overshoot under parallel bursts); small built-in breached-password list; purge of expired sessions not scheduled; no password reset or e-mail verification; MFA unused until Phase 5.
| P1-LN13 | 2026-11-18 | see git log | Full gate green (358 tests). Branches CRUD, archive, one head office (partial unique index), unique code, user-branch assignment, branch-scoped reads (404 on unassigned), registration seeds head office. Events BranchCreated/Updated/Archived, MembershipBranchesChanged. Deviations: no `default_branch_id`; branch-scope RLS policies wait for the first branch-bearing table (P2); role editor cannot yet grant a permission at `branch` scope (API takes codes only; tests set scope in SQL); user-branch assignment UI not built (API only); audit rows wait for P1-LN10 | pending review |
| P1-LN10 | 2026-11-22 | see git log | Full gate green (370 tests). `audit_events` append-only (app role has no UPDATE/DELETE/TRUNCATE; trigger blocks them even for a superuser). `AuditService.record` runs in the change's own transaction (rollback removes the row); closed entity-type and action lists; diff of changed fields only; password/token/secret/hash keys dropped at any depth. Audited: branches, roles, role permissions, membership roles/status/creation, invitations, branch assignment, permission denials (written in a separate transaction because the request rolls back). `GET /audit-events` (`audit.read`, Owner/Admin) filters by entity/actor and pages newest first. Deviations: auth events (login etc.) still go to the log sink, not `audit_events`; no CRUD decorator yet (explicit calls in services, nothing to decorate until more entities exist); registration/org creation not audited | pending review |
| P1-LN14 | 2026-11-22 | see git log | Full gate green (387 tests). Typed settings registry (5 keys, schema + default each), module activation (default OFF; `@RequiresModule` guard returns 403 `module_not_enabled`), document sequences (template tokens `{PREFIX} {BRANCH} {YYYY} {YY} {MM} {SEQ}` validated; yearly/monthly reset must show the period so numbers stay unique; optional branch scoping). `SettingsService.next()` allocates under the counter row lock: 50 concurrent allocations are gap-free and unique, a rollback gives the number back, per-org series. Changes audited (before/after) and emit SettingChanged/ModuleToggled. `settings.view` for all system roles, `settings.manage` Owner only. Deviations: no settings web pages yet (API only); every doc type is gap-free (stricter than the gaps-allowed internal references the design allows); period uses the business date passed in (UTC), org timezone not modelled; Malawi-specific defaults none | pending review |
| P1-LN07 | 2026-11-25 | see git log | Full gate green (401 tests). Shared `parties` master (reused by suppliers in LN08) plus `customers` role. Phones normalised to E.164 using the org country calling code (`countries.calling_code`, MW +265 seeded; shape check, not a numbering-plan library); email lower-cased; tax id normalised and UNIQUE per org (409 `tax_id_exists`); shared email/phone only produce `warnings` on the write response. Credit limit stored in minor units of the org currency (other currencies rejected). Search by name (ILIKE + trigram typo tolerance), email, tax id, phone digits, tag; status filter; keyset paging. Archive is idempotent and blocks edits; no restore yet. Events CustomerCreated/Updated/Archived. Audit records which PII fields changed, never their values (tested). Cross-tenant 404, FK-referenceable by `(organization_id, id)`. Web: list, search, create, archive (no detail/edit page yet). Deviations: permissions are `customers.view/manage` (catalogue names) not read/write; no ETag/version on PATCH; addresses are free-form up to 5 | pending review |
| P1-LN08 | 2026-11-26 | see git log | Full gate green (418 tests). Suppliers as a role on the shared party (one party serves customer and supplier; `POST /parties/{id}/roles` links either way; edits to the shared party show in both roles; one tax id = one party). Bank details encrypted with `FieldCipher` (AES-256-GCM, key id for rotation, ciphertext bound to org+supplier so copies fail to decrypt); only bank name and last four kept readable. Full details only with `suppliers.bank.read` (Owner, Admin, Accountant); changing them needs `suppliers.manage` AND `suppliers.bank.read`. Account number checked against configurable `bank_account_pattern` setting. Audit records that bank/PII fields changed, never values (tested). Env: `FIELD_ENCRYPTION_KEYS` (required in production, public dev key otherwise). Web: list/search/create/archive. Deviations: reads of bank details are not audited; no key-rotation job yet (`needsRotation` exists); the pattern setting is an owner-supplied regex run on <=34 chars; role-link endpoint authorises in the service (AuthenticatedOnly) because the needed permission depends on the role; no supplier detail/edit page | pending review |
| P1-LN09 | 2026-11-27 | see git log | Full gate green (437 tests). Per-org units (8 seeded at registration and by migration for existing orgs) with conversions; exact BigInt decimal maths (reverse direction = division rounded half up at 4 dp; no chaining). Category tree (name unique per parent, cycle and depth-6 guards). Products: goods/services, SKU unique per org (upper-cased), up to 10 barcodes unique per org, track stock/batch/expiry with DB checks (services never stocked; batch/expiry need stock), default sale price and cost in org currency, tax class, archive (idempotent, blocks edits). `GET /products/lookup?barcode=` returns active products only. Price edits audited with before/after. `CatalogueService.assertSellable` for selling modules. Events ProductCreated/Updated/Archived. Barcode lookup median < 50 ms at 100,000 products (tested). Referenceable by `(organization_id, id)` and tenant-isolated. Deviations: permissions `products.view/manage` not `catalogue.*`; categories and units have no archive/delete or edit; base unit cannot yet be protected once stock exists (inventory phase); tax class is free text until the tax module; web: product list/search/create/archive only, no category tree UI | pending review |
| P1-LN15 | 2026-12-11 | see git log | Journey re-run against migrations 0001-0012 on a fresh database with a non-superuser login (`sme_app_e2e`, member of `app_user`): all 7 steps PASS. Moves to Tested. Still open: not in CI, no Lighthouse, journey has no branch/customer/product steps | status Tested |
| P1-LN16 | 2026-12-11 | see git log | `apps/api/src/acceptance/phase1.acceptance.test.ts` (22 tests) plus the existing permission matrix (authz) and RLS tests. Full gate green: 43 files / 459 tests, audit clean. Generated cross-tenant probe for every id route (a new id route without a fixture fails the build): org B gets 404, nothing leaks, nothing changes. Schema inventory: no table without forced RLS. Event emission, rejected-mutation, idempotent-retry and audit checks; header, CSRF and mass-assignment checks; boundary table. **Defects found and fixed by it:** (1) create endpoints for customers, suppliers, products, categories, units and roles were not retry-safe (now `@Idempotent({required:false})`); (2) API responses had no cache or security headers (now no-store, nosniff, frame-deny, CSP, HSTS in production); (3) `GET /users/:id/branches` returned 200 for an unknown or foreign id (now 404). Not done: ZAP baseline (no usable Docker daemon here), Lighthouse, E2E in CI, event-per-mutation coverage is by sample not exhaustive, boundary table covers customers/suppliers/branches/categories/products only | status Tested; ZAP baseline outstanding |
| P2-LN01 | 2026-12-11 | see git log | Migration 0013 (`accounts`, `account_mappings`, forced RLS, composite FKs); first code in the new `@sme/finance` package (depends on foundation only). 16 account roles in contracts (`ACCOUNT_ROLES`: allowed account types, scopable or not). Rules enforced and tested: unique code (case-insensitive), normal side derived from type (generated column), type immutable, parent must be an active header of the same type, no cycles, depth <= 6, header accounts take no postings, control accounts postable, a role maps only to an active postable account of an allowed type, mapped accounts cannot be archived or become headers, archive idempotent. `resolveRole(tx, role, {branchId, categoryId})`: most specific mapping wins, throws `account_role_unmapped` rather than guess. Starting chart `sme-general` is data (24 accounts, 16 roles), applied only to an empty chart. Routes gated by the accounting module; new permission `accounting.accounts.manage` (Owner, Admin, Accountant). Events AccountCreated/Updated/Archived, AccountRoleMapped, ChartTemplateApplied; audit for every change. 8 new tests plus the cross-tenant probes and the role matrix cover the new routes. Deviations: no web page yet; account archive and type guards do not yet check for postings (no journal tables until P2-LN03, which must add that guard); only one template; the ledger is single-currency; opening balances arrive with the journal engine | status Tested |
| P2-LN02 | 2026-12-12 | see git log | Migration 0014 (`fiscal_years`, `fiscal_periods`, `period_reopenings`; forced RLS; `btree_gist` exclusion constraints so ranges cannot overlap; SQL function `fiscal_period_for(org, date)` raises `no_fiscal_period` / `period_not_open`). A fiscal year starts on the first of a month, has twelve monthly periods, must follow the previous year with no gap. Tested: leap years, non-January start, gaps/overlaps/bad dates refused; periods close in order; close/lock idempotent; reopen needs its own permission `accounting.periods.reopen` (Owner, Admin) plus a reason of 10+ characters, only while later periods are open, writes an append-only `period_reopenings` row (app_user cannot update it) and an audit row; locked is permanent. `PeriodService.assertPostable(tx, date)` is the guard other modules call. New permissions `accounting.periods.manage` (Owner, Admin, Accountant) and `.reopen`. Events FiscalYearCreated, PeriodClosed, PeriodLocked, PeriodReopened. Isolation, matrix and generated cross-tenant probes cover the new routes. 9 tests. Deviations: **P2-LN03 must attach a trigger on journal_entries that calls `fiscal_period_for`** (no journal table yet, so the database-level block is the function plus a direct SQL test, not yet a trigger); no year-end closing entries or year status (arrive with reporting); two concurrent closers of different periods are not fully serialised; no web page | status Tested |
| P2-LN03 | 2026-12-14 | see git log | Migration 0015 (`journal_entries`, `journal_lines`, forced RLS, composite FKs). **Enforced in the database, tested with raw SQL:** deferred constraint trigger (balanced, >= 2 lines, checked at commit); update and delete refused for everyone (triggers) and update/delete/truncate not granted to `app_user` (truncate is not trigger-blocked, as for `audit_events`, so test and ops resets still work); the period is derived from the date by `fiscal_period_for` so a closed, locked or missing period is refused; lines only to postable accounts; unique (org, source_type, source_id, purpose) for entries that are not reversals; one reversal per entry. **Service:** `JournalService.post` (for business modules: lines by account role or id, idempotent per source+purpose via advisory lock, same content returns the original with `replayed: true`, different content is 409, nothing consumed on failure), `postManual` (`accounting.post`, audited), `reverse` (mirror entry, once, idempotent, a reversal cannot be reversed, date defaults to the original's and must be in an open period, never earlier), `list`/`get`, `trialBalance`. Entry numbers from the gap-free `journal_entry` sequence (failed attempts consume none). Amounts are integer minor-unit strings, BigInt throughout. Account with postings can no longer become a header (the guard P2-LN01 deferred). Events JournalPosted/JournalReversed; audit rows for manual entries and reversals. 13 tests including 8 parallel retries (one entry), 40 random entries (ledger stays balanced), cross-tenant probes and matrix. Deviations: no draft or approval state (every entry is posted); single currency per organisation; automation postings are not duplicated into the audit log (the entry itself carries origin, actor, request id); no cost-centre column (P3-LN06 adds it); no web page; `JournalService.post` is not exposed over HTTP by design; `organizations.functional_currency` is read directly by the finance repository; no closing-entry or opening-balance helper yet | status Tested |
| P2-LN04 | 2026-12-22 | see git log | Migration 0016 (`tax_rates`, `tax_rules`, forced RLS). Rates are frozen by a DB trigger (only name/status change; a new rate is a new row); kinds standard/zero_rated/exempt; rate in basis points. Rules map a product `tax_class` (or NULL = default) to a rate for a date range; gist exclusion prevents overlaps; rules are ended, never deleted. Pure exact BigInt calculator (half-up, once per line, totals = sum of rounded lines, inclusive and exclusive). `TaxService.resolve/calculateLines` for sales, purchases and POS. No rule + no class = untaxed; classed with no rule = `tax_rule_missing`. 8 endpoints, permission `accounting.tax.manage`. Tests: 5 calculator (incl. 2000 random lines) + 8 integration. Full gate green. Not done: tax-exempt customers, compound/withholding taxes, VAT return report, web page. |
| P2-LN05 | 2026-12-23 | see git log | Migration 0017 (`payment_methods`, forced RLS, composite FKs to accounts and branches). Kinds cash/bank/mobile_money/card/other; each method points at one active, postable asset account (several methods may share an account); optional branch scope (NULL = all branches); only cash may give change; code and kind are fixed, name/account/branch editable; archive only. `PaymentMethodService.resolveUsable(tx, id, branchId)` for payments (refuses archived or wrong-branch). An account used by a method cannot be archived or turned into a header (`is_mapped`). 4 endpoints under `accounting.accounts.manage`. 5 integration tests. Not done: per-method fees, bank reconciliation, web page. |
