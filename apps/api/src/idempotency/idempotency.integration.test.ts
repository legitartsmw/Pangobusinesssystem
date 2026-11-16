import { Body, Controller, Inject, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ErrorEnvelope } from '@sme/contracts';
import {
  BusinessRuleViolation,
  IdempotencyStore,
  OutboxWriter,
  createLogger,
  uuidv7,
} from '@sme/kernel';
import { createApp } from '../app.js';
import { Public } from '../auth/public.decorator.js';
import { loadEnv } from '../config/env.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { OUTBOX_WRITER } from '../outbox/outbox.tokens.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { Idempotent } from './idempotent.decorator.js';
import { PUBLIC_IDEMPOTENCY_SCOPE } from './idempotency.tokens.js';

let executions = 0;

@Public()
@Controller('_idem')
class OrdersController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
  ) {}

  private async place(item: string, delayMs = 0) {
    executions += 1;
    const tx = this.db.tenantExecutor();
    const orderId = uuidv7();
    await tx.query('INSERT INTO orders (id, item) VALUES ($1, $2)', [orderId, item]);
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type: 'OrderPlaced',
      aggregate: { type: 'Order', id: orderId },
      payload: { item },
      actor: { type: 'system', id: null },
    });
    if (delayMs > 0) await tx.query('SELECT pg_sleep($1)', [delayMs / 1000]);
    return { orderId, item };
  }

  @Post('orders')
  @Idempotent()
  create(@Body() body: { item: string; delayMs?: number }) {
    return this.place(body.item, body.delayMs);
  }

  @Post('orders-other')
  @Idempotent()
  createOther(@Body() body: { item: string }) {
    return this.place(body.item);
  }

  @Post('optional')
  @Idempotent({ required: false })
  optional(@Body() body: { item: string }) {
    return this.place(body.item);
  }

  @Post('fails')
  @Idempotent()
  async fails(@Body() body: { item: string }): Promise<never> {
    await this.place(body.item); // writes an order AND an event, then the business rule rejects
    throw new BusinessRuleViolation('Not allowed after the fact');
  }
}

const KEY = 'idempotency-key';

interface JsonBody {
  orderId?: string;
  error: { code: string; details: Array<{ code: string }> };
}

