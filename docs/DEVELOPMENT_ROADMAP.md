# Development Roadmap

Phases follow the master prompt. Counts and dependencies are in `docs/LEAF_NODE_REGISTER.md`; that register is authoritative for status.

## 1. Phase summary

| Phase | Goal | Exit gate |
|---|---|---|
| 0 Discovery and architecture | Documented, reviewed foundation | P0-LN10 sign-off, open decisions resolved |
| 1 Business foundation | Secure multi-tenant base: auth, orgs, branches, users, roles, customers, suppliers, products, settings, audit | P1-LN16: isolation, permission, traceability, validation proven |
| 2 Core commercial operations | Ledger, inventory, POS, CRM/sales, invoicing, procurement, goods receiving, payables, reconciliation | P2-LN38: integrated workflows pass incl. duplicate-event, concurrency and failure-injection tests |
| 3 Financial and operational intelligence | Statements, expenses, budgets, approvals, alerts, forecasting basics, assets, HR, projects | P3-LN28 |
| 4 AI and predictive intelligence | Assistant, NL reporting, forecasts, anomaly and savings recommendations | P4-LN13: no invented data, no unauthorised writes |
| 5 Extended ecosystem and scale | Integrations, offline POS, multi-branch, API, monitoring, recovery | P5-LN16 |

## 2. Critical path (summary)

```mermaid
flowchart LR
  P0[P0 review] --> S[P1-LN00 scaffold] --> K[P1-LN11 kernel] --> O[P1-LN12 outbox]
  K --> T[P1 tenancy + auth + roles + permissions] --> F[P1 customers, suppliers, products, branches, settings]
  F --> A[P1-LN16 acceptance]
  A --> L[P2 ledger: accounts, periods, journals]
  A --> V[P2 inventory ledger + valuation]
  L --> POS[P2 POS checkout + journals]
  V --> POS
  POS --> RC[P2 returns, shifts, reconciliation]
  L --> PR[P2 procurement + GRN + AP]
  V --> PR
  RC --> P2A[P2-LN38 acceptance]
  PR --> P2A
  P2A --> P3[P3 reporting, expenses, approvals, HR, projects]
  P3 --> P4[P4 AI]
  P4 --> P5[P5 integrations, offline, scale]
```

Parallelisable once Phase 1 closes: ledger kernel, inventory kernel, CRM pipeline, approval primitive.

## 3. Working agreement
- One leaf node (or an explicitly approved set) at a time; the project stays releasable after each.
- A node's full 16-field spec must exist before work starts.
- Definition of Done: tests passing in CI, acceptance criteria mapped to tests, docs updated, register evidence recorded, review done.
- Architectural surprises stop the line: document in an ADR before changing contracts.

## 4. What is explicitly not built early
Microservices, Kubernetes, offline sync, ML forecasting, SSO/MFA enforcement, third-party integrations. Each has a designed extension point (ADRs 0001, 0008, 0009, 0010) but waits for its phase.

## 5. Estimation note
No calendar estimates are given: velocity is unknown until P1-LN00–P1-LN06 are done. After those nodes the register will be annotated with measured effort so later phases can be forecast.

## 6. Open decisions for Phase 0 review (P0-LN10)

| # | Decision needed | Default if no answer |
|---|---|---|
| 1 | Confirm TypeScript/NestJS/PostgreSQL stack (ADR-0002) | proceed as written |
| 2 | Hosting for the API/worker and PostgreSQL (managed Postgres, e.g. Supabase, is compatible) | managed Postgres + container host; decide before staging |
| 3 | Approve two-tier consistency interpretation of "event-driven" (ADR-0004) | proceed as written |
| 4 | Version control: create a git repository and hosting remote | initialise git in P1-LN00 |
| 5 | Accountant to validate default chart of accounts, VAT treatment, rounding | needed before P2-LN01 closes |
| 6 | Statutory payroll (PAYE, pension) sources and verifier | needed before P3-LN23 |
| 7 | Target RPO/RTO and data-protection obligations | RPO 15 min / RTO 4 h proposed |
| 8 | Mobile money providers and bank partners to target first | decided before P5-LN03 |
| 9 | Product/business name and branding | placeholder "SME OS" |
