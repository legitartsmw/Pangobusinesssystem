# Deployment Guide

Status: Phase 0 plan. Concrete provider choices are an open decision for the owner (see ADR-0002).

## 1. Topology

```
Client (PWA) ─▶ CDN/static host ─▶ API service (Node, N instances)
                                   Worker service (outbox relay, jobs)
                                   ─▶ PostgreSQL (primary + PITR backups)
                                   ─▶ Object storage (documents, imports)
```
- `web` can be hosted as static assets (any static host / CDN).
- `api` and `worker` are the same container image with different start commands (`api`, `worker`). They require a long-running container platform or VPS; static/serverless-only hosting does not fit background jobs.
- PostgreSQL may be a managed service (a managed Postgres such as Supabase is acceptable provided RLS, extensions, PITR and a non-BYPASSRLS application role are available).

## 2. Environments and promotion
`local` → `ci` → `staging` → `production`. Same image promoted unchanged; configuration via environment variables. Database migrations run as a separate release step with the `migrator` role before new application instances start. Migrations are backward compatible with the previous app version (expand/contract) so rollbacks are safe.

## 3. Configuration (names only)
`DATABASE_URL`, `DATABASE_MIGRATOR_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `APP_BASE_URL`, `CORS_ORIGINS`, `OBJECT_STORAGE_*`, `SMTP_*`/`EMAIL_PROVIDER_*`, `SMS_PROVIDER_*`, `LOG_LEVEL`, `SENTRY_DSN` (optional). Secrets come from the platform secret store.

Authentication settings (all optional, defaults shown in `.env.example`): `APP_ORIGINS` (browser origins allowed to call the API with cookies, comma-separated; set to the real web origin), `SESSION_IDLE_MINUTES`, `SESSION_ABSOLUTE_MINUTES`, `COOKIE_SECURE` (must be true in production; the API refuses to start otherwise) and `TRUST_PROXY` (set to `true` only behind a trusted reverse proxy, otherwise login throttling sees the proxy's address for every client).

## 3a. Database roles per environment
Run once per environment, as an administrator, after the first `pnpm db:migrate` has created `app_user`:
```sql
CREATE ROLE sme_app LOGIN PASSWORD '<from the secret store>';
GRANT app_user TO sme_app;
```
For the worker use a separate login that is a member of both roles (`outbox_relay` is created by migration 0005 and is NOLOGIN):
```sql
CREATE ROLE sme_worker LOGIN PASSWORD '<from the secret store>';
GRANT app_user, outbox_relay TO sme_worker;
```
The migrator login must be a superuser or have BYPASSRLS, because forced RLS also binds table owners. In production the API and worker refuse to start if their login is a superuser or BYPASSRLS. After migrating, run `pnpm db:check-rls`.

`DATABASE_URL` uses `sme_app`; `DATABASE_MIGRATOR_URL` uses a separate privileged login that owns the schema. The application login must never be a superuser or have BYPASSRLS (ADR-0003).

## 4. Release process
1. Merge to `main` after required CI checks.
2. Build image, tag with commit SHA, push.
3. Deploy to staging, run migrations, smoke tests + E2E.
4. Manual approval → production: migrate, rolling deploy API, then worker.
5. Post-deploy checks: health, outbox backlog, error rate. Roll back image if thresholds breached.

## 5. Backups and disaster recovery
| Item | Target (to confirm) |
|---|---|
| Backups | daily full + continuous WAL (PITR), encrypted, stored in a different region/account |
| RPO | ≤ 15 minutes |
| RTO | ≤ 4 hours |
| Restore drill | quarterly, documented with timings |
| Tenant export | per-organisation export tool (P5-LN12) |

## 6. Observability
Structured logs, request metrics (latency, errors), job queue depth, outbox lag, dead-letter count, reconciliation issue count, DB health (connections, locks, replication). Alerts to the on-call channel. Production monitoring is built out in P5-LN11; Phase 1 ships health endpoints and structured logging.

## 7. Operational runbooks (to write as features land)
Restore from backup; replay dead-letter events; close/reopen a financial period; rotate secrets; onboard/offboard a tenant; investigate a reconciliation issue.

## 8. Local development
```
pnpm install
cp .env.example .env
pnpm db:up                       # PostgreSQL 16 via docker compose
pnpm dev                         # api on :3000, web on :5173
TEST_DATABASE_URL=postgres://sme:sme@localhost:5432/sme_dev pnpm test
```
`pnpm db:migrate` applies `db/migrations` using `DATABASE_MIGRATOR_URL` (set in `.env`). Seed data arrives with P1-LN01.

## Hosting the web app on Netlify (P1-LN15)
`netlify.toml` builds `apps/web` and proxies `/api/*` to the API host so the session cookie is first-party. Replace `API_HOST` in the redirect with the deployed API's host, and set the API's `APP_ORIGINS` to the Netlify site URL and `COOKIE_SECURE=true`, `TRUST_PROXY=true`. The API needs Node 22 and PostgreSQL 16 with the login roles described above.

## Deploying the API on Render
`render.yaml` defines a Postgres 16 database and the API web service (build, migrate before each deploy, health check on `/ready`).

One-time database setup (run once as the database owner, after the first deploy has applied migrations):
```sql
CREATE ROLE sme_app LOGIN PASSWORD '<generate a long random value>';
GRANT app_user TO sme_app;
```
Set `DATABASE_URL` to the `sme_app` connection string (same host and database) and redeploy. In production the API refuses to start if its login is a superuser or BYPASSRLS.

**Verify before trusting it:** run `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;` as the migrator login. Migration 0006's lookup functions rely on the migrator being a superuser or BYPASSRLS (see ADR-0003). If Render's database owner is neither, organisation switching returns 404 for everyone; tell me and the functions will be reworked to use explicit policies instead.

Then put the API's address into the `/api/*` redirect in `netlify.toml`, set `APP_ORIGINS` to the Netlify URL, and deploy the web app.
