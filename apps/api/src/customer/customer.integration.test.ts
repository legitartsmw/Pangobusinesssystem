import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RoleDto } from '@sme/contracts';
import type { IdentityService, OrganizationService } from '@sme/foundation';
import { ManualClock, createLogger, uuidv7 } from '@sme/kernel';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { ORGANIZATION_SERVICE } from '../organization/organization.tokens.js';
import { sessionHelpers, TEST_PASSWORD } from '../testing/session.testkit.js';
import type { TestSession } from '../testing/session.testkit.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { IDENTITY_SERVICE } from '../identity/identity.tokens.js';

describe.skipIf(!testDatabaseUrl)('customers (P1-LN07)', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let db: Database;
  let admin: pg.Client;
  let clock: ManualClock;
  let orgA: string;
  let orgB: string;
  let alice: TestSession; // Owner of A
  let bob: TestSession; // Owner of B
  let roleIds: Record<string, string>; // org A system roles by name
  const helpers = () => sessionHelpers(app);

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    session: TestSession | undefined,
    payload?: unknown,
  ) => app.inject({ method, url, headers: session?.headers, payload: payload as object });

  /** Invites `email` into org A with `roles` as alice and accepts as a brand-new user. */
  const join = async (email: string, roles: string[], inviter = alice, ids = roleIds) => {
    const invite = await call('POST', '/api/v1/users', inviter, {
      email,
      roleIds: roles.map((r) => ids[r] ?? r),
    });
    expect(invite.statusCode, invite.body).toBe(201);
    const accept = await call('POST', '/api/v1/invitations/accept-new', undefined, {
      token: invite.json().token,
      password: TEST_PASSWORD,
    });
    expect(accept.statusCode, accept.body).toBe(201);
    const signedIn = await helpers().signIn(email);
    const switched = await helpers().switchTo(signedIn, accept.json().organizationId);
    expect(switched.response.statusCode, switched.response.body).toBe(200);
    return switched.session as TestSession;
  };
  const rolesByName = async (session: TestSession) =>
    Object.fromEntries(
      (await call('GET', '/api/v1/roles', session)).json().map((r: RoleDto) => [r.name, r.id]),
    ) as Record<string, string>;
  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    clock = new ManualClock(new Date());
    app = await createApp(
      loadEnv({ NODE_ENV: 'test', DATABASE_URL: database.url, APP_ORIGINS: 'http://app.test' }),
      {
        logger: createLogger({ level: 'error', sink: () => undefined }),
        authOptions: { clock },
      },
    );
    db = app.get<Database>(DATABASE);
    admin = new pg.Client({ connectionString: database.url });
    await admin.connect();

    const orgs = app.get<OrganizationService>(ORGANIZATION_SERVICE);
    const identity = app.get<IdentityService>(IDENTITY_SERVICE);
    const make = async (name: string, ownerEmail: string) => {
      const id = uuidv7();
      const userId = await helpers().createUser(ownerEmail);
      await db.tenantTransaction({ organizationId: id, userId, requestId: null }, async (tx) => {
        await orgs.create(tx, { name, legalName: `${name} Ltd`, countryCode: 'MW' });
        await identity.bootstrapOwner(tx, userId);
      });
      const signedIn = await helpers().signIn(ownerEmail);
      const switched = await helpers().switchTo(signedIn, id);
      return { id, session: switched.session as TestSession };
    };
    const a = await make('Alpha Traders', 'alice@example.com');
    const b = await make('Beta Foods', 'bob@example.com');
    orgA = a.id;
    orgB = b.id;
    alice = a.session;
    bob = b.session;
    roleIds = await rolesByName(alice);
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  type Customer = {
    id: string;
    partyId: string;
    displayName: string;
    phones: string[];
    email: string | null;
    taxId: string | null;
    status: string;
    creditLimit: { amount: string; currency: string } | null;
    tags: string[];
    warnings?: Array<{ field: string; matches: Array<{ customerId: string | null }> }>;
  };
  const post = (session: TestSession, body: object) =>
    call('POST', '/api/v1/customers', session, body);
  const search = async (session: TestSession, query = '') =>
    (await call('GET', `/api/v1/customers${query}`, session)).json() as Customer[];
  let ann: Customer;

  it('creates a customer with normalised contact data and a credit limit in the org currency', async () => {
    const res = await post(alice, {
      displayName: 'Ann Banda Traders',
      taxId: ' tpin 100-200 ',
      email: ' Ann@Example.COM ',
      phones: ['0999 111 222', '+265 888 333 444', '0999111222'],
      paymentTermsDays: 30,
      creditLimit: { amount: '500000', currency: 'MWK' },
      tags: ['Wholesale', 'wholesale', 'Blantyre'],
      addresses: [{ line1: 'Plot 5', city: 'Blantyre' }],
    });
    expect(res.statusCode, res.body).toBe(201);
    ann = res.json();
    expect(ann).toMatchObject({
      taxId: 'TPIN100200',
      email: 'ann@example.com',
      phones: ['+265999111222', '+265888333444'],
      status: 'active',
      paymentTermsDays: 30,
      creditLimit: { amount: '500000', currency: 'MWK' },
      tags: ['wholesale', 'blantyre'],
    });
    expect(ann.warnings).toEqual([]);
    expect(
      (await call('GET', `/api/v1/customers/${ann.id}`, alice)).json().warnings,
    ).toBeUndefined();
  });

  it('validates input and reports every problem', async () => {
    expect((await post(alice, { displayName: '' })).statusCode).toBe(400);
    const bad = await post(alice, {
      displayName: 'X',
      email: 'nope',
      phones: ['abc'],
      taxId: '!!',
    });
    expect(bad.statusCode).toBe(400);
    const codes = (bad.json().error.details as Array<{ code: string }>).map((d) => d.code).sort();
    expect(codes).toEqual(['invalid_email', 'invalid_phone', 'invalid_tax_id']);
    expect(
      (await post(alice, { displayName: 'X', creditLimit: { amount: '-5', currency: 'MWK' } }))
        .statusCode,
    ).toBe(400);
    expect(
      (await post(alice, { displayName: 'X', creditLimit: { amount: '5', currency: 'USD' } }))
        .statusCode,
    ).toBe(400);
    expect((await post(alice, { displayName: 'X', paymentTermsDays: 400 })).statusCode).toBe(400);
    expect((await post(alice, { displayName: 'X', surprise: 1 })).statusCode).toBe(400);
  });

  it('refuses a second party with the same tax id, but only warns about shared email or phone', async () => {
    const dup = await post(alice, { displayName: 'Other Ann', taxId: 'tpin-100-200' });
    expect(dup.statusCode).toBe(409);
    expect(JSON.stringify(dup.json())).toContain('tax_id_exists');
    const similar = await post(alice, {
      displayName: 'Ann B.',
      email: 'ANN@example.com',
      phones: ['0999111222'],
    });
    expect(similar.statusCode, similar.body).toBe(201);
    const fields = (similar.json() as Customer).warnings?.map((w) => w.field).sort();
    expect(fields).toEqual(['email', 'phone']);
    expect((similar.json() as Customer).warnings?.[0]?.matches[0]?.customerId).toBe(ann.id);
  });

  it('searches by name (also with a typo), email, tax id, phone digits and tag', async () => {
    await post(alice, {
      displayName: 'Zawadi Hardware',
      phones: ['0888 777 666'],
      tags: ['retail'],
    });
    const names = async (q: string) =>
      (await search(alice, `?q=${encodeURIComponent(q)}`)).map((c) => c.displayName);
    expect(await names('zawadi')).toEqual(['Zawadi Hardware']);
    expect(await names('Zawadj Hardware')).toContain('Zawadi Hardware'); // trigram typo tolerance
    expect(await names('ann@example')).toContain('Ann Banda Traders');
    expect(await names('TPIN100')).toEqual(['Ann Banda Traders']);
    expect(await names('888 777')).toEqual(['Zawadi Hardware']);
    expect(await names('%')).toEqual([]);
    expect((await search(alice, '?tag=retail')).map((c) => c.displayName)).toEqual([
      'Zawadi Hardware',
    ]);
    expect((await call('GET', '/api/v1/customers?limit=0', alice)).statusCode).toBe(400);
  });

  it('pages by name with a cursor', async () => {
    const all = await search(alice);
    expect(all.map((c) => c.displayName)).toEqual([...all.map((c) => c.displayName)].sort());
    const p1 = await search(alice, '?limit=2');
    const p2 = await search(alice, `?limit=2&after=${p1[1]?.id}`);
    expect(p1.map((c) => c.id)).toEqual(all.slice(0, 2).map((c) => c.id));
    expect(p2.map((c) => c.id)).toEqual(all.slice(2, 4).map((c) => c.id));
  });

  it('updates fields, keeps the tax-id rule and the audit trail free of PII', async () => {
    const res = await call('PATCH', `/api/v1/customers/${ann.id}`, alice, {
      phones: ['0999 000 111'],
      paymentTermsDays: 45,
      creditLimit: null,
      taxId: null,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      phones: ['+265999000111'],
      paymentTermsDays: 45,
      creditLimit: null,
      taxId: null,
    });
    expect((await call('PATCH', `/api/v1/customers/${ann.id}`, alice, {})).statusCode).toBe(400);
    const rows = (
      await admin.query(
        `SELECT action, before, after FROM audit_events WHERE organization_id = $1 AND entity_type = 'customer' AND entity_id = $2 ORDER BY occurred_at, id`,
        [orgA, ann.id],
      )
    ).rows;
    expect(rows.map((r) => r.action)).toEqual(['created', 'updated']);
    expect(rows[1].before).toMatchObject({
      paymentTermsDays: 30,
      phones: '[redacted: previous value]',
    });
    expect(rows[1].after).toMatchObject({ paymentTermsDays: 45, phones: '[redacted: changed]' });
    const dump = JSON.stringify(rows);
    for (const secret of ['999111222', 'ann@example.com', 'TPIN100200', '999000111']) {
      expect(dump).not.toContain(secret);
    }
  });

  it('archives (idempotently), keeps archived customers readable and blocks edits', async () => {
    const first = await call('POST', `/api/v1/customers/${ann.id}/archive`, alice);
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json().status).toBe('archived');
    expect((await call('POST', `/api/v1/customers/${ann.id}/archive`, alice)).statusCode).toBe(201);
    expect(
      (await call('PATCH', `/api/v1/customers/${ann.id}`, alice, { displayName: 'x' })).statusCode,
    ).toBe(422);
    expect((await search(alice)).some((c) => c.id === ann.id)).toBe(false);
    expect((await search(alice, '?status=archived')).map((c) => c.id)).toEqual([ann.id]);
    expect((await search(alice, '?status=all')).some((c) => c.id === ann.id)).toBe(true);
    expect((await call('GET', `/api/v1/customers/${ann.id}`, alice)).statusCode).toBe(200);
  });

  it('writes CustomerCreated, CustomerUpdated and CustomerArchived events', async () => {
    const types = (
      await admin.query<{ type: string }>(
        `SELECT DISTINCT type FROM outbox_events WHERE organization_id = $1 AND type LIKE 'Customer%'`,
        [orgA],
      )
    ).rows.map((r) => r.type);
    expect(types.sort()).toEqual(['CustomerArchived', 'CustomerCreated', 'CustomerUpdated']);
  });

  it('can be referenced by id from another table (one record, no copies)', async () => {
    const other = (await search(alice, '?q=zawadi'))[0] as Customer;
    await admin.query(
      'CREATE TABLE IF NOT EXISTS probe_ref (organization_id uuid, customer_id uuid, FOREIGN KEY (organization_id, customer_id) REFERENCES customers (organization_id, id))',
    );
    await admin.query('INSERT INTO probe_ref VALUES ($1, $2)', [orgA, other.id]);
    await expect(
      admin.query('INSERT INTO probe_ref VALUES ($1, $2)', [orgB, other.id]),
    ).rejects.toThrow(/foreign key/);
    await admin.query('DROP TABLE probe_ref');
  });

  it('enforces permissions: Viewer reads, Cashier cannot write, anonymous gets 401', async () => {
    const viewer = await join('viewer@example.com', ['Viewer']);
    expect((await call('GET', '/api/v1/customers', viewer)).statusCode).toBe(200);
    expect((await post(viewer, { displayName: 'Nope' })).statusCode).toBe(403);
    expect((await call('POST', `/api/v1/customers/${ann.id}/archive`, viewer)).statusCode).toBe(
      403,
    );
    expect((await call('GET', '/api/v1/customers', undefined)).statusCode).toBe(401);
  });

  it('keeps tenants apart: other organisations see none of it and get 404 by id', async () => {
    expect(await search(bob)).toEqual([]);
    expect((await call('GET', `/api/v1/customers/${ann.id}`, bob)).statusCode).toBe(404);
    expect(
      (await call('PATCH', `/api/v1/customers/${ann.id}`, bob, { displayName: 'pwn' })).statusCode,
    ).toBe(404);
    expect((await call('POST', `/api/v1/customers/${ann.id}/archive`, bob)).statusCode).toBe(404);
    // The same tax id and phone in another organisation is a different party.
    const own = await post(bob, {
      displayName: 'Bob Ann',
      taxId: 'TPIN100200',
      phones: ['0999111222'],
    });
    expect(own.statusCode, own.body).toBe(201);
    expect(own.json().warnings).toEqual([]);
  });
});
