# ADR-0004: Consistency tiers, transactional outbox and idempotent handling

- Status: Proposed (awaiting Phase 0 review) — **deviates slightly from a literal reading of the master prompt; see below**
- Date: 2026-11-13

## Context
The master prompt wants one business action to produce many outcomes, with no duplicate stock or journal entries on retry, and no silent inconsistency. It also lists events such as `SaleCompleted` that trigger downstream operations.

## Decision: two tiers
**Tier 1 — Invariant effects, same database transaction.** Effects that must never diverge from the originating record are executed synchronously, inside the same transaction, by the owning modules' application services called from the orchestrating use case:
- sale / invoice / goods-receipt / adjustment record
- stock movements and stock balances
- journal entries (revenue, COGS, cash/AR, tax, inventory)
- payment allocations, customer/supplier balances
- the outbox row for the domain event

If any step fails the whole transaction rolls back. A sale therefore cannot exist without its stock deduction and journals.

**Tier 2 — Derived effects, asynchronous via outbox.** Notifications, dashboards/read-model refresh, automation rules, anomaly checks, webhooks and AI signals consume events delivered from the outbox. Failure here never invalidates the business record.

Tier 1 handlers are *domain services*, not event subscribers, because a retried subscriber is the main source of double posting. Events are still emitted (Tier 2 and external integrations) and carry the facts of what Tier 1 did.

## Outbox
- `outbox_events` row inserted in the same transaction as the business change.
- A relay (pg-boss worker) claims rows with `FOR UPDATE SKIP LOCKED`, publishes to in-process subscribers and webhook adapters, and marks them delivered. At-least-once delivery.
- Retries use exponential backoff; after N failures the event moves to `dead_letter` with the error and is visible in an operations screen.

## Idempotency (three independent guards)
1. **Command level:** every mutating command accepts an `Idempotency-Key` (client-generated UUID, also the offline-sync key). Stored in `idempotency_keys` with request hash and stored response; replays return the stored result.
2. **Posting level:** unique constraints on business effects, e.g. `journal_entries (organization_id, source_type, source_id, purpose)` and `stock_movements (organization_id, source_type, source_id, source_line_id, purpose)`. A second attempt to post the same effect fails at the database.
3. **Consumer level:** `processed_events (consumer, event_id)` unique; Tier 2 handlers insert it in the same transaction as their own effect.

## Reconciliation
Scheduled jobs verify: stock balance = sum of movements; inventory control account = stock valuation; AR/AP control accounts = open sub-ledger items; every completed source document has its expected journals/movements; outbox backlog and dead letters. Findings are recorded as `reconciliation_issues` and alerted, never auto-corrected silently (P2-LN37).

## Implementation notes (P1-LN12, 2026-11-14)
- **Sequencing.** Each aggregate has a counter row (`outbox_sequences`) locked until commit, so concurrent writers on one aggregate serialise and sequences are gapless; a rolled-back transaction consumes nothing.
- **Relay.** Claims one event at a time (`FOR UPDATE SKIP LOCKED`) and handles it in one transaction that also holds the row lock; a crash rolls everything back and the event is simply claimed again. An event is not claimable while an earlier `pending` event of the same aggregate exists (head-of-line, per aggregate only). Dead letters do not block.
- **Consumers** each run in a savepoint together with their `processed_events` insert. Failure rolls back that consumer only; the event is retried while other consumers' effects stay committed and are skipped on redelivery.
- **Immutability.** A database trigger forbids changing event content, reopening a delivered event, and deleting anything that is not delivered (retention may delete delivered rows).
- **Command idempotency** inserts the key row in the business transaction (`INSERT … ON CONFLICT DO NOTHING`). A concurrent duplicate blocks on the unique index until the original commits (then replays) or rolls back (then executes), so no "in progress" state exists. `lock_timeout` bounds the wait.
- **Dead-letter operations** (`listDeadLetters`, `requeueDeadLetters`, `outboxStats`) are application functions; the screen and `platform.ops` permission come later. Raising `reconciliation_issues` on dead letters belongs to P2-LN37.

## Consequences
Strong correctness for money and stock; simple mental model; slightly more coupling between modules at orchestration points (managed via public service interfaces). Tier 2 gives the event-driven extensibility the product vision requires.
