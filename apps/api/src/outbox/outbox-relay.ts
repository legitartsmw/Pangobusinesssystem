import { backoffDelayMs, redact } from '@sme/kernel';
import type { EventEnvelope } from '@sme/contracts';
import type { Logger, SqlExecutor, SubscriberRegistry, TransactionRunner } from '@sme/kernel';

export interface RelayOptions {
  /** After this many failed deliveries an event is parked as a dead letter. Default 8. */
  maxAttempts?: number;
  /** Max events processed per drainOnce() call. Default 100. */
  batchLimit?: number;
  /** Idle wait between polls. Default 1000 ms. */
  pollIntervalMs?: number;
  /** Retry delay for the nth failed attempt (1-based). Default: 5 s doubling to 15 min. */
  backoff?: (attempt: number) => number;
}

interface OutboxRow {
  id: string;
  organization_id: string;
  branch_id: string | null;
  type: string;
  version: number;
  aggregate_type: string;
  aggregate_id: string;
  sequence: string;
  payload: Record<string, unknown>;
  actor: EventEnvelope['actor'];
  correlation_id: string;
  causation_id: string | null;
  request_id: string | null;
  occurred_at: Date;
  attempts: number;
}

// Claims the next due event. Two rules:
//  * SKIP LOCKED: concurrent relays never take the same row.
//  * Head-of-line per aggregate: an event is not claimable while an EARLIER event of the same
//    aggregate is still pending (including one waiting out a retry backoff, or one currently
//    locked by another relay), so per-aggregate delivery follows sequence order. Dead-lettered
//    events no longer block, so one poison event cannot freeze an aggregate forever; consumers
//    that need strict order must check `sequence` (docs/EVENT_CATALOGUE.md §4).
const CLAIM_SQL = `
  SELECT e.id, e.organization_id, e.branch_id, e.type, e.version, e.aggregate_type,
         e.aggregate_id, e.sequence, e.payload, e.actor, e.correlation_id, e.causation_id,
         e.request_id, e.occurred_at, e.attempts
    FROM outbox_events e
   WHERE e.status = 'pending'
     AND e.available_at <= now()
     AND NOT EXISTS (
           SELECT 1 FROM outbox_events earlier
            WHERE earlier.organization_id = e.organization_id
              AND earlier.aggregate_type  = e.aggregate_type
              AND earlier.aggregate_id    = e.aggregate_id
              AND earlier.sequence        < e.sequence
              AND earlier.status          = 'pending')
   ORDER BY e.available_at, e.id
   LIMIT 1
   FOR UPDATE OF e SKIP LOCKED`;

const MAX_ERROR_LENGTH = 2000;
const RELAY_ROLE = 'outbox_relay';
const APP_ROLE = 'app_user';

function toEnvelope(row: OutboxRow): EventEnvelope {
  return {
    eventId: row.id,
    type: row.type,
    version: row.version,
    occurredAt: row.occurred_at.toISOString(),
    organizationId: row.organization_id,
    branchId: row.branch_id,
    actor: row.actor,
    aggregate: { type: row.aggregate_type, id: row.aggregate_id },
    sequence: Number(row.sequence),
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    requestId: row.request_id,
    payload: row.payload,
  };
}

function describeError(error: unknown): string {
  const message = (redact(error) as { message?: unknown } | null)?.message;
  return String(typeof message === 'string' ? message : error).slice(0, MAX_ERROR_LENGTH);
}

/**
 * Delivers outbox events to in-process consumers, at least once (ADR-0004).
 *
 * Each event is handled in ONE database transaction that also holds the row lock: if the
 * process dies mid-way, the transaction rolls back and the event simply becomes claimable again.
 * Every consumer runs in its own savepoint together with its `processed_events` marker, so a
 * consumer's effect is applied once even when the event is redelivered because a *different*
 * consumer failed.
 */
export class OutboxRelay {
  private readonly maxAttempts: number;
  private readonly batchLimit: number;
  private readonly pollIntervalMs: number;
  private readonly backoff: (attempt: number) => number;

  private running = false;
  private loop: Promise<void> | undefined;
  private wake: (() => void) | undefined;

  constructor(
    private readonly db: TransactionRunner,
    private readonly registry: SubscriberRegistry,
    private readonly logger: Logger,
    options: RelayOptions = {},
  ) {
    this.maxAttempts = options.maxAttempts ?? 8;
    this.batchLimit = options.batchLimit ?? 100;
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.backoff = options.backoff ?? ((attempt) => backoffDelayMs(attempt));
  }

