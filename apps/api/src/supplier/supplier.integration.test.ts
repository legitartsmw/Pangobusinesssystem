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

describe.skipIf(!testDatabaseUrl)('suppliers and shared parties (P1-LN08)', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let db: Database;
  let admin: pg.Client;
  let clock: ManualClock;
  let orgA: string;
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
    alice = a.session;
    bob = b.session;
    roleIds = await rolesByName(alice);
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  const BANK = {
    bankName: 'National Bank',
    accountName: 'Mwai Supplies Ltd',
    accountNumber: '1002 3456 7890',
  };
  const supplierPost = (session: TestSession, body: object) =>
    call('POST', '/api/v1/suppliers', session, body);
  let mwai: { id: string; partyId: string };

  it('creates a supplier with encrypted bank details, shown in full to bank readers', async () => {
    const res = await supplierPost(alice, {
      displayName: 'Mwai Supplies',
      taxId: 'tpin 555',
      phones: ['0999 123 123'],
      paymentTermsDays: 14,
      leadTimeDays: 5,
      bankDetails: BANK,
    });
    expect(res.statusCode, res.body).toBe(201);
    mwai = res.json();
    expect(res.json()).toMatchObject({
      leadTimeDays: 5,
      paymentTermsDays: 14,
      taxId: 'TPIN555',
      phones: ['+265999123123'],
      bank: { configured: true, bankName: 'National Bank', accountLast4: '7890' },
      bankDetails: { ...BANK, branchCode: '' },
    });
    const row = (
      await admin.query(`SELECT bank_details_encrypted AS enc FROM suppliers WHERE id = $1`, [
        mwai.id,
      ])
    ).rows[0];
    expect(row.enc).toMatch(/^v1\.dev\./);
    expect(row.enc).not.toContain('1002');
    expect(row.enc).not.toContain('Mwai');
  });

  it('hides full bank details from people without suppliers.bank.read', async () => {
    const viewer = await join('viewer@example.com', ['Viewer']);
    const seen = (await call('GET', `/api/v1/suppliers/${mwai.id}`, viewer)).json();
    expect(seen.bank).toEqual({
      configured: true,
      bankName: 'National Bank',
      accountLast4: '7890',
    });
    expect('bankDetails' in seen).toBe(false);
    const list = (await call('GET', '/api/v1/suppliers', viewer)).json() as Array<
      Record<string, unknown>
    >;
    expect(JSON.stringify(list)).not.toContain('1002');
    expect(list.every((s) => !('bankDetails' in s))).toBe(true);
    expect((await supplierPost(viewer, { displayName: 'Nope' })).statusCode).toBe(403);
  });

  it('lets a buyer manage suppliers but not touch bank details', async () => {
    const buyer = await join('buyer@example.com', ['Procurement']);
    const plain = await supplierPost(buyer, { displayName: 'Chipiku Farm' });
    expect(plain.statusCode, plain.body).toBe(201);
    expect('bankDetails' in plain.json()).toBe(false);
    expect(
      (await supplierPost(buyer, { displayName: 'Sneaky', bankDetails: BANK })).statusCode,
    ).toBe(403);
    expect(
      (await call('PATCH', `/api/v1/suppliers/${mwai.id}`, buyer, { bankDetails: null }))
        .statusCode,
    ).toBe(403);
    expect(
      (await call('PATCH', `/api/v1/suppliers/${mwai.id}`, buyer, { leadTimeDays: 9 })).statusCode,
    ).toBe(200);
    // The edit above must not have disturbed the encrypted details.
    expect(
      (await call('GET', `/api/v1/suppliers/${mwai.id}`, alice)).json().bankDetails,
    ).toMatchObject(BANK);
  });

  it('checks the account number against the organisation pattern', async () => {
    expect(
      (await call('PUT', '/api/v1/settings/bank_account_pattern', alice, { value: '(' }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await call('PUT', '/api/v1/settings/bank_account_pattern', alice, {
          value: '^[0-9]{8,12}$',
        })
      ).statusCode,
    ).toBe(200);
    const bad = await supplierPost(alice, {
      displayName: 'Letters Ltd',
      bankDetails: { ...BANK, accountNumber: 'ABC12345' },
    });
    expect(bad.statusCode).toBe(400);
    expect(JSON.stringify(bad.json())).toContain('invalid_bank_account');
    expect(JSON.stringify(bad.json())).not.toContain('ABC12345');
    await call('PUT', '/api/v1/settings/bank_account_pattern', alice, {
      value: '^[A-Za-z0-9 -]{4,34}$',
    });
  });

  it('changes and clears bank details, keeping last four in step', async () => {
    const changed = await call('PATCH', `/api/v1/suppliers/${mwai.id}`, alice, {
      bankDetails: { ...BANK, accountNumber: '9999-8888' },
    });
    expect(changed.json().bank.accountLast4).toBe('8888');
    expect(changed.json().bankDetails.accountNumber).toBe('9999-8888');
    const cleared = await call('PATCH', `/api/v1/suppliers/${mwai.id}`, alice, {
      bankDetails: null,
    });
    expect(cleared.json()).toMatchObject({
      bank: { configured: false, bankName: null, accountLast4: null },
      bankDetails: null,
    });
  });

  it('serves customer and supplier from one party record', async () => {
    const ann = (
      await call('POST', '/api/v1/customers', alice, {
        displayName: 'Ann Traders',
        taxId: 'TPIN-777',
      })
    ).json();
    const linked = await call('POST', `/api/v1/parties/${ann.partyId}/roles`, alice, {
      role: 'supplier',
      paymentTermsDays: 7,
      leadTimeDays: 3,
    });
    expect(linked.statusCode, linked.body).toBe(201);
    const supplier = linked.json().supplier;
    expect(supplier).toMatchObject({
      partyId: ann.partyId,
      displayName: 'Ann Traders',
      taxId: 'TPIN777',
      leadTimeDays: 3,
    });
    expect(
      (
        await admin.query(
          `SELECT count(*)::int AS n FROM parties WHERE organization_id = $1 AND tax_id = 'TPIN777'`,
          [orgA],
        )
      ).rows[0].n,
    ).toBe(1);
    // One edit, seen by both roles.
    await call('PATCH', `/api/v1/suppliers/${supplier.id}`, alice, {
      displayName: 'Ann Trading Co',
    });
    expect((await call('GET', `/api/v1/customers/${ann.id}`, alice)).json().displayName).toBe(
      'Ann Trading Co',
    );
    // Linking twice, or creating a second party with the same tax id, is refused.
    expect(
      (await call('POST', `/api/v1/parties/${ann.partyId}/roles`, alice, { role: 'supplier' }))
        .statusCode,
    ).toBe(409);
    const dup = await supplierPost(alice, { displayName: 'Another Ann', taxId: 'tpin 777' });
    expect(dup.statusCode).toBe(409);
    expect(JSON.stringify(dup.json())).toContain('tax_id_exists');
  });

  it('links a supplier as a customer too, and rejects bad role requests', async () => {
    const back = await call('POST', `/api/v1/parties/${mwai.partyId}/roles`, alice, {
      role: 'customer',
      paymentTermsDays: 10,
    });
    expect(back.statusCode, back.body).toBe(201);
    expect(back.json().customer).toMatchObject({
      partyId: mwai.partyId,
      displayName: 'Mwai Supplies',
      paymentTermsDays: 10,
    });
    expect(
      (await call('POST', `/api/v1/parties/${mwai.partyId}/roles`, alice, { role: 'customer' }))
        .statusCode,
    ).toBe(409);
    expect(
      (await call('POST', `/api/v1/parties/${mwai.partyId}/roles`, alice, { role: 'employee' }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await call(
          'POST',
          `/api/v1/parties/${'0191f4b0-0000-7000-8000-000000000000'}/roles`,
          alice,
          { role: 'supplier' },
        )
      ).statusCode,
    ).toBe(404);
    const viewer = await join('viewer2@example.com', ['Viewer']);
    expect(
      (await call('POST', `/api/v1/parties/${mwai.partyId}/roles`, viewer, { role: 'supplier' }))
        .statusCode,
    ).toBe(403);
  });

  it('keeps bank details and PII out of the audit trail and logs the change markers', async () => {
    const rows = (
      await admin.query(
        `SELECT action, before, after FROM audit_events WHERE organization_id = $1 AND entity_type = 'supplier' ORDER BY occurred_at, id`,
        [orgA],
      )
    ).rows;
    const dump = JSON.stringify(rows);
    for (const secret of [
      '1002',
      '9999',
      '8888',
      'National Bank',
      'Mwai Supplies Ltd',
      'TPIN555',
      '999123123',
      'v1.dev',
    ]) {
      expect(dump, secret).not.toContain(secret);
    }
    const bankChange = rows.find((r) => r.after?.bank === '[redacted: changed]');
    expect(bankChange?.action).toBe('updated');
    expect(rows[0]).toMatchObject({ action: 'created', after: { bank: '[redacted: set]' } });
  });

  it('writes SupplierCreated, SupplierUpdated and SupplierArchived events', async () => {
    const chip = (await call('GET', '/api/v1/suppliers?q=chipiku', alice)).json()[0];
    expect((await call('POST', `/api/v1/suppliers/${chip.id}/archive`, alice)).json().status).toBe(
      'archived',
    );
    expect((await call('POST', `/api/v1/suppliers/${chip.id}/archive`, alice)).statusCode).toBe(
      201,
    );
    expect(
      (await call('PATCH', `/api/v1/suppliers/${chip.id}`, alice, { leadTimeDays: 1 })).statusCode,
    ).toBe(422);
    const types = (
      await admin.query<{ type: string }>(
        `SELECT DISTINCT type FROM outbox_events WHERE organization_id = $1 AND type LIKE 'Supplier%'`,
        [orgA],
      )
    ).rows.map((r) => r.type);
    expect(types.sort()).toEqual(['SupplierArchived', 'SupplierCreated', 'SupplierUpdated']);
    expect(
      (await call('GET', '/api/v1/suppliers', alice))
        .json()
        .some((s: { id: string }) => s.id === chip.id),
    ).toBe(false);
  });

  it('keeps tenants apart', async () => {
    expect((await call('GET', '/api/v1/suppliers', bob)).json()).toEqual([]);
    expect((await call('GET', `/api/v1/suppliers/${mwai.id}`, bob)).statusCode).toBe(404);
    expect(
      (await call('POST', `/api/v1/parties/${mwai.partyId}/roles`, bob, { role: 'supplier' }))
        .statusCode,
    ).toBe(404);
    // Ciphertext is bound to organisation and supplier: a copy cannot be read elsewhere.
    const other = (
      await supplierPost(alice, { displayName: 'Second Co', bankDetails: BANK })
    ).json();
    const stolen = (
      await admin.query(`SELECT bank_details_encrypted AS enc FROM suppliers WHERE id = $1`, [
        other.id,
      ])
    ).rows[0].enc;
    await admin.query(
      `UPDATE suppliers SET bank_details_encrypted = $1, bank_name = 'X', bank_account_last4 = '0000' WHERE id = $2`,
      [stolen, mwai.id],
    );
    expect((await call('GET', `/api/v1/suppliers/${mwai.id}`, alice)).statusCode).toBe(500);
  });
});
