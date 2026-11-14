# P1-LN00 Repository scaffold

**Status:** Tested, awaiting review · **Commit:** 90be7d7 · **Date:** 2026-11-13

## Summary
The empty repository became a working pnpm monorepo that builds, lints, type-checks and tests, with a health-checked API and a placeholder web app.

## What was built
- Monorepo: `apps/api` (NestJS 12 on Fastify 5), `apps/web` (React 19 + Vite 8), `packages/contracts`, `packages/kernel`, `packages/modules/{foundation,finance}`, `db/migrations`, `docs/`.
- TypeScript strict, ESLint with module-boundary rules (ADR-0011), Prettier, Vitest.
- Validated environment configuration (boot fails naming the missing variable, never echoing values).
- `/health` (liveness) and `/ready` (200 with database, 503 without).
- `docker-compose.yml` for local PostgreSQL 16, `.env.example`, GitHub Actions workflow.

## Run and verify
```
pnpm install
pnpm db:up            # or point DATABASE_URL at any PostgreSQL 16
pnpm dev
CI=true TEST_DATABASE_URL=postgres://… pnpm test
```

## Evidence
21 tests passed from a clean clone; CI guard fails when `TEST_DATABASE_URL` is unset; live `/health` and `/ready` checked; audit clean. Full table: register evidence log.

## Deviations
Integration tests use `TEST_DATABASE_URL` instead of Testcontainers (no Docker daemon available); recorded in ADR-0002.

## Known limitations
GitHub Actions workflow and `docker-compose.yml` have never run (no remote repository, no Docker here). No end-to-end tests yet. The web app is a placeholder page.

## Next
P1-LN11 (platform kernel).
