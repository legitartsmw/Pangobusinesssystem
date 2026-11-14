import type { SqlExecutor } from '@sme/kernel';

export interface DeadLetter {
  id: string;
  type: string;
  organizationId: string;
  aggregateType: string;
  aggregateId: string;
  sequence: number;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

/** Operations view of events parked after exhausting their retries (oldest first). */
export async function listDeadLetters(tx: SqlExecutor, limit = 100): Promise<DeadLetter[]> {
  const { rows } = await tx.query<{
    id: string;
    type: string;
    organization_id: string;
    aggregate_type: string;
    aggregate_id: string;
    sequence: string;
    attempts: number;
    last_error: string | null;
    created_at: Date;
  }>(
    `SELECT id, type, organization_id, aggregate_type, aggregate_id, sequence, attempts,
            last_error, created_at
       FROM outbox_events WHERE status = 'dead_letter'
      ORDER BY created_at, id LIMIT $1`,
    [limit],
  );
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    organizationId: row.organization_id,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    sequence: Number(row.sequence),
    attempts: row.attempts,
    lastError: row.last_error,
    createdAt: row.created_at.toISOString(),
  }));
}

/**
 * Makes dead letters deliverable again (all of them, or just `ids`) after the underlying fault
 * is fixed. Consumers that already applied the event are skipped on redelivery through
 * `processed_events`, so replay never repeats an effect. Returns the requeued event ids.
 */
export async function requeueDeadLetters(
  tx: SqlExecutor,
  ids?: readonly string[],
): Promise<string[]> {
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE outbox_events
        SET status = 'pending', attempts = 0, available_at = now(), last_error = NULL
      WHERE status = 'dead_letter' AND ($1::uuid[] IS NULL OR id = ANY($1::uuid[]))
      RETURNING id`,
    [ids ? [...ids] : null],
  );
  return rows.map((row) => row.id);
}

export interface OutboxStats {
  pending: number;
  delivered: number;
  deadLetter: number;
  /** Age of the oldest event still waiting for delivery; the primary "relay is stuck" signal. */
  oldestPendingSeconds: number | null;
}

export async function outboxStats(tx: SqlExecutor): Promise<OutboxStats> {
  const { rows } = await tx.query<{
    pending: string;
    delivered: string;
    dead_letter: string;
    oldest: string | null;
  }>(
    `SELECT count(*) FILTER (WHERE status = 'pending')     AS pending,
            count(*) FILTER (WHERE status = 'delivered')   AS delivered,
            count(*) FILTER (WHERE status = 'dead_letter') AS dead_letter,
            extract(epoch FROM now() - min(created_at) FILTER (WHERE status = 'pending')) AS oldest
       FROM outbox_events`,
  );
  const row = rows[0];
  return {
    pending: Number(row?.pending ?? 0),
    delivered: Number(row?.delivered ?? 0),
    deadLetter: Number(row?.dead_letter ?? 0),
    oldestPendingSeconds: row?.oldest == null ? null : Number(row.oldest),
  };
}
