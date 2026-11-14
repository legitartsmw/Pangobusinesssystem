import { z } from 'zod';

/**
 * Domain event envelope (docs/EVENT_CATALOGUE.md §1). Events are immutable facts named in the
 * past tense, written to the outbox in the same transaction as the change they describe.
 * Delivery is at-least-once: consumers must be idempotent (ADR-0004).
 */
export const EVENT_TYPE_PATTERN = /^[A-Z][A-Za-z0-9]*$/;

export const EventActor = z.object({
  type: z.enum(['user', 'system', 'automation', 'ai_approved']),
  /** null for anonymous system actors (e.g. scheduled jobs without an owning user). */
  id: z.uuid().nullable(),
});
export type EventActor = z.infer<typeof EventActor>;

export const EventEnvelope = z.object({
  eventId: z.uuid(),
  type: z.string().regex(EVENT_TYPE_PATTERN, 'must be PascalCase'),
  version: z.number().int().positive(),
  occurredAt: z.iso.datetime(),
  organizationId: z.uuid(),
  branchId: z.uuid().nullable(),
  actor: EventActor,
  aggregate: z.object({ type: z.string().min(1), id: z.uuid() }),
  /** Strictly increasing per aggregate, in commit order. */
  sequence: z.number().int().positive(),
  correlationId: z.uuid(),
  causationId: z.uuid().nullable(),
  /** Request that produced the event, when there was one. */
  requestId: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
});
export type EventEnvelope = z.infer<typeof EventEnvelope>;

/** Name of the request header carrying the client-generated idempotency key. */
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
