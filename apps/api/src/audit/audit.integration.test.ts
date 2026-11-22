import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RoleDto } from '@sme/contracts';
import type { IdentityService, OrganizationService } from '@sme/foundation';
import { ManualClock, createLogger, uuidv7 } from '@sme/kernel';
import type { AuditService } from '@sme/foundation';
import { AUDIT_SERVICE } from './audit.tokens.js';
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

describe.skipIf(!testDatabaseUrl)('audit trail (P1-LN10)', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let db: Database;
  let admin: pg.Client;
  let clock: ManualClock;
  let orgA: string;
  let orgB: string;
  let aliceUserId: string;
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
    aliceUserId = (
      await admin.query<{ id: string }>(`SELECT id FROM users WHERE email = 'alice@example.com'`)
    ).rows[0]?.id as string;
    alice = a.session;
    bob = b.session;
    roleIds = await rolesByName(alice);
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  type Row = {
    id: string;
    actorId: string | null;
    entityType: string;
    entityId: string | null;
    action: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    requestId: string | null;
    ip: string | null;
    userAgent: string | null;
  };
  const audit = async (session: TestSession, query = '') =>
    (await call('GET', `/api/v1/audit-events${query}`, session)).json() as Row[];
  let branchId: string;

  it('records actor, origin, request id and before/after for a change', async () => {
    const created = await call('POST', '/api/v1/branches', alice, { code: 'HO', name: 'Head' });
    branchId = created.json().id;
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/branches/${branchId}`,
      headers: { ...alice.headers, 'user-agent': 'audit-test/1.0' },
      payload: { name: 'Head Office', address: 'Blantyre' },
    });
    expect(patched.statusCode, patched.body).toBe(200);
    const rows = await audit(alice, `?entityType=branch&entityId=${branchId}`);
    expect(rows.map((r) => r.action)).toEqual(['updated', 'created']);
    const update = rows[0] as Row;
    expect(update.actorId).toBe(aliceUserId);
    expect(update.before).toEqual({ name: 'Head', address: '' });
    expect(update.after).toEqual({ name: 'Head Office', address: 'Blantyre' });
    expect(update.requestId).toBe(patched.headers['x-request-id']);
    expect(update.userAgent).toBe('audit-test/1.0');
    expect(update.ip).toBeTruthy();
    expect(rows[1]?.after).toMatchObject({ code: 'HO', isHeadOffice: true });
  });

  it('audits identity changes without storing secrets', async () => {
    const invite = await call('POST', '/api/v1/users', alice, {
      email: 'dana@example.com',
      roleIds: [roleIds['Viewer']],
    });
    const token = invite.json().token as string;
    const rows = await audit(alice, '?entityType=invitation');
    expect(rows[0]).toMatchObject({ action: 'created', after: { email: 'dana@example.com' } });
    expect(JSON.stringify(await audit(alice, '?limit=200'))).not.toContain(token);
    const role = await call('POST', '/api/v1/roles', alice, {
      name: 'Auditor',
      permissions: ['org.view'],
    });
    await call('PUT', `/api/v1/roles/${role.json().id}/permissions`, alice, {
      permissions: ['org.view', 'audit.read'],
    });
    const changes = await audit(alice, `?entityType=role&entityId=${role.json().id}`);
    expect(changes[0]).toMatchObject({
      action: 'permissions_changed',
      before: { permissions: ['org.view'] },
      after: { permissions: ['audit.read', 'org.view'] },
    });
  });

  it('writes the audit row in the same transaction: a rollback removes it', async () => {
    const before = (await audit(alice, '?limit=200')).length;
    // Duplicate code: the service fails after validation, nothing may be audited.
    expect(
      (await call('POST', '/api/v1/branches', alice, { code: 'HO', name: 'Dup' })).statusCode,
    ).toBe(409);
    expect((await audit(alice, '?limit=200')).length).toBe(before);
    const service = app.get<AuditService>(AUDIT_SERVICE);
    await expect(
      db.tenantTransaction(
        { organizationId: orgA, userId: aliceUserId, requestId: 'r1' },
        async (tx) => {
          await service.record(tx, { entityType: 'branch', entityId: null, action: 'created' });
          throw new Error('rollback');
        },
      ),
    ).rejects.toThrow('rollback');
    expect((await audit(alice, '?limit=200')).length).toBe(before);
  });

  it('rejects unregistered entity types and unknown actions', async () => {
    const service = app.get<AuditService>(AUDIT_SERVICE);
    await db.tenantTransaction(
      { organizationId: orgA, userId: aliceUserId, requestId: null },
      async (tx) => {
        await expect(
          service.record(tx, { entityType: 'bogus' as never, entityId: null, action: 'created' }),
        ).rejects.toThrow(/Unregistered/);
        await expect(
          service.record(tx, { entityType: 'branch', entityId: null, action: 'bogus' as never }),
        ).rejects.toThrow(/Unknown audit action/);
      },
    );
  });

  it('cannot be updated or deleted, by the application role or even a superuser', async () => {
    const id = (await audit(alice))[0]?.id as string;
    await expect(
      admin.query('UPDATE audit_events SET action = $1 WHERE id = $2', ['created', id]),
    ).rejects.toThrow(/append-only/);
    await expect(admin.query('DELETE FROM audit_events WHERE id = $1', [id])).rejects.toThrow(
      /append-only/,
    );
    await db.tenantTransaction(
      { organizationId: orgA, userId: aliceUserId, requestId: null },
      async (tx) => {
        await tx.query('SAVEPOINT s1');
        await expect(tx.query('UPDATE audit_events SET action = $1', ['created'])).rejects.toThrow(
          /permission denied/,
        );
        await tx.query('ROLLBACK TO SAVEPOINT s1');
        await expect(tx.query('DELETE FROM audit_events')).rejects.toThrow(/permission denied/);
      },
    );
  });

  it('logs permission denials (in their own transaction) and lets only audit.read holders read', async () => {
    const viewer = await join('viewer@example.com', ['Viewer']);
    expect(
      (await call('POST', '/api/v1/branches', viewer, { code: 'X', name: 'X' })).statusCode,
    ).toBe(403);
    expect((await call('GET', '/api/v1/audit-events', viewer)).statusCode).toBe(403);
    const denials = (await audit(alice, '?entityType=access')).filter(
      (r) => r.action === 'permission_denied',
    );
    expect(denials.length).toBeGreaterThanOrEqual(2);
    expect(denials.map((r) => r.after?.permission).sort()).toEqual(
      expect.arrayContaining(['audit.read', 'branches.manage']),
    );
    expect((await call('GET', '/api/v1/audit-events', undefined)).statusCode).toBe(401);
  });

  it('filters and pages newest first, and validates the query', async () => {
    const all = await audit(alice, '?limit=200');
    const page1 = await audit(alice, '?limit=2');
    const page2 = await audit(alice, `?limit=2&after=${page1[1]?.id}`);
    expect(page1.map((r) => r.id)).toEqual(all.slice(0, 2).map((r) => r.id));
    expect(page2.map((r) => r.id)).toEqual(all.slice(2, 4).map((r) => r.id));
    const mine = await audit(alice, `?actorId=${aliceUserId}`);
    expect(mine.every((r) => r.actorId === aliceUserId)).toBe(true);
    expect((await call('GET', '/api/v1/audit-events?entityType=nope', alice)).statusCode).toBe(400);
    expect((await call('GET', '/api/v1/audit-events?limit=0', alice)).statusCode).toBe(400);
  });

  it('keeps one organisation out of another', async () => {
    await call('POST', '/api/v1/branches', bob, { code: 'BHO', name: 'Beta' });
    const bobs = await audit(bob, '?limit=200');
    expect(bobs.length).toBeGreaterThan(0);
    expect(bobs.some((r) => r.entityId === branchId)).toBe(false);
    expect((await audit(alice, '?limit=200')).some((r) => r.after?.['code'] === 'BHO')).toBe(false);
    const count = await admin.query(
      `SELECT count(*)::int AS n FROM audit_events WHERE organization_id = $1 AND entity_id = $2`,
      [orgB, branchId],
    );
    expect(count.rows[0].n).toBe(0);
  });
});