  /** Processes due events until none is claimable or `limit` is reached. Returns how many. */
  async drainOnce(limit: number = this.batchLimit): Promise<number> {
    let processed = 0;
    while (processed < limit && (await this.processNext())) processed += 1;
    return processed;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  /** Stops polling and waits for the event currently in flight to finish. */
  async stop(): Promise<void> {
    this.running = false;
    this.wake?.();
    await this.loop;
    this.loop = undefined;
  }

  private async run(): Promise<void> {
    while (this.running) {
      try {
        if ((await this.drainOnce()) > 0) continue; // more may be due: do not sleep
      } catch (error) {
        this.logger.error('Outbox relay iteration failed', { err: error });
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.pollIntervalMs);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = undefined;
    }
  }

  /**
   * Runs one consumer with exactly the privileges of a request for the event's organisation:
   * application role + tenant settings, so row-level security confines it to that tenant. Both
   * are SET LOCAL, so the enclosing savepoint rollback also restores the relay role on failure.
   */
  private async runAsTenant(
    tx: SqlExecutor,
    event: EventEnvelope,
    handler: (event: EventEnvelope, tx: SqlExecutor) => Promise<void>,
  ): Promise<void> {
    await tx.query(
      `SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true),
              set_config('app.request_id', $3, true)`,
      [event.organizationId, event.actor.id ?? '', event.requestId ?? ''],
    );
    await tx.query(`SET LOCAL ROLE ${APP_ROLE}`);
    await handler(event, tx);
    await tx.query(`SET LOCAL ROLE ${RELAY_ROLE}`);
    await tx.query(`SELECT set_config('app.org_id', '', true)`);
  }

  private async processNext(): Promise<boolean> {
    let deadLettered: { event: EventEnvelope; attempts: number; error: string } | undefined;

    const claimed = await this.db.transaction(async (tx) => {
      // Bookkeeping (claim, delivery state, processed markers) runs as the narrowly scoped relay
      // role; consumers switch to the application role for the event's own tenant below.
      await tx.query(`SET LOCAL ROLE ${RELAY_ROLE}`);
      const { rows } = await tx.query<OutboxRow>(CLAIM_SQL);
      const row = rows[0];
      if (!row) return false;
      const event = toEnvelope(row);

      const failures: Array<{ consumer: string; message: string }> = [];
      for (const subscription of this.registry.forEvent(event.type)) {
        await tx.query('SAVEPOINT consumer');
        try {
          const marker = await tx.query(
            'INSERT INTO processed_events (consumer, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [subscription.consumer, event.eventId],
          );
          // Already applied in an earlier delivery: skip, do not repeat the effect.
          if (marker.rowCount !== 0) await this.runAsTenant(tx, event, subscription.handler);
          await tx.query('RELEASE SAVEPOINT consumer');
        } catch (error) {
          // Undo this consumer's partial effects and its marker only; others are unaffected.
          await tx.query('ROLLBACK TO SAVEPOINT consumer');
          await tx.query('RELEASE SAVEPOINT consumer');
          failures.push({ consumer: subscription.consumer, message: describeError(error) });
        }
      }

      const attempts = row.attempts + 1;
      if (failures.length === 0) {
        await tx.query(
          `UPDATE outbox_events
              SET status = 'delivered', delivered_at = now(), attempts = $2, last_error = NULL
            WHERE id = $1`,
          [row.id, attempts],
        );
        return true;
      }

      const error = failures
        .map((f) => `${f.consumer}: ${f.message}`)
        .join('; ')
        .slice(0, MAX_ERROR_LENGTH);
      if (attempts >= this.maxAttempts) {
        await tx.query(
          `UPDATE outbox_events SET status = 'dead_letter', attempts = $2, last_error = $3 WHERE id = $1`,
          [row.id, attempts, error],
        );
        deadLettered = { event, attempts, error };
      } else {
        await tx.query(
          `UPDATE outbox_events
              SET attempts = $2, last_error = $3,
                  available_at = now() + ($4::bigint * interval '1 millisecond')
            WHERE id = $1`,
          [row.id, attempts, error, this.backoff(attempts)],
        );
        this.logger.warn('Outbox delivery failed; will retry', {
          eventId: event.eventId,
          type: event.type,
          attempts,
          error,
        });
      }
      return true;
    });

    if (deadLettered) {
      this.logger.error('Outbox event moved to dead letter', {
        eventId: deadLettered.event.eventId,
        type: deadLettered.event.type,
        organizationId: deadLettered.event.organizationId,
        attempts: deadLettered.attempts,
        error: deadLettered.error,
      });
    }
    return claimed;
  }
}

export type { SqlExecutor };
