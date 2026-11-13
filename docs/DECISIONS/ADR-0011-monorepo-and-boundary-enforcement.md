# ADR-0011: Monorepo layout and module boundary enforcement

- Status: Proposed (awaiting Phase 0 review)
- Date: 2026-11-13

## Layout
```
apps/
  api/            NestJS application (composition root, HTTP, workers)
  web/            React PWA
packages/
  contracts/      Zod schemas, DTO types, event types, error codes (shared)
  kernel/         Money, ids, clock, result types, tenant context, outbox primitives
  modules/
    foundation/ crm-sales/ pos/ inventory/ procurement/ finance/
    cost-intelligence/ hr/ projects/ reporting/ automation-ai/ integrations/
db/
  migrations/     Ordered SQL migrations
  seeds/          Reference data only (currencies, units, default chart templates)
docs/
```
Each module exposes only `src/public.ts`.

## Enforcement
- ESLint `no-restricted-imports` / dependency-cruiser rule: imports between modules must target `@sme/<module>` (public entry) only.
- Allowed dependency direction is declared in `docs/DOMAIN_MODEL.md` and checked in CI (e.g. `foundation` depends on nothing; `finance` may not depend on `pos`).
- CI check: every tenant table has RLS and a policy (ADR-0003).
- CI check: no module reads another module's tables (query linting by table ownership manifest).

## Consequences
The monolith keeps microservice-like discipline; extracting a module later is a mechanical task.
