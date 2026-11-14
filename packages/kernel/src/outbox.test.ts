import { EventEnvelope } from '@sme/contracts';
import { describe, expect, it } from 'vitest';
import { backoffDelayMs } from './backoff.js';
import { ManualClock } from './clock.js';
import { canonicalJson, requestFingerprint } from './idempotency.js';
import { uuidv7 } from './ids.js';
import { Money } from './money.js';
import {
  EventPayloadError,
  MAX_EVENT_PAYLOAD_BYTES,
  OutboxWriter,
  toJsonPayload,
} from './outbox.js';
import { runWithRequestContext } from './request-context.js';
import type { SqlExecutor } from './sql.js';
import { SubscriberRegistry } from './subscribers.js';

class FakeExecutor implements SqlExecutor {
  readonly calls: Array<{ text: string; values: readonly unknown[] }> = [];
  constructor(private readonly sequence = 1) {}
  async query<R extends object>(text: string, values: readonly unknown[] = []) {
    this.calls.push({ text, values });
    const rows = text.includes('outbox_sequences')
      ? [{ last_sequence: String(this.sequence) }]
      : [];
    return { rows: rows as unknown as R[], rowCount: rows.length };
  }
}

const org = uuidv7();
const aggregateId = uuidv7();
const base = {
  organizationId: org,
  type: 'SaleCompleted',
  aggregate: { type: 'Sale', id: aggregateId },
  payload: { total: '125000' },
  actor: { type: 'user' as const, id: uuidv7() },
};

describe('toJsonPayload', () => {
  it('returns a plain JSON copy and honours toJSON (Money becomes an integer string DTO)', () => {
    const money = Money.fromMinor(12550n, { code: 'MWK', exponent: 2 });
    const payload = toJsonPayload({ total: money, at: new Date('2026-01-01T00:00:00Z'), n: 3 });
    expect(payload).toEqual({
      total: { amount: '12550', currency: 'MWK' },
      at: '2026-01-01T00:00:00.000Z',
      n: 3,
    });
  });

  it.each([
    ['bigint', { amount: 5n }, /bigint/],
    ['NaN', { n: NaN }, /finite/],
    ['Infinity', { n: Infinity }, /finite/],
    ['a password key', { user: { password: 'x' } }, /secret/],
    ['a token key', { sessionToken: 'x' }, /secret/],
    ['an authorization key', { headers: { Authorization: 'Bearer x' } }, /secret/],
  ])('rejects %s', (_label, payload, pattern) => {
    expect(() => toJsonPayload(payload)).toThrow(pattern);
  });

  it.each([null, undefined, 'text', 5, [1, 2]])('rejects the non-object payload %j', (value) => {
    expect(() => toJsonPayload(value)).toThrow(EventPayloadError);
  });

  it('rejects circular structures and oversized payloads', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => toJsonPayload(circular)).toThrow(/serialis/);
    expect(() => toJsonPayload({ blob: 'x'.repeat(MAX_EVENT_PAYLOAD_BYTES) })).toThrow(/exceeds/);
  });

  it('allows sensitive-looking words inside values and array items', () => {
    expect(toJsonPayload({ note: 'password reset requested', list: [{ ok: true }] })).toBeTruthy();
  });
});

