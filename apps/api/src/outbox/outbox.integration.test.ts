import { EventEnvelope } from '@sme/contracts';
import { OutboxWriter, SubscriberRegistry, createLogger, uuidv7 } from '@sme/kernel';
import type { AppendEventInput, Logger } from '@sme/kernel';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadEnv } from '../config/env.js';
import { DatabaseService } from '../database/database.service.js';
import { checkDatabaseRoles } from '../database/role-check.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { listDeadLetters, outboxStats, requeueDeadLetters } from './dead-letters.js';
import { OutboxRelay } from './outbox-relay.js';
import type { RelayOptions } from './outbox-relay.js';

const org = uuidv7();
const actor = { type: 'user' as const, id: uuidv7() };
const NO_DELAY: RelayOptions = { backoff: () => 0, pollIntervalMs: 20 };

const silent: Logger = createLogger({ level: 'error', sink: () => undefined });

describe.skipIf(!testDatabaseUrl)('transactional outbox against PostgreSQL', () => {
  let database: TestDatabase;
  let db: DatabaseService;
  const writer = new OutboxWriter();

  const input = (aggregateId = uuidv7(), type = 'SaleCompleted'): AppendEventInput => ({
    organizationId: org,
    type,
    aggregate: { type: 'Sale', id: aggregateId },
    payload: { total: '125000' },
    actor,
  });
  const append = (event: AppendEventInput) => db.transaction((tx) => writer.append(tx, event));
  const q = async <R extends object>(sql: string, values: unknown[] = []) =>
    (await db.executor().query<R>(sql, values)).rows;
  const status = async (id: string) =>
    (
      await q<{ status: string; attempts: number; last_error: string | null }>(
        'SELECT status, attempts, last_error FROM outbox_events WHERE id = $1',
        [id],
      )
    )[0];

  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    db = new DatabaseService(loadEnv({ DATABASE_URL: database.url, DATABASE_POOL_MAX: '10' }));
  });
  afterAll(async () => {
    await db.onModuleDestroy();
    await database.drop();
  });
  beforeEach(async () => {
    // TRUNCATE does not fire the row-level guard trigger, so tests can reset freely.
    await q('TRUNCATE outbox_events, outbox_sequences, processed_events');
    await q('DROP TABLE IF EXISTS effects');
    await q('CREATE TABLE effects (consumer text NOT NULL, event_id uuid NOT NULL)');
  });

  const relayWith = (registry: SubscriberRegistry, options: RelayOptions = NO_DELAY) =>
    new OutboxRelay(db, registry, silent, options);
  const effectCount = async (consumer?: string) =>
    Number(
      (
        await q<{ n: string }>(
          `SELECT count(*) AS n FROM effects WHERE $1::text IS NULL OR consumer = $1`,
          [consumer ?? null],
        )
      )[0]?.n,
    );

  describe('writing', () => {
    it('stores a valid pending event with a per-aggregate sequence', async () => {
      const aggregate = uuidv7();
      const first = await append(input(aggregate));
      const second = await append(input(aggregate));
      const other = await append(input());
      expect([first.sequence, second.sequence, other.sequence]).toEqual([1, 2, 1]);
      expect(() => EventEnvelope.parse(first)).not.toThrow();
      expect(await status(first.eventId)).toMatchObject({ status: 'pending', attempts: 0 });
    });

    it('leaves nothing behind when the business transaction rolls back (no event, no sequence gap)', async () => {
      const aggregate = uuidv7();
      await expect(
        db.transaction(async (tx) => {
          await writer.append(tx, input(aggregate));
          throw new Error('business rule failed');
        }),
      ).rejects.toThrow('business rule failed');
      expect(await q('SELECT 1 FROM outbox_events')).toHaveLength(0);
      expect((await append(input(aggregate))).sequence).toBe(1);
    });

    it('serialises 20 concurrent writers on one aggregate into sequences 1..20 without gaps', async () => {
      const aggregate = uuidv7();
      const events = await Promise.all(Array.from({ length: 20 }, () => append(input(aggregate))));
      expect(events.map((e) => e.sequence).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 20 }, (_, i) => i + 1),
      );
    });

    it('rejects a duplicate event id', async () => {
      const eventId = uuidv7();
      await append({ ...input(), eventId });
      await expect(append({ ...input(), eventId })).rejects.toThrow(/duplicate key/);
    });
  });

  describe('immutability guard', () => {
    it('forbids changing event content and deleting undelivered events', async () => {
      const event = await append(input());
      await expect(
        q(`UPDATE outbox_events SET payload = '{}'::jsonb WHERE id = $1`, [event.eventId]),
      ).rejects.toThrow(/immutable/);
      await expect(
        q(`UPDATE outbox_events SET type = 'Other' WHERE id = $1`, [event.eventId]),
      ).rejects.toThrow(/immutable/);
      await expect(q('DELETE FROM outbox_events WHERE id = $1', [event.eventId])).rejects.toThrow(
        /not delivered cannot be deleted/,
      );
    });

    it('allows delivery-state changes, retention deletes of delivered events, and forbids reopening', async () => {
      const event = await append(input());
      await q(`UPDATE outbox_events SET status = 'delivered', delivered_at = now() WHERE id = $1`, [
        event.eventId,
      ]);
      await expect(
        q(`UPDATE outbox_events SET status = 'pending' WHERE id = $1`, [event.eventId]),
      ).rejects.toThrow(/cannot be reopened/);
      await q('DELETE FROM outbox_events WHERE id = $1', [event.eventId]);
      expect(await q('SELECT 1 FROM outbox_events')).toHaveLength(0);
    });
  });

  describe('delivery', () => {
    it('delivers the full envelope to matching consumers only and marks the event delivered', async () => {
      const seen: unknown[] = [];
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'sales-view',
        eventTypes: ['SaleCompleted'],
        handler: async (event) => void seen.push(event),
      });
      registry.subscribe({
        consumer: 'stock-view',
        eventTypes: ['StockAdjusted'],
        handler: async () => void seen.push('WRONG'),
      });
      const written = await append(input());

      expect(await relayWith(registry).drainOnce()).toBe(1);
      expect(seen).toEqual([written]);
      expect(await status(written.eventId)).toMatchObject({ status: 'delivered', attempts: 1 });
      const [{ delivered_at }] = await q<{ delivered_at: Date }>(
        'SELECT delivered_at FROM outbox_events',
      );
      expect(delivered_at).toBeInstanceOf(Date);
    });

    it('marks an event with no subscribers delivered instead of leaving it pending forever', async () => {
      const written = await append(input());
      await relayWith(new SubscriberRegistry()).drainOnce();
      expect((await status(written.eventId))?.status).toBe('delivered');
    });

    it('does nothing when no event is due, and never delivers an event twice', async () => {
      const calls: string[] = [];
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'once',
        eventTypes: '*',
        handler: async (e) => void calls.push(e.eventId),
      });
      const relay = relayWith(registry);
      expect(await relay.drainOnce()).toBe(0);
      const written = await append(input());
      expect(await relay.drainOnce()).toBe(1);
      expect(await relay.drainOnce()).toBe(0);
      expect(calls).toEqual([written.eventId]);
    });

    it("applies a consumer's writes and its processed marker atomically with the delivery", async () => {
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'ledger',
        eventTypes: '*',
        handler: async (event, tx) => {
          await tx.query('INSERT INTO effects VALUES ($1, $2)', ['ledger', event.eventId]);
        },
      });
      const written = await append(input());
      await relayWith(registry).drainOnce();
      expect(await effectCount('ledger')).toBe(1);
      expect(
        await q('SELECT 1 FROM processed_events WHERE consumer = $1 AND event_id = $2', [
          'ledger',
          written.eventId,
        ]),
      ).toHaveLength(1);
    });
  });

  describe('failures and retries', () => {
    it('rolls back a failing consumer completely (effects and marker) and schedules a retry', async () => {
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'flaky',
        eventTypes: '*',
        handler: async (event, tx) => {
          await tx.query('INSERT INTO effects VALUES ($1, $2)', ['flaky', event.eventId]);
          throw new Error('downstream unavailable');
        },
      });
      const written = await append(input());
      await relayWith(registry, { backoff: () => 60_000 }).drainOnce();

      expect(await effectCount()).toBe(0);
      expect(await q('SELECT 1 FROM processed_events')).toHaveLength(0);
      expect(await status(written.eventId)).toMatchObject({
        status: 'pending',
        attempts: 1,
        last_error: 'flaky: downstream unavailable',
      });
    });

    it('survives a consumer SQL error without aborting the delivery transaction for other consumers', async () => {
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'good',
        eventTypes: '*',
        handler: async (event, tx) => {
          await tx.query('INSERT INTO effects VALUES ($1, $2)', ['good', event.eventId]);
        },
      });
      registry.subscribe({
        consumer: 'broken-sql',
        eventTypes: '*',
        handler: async (_event, tx) => {
          await tx.query('SELECT 1/0');
        },
      });
      const written = await append(input());
      await relayWith(registry, { backoff: () => 60_000 }).drainOnce();

      expect(await effectCount('good')).toBe(1);
      expect(await status(written.eventId)).toMatchObject({ status: 'pending', attempts: 1 });
    });

    it('applies each consumer exactly once even when a different consumer forces redelivery', async () => {
      let flakyCalls = 0;
      let goodCalls = 0;
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'good',
        eventTypes: '*',
        handler: async (event, tx) => {
          goodCalls += 1;
          await tx.query('INSERT INTO effects VALUES ($1, $2)', ['good', event.eventId]);
        },
      });
      registry.subscribe({
        consumer: 'flaky',
        eventTypes: '*',
        handler: async (event, tx) => {
          flakyCalls += 1;
          if (flakyCalls <= 2) throw new Error('not yet');
          await tx.query('INSERT INTO effects VALUES ($1, $2)', ['flaky', event.eventId]);
        },
      });
      const written = await append(input());
      const relay = relayWith(registry);

      await relay.drainOnce(); // good applied, flaky fails (attempt 1)
      await relay.drainOnce(); // good skipped via marker, flaky fails (attempt 2)
      await relay.drainOnce(); // good skipped, flaky succeeds (attempt 3)

      expect(goodCalls).toBe(1);
      expect(flakyCalls).toBe(3);
      expect(await effectCount('good')).toBe(1);
      expect(await effectCount('flaky')).toBe(1);
      expect(await status(written.eventId)).toMatchObject({ status: 'delivered', attempts: 3 });
    });

    it('does not retry before the backoff has elapsed', async () => {
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'always-fails',
        eventTypes: '*',
        handler: async () => {
          throw new Error('nope');
        },
      });
      const written = await append(input());
      const relay = relayWith(registry, { backoff: () => 60_000 });
      expect(await relay.drainOnce()).toBe(1);
      expect(await relay.drainOnce()).toBe(0);
      const [row] = await q<{ wait: string }>(
        'SELECT extract(epoch FROM available_at - now()) AS wait FROM outbox_events WHERE id = $1',
        [written.eventId],
      );
      expect(Number(row?.wait)).toBeGreaterThan(50);
    });

    it('survives the connection dying mid-handler: nothing is applied and the event is redelivered', async () => {
      let first = true;
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'crashy',
        eventTypes: '*',
        handler: async (event, tx) => {
          await tx.query('INSERT INTO effects VALUES ($1, $2)', ['crashy', event.eventId]);
          if (first) {
            first = false;
            // Handlers run as the unprivileged app role, so the "crash" comes from outside:
            // an administrator connection kills the backend serving this transaction.
            const { rows } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
            const admin = new pg.Client({ connectionString: database.url });
            await admin.connect();
            try {
              await admin.query('SELECT pg_terminate_backend($1)', [rows[0]?.pid]);
            } finally {
              await admin.end();
            }
            await tx.query('SELECT 1'); // the connection is gone: this throws
          }
        },
      });
      const written = await append(input());
      const relay = relayWith(registry);

      await expect(relay.drainOnce()).rejects.toThrow();
      expect(await effectCount()).toBe(0);
      expect(await q('SELECT 1 FROM processed_events')).toHaveLength(0);
      expect(await status(written.eventId)).toMatchObject({ status: 'pending', attempts: 0 });

      expect(await relay.drainOnce()).toBe(1);
      expect(await effectCount('crashy')).toBe(1);
      expect((await status(written.eventId))?.status).toBe('delivered');
    });
  });

  describe('dead letters', () => {
    it('parks a poison event after maxAttempts, scrubs secrets from the stored error, and replays after the fix', async () => {
      let healthy = false;
      let goodCalls = 0;
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'good',
        eventTypes: '*',
        handler: async (event, tx) => {
          goodCalls += 1;
          await tx.query('INSERT INTO effects VALUES ($1, $2)', ['good', event.eventId]);
        },
      });
      registry.subscribe({
        consumer: 'poison',
        eventTypes: '*',
        handler: async (event, tx) => {
          if (!healthy) throw new Error('cannot reach postgres://svc:hunter2@internal/db');
          await tx.query('INSERT INTO effects VALUES ($1, $2)', ['poison', event.eventId]);
        },
      });
      const written = await append(input());
      const relay = relayWith(registry, { ...NO_DELAY, maxAttempts: 3 });

      await relay.drainOnce();
      await relay.drainOnce();
      await relay.drainOnce();

      expect(await status(written.eventId)).toMatchObject({ status: 'dead_letter', attempts: 3 });
      expect(await relay.drainOnce()).toBe(0); // parked: no longer claimed
      const parked = await listDeadLetters(db.executor());
      expect(parked).toHaveLength(1);
      expect(parked[0]).toMatchObject({ id: written.eventId, type: 'SaleCompleted', attempts: 3 });
      expect(parked[0]?.lastError).toContain('poison:');
      expect(parked[0]?.lastError).not.toContain('hunter2');
      expect(await outboxStats(db.executor())).toMatchObject({ pending: 0, deadLetter: 1 });

      // Operator fixes the fault and replays.
      healthy = true;
      expect(await requeueDeadLetters(db.executor(), [written.eventId])).toEqual([written.eventId]);
      await relay.drainOnce();
      expect(await status(written.eventId)).toMatchObject({ status: 'delivered', attempts: 1 });
      expect(await effectCount('poison')).toBe(1);
      expect(await effectCount('good')).toBe(1); // not repeated by the replay
      expect(goodCalls).toBe(1);
    });

    it('requeues only the requested ids and ignores events that are not dead letters', async () => {
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'poison',
        eventTypes: '*',
        handler: async () => {
          throw new Error('x');
        },
      });
      const a = await append(input());
      const b = await append(input());
      await relayWith(registry, { ...NO_DELAY, maxAttempts: 1 }).drainOnce();
      expect((await listDeadLetters(db.executor())).map((d) => d.id).sort()).toEqual(
        [a.eventId, b.eventId].sort(),
      );
      expect(await requeueDeadLetters(db.executor(), [a.eventId])).toEqual([a.eventId]);
      expect((await status(a.eventId))?.status).toBe('pending');
      expect((await status(b.eventId))?.status).toBe('dead_letter');
      expect(await requeueDeadLetters(db.executor(), [a.eventId])).toEqual([]); // no longer dead
    });
  });

  describe('ordering', () => {
    it('holds back later events of an aggregate while an earlier one is pending, without blocking other aggregates', async () => {
      const delivered: string[] = [];
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'orders',
        eventTypes: '*',
        handler: async (event) => {
          if (event.type === 'FirstFails') throw new Error('transient');
          delivered.push(event.type);
        },
      });
      const x = uuidv7();
      await append(input(x, 'FirstFails'));
      await append(input(x, 'SecondForX'));
      await append(input(uuidv7(), 'OtherAggregate'));

      const relay = relayWith(registry, { backoff: () => 60_000, maxAttempts: 2 });
      await relay.drainOnce();
      expect(delivered).toEqual(['OtherAggregate']); // SecondForX must wait for FirstFails

      // Second attempt window is far in the future, so force it due and let it dead-letter.
      await q(`UPDATE outbox_events SET available_at = now() WHERE type = 'FirstFails'`);
      await relay.drainOnce();
      // Dead-lettered events no longer block the aggregate.
      expect(delivered).toEqual(['OtherAggregate', 'SecondForX']);
    });

    it('drains 1,000 events across 20 aggregates with two concurrent relays: exactly once, in order per aggregate', async () => {
      const aggregates = Array.from({ length: 20 }, () => uuidv7());
      // 1000 events, interleaved across aggregates, written in small concurrent batches.
      const planned = Array.from({ length: 1000 }, (_, i) => aggregates[i % 20] as string);
      for (let i = 0; i < planned.length; i += 10) {
        await Promise.all(planned.slice(i, i + 10).map((aggregate) => append(input(aggregate))));
      }

      const observed = new Map<string, number[]>();
      let calls = 0;
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'ordered',
        eventTypes: '*',
        handler: async (event, tx) => {
          calls += 1;
          const list = observed.get(event.aggregate.id) ?? [];
          list.push(event.sequence);
          observed.set(event.aggregate.id, list);
          await tx.query('INSERT INTO effects VALUES ($1, $2)', ['ordered', event.eventId]);
        },
      });
      const relayA = relayWith(registry);
      const relayB = relayWith(registry);

      for (let round = 0; round < 500; round++) {
        if ((await outboxStats(db.executor())).pending === 0) break;
        await Promise.all([relayA.drainOnce(), relayB.drainOnce()]);
      }

      expect(await outboxStats(db.executor())).toMatchObject({
        pending: 0,
        delivered: 1000,
        deadLetter: 0,
      });
      expect(calls).toBe(1000);
      expect(await effectCount('ordered')).toBe(1000);
      expect(await q('SELECT 1 FROM processed_events')).toHaveLength(1000);
      expect(observed.size).toBe(20);
      for (const sequences of observed.values()) {
        expect(sequences).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
      }
    }, 90_000);
  });

  describe('worker loop', () => {
    it('picks up events written after start(), and stop() waits for the loop to finish', async () => {
      const calls: string[] = [];
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'loop',
        eventTypes: '*',
        handler: async (event) => void calls.push(event.eventId),
      });
      const relay = relayWith(registry);
      relay.start();
      relay.start(); // idempotent

      const written = await append(input());
      const deadline = Date.now() + 5000;
      while (calls.length === 0 && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 20));
      expect(calls).toEqual([written.eventId]);

      await relay.stop();
      const later = await append(input());
      await new Promise((r) => setTimeout(r, 150));
      expect(calls).toEqual([written.eventId]); // stopped: later event untouched
      expect((await status(later.eventId))?.status).toBe('pending');
    });
  });

  describe('stats', () => {
    it('reports counts and the age of the oldest pending event', async () => {
      expect(await outboxStats(db.executor())).toEqual({
        pending: 0,
        delivered: 0,
        deadLetter: 0,
        oldestPendingSeconds: null,
      });
      await append(input());
      const stats = await outboxStats(db.executor());
      expect(stats).toMatchObject({ pending: 1, delivered: 0, deadLetter: 0 });
      expect(stats.oldestPendingSeconds).toBeGreaterThanOrEqual(0);
    });
  });

  describe('tenant isolation of consumers', () => {
    it('runs each handler as app_user inside the event organisation, and blocks cross-tenant writes', async () => {
      const otherOrg = uuidv7();
      const observed: Array<{ role: string; org: string }> = [];
      let crossTenantError = '';
      const registry = new SubscriberRegistry();
      registry.subscribe({
        consumer: 'probe',
        eventTypes: ['SaleCompleted'],
        handler: async (_event, tx) => {
          const row = (
            await tx.query<{ role: string; org: string }>(
              `SELECT current_user AS role, current_setting('app.org_id') AS org`,
            )
          ).rows[0];
          if (row) observed.push(row);
          await tx.query('SAVEPOINT probe_sp');
          try {
            await tx.query(
              `INSERT INTO idempotency_keys (organization_id, key, endpoint, request_hash, response_status, response_body, expires_at)
               VALUES ($1, $2, 'POST /x', 'h', 200, '{}', now())`,
              [otherOrg, uuidv7()],
            );
          } catch (error) {
            crossTenantError = (error as Error).message;
            await tx.query('ROLLBACK TO SAVEPOINT probe_sp');
          }
        },
      });
      const written = await append(input());
      await relayWith(registry).drainOnce();
      expect((await status(written.eventId))?.last_error).toBeNull();
      expect(observed).toEqual([{ role: 'app_user', org }]);
      expect(crossTenantError).toMatch(/row-level security/);
      expect(await status(written.eventId)).toMatchObject({ status: 'delivered' });
    });
  });

  describe('database role check', () => {
    it('flags a superuser login (warning when lenient, problem when strict) and a missing membership', async () => {
      const lenient = await checkDatabaseRoles(db.executor(), {
        strict: false,
        mustBeMemberOf: ['app_user'],
      });
      expect(lenient.warnings.join(' ')).toMatch(/superuser|BYPASSRLS/);
      expect(lenient.problems).toEqual([]);
      const strict = await checkDatabaseRoles(db.executor(), {
        strict: true,
        mustBeMemberOf: ['app_user', 'outbox_relay'],
      });
      expect(strict.problems.join(' ')).toMatch(/superuser|BYPASSRLS/);
    });
  });
});