describe.skipIf(!testDatabaseUrl)('command idempotency over HTTP', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let db: Database;

  const post = (
    url: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ statusCode: number; json: () => JsonBody; headers: Record<string, unknown> }> =>
    app.inject({ method: 'POST', url, payload: body as object, headers }) as never;
  const count = async (table: string) =>
    Number(
      (await db.executor().query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n,
    );

  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    app = await createApp(loadEnv({ NODE_ENV: 'test', DATABASE_URL: database.url }), {
      logger: createLogger({ level: 'error', sink: () => undefined }),
      extraControllers: [OrdersController],
      // Tenant comes from a test header, standing in for the authenticated org of P1-LN04.
      idempotencyScope: (request) =>
        (request.headers['x-test-org'] as string | undefined) ?? PUBLIC_IDEMPOTENCY_SCOPE,
      idempotencyLockWaitMs: 400,
    });
    db = app.get<Database>(DATABASE);
    await db.executor().query('CREATE TABLE orders (id uuid PRIMARY KEY, item text NOT NULL)');
  });
  afterAll(async () => {
    await app.close();
    await database.drop();
  });
  beforeEach(async () => {
    executions = 0;
    await db.executor().query('TRUNCATE orders, outbox_events, outbox_sequences, idempotency_keys');
  });

  it('requires a key and rejects a malformed one before running the handler', async () => {
    const missing = await post('/_idem/orders', { item: 'a' });
    expect(missing.statusCode).toBe(400);
    expect(ErrorEnvelope.parse(missing.json()).error.details[0]?.code).toBe(
      'idempotency_key_required',
    );

    const bad = await post('/_idem/orders', { item: 'a' }, { [KEY]: 'not-a-uuid' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.details[0].code).toBe('idempotency_key_invalid');
    expect(executions).toBe(0);
  });

  it('executes once, stores the response with the effect, and replays it verbatim', async () => {
    const key = uuidv7();
    const first = await post('/_idem/orders', { item: 'maize' }, { [KEY]: key });
    expect(first.statusCode).toBe(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();

    const second = await post('/_idem/orders', { item: 'maize' }, { [KEY]: key });
    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json()).toEqual(first.json());

    expect(executions).toBe(1);
    expect(await count('orders')).toBe(1);
    expect(await count('outbox_events')).toBe(1);
  });

  it('treats a re-ordered but equal JSON body as the same request', async () => {
    const key = uuidv7();
    await post('/_idem/orders', { item: 'x', delayMs: 0 }, { [KEY]: key });
    const replay = await post('/_idem/orders', { delayMs: 0, item: 'x' }, { [KEY]: key });
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(executions).toBe(1);
  });

  it('runs exactly once for 10 concurrent requests with the same key', async () => {
    const key = uuidv7();
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        post('/_idem/orders', { item: 'rice', delayMs: 150 }, { [KEY]: key }),
      ),
    );
    expect(responses.map((r) => r.statusCode)).toEqual(Array(10).fill(201));
    expect(new Set(responses.map((r) => r.json().orderId)).size).toBe(1);
    expect(responses.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(9);
    expect(executions).toBe(1);
    expect(await count('orders')).toBe(1);
    expect(await count('outbox_events')).toBe(1);
  });

  it('rolls back the key together with the effect when the handler fails, so a retry runs', async () => {
    const key = uuidv7();
    const failed = await post('/_idem/fails', { item: 'a' }, { [KEY]: key });
    expect(failed.statusCode).toBe(422);
    expect(await count('orders')).toBe(0);
    expect(await count('outbox_events')).toBe(0); // event atomic with the rolled-back effect
    expect(await count('idempotency_keys')).toBe(0); // errors are never cached

    // Retrying the same key on a working endpoint is not blocked by the failure.
    const retry = await post('/_idem/fails', { item: 'a' }, { [KEY]: key });
    expect(retry.statusCode).toBe(422);
    expect(executions).toBe(2);
  });

  it('rejects the same key with a different request (409 idempotency_key_reuse)', async () => {
    const key = uuidv7();
    await post('/_idem/orders', { item: 'a' }, { [KEY]: key });
    const reuse = await post('/_idem/orders', { item: 'DIFFERENT' }, { [KEY]: key });
    expect(reuse.statusCode).toBe(409);
    expect(reuse.json().error.code).toBe('idempotency_key_reuse');
    expect(executions).toBe(1);
  });

  it('keeps keys independent per endpoint and per organisation', async () => {
    const key = uuidv7();
    const orgA = uuidv7();
    const orgB = uuidv7();
    const body = { item: 'a' };
    const results = [
      await post('/_idem/orders', body, { [KEY]: key, 'x-test-org': orgA }),
      await post('/_idem/orders-other', body, { [KEY]: key, 'x-test-org': orgA }),
      await post('/_idem/orders', body, { [KEY]: key, 'x-test-org': orgB }),
    ];
    expect(results.map((r) => r.statusCode)).toEqual([201, 201, 201]);
    expect(results.some((r) => r.headers['idempotent-replayed'])).toBe(false);
    expect(executions).toBe(3);

    // And the same org+endpoint does replay.
    const again = await post('/_idem/orders', body, { [KEY]: key, 'x-test-org': orgA });
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(executions).toBe(3);
  });

  it('passes through when the key is optional and absent, but still honours one when sent', async () => {
    await post('/_idem/optional', { item: 'a' });
    await post('/_idem/optional', { item: 'a' });
    expect(executions).toBe(2);

    const key = uuidv7();
    await post('/_idem/optional', { item: 'b' }, { [KEY]: key });
    const replay = await post('/_idem/optional', { item: 'b' }, { [KEY]: key });
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(executions).toBe(3);
  });

  it('allows the key to be reused after it expires, and purgeExpired removes expired rows', async () => {
    const key = uuidv7();
    await post('/_idem/orders', { item: 'a' }, { [KEY]: key });
    await db
      .executor()
      .query(`UPDATE idempotency_keys SET expires_at = now() - interval '1 second'`);
    const again = await post('/_idem/orders', { item: 'a' }, { [KEY]: key });
    expect(again.headers['idempotent-replayed']).toBeUndefined();
    expect(executions).toBe(2);

    await db
      .executor()
      .query(`UPDATE idempotency_keys SET expires_at = now() - interval '1 second'`);
    expect(await new IdempotencyStore().purgeExpired(db.executor())).toBe(1);
    expect(await count('idempotency_keys')).toBe(0);
  });

  it('answers 409 (not a hang) when the original request is still in flight past the wait limit', async () => {
    const key = uuidv7();
    const scope = {
      organizationId: PUBLIC_IDEMPOTENCY_SCOPE,
      key,
      endpoint: 'POST /_idem/orders',
    };
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    // An "original" request that owns the key and has not committed yet.
    const original = db
      .transaction(async (tx) => {
        await new IdempotencyStore().begin(tx, scope, 'hash');
        held();
        await hold;
        throw new Error('abort');
      })
      .catch(() => undefined);
    await holding;

    const duplicate = await post('/_idem/orders', { item: 'a' }, { [KEY]: key });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error.code).toBe('conflict');
    expect(executions).toBe(0);

    release();
    await original;
    // The original rolled back, so the client's retry now executes normally.
    const retry = await post('/_idem/orders', { item: 'a' }, { [KEY]: key });
    expect(retry.statusCode).toBe(201);
  });
});
