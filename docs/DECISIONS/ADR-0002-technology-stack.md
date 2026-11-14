# ADR-0002: Technology stack

- Status: Proposed (awaiting Phase 0 review)
- Date: 2026-11-13

## Context
The repository is empty, so there is no existing stack to preserve. Requirements: strong typing, relational integrity, row-level tenant isolation, transactional outbox, offline-friendly clients later, low operating cost, hiring pool in the region.

## Decision
| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) end to end | One language across API, web and shared contracts; strong typing for financial code |
| Runtime | Node.js 22 LTS | Current LTS, wide hosting support |
| Backend framework | NestJS on Fastify | Native module system maps to the modular monolith; DI makes services testable |
| Database | PostgreSQL 16 | ACID, row-level security, deferred constraint triggers, `NUMERIC`, `SKIP LOCKED`, partitioning |
| Data access | Kysely (typed SQL) + plain SQL migrations (node-pg-migrate) | Ledger and stock code needs explicit SQL, locks and transactions; ORMs hide these and fight RLS |
| Jobs / outbox relay | pg-boss (PostgreSQL-backed) | No Redis dependency; transactional enqueue with business writes |
| Validation | Zod schemas shared in `packages/contracts` | Same schema validates API input and types the web client |
| Web client | React + Vite + TanStack Query, built as an installable PWA | PWA is the stepping stone to offline POS (ADR-0010) |
| Testing | Vitest, Supertest, Testcontainers (real PostgreSQL), Playwright for E2E | Tenant, ledger and concurrency tests must run against real Postgres |
| Tooling | pnpm workspaces, ESLint with boundary rules, Prettier, GitHub Actions | See ADR-0011 |
| API style | REST + JSON, OpenAPI 3.1 generated from contracts | Easy for third-party integrators and mobile clients |

## Implementation notes (recorded in P1-LN00, 2026-11-13)
- Versions resolved at scaffold time: NestJS 12 (ESM-only), Fastify 5, TypeScript 6.0.x (pinned `~6.0.3`; typescript-eslint does not yet support TypeScript 7), Vitest 5, Vite 8, React 19, Zod 4, ESLint 10.
- **Backend packages are ES modules** (`"type": "module"`, `module: node16`), because NestJS 12 is ESM-only. Relative imports use `.js` extensions.
- **Explicit `@Inject(TOKEN)`** is used for Nest dependency injection, so the code does not depend on `emitDecoratorMetadata`; this lets `tsx` (dev) and esbuild-based Vitest run the same code as the `tsc` build.
- **Integration tests use `TEST_DATABASE_URL`** (docker-compose locally, a PostgreSQL service container in CI) instead of Testcontainers, which needs a Docker daemon not available in every environment. CI fails if the variable is unset, so tests cannot be silently skipped. Testcontainers can be adopted later by ADR if per-test isolated databases are needed.

### P1-LN11 notes (2026-11-14)
- **Migration runner** is in `apps/api/src/database/migrator.ts`: consecutive `NNNN_name.sql` files, one transaction per migration, SHA-256 checksums, session advisory lock, refuses edited/deleted/out-of-order migrations. Run with `pnpm db:migrate` using `DATABASE_MIGRATOR_URL`.
- **Tests need legacy decorators enabled globally.** Vitest 5 (Vite 8, Oxc) does not apply `experimentalDecorators` to test files because the package tsconfigs exclude them; `vitest.config.mts` sets `oxc.decorator.legacy`.
- **Request ids** use Fastify's `genReqId` (honours a safe `x-request-id` header, otherwise `req_<uuidv7>`); the id is also stored in `AsyncLocalStorage` so every log line written during a request carries it.

### P1-LN12 notes (2026-11-14) — deviation from the table above
- **The outbox relay is a plain polling loop, not pg-boss.** `FOR UPDATE SKIP LOCKED` on `outbox_events` already gives transactional enqueue, multi-worker safety, retry and dead-lettering, and avoids a second queue schema and a dependency for a single use. pg-boss is deferred until scheduled or delayed jobs are needed (reconciliation, retention, reminders: P2-LN37 onwards); at that point it is adopted by ADR and the relay may stay as is.
- **The relay runs as a separate process** (`pnpm worker`, `node dist/worker.js`), using the same codebase and `DATABASE_URL`. Several instances may run at once.
- **Data access** remains plain parameterised SQL through the `SqlExecutor` port in the kernel; Kysely has not been introduced yet.

## Hosting note (open decision for the owner)
PostgreSQL may be hosted on a managed provider (Supabase Postgres is a candidate since it is already used elsewhere by the owner). The NestJS API needs a long-running Node host (container platform or VPS); static serverless hosting alone is not enough because of background jobs. Auth is **not** delegated to a provider (ADR-0008) so the choice of host does not lock the product in. Recorded in `docs/DEPLOYMENT_GUIDE.md`.

## Alternatives considered
- Django/Python: excellent admin and ORM, but splits the language from the web client and the shared contract model.
- Prisma/Drizzle ORMs: rejected for ledger-critical paths; may be used for simple read models later if justified by ADR.
- Next.js full-stack: couples API to the web host and complicates background jobs and mobile/API clients.

## Consequences
Single-language team, strong compile-time guarantees, real-DB testing. Cost: Kysely requires more hand-written SQL than an ORM.
