# Runbook: replay dead-lettered events

**When:** the relay logs `Outbox event moved to dead letter`, or `outboxStats().deadLetter > 0`, or `oldestPendingSeconds` keeps growing.

> Stub (P1-LN12). Becomes an operations screen with the `platform.ops` permission later; until then these are application functions run by an engineer with database access.

1. **Look.** `listDeadLetters(tx)` returns id, type, organisation, aggregate, attempts and the last error (secrets are scrubbed). Equivalent SQL:
   `SELECT id, type, attempts, last_error FROM outbox_events WHERE status = 'dead_letter' ORDER BY created_at;`
2. **Fix the cause first.** A replay of an event that will fail again just dead-letters again after 8 attempts. Typical causes: a downstream service is down, a consumer bug (deploy the fix), bad event data (do not edit events; they are immutable. Fix the consumer to tolerate it).
3. **Requeue.** `requeueDeadLetters(tx, [ids])` (omit ids to requeue all). Events become `pending` with attempts reset; the running relay picks them up on its next poll.
4. **Verify.** `outboxStats(tx)` shows `deadLetter` falling and `pending` draining. Consumers that already applied an event are skipped through `processed_events`, so a replay never repeats an effect.
5. **Ordering caveat.** A replayed event may be delivered after later events of the same aggregate. Consumers compare `sequence` where order matters (docs/EVENT_CATALOGUE.md).

**Worker is not running?** `pnpm worker` (dev) or `node apps/api/dist/worker.js` (deployed). It stops cleanly on SIGINT/SIGTERM after finishing the event in flight.

**Housekeeping not automated yet:** delivered events are never pruned and expired idempotency keys are only removed when the same key is reused; `IdempotencyStore.purgeExpired` exists and a scheduled job will call it once scheduling lands.
