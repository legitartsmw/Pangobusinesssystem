import { EVENT_TYPE_PATTERN } from '@sme/contracts';
import type { EventActor, EventEnvelope } from '@sme/contracts';
import { systemClock } from './clock.js';
import type { Clock } from './clock.js';
import { isUuid, uuidv7 } from './ids.js';
import { isSensitiveKey } from './logger.js';
import { getRequestContext } from './request-context.js';
import type { SqlExecutor } from './sql.js';

export class EventPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EventPayloadError';
  }
}

export const MAX_EVENT_PAYLOAD_BYTES = 256 * 1024;

/**
 * Validates and normalises an event payload to plain JSON. Rejects what would silently corrupt
 * or leak: bigint (money travels as integer strings), NaN/Infinity, secret-looking keys.
 */
export function toJsonPayload(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new EventPayloadError('Event payload must be a JSON object');
  }
  let json: string;
  try {
    json = JSON.stringify(payload, function (this: unknown, key: string, value: unknown) {
      if (typeof value === 'bigint') {
        throw new EventPayloadError(`Payload field "${key}" is a bigint; send it as a string`);
      }
      if (typeof value === 'number' && !Number.isFinite(value)) {
        throw new EventPayloadError(`Payload field "${key}" is not a finite number`);
      }
      if (key !== '' && !Array.isArray(this) && isSensitiveKey(key)) {
        throw new EventPayloadError(
          `Payload field "${key}" looks like a secret and is not allowed`,
        );
      }
      return value;
    });
  } catch (error) {
    if (error instanceof EventPayloadError) throw error;
    throw new EventPayloadError('Event payload is not serialisable to JSON');
  }
  if (Buffer.byteLength(json) > MAX_EVENT_PAYLOAD_BYTES) {
    throw new EventPayloadError(`Event payload exceeds ${MAX_EVENT_PAYLOAD_BYTES} bytes`);
  }
  return JSON.parse(json) as Record<string, unknown>;
}

export interface AppendEventInput {
  organizationId: string;
  branchId?: string | null;
  /** PascalCase past-tense name, e.g. SaleCompleted. */
  type: string;
  version?: number;
  aggregate: { type: string; id: string };
  payload: unknown;
  actor: EventActor;
  correlationId?: string;
  causationId?: string | null;
  occurredAt?: Date;
  /** Supply to make the event id deterministic (e.g. client-generated offline ids). */
  eventId?: string;
}

/**
 * Appends domain events to the outbox using the CALLER'S transaction, so an event exists if and
 * only if the business change it describes committed (ADR-0004). It never opens its own
 * transaction and never delivers anything: delivery is the relay's job.
 */
export class OutboxWriter {
  constructor(private readonly clock: Clock = systemClock) {}

  async append(tx: SqlExecutor, input: AppendEventInput): Promise<EventEnvelope> {
    if (!EVENT_TYPE_PATTERN.test(input.type)) {
      throw new EventPayloadError(`Event type "${input.type}" must be PascalCase`);
    }
    const version = input.version ?? 1;
    if (!Number.isInteger(version) || version < 1)
      throw new EventPayloadError('Invalid event version');
    for (const [label, id] of [
      ['organizationId', input.organizationId],
      ['aggregate.id', input.aggregate.id],
    ] as const) {
      if (!isUuid(id)) throw new EventPayloadError(`${label} must be a UUID`);
    }
    if (input.aggregate.type.length === 0)
      throw new EventPayloadError('aggregate.type is required');
    const payload = toJsonPayload(input.payload);

    // Per-aggregate sequence. The row lock taken here is held until the caller's transaction
    // ends, so concurrent writers to one aggregate are serialised and sequence order equals
    // commit order.
    const { rows } = await tx.query<{ last_sequence: string }>(
      `INSERT INTO outbox_sequences (organization_id, aggregate_type, aggregate_id, last_sequence)
       VALUES ($1, $2, $3, 1)
       ON CONFLICT (organization_id, aggregate_type, aggregate_id)
       DO UPDATE SET last_sequence = outbox_sequences.last_sequence + 1
       RETURNING last_sequence`,
      [input.organizationId, input.aggregate.type, input.aggregate.id],
    );
    const sequence = Number(rows[0]?.last_sequence);

    const envelope: EventEnvelope = {
      eventId: input.eventId ?? uuidv7(),
      type: input.type,
      version,
      occurredAt: (input.occurredAt ?? this.clock.now()).toISOString(),
      organizationId: input.organizationId,
      branchId: input.branchId ?? null,
      actor: input.actor,
      aggregate: { type: input.aggregate.type, id: input.aggregate.id },
      sequence,
      correlationId: input.correlationId ?? uuidv7(),
      causationId: input.causationId ?? null,
      requestId: getRequestContext()?.requestId ?? null,
      payload,
    };

    await tx.query(
      `INSERT INTO outbox_events
         (id, organization_id, branch_id, type, version, aggregate_type, aggregate_id, sequence,
          payload, actor, correlation_id, causation_id, request_id, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12, $13, $14)`,
      [
        envelope.eventId,
        envelope.organizationId,
        envelope.branchId,
        envelope.type,
        envelope.version,
        envelope.aggregate.type,
        envelope.aggregate.id,
        envelope.sequence,
        JSON.stringify(envelope.payload),
        JSON.stringify(envelope.actor),
        envelope.correlationId,
        envelope.causationId,
        envelope.requestId,
        envelope.occurredAt,
      ],
    );
    return envelope;
  }
}
