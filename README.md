# SME Business Operating System

An intelligent, modular, event-driven business operating platform for SMEs, starting with Malawi (MWK) and designed for other markets.

**Status:** Phase 0 documents drafted; P1-LN00 (scaffold) and P1-LN11 (platform kernel: Money, ids, errors, logging, migrations) P1-LN12 (transactional outbox, relay worker, command idempotency) and P1-LN01 (organisation data model) and P1-LN03 (authentication) implemented. API exposes `/health` and `/ready`; no business features yet.

## Quick start
```
pnpm install
cp .env.example .env
pnpm db:up          # PostgreSQL 16 (docker compose)
pnpm db:migrate     # apply db/migrations
pnpm dev            # api :3000, web :5173
pnpm lint && pnpm build && pnpm typecheck
TEST_DATABASE_URL=postgres://sme:sme@localhost:5432/sme_dev pnpm test
```
Requires Node 22 and pnpm 10. Layout and module rules: `docs/DECISIONS/ADR-0011-monorepo-and-boundary-enforcement.md`.

## Principle
ONE BUSINESS ACTION → ONE AUTHORITATIVE RECORD → MULTIPLE AUTOMATIC BUSINESS OUTCOMES.

## Architecture in one paragraph
TypeScript modular monolith (NestJS on Fastify) over a single PostgreSQL 16 database with forced row-level security for tenant isolation, a double-entry immutable ledger, an append-only inventory ledger, a transactional outbox, and idempotency at command, posting and consumer level. Money-and-stock effects of a business action commit in one transaction; derived effects (notifications, dashboards, automation, AI signals) flow asynchronously through the outbox. React PWA client. AI reads verified data through permission-scoped tools and can only propose actions.

## Documents
| Document | Purpose |
|---|---|
| [docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) | Vision, outcomes, non-goals |
| [docs/SYSTEM_ARCHITECTURE.md](docs/SYSTEM_ARCHITECTURE.md) | Architecture diagram, layering, request lifecycle, risks found in Phase 0 |
| [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) | Conventions, ERD, integrity mechanisms |
| [docs/DOMAIN_MODEL.md](docs/DOMAIN_MODEL.md) | Modules, dependency rules, accounting treatments |
| [docs/EVENT_CATALOGUE.md](docs/EVENT_CATALOGUE.md) | Event envelope and catalogue |
| [docs/API_SPECIFICATION.md](docs/API_SPECIFICATION.md) | API conventions |
| [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md) | Authentication, tenancy, authorisation, threat model |
| [docs/DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md) | Phases, critical path, open decisions |
| [docs/LEAF_NODE_REGISTER.md](docs/LEAF_NODE_REGISTER.md) | Dependency-aware register for all phases |
| [docs/leaf-nodes/PHASE_1_SPECS.md](docs/leaf-nodes/PHASE_1_SPECS.md) | Full 16-field specs for Phase 1 |
| [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md) | Test levels and mandatory suites |
| [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md) | Environments, release, backup and recovery |
| [docs/DECISIONS/](docs/DECISIONS/) | Architecture Decision Records ADR-0001…0011 |

## Next step
Open Phase 0 decisions are in `docs/DEVELOPMENT_ROADMAP.md` §6. Next leaf node: your choice, **P1-LN06 (permission enforcement)**, **P1-LN02 (registration)** or **P1-LN15 (web shell)**.

## Working method
Leaf-node development: smallest independently testable units, complete only with evidence (tests, acceptance criteria, review). See `docs/LEAF_NODE_REGISTER.md`.
