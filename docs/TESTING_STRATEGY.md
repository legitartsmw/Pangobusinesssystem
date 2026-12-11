# Testing Strategy

## 1. Principles
- Business-critical logic is tested against **real PostgreSQL** (Testcontainers) because RLS, triggers, locks and constraints are part of the behaviour.
- A leaf node is not complete until its unit, integration and acceptance tests pass and evidence is recorded in the register.
- No mocked integrations are reported as complete; mocks are allowed only at provider edges and labelled as temporary.

## 2. Test pyramid

| Level | Tooling | Scope |
|---|---|---|
| Unit | Vitest | domain rules, Money, tax and valuation maths, permission evaluation |
| Integration | Vitest + Supertest + Testcontainers | use cases across modules, SQL, RLS, triggers, outbox |
| Contract | OpenAPI diff, Zod schema tests | no silent contract change |
| End-to-end | Playwright | critical journeys: register → set up → sell → receive → pay → report |
| Non-functional | k6, pgbench | performance and concurrency |
| Security | dependency audit, SAST, ZAP baseline | per release |

## 3. Mandatory suites (from the master prompt)

| Suite | What it proves | First built in |
|---|---|---|
| Tenant isolation | every tenant table and endpoint rejects cross-org reads/writes; direct SQL under `app_user` with another `org_id` returns nothing | P1-LN04, P1-LN16 |
| Permission matrix | every endpoint × role yields expected allow/deny; scope (own/branch/org) honoured | P1-LN06 |
| Financial accuracy | every posting recipe balances; sale/refund/receipt/payment golden cases; rounding differences land in rounding account | P2-LN03, P2-LN19 |
| Inventory reconciliation | balance = movement sum; valuation = ledger inventory account | P2-LN07, P2-LN37 |
| Duplicate event / retry | replaying a command, event, or job creates no extra stock movement or journal | P2-LN07, P2-LN16 |
| Concurrency | parallel sales of the last unit; parallel document numbering; parallel payments on one invoice | P2-LN07, P2-LN16 |
| Payment reconciliation | invoice balance = invoice total − allocations; AR control = sum(open items) | P2-LN28 |
| Refund and reversal | reversal entries mirror originals; stock restored at original cost | P2-LN22 |
| Data validation | shared Zod schemas; boundary values; invalid dates/currencies | every node |
| API security | authn required, CSRF, rate limits, mass-assignment protection | P1-LN03, P1-LN16 |
| Performance | p95 targets: POS checkout < 500 ms, trial balance < 2 s at 1M journal lines | P2-LN16, P3-LN01 |
| Failure injection | forced failure mid-transaction leaves nothing partially posted; failed Tier-2 consumer lands in dead letter and is replayable | P2-LN21, P2-LN37 |

## 4. Standard test cases for every leaf node
1. Happy path.
2. Validation failures.
3. Permission denied (wrong role, wrong branch).
4. Cross-tenant attempt.
5. Idempotent retry (if the node mutates).
6. Concurrency (if it touches balances, numbering or limits).
7. Audit and event emission verified.

## 5. Evidence for "Completed"
The register records for each node: commit reference, test command and result summary, coverage of the acceptance criteria (mapped test names), and reviewer. No evidence → not complete.

## 6. CI pipeline
Lint + typecheck → unit → boundary and RLS policy checks → integration (Postgres container) → contract/OpenAPI diff → build → E2E on staging for tagged releases. Required checks block merging.

## 7. Test data
Factories build valid organisations, branches, users and catalogues per test; each test runs in its own tenant to prove isolation by construction. Fixtures for Malawi VAT and MWK rounding are data-driven and marked "to be verified by an accountant".

## 8. Results appendix: Phase 1 acceptance (2026-12-11)
| Master-prompt bullet | Named tests |
|---|---|
| Tenant isolation | `tenant-isolation.integration.test.ts`; acceptance A (generated probe per id route, list routes) and B (schema inventory) |
| Permission enforcement | `authz.integration.test.ts` (role x route matrix, 401 inventory); acceptance A |
| Shared entity referencing and traceability | party/supplier/customer tests; acceptance C (events, idempotent retry) and D (audit) |
| Validation and API security | acceptance E (headers, CSRF, mass assignment) and F (boundaries) |

Gate: 43 files, 459 tests, `pnpm audit --prod` clean. Browser journey (`tools/e2e/journey.mjs`): 7/7 PASS. Not run: OWASP ZAP baseline, Lighthouse, E2E in CI.
