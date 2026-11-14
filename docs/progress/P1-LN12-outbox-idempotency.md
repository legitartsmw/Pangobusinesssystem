# P1-LN12 Outbox, idempotency and event primitives

**Status:** Tested, awaiting review · **Commits:** d13e1db (code), a358777 (evidence) · **Date:** 2026-11-14

## Summary
One business action can now safely produce many outcomes. Events are saved in the same transaction as the change, delivered to consumers at least once without repeating their effects, and a retried request cannot run twice.

## What was built
- **Database (migration 0002):** `outbox_events` (content immutable via trigger), `outbox_sequences`, `processed_events`, `idempotency_keys`.
- **Writing events:** `OutboxWriter` works inside any transaction; gapless per-aggregate sequence numbers; rejects secrets, bigint/NaN, circular and oversized payloads. `EventEnvelope` type in `packages/contracts`.
- **Delivering events:** `OutboxRelay` claims events with `SKIP LOCKED`, keeps order per aggregate, runs each consumer in its own savepoint with its `processed_events` marker, retries with backoff (5 s doubling to 15 min), dead-letters after 8 attempts. Runs as its own process: `pnpm worker`.
- **Operations:** `listDeadLetters`, `requeueDeadLetters`, `outboxStats`; runbook `docs/runbooks/replay-dead-letters.md`.
- **Transactions:** `DatabaseService.transaction()` with nested joining, ambient transaction, safe handling of killed connections.
- **Command idempotency:** `@Idempotent()` decorator and interceptor. Same key and request → stored response (`Idempotent-Replayed: true`); different request → 409; simultaneous duplicates wait for the original; errors are never cached; keys expire after 24 h.

## Run and verify
```
pnpm worker
CI=true TEST_DATABASE_URL=postgres://… pnpm test      # 211 tests at this node
```
Docs: `docs/EVENT_CATALOGUE.md` (consumer contract), `docs/API_SPECIFICATION.md` §3, ADR-0004 implementation notes.

## Acceptance → evidence
All spec criteria are mapped to named tests in the register (P1-LN12 table). Highlights: 1,000 events, two workers, exactly once and in order across 20 aggregates; a connection killed mid-handler leaves nothing half-applied; 10 concurrent identical requests run once.

## Deviations
Plain polling relay instead of pg-boss (ADR-0002); tables are tenant-aware but row-level security waits for P1-LN04.

## Known limitations
No `reconciliation_issues` raised for dead letters yet (P2-LN37); delivered-event pruning and expired-key purge not scheduled; no dead-letter screen or permission yet; idempotency uses a shared public scope until authentication exists; webhook delivery not built.

## Carry-overs
P1-LN04 must give the relay a cross-tenant role and swap in the authenticated organisation as the idempotency scope (recorded on that node's card).

## Next
P1-LN01 (organisation data model) or P1-LN03 (authentication).
