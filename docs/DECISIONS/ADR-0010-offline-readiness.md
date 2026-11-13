# ADR-0010: Offline readiness without offline infrastructure (yet)

- Status: Proposed (awaiting Phase 0 review)
- Date: 2026-11-13

## Decision
Phases 1–4 stay online-first but adopt the conventions that make Phase 5 offline POS possible without rework:
- **Client-generated UUIDv7 identifiers** for sales, payments and movements created at the point of sale.
- **Idempotency keys** on every mutating command (ADR-0004), so a flaky connection can safely resubmit.
- **Commands, not state sync:** the future offline client queues commands (`CompleteSale`, `RecordPayment`) rather than syncing table rows.
- **Server assigns legal document numbers** on acceptance; offline clients show a provisional local reference and receive the final number on sync.
- **Conflicts are business events, not overwrites:** e.g. a synced sale that drives stock negative is accepted (the sale happened) and raises a reconciliation issue.
- The web client is built as a PWA with a service worker shell from Phase 1 (read-only caching only) so installability is proven early.

## Not done until Phase 5
Local database, sync protocol, conflict UI, device registration (P5-LN07, P5-LN08).