describe('OutboxWriter', () => {
  const clock = new ManualClock('2026-11-13T20:04:11.120Z');
  const writer = new OutboxWriter(clock);

  it('returns a valid envelope and writes sequence then event in the caller transaction', async () => {
    const tx = new FakeExecutor(7);
    const envelope = await writer.append(tx, base);
    expect(() => EventEnvelope.parse(envelope)).not.toThrow();
    expect(envelope).toMatchObject({
      type: 'SaleCompleted',
      version: 1,
      sequence: 7,
      occurredAt: '2026-11-13T20:04:11.120Z',
      branchId: null,
      causationId: null,
      requestId: null,
      payload: { total: '125000' },
    });
    expect(tx.calls).toHaveLength(2);
    expect(tx.calls[0]?.text).toContain('outbox_sequences');
    expect(tx.calls[1]?.text).toContain('INSERT INTO outbox_events');
    expect(tx.calls[1]?.values).toContain(envelope.eventId);
  });

  it('attaches the ambient request id', async () => {
    const envelope = await runWithRequestContext({ requestId: 'req_abc' }, () =>
      writer.append(new FakeExecutor(), base),
    );
    expect(envelope.requestId).toBe('req_abc');
  });

  it('honours explicit ids, branch, causation and version', async () => {
    const ids = {
      eventId: uuidv7(),
      correlationId: uuidv7(),
      causationId: uuidv7(),
      branchId: uuidv7(),
    };
    const envelope = await writer.append(new FakeExecutor(), { ...base, ...ids, version: 2 });
    expect(envelope).toMatchObject({ ...ids, version: 2 });
  });

  it.each([
    ['a lowercase type', { type: 'saleCompleted' }],
    ['a type with spaces', { type: 'Sale Completed' }],
    ['a non-UUID organisation', { organizationId: 'nope' }],
    ['a non-UUID aggregate id', { aggregate: { type: 'Sale', id: 'nope' } }],
    ['an empty aggregate type', { aggregate: { type: '', id: aggregateId } }],
    ['version 0', { version: 0 }],
    ['a secret in the payload', { payload: { apiKey: 'k' } }],
  ])('rejects %s before touching the database', async (_label, override) => {
    const tx = new FakeExecutor();
    await expect(writer.append(tx, { ...base, ...override })).rejects.toThrow(EventPayloadError);
    expect(tx.calls).toHaveLength(0);
  });
});

describe('request fingerprint', () => {
  const parts = { method: 'post', url: '/sales/1/complete', body: { b: 1, a: { y: 2, x: 1 } } };

  it('ignores key order and method case, and is a SHA-256 hex digest', () => {
    const reordered = {
      method: 'POST',
      url: '/sales/1/complete',
      body: { a: { x: 1, y: 2 }, b: 1 },
    };
    expect(requestFingerprint(parts)).toBe(requestFingerprint(reordered));
    expect(requestFingerprint(parts)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes with the body, URL (including query) and method', () => {
    const original = requestFingerprint(parts);
    expect(requestFingerprint({ ...parts, body: { ...parts.body, b: 2 } })).not.toBe(original);
    expect(requestFingerprint({ ...parts, url: '/sales/2/complete' })).not.toBe(original);
    expect(requestFingerprint({ ...parts, url: '/sales/1/complete?x=1' })).not.toBe(original);
    expect(requestFingerprint({ ...parts, method: 'PUT' })).not.toBe(original);
  });

  it('treats a missing body and null identically and keeps array order significant', () => {
    expect(requestFingerprint({ ...parts, body: undefined })).toBe(
      requestFingerprint({ ...parts, body: null }),
    );
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });
});

describe('backoffDelayMs', () => {
  it('doubles from the base up to the cap', () => {
    expect([1, 2, 3, 4].map((n) => backoffDelayMs(n))).toEqual([5000, 10000, 20000, 40000]);
    expect(backoffDelayMs(50)).toBe(900_000);
    expect(backoffDelayMs(3, { baseMs: 100, maxMs: 250 })).toBe(250);
  });

  it('rejects invalid attempts', () => {
    for (const bad of [0, -1, 1.5, NaN]) expect(() => backoffDelayMs(bad)).toThrow(RangeError);
  });
});

describe('SubscriberRegistry', () => {
  const handler = async () => undefined;

  it('matches by event type and wildcard', () => {
    const registry = new SubscriberRegistry();
    registry.subscribe({ consumer: 'dashboards', eventTypes: ['SaleCompleted'], handler });
    registry.subscribe({ consumer: 'audit-copy', eventTypes: '*', handler });
    expect(registry.forEvent('SaleCompleted').map((s) => s.consumer)).toEqual([
      'dashboards',
      'audit-copy',
    ]);
    expect(registry.forEvent('StockAdjusted').map((s) => s.consumer)).toEqual(['audit-copy']);
    expect(registry.size).toBe(2);
  });

  it('rejects duplicate, badly named and empty subscriptions', () => {
    const registry = new SubscriberRegistry();
    registry.subscribe({ consumer: 'a', eventTypes: '*', handler });
    expect(() => registry.subscribe({ consumer: 'a', eventTypes: '*', handler })).toThrow(
      /already/,
    );
    expect(() => registry.subscribe({ consumer: 'Bad Name', eventTypes: '*', handler })).toThrow(
      /Invalid/,
    );
    expect(() => registry.subscribe({ consumer: 'b', eventTypes: [], handler })).toThrow(
      /no events/,
    );
  });
});
