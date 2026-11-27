import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger, uuidv7 } from '@sme/kernel';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { sessionHelpers, TEST_PASSWORD } from '../testing/session.testkit.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';

const body = (email: string, over: Record<string, unknown> = {}) => ({
  organization: { name: 'Mchenga Traders', legalName: 'Mchenga Traders Ltd', countryCode: 'MW' },
  owner: { email, password: TEST_PASSWORD },
  acceptTerms: true,
  ...over,
});

describe.skipIf(!testDatabaseUrl)('organisation registration', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let admin: pg.Client;
  const make = (limit = { perWindow: 100, windowMs: 3_600_000 }) =>
    createApp(
      loadEnv({ NODE_ENV: 'test', DATABASE_URL: database.url, APP_ORIGINS: 'http://a.test' }),
      {
        logger: createLogger({ level: 'error', sink: () => undefined }),
        registrationLimit: limit,
      },
    );
  const register = (payload: unknown, key: string | undefined = uuidv7(), target = app) =>
    target.inject({
      method: 'POST',
      url: '/api/v1/public/organizations',
      payload: payload as object,
      headers: key ? { 'idempotency-key': key } : {},
    });
  const count = async (table: string) =>
    Number((await admin.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);

  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    app = await make();
    admin = new pg.Client({ connectionString: database.url });
    await admin.connect();
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  it('creates exactly the expected rows, and the owner can sign in and read only their organisation', async () => {
    const res = await register(body('owner1@example.com'));
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toEqual({ status: 'registration_received' });
    expect(await count('organizations')).toBe(1);
    expect(await count('users')).toBe(1);
    expect(await count('memberships')).toBe(1);
    expect(await count('roles')).toBe(9);
    expect(await count('branches')).toBe(1);
    expect(await count('units')).toBe(8);
    expect(await count('unit_conversions')).toBe(3);

    const helpers = sessionHelpers(app);
    const session = await helpers.signIn('owner1@example.com');
    const orgs = (
      await app.inject({
        method: 'GET',
        url: '/api/v1/auth/organizations',
        headers: session.headers,
      })
    ).json();
    expect(orgs).toHaveLength(1);
    const { session: inOrg } = await helpers.switchTo(session, orgs[0].organizationId);
    const org = (
      await app.inject({ method: 'GET', url: '/api/v1/organization', headers: inOrg?.headers })
    ).json();
    // Malawi configuration comes from data, not code.
    expect(org).toMatchObject({
      name: 'Mchenga Traders',
      countryCode: 'MW',
      functionalCurrency: 'MWK',
      timezone: 'Africa/Blantyre',
    });
    const users = (
      await app.inject({ method: 'GET', url: '/api/v1/users', headers: inOrg?.headers })
    ).json();
    expect(
      users.map((u: { email: string; roles: Array<{ name: string }> }) => [
        u.email,
        u.roles[0]?.name,
      ]),
    ).toEqual([['owner1@example.com', 'Owner']]);
    const events = await admin.query(
      `SELECT payload FROM outbox_events WHERE type = 'OrganizationRegistered'`,
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0].payload).toMatchObject({ country: 'MW', currency: 'MWK' });
    expect(JSON.stringify(events.rows)).not.toContain(TEST_PASSWORD);
  });

  it('replays the stored answer for the same key and creates nothing twice', async () => {
    const key = uuidv7();
    const before = await count('organizations');
    const first = await register(body('owner2@example.com'), key);
    const again = await register(body('owner2@example.com'), key);
    expect(first.statusCode).toBe(202);
    expect(again.statusCode).toBe(202);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(await count('organizations')).toBe(before + 1);
  });

  it('requires an Idempotency-Key and the terms', async () => {
    expect((await register(body('x1@example.com'), null as never)).statusCode).toBe(400);
    const noTerms = await register(body('x2@example.com', { acceptTerms: false }));
    expect(noTerms.statusCode).toBe(400);
  });

  it('answers an already-registered e-mail exactly like a new one and creates nothing', async () => {
    const before = [await count('organizations'), await count('users')];
    const res = await register(body('owner1@example.com'));
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'registration_received' });
    expect([await count('organizations'), await count('users')]).toEqual(before);
  });

  it('leaves nothing behind when any step fails (weak password, unknown country)', async () => {
    const before = [await count('organizations'), await count('users'), await count('roles')];
    const weak = await register(
      body('weak@example.com', { owner: { email: 'weak@example.com', password: 'abc123' } }),
    );
    expect(weak.statusCode).toBe(400);
    const badCountry = await register(
      body('late@example.com', {
        organization: { name: 'X', legalName: 'X Ltd', countryCode: 'ZZ' },
      }),
    );
    expect(badCountry.statusCode).toBeGreaterThanOrEqual(400);
    expect([await count('organizations'), await count('users'), await count('roles')]).toEqual(
      before,
    );
    // The failed address is still free to register.
    expect((await register(body('late@example.com'))).statusCode).toBe(202);
  });

  it('keeps two registrations isolated from each other', async () => {
    const helpers = sessionHelpers(app);
    await register(
      body('iso-a@example.com', {
        organization: { name: 'Alpha', legalName: 'Alpha Ltd', countryCode: 'MW' },
      }),
    );
    await register(
      body('iso-b@example.com', {
        organization: { name: 'Beta', legalName: 'Beta Ltd', countryCode: 'MW' },
      }),
    );
    for (const [email, name] of [
      ['iso-a@example.com', 'Alpha'],
      ['iso-b@example.com', 'Beta'],
    ] as const) {
      const s = await helpers.signIn(email);
      const list = (
        await app.inject({ method: 'GET', url: '/api/v1/auth/organizations', headers: s.headers })
      ).json();
      expect(list.map((o: { name: string }) => o.name)).toEqual([name]);
      const { session } = await helpers.switchTo(s, list[0].organizationId);
      const members = (
        await app.inject({ method: 'GET', url: '/api/v1/users', headers: session?.headers })
      ).json();
      expect(members.map((m: { email: string }) => m.email)).toEqual([email]);
    }
  });

  it('rate limits registrations per client address', async () => {
    const limited = await make({ perWindow: 1, windowMs: 3_600_000 });
    try {
      expect((await register(body('rl1@example.com'), uuidv7(), limited)).statusCode).toBe(202);
      const second = await register(body('rl2@example.com'), uuidv7(), limited);
      expect(second.statusCode).toBe(429);
      expect(Number(second.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await limited.close();
    }
  });
});
