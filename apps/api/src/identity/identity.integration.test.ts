import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PermissionDto, RoleDto } from '@sme/contracts';
import { SYSTEM_ROLES } from '@sme/foundation';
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
import { IDENTITY_SERVICE } from './identity.tokens.js';

const DAY = 24 * 60 * 60_000;

describe.skipIf(!testDatabaseUrl)('memberships, roles and invitations', () => {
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
  let roleIdsB: Record<string, string>;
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
  const members = async (session = alice) =>
    (await call('GET', '/api/v1/users', session)).json() as Array<{
      id: string;
      email: string;
      status: string;
      roles: Array<{ name: string }>;
    }>;
  const memberId = async (email: string, session = alice) =>
    (await members(session)).find((m) => m.email === email)?.id as string;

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
    roleIdsB = await rolesByName(bob);
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  describe('system roles', () => {
    it('seeds the nine documented roles and every permission they name exists in the catalogue', async () => {
      expect(Object.keys(roleIds).sort()).toEqual(SYSTEM_ROLES.map((r) => r.name).sort());
      const catalogue = (await call('GET', '/api/v1/permissions', alice)).json() as PermissionDto[];
      const codes = new Set(catalogue.map((p) => p.code));
      for (const role of SYSTEM_ROLES) {
        if (role.permissions === 'ALL') continue;
        for (const code of role.permissions)
          expect(codes.has(code), `${role.name}: ${code}`).toBe(true);
      }
      const roles = (await call('GET', '/api/v1/roles', alice)).json() as RoleDto[];
      const owner = roles.find((r) => r.name === 'Owner');
      expect([...(owner?.permissions ?? [])].sort()).toEqual([...codes].sort());
      expect(roles.every((r) => r.isSystem)).toBe(true);
      const viewer = roles.find((r) => r.name === 'Viewer');
      expect(viewer?.permissions.some((c) => /manage|post|create|update|invite/.test(c))).toBe(
        false,
      );
    });

    it('cannot be edited, but a custom role can be built from them', async () => {
      const edit = await call('PUT', `/api/v1/roles/${roleIds.Cashier}/permissions`, alice, {
        permissions: ['org.view'],
      });
      expect(edit.statusCode).toBe(422);
      expect(edit.json().error.details[0].code).toBe('system_role_immutable');
      const rename = await call('PATCH', `/api/v1/roles/${roleIds.Viewer}`, alice, { name: 'X' });
      expect(rename.statusCode).toBe(422);
    });
  });

  describe('permission enforcement (service-level)', () => {
    it('a Viewer can read the organisation but not change it, invite, or manage roles', async () => {
      const viewer = await join('viewer@example.com', ['Viewer']);
      expect((await call('GET', '/api/v1/organization', viewer)).statusCode).toBe(200);
      const patch = await app.inject({
        method: 'PATCH',
        url: '/api/v1/organization',
        headers: { ...viewer.headers, 'if-match': '"1"' },
        payload: { name: 'Hijacked' },
      });
      expect(patch.statusCode).toBe(403);
      expect(
        (
          await call('POST', '/api/v1/users', viewer, {
            email: 'x@example.com',
            roleIds: [roleIds.Viewer],
          })
        ).statusCode,
      ).toBe(403);
      expect((await call('GET', '/api/v1/roles', viewer)).statusCode).toBe(403);
      expect((await call('GET', '/api/v1/users', viewer)).statusCode).toBe(403);
    });
  });

  describe('invitations', () => {
    it('are single-use, stored hashed, and create a membership with the invited roles', async () => {
      const invite = await call('POST', '/api/v1/users', alice, {
        email: 'Dana@Example.com',
        roleIds: [roleIds.Cashier, roleIds.Sales],
      });
      expect(invite.statusCode).toBe(201);
      const { token, email } = invite.json();
      expect(email).toBe('dana@example.com');

      const stored = await admin.query(
        'SELECT encode(token_hash, $2) AS h FROM invitations WHERE id = $1',
        [invite.json().id, 'hex'],
      );
      expect(stored.rows[0].h).not.toContain(token);
      expect(
        await admin.query('SELECT 1 FROM invitations WHERE token_hash = $1', [Buffer.from(token)]),
      ).toHaveProperty('rowCount', 0);

      const accepted = await call('POST', '/api/v1/invitations/accept-new', undefined, {
        token,
        password: TEST_PASSWORD,
      });
      expect(accepted.statusCode).toBe(201);
      expect(accepted.json().organizationId).toBe(orgA);

      const dana = (await members()).find((m) => m.email === 'dana@example.com');
      expect(dana?.roles.map((r) => r.name).sort()).toEqual(['Cashier', 'Sales']);

      const again = await call('POST', '/api/v1/invitations/accept-new', undefined, {
        token,
        password: TEST_PASSWORD,
      });
      expect(again.statusCode).toBe(404);

      const events = await admin.query(
        `SELECT type FROM outbox_events WHERE organization_id = $1 AND type IN ('UserInvited','UserActivated')`,
        [orgA],
      );
      expect(events.rows.map((r) => r.type)).toEqual(
        expect.arrayContaining(['UserInvited', 'UserActivated']),
      );
      expect(JSON.stringify(events.rows)).not.toContain(token);
    });

    it('expire after seven days, can be revoked, and all failures look the same', async () => {
      const fresh = await call('POST', '/api/v1/users', alice, {
        email: 'late@example.com',
        roleIds: [roleIds.Viewer],
      });
      clock.set(new Date(clock.now().getTime() + 8 * DAY));
      const late = await call('POST', '/api/v1/invitations/accept-new', undefined, {
        token: fresh.json().token,
        password: TEST_PASSWORD,
      });
      clock.set(new Date());
      const revoked = await call('POST', '/api/v1/users', alice, {
        email: 'gone@example.com',
        roleIds: [roleIds.Viewer],
      });
      expect(
        (await call('DELETE', `/api/v1/invitations/${revoked.json().id}`, alice)).statusCode,
      ).toBe(204);
      const gone = await call('POST', '/api/v1/invitations/accept-new', undefined, {
        token: revoked.json().token,
        password: TEST_PASSWORD,
      });
      const unknown = await call('POST', '/api/v1/invitations/accept-new', undefined, {
        token: 'x'.repeat(43),
        password: TEST_PASSWORD,
      });
      for (const response of [late, gone, unknown]) expect(response.statusCode).toBe(404);
      expect(new Set([late, gone, unknown].map((r) => r.json().error.message)).size).toBe(1);
      const listed = (await call('GET', '/api/v1/invitations', alice)).json() as Array<{
        email: string;
        status: string;
      }>;
      expect(listed.find((i) => i.email === 'gone@example.com')?.status).toBe('revoked');
    });

    it('re-inviting the same address revokes the earlier pending invitation', async () => {
      const first = await call('POST', '/api/v1/users', alice, {
        email: 'twice@example.com',
        roleIds: [roleIds.Viewer],
      });
      await call('POST', '/api/v1/users', alice, {
        email: 'twice@example.com',
        roleIds: [roleIds.Viewer],
      });
      const stale = await call('POST', '/api/v1/invitations/accept-new', undefined, {
        token: first.json().token,
        password: TEST_PASSWORD,
      });
      expect(stale.statusCode).toBe(404);
    });

    it('an existing user accepts only an invitation for their own address', async () => {
      const erin = await helpers().createUser('erin@example.com');
      const mallory = await helpers().createUser('mallory@example.com');
      void erin;
      void mallory;
      const invite = await call('POST', '/api/v1/users', alice, {
        email: 'erin@example.com',
        roleIds: [roleIds.Viewer],
      });
      const m = await helpers().signIn('mallory@example.com');
      expect(
        (await call('POST', '/api/v1/invitations/accept', m, { token: invite.json().token }))
          .statusCode,
      ).toBe(404);
      const e = await helpers().signIn('erin@example.com');
      expect(
        (await call('POST', '/api/v1/invitations/accept', e, { token: invite.json().token }))
          .statusCode,
      ).toBe(200);
      const orgs = await call('GET', '/api/v1/auth/organizations', e);
      expect(orgs.json()).toEqual([{ organizationId: orgA, name: 'Alpha Traders' }]);
    });

    it('stop working when the inviter loses the right to invite before acceptance', async () => {
      const mgr = await join('manager@example.com', ['Admin']);
      const invite = await call('POST', '/api/v1/users', mgr, {
        email: 'orphan@example.com',
        roleIds: [roleIds.Viewer],
      });
      const mgrId = await memberId('manager@example.com');
      expect(
        (await call('PATCH', `/api/v1/users/${mgrId}`, alice, { status: 'suspended' })).statusCode,
      ).toBe(200);
      const accepted = await call('POST', '/api/v1/invitations/accept-new', undefined, {
        token: invite.json().token,
        password: TEST_PASSWORD,
      });
      expect(accepted.statusCode).toBe(404);
      await call('PATCH', `/api/v1/users/${mgrId}`, alice, { status: 'active' });
    });
  });

  describe('privilege escalation', () => {
    it('an Admin cannot hand out the Owner role or a permission the Admin lacks', async () => {
      const admin1 = await join('admin1@example.com', ['Admin']);
      const peer = await memberId('viewer@example.com');
      const owner = await call('PUT', `/api/v1/users/${peer}/roles`, admin1, {
        roleIds: [roleIds.Owner],
      });
      expect(owner.statusCode).toBe(403);
      expect(owner.json().error.details[0].code).toBe('privilege_escalation');

      const role = await call('POST', '/api/v1/roles', admin1, {
        name: 'Sneaky',
        permissions: ['org.update'],
      });
      expect(role.statusCode).toBe(403);

      const invite = await call('POST', '/api/v1/users', admin1, {
        email: 'boss@example.com',
        roleIds: [roleIds.Owner],
      });
      expect(invite.statusCode).toBe(403);
    });

    it('an Admin cannot strip an Owner either, and permission edits cannot reach beyond the editor', async () => {
      const admin1 = await helpers().signIn('admin1@example.com');
      const switched = (await helpers().switchTo(admin1, orgA)).session as TestSession;
      const aliceId = await memberId('alice@example.com');
      const strip = await call('PUT', `/api/v1/users/${aliceId}/roles`, switched, {
        roleIds: [roleIds.Viewer],
      });
      expect(strip.statusCode).toBe(403);

      const custom = await call('POST', '/api/v1/roles', switched, {
        name: 'Till Lead',
        permissions: ['sales.view'],
      });
      expect(custom.statusCode, custom.body).toBe(201);
      const grow = await call('PUT', `/api/v1/roles/${custom.json().id}/permissions`, switched, {
        permissions: ['sales.view', 'org.update'],
      });
      expect(grow.statusCode).toBe(403);
    });
  });

  describe('custom roles', () => {
    it('work end to end and take effect on the next request', async () => {
      const created = await call('POST', '/api/v1/roles', alice, {
        name: 'Stock Auditor',
        description: 'Reads stock',
        permissions: ['inventory.view', 'org.view'],
      });
      expect(created.statusCode, created.body).toBe(201);
      const roleId = created.json().id as string;
      expect(created.json()).toMatchObject({
        isSystem: false,
        permissions: ['inventory.view', 'org.view'],
      });

      const auditor = await join('auditor@example.com', [roleId]);
      expect((await call('GET', '/api/v1/users', auditor)).statusCode).toBe(403);

      const updated = await call('PUT', `/api/v1/roles/${roleId}/permissions`, alice, {
        permissions: ['inventory.view', 'org.view', 'users.view'],
      });
      expect(updated.statusCode, updated.body).toBe(200);
      // Same session, next request: no re-login needed.
      expect((await call('GET', '/api/v1/users', auditor)).statusCode).toBe(200);

      const events = await admin.query(
        `SELECT payload FROM outbox_events WHERE organization_id = $1 AND type = 'RoleChanged'
          AND payload->>'change' = 'permissions_changed' AND payload->>'roleId' = $2`,
        [orgA, roleId],
      );
      expect(events.rows[0].payload.added).toEqual(['users.view']);
    });

    it('validate names, codes and uniqueness', async () => {
      const dup = await call('POST', '/api/v1/roles', alice, { name: 'cashier', permissions: [] });
      expect(dup.statusCode).toBe(409);
      const unknown = await call('POST', '/api/v1/roles', alice, {
        name: 'Odd',
        permissions: ['nope.nothing'],
      });
      expect(unknown.statusCode).toBe(400);
      expect(unknown.json().error.details[0].code).toBe('unknown_permission');
      expect(
        (await call('POST', '/api/v1/roles', alice, { name: '  ', permissions: [] })).statusCode,
      ).toBe(400);
    });
  });

  describe('owners', () => {
    it('the organisation always keeps an active Owner', async () => {
      const aliceId = await memberId('alice@example.com');
      const demote = await call('PUT', `/api/v1/users/${aliceId}/roles`, alice, {
        roleIds: [roleIds.Admin],
      });
      expect(demote.statusCode).toBe(422);
      expect(demote.json().error.details[0].code).toBe('last_owner');
      const self = await call('PATCH', `/api/v1/users/${aliceId}`, alice, { status: 'suspended' });
      expect(self.statusCode).toBe(422);
      expect(self.json().error.details[0].code).toBe('cannot_suspend_self');

      // With a second Owner, either can step down; the last one cannot.
      const carol = await join('carol@example.com', ['Owner']);
      const carolId = await memberId('carol@example.com');
      expect(
        (await call('PUT', `/api/v1/users/${aliceId}/roles`, carol, { roleIds: [roleIds.Admin] }))
          .statusCode,
      ).toBe(200);
      const last = await call('PATCH', `/api/v1/users/${carolId}`, alice, { status: 'suspended' });
      expect(last.statusCode).toBe(422);
      expect(last.json().error.details[0].code).toBe('last_owner');
      // restore alice as owner for later tests
      expect(
        (await call('PUT', `/api/v1/users/${aliceId}/roles`, carol, { roleIds: [roleIds.Owner] }))
          .statusCode,
      ).toBe(200);
    });

    it('a suspended member is locked out immediately and cannot switch in', async () => {
      const frank = await join('frank@example.com', ['Sales']);
      expect((await call('GET', '/api/v1/organization', frank)).statusCode).toBe(200);
      const frankId = await memberId('frank@example.com');
      expect(
        (await call('PATCH', `/api/v1/users/${frankId}`, alice, { status: 'suspended' }))
          .statusCode,
      ).toBe(200);
      expect((await call('GET', '/api/v1/organization', frank)).statusCode).toBe(403);
      const again = await helpers().signIn('frank@example.com');
      expect((await helpers().switchTo(again, orgA)).response.statusCode).toBe(404);
      await call('PATCH', `/api/v1/users/${frankId}`, alice, { status: 'active' });
      expect((await call('GET', '/api/v1/organization', frank)).statusCode).toBe(200);
    });
  });

  describe('tenant boundaries', () => {
    it("another organisation's role, member and invitation ids are simply not found", async () => {
      const aliceId = await memberId('alice@example.com');
      const bobId = await memberId('bob@example.com', bob);
      const [adminB] = [roleIdsB.Admin];
      expect(
        (await call('PUT', `/api/v1/users/${aliceId}/roles`, alice, { roleIds: [adminB] }))
          .statusCode,
      ).toBe(404);
      expect(
        (await call('PUT', `/api/v1/users/${bobId}/roles`, alice, { roleIds: [roleIds.Viewer] }))
          .statusCode,
      ).toBe(404);
      expect(
        (await call('PATCH', `/api/v1/users/${bobId}`, alice, { status: 'suspended' })).statusCode,
      ).toBe(404);
      const custom = await call('POST', '/api/v1/roles', bob, {
        name: 'Bob only',
        permissions: ['sales.view'],
      });
      expect(
        (
          await call('PUT', `/api/v1/roles/${custom.json().id}/permissions`, alice, {
            permissions: [],
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (await call('PUT', `/api/v1/roles/not-a-uuid/permissions`, alice, { permissions: [] }))
          .statusCode,
      ).toBe(404);
      expect(
        (await call('POST', '/api/v1/users', alice, { email: 'z@example.com', roleIds: [adminB] }))
          .statusCode,
      ).toBe(404);
      // lists never mix organisations
      expect((await members(bob)).map((m) => m.email)).toEqual(['bob@example.com']);
    });

    it('a user in two organisations sees both and acts in the one selected', async () => {
      const both = await join('both@example.com', ['Viewer']);
      const invite = await call('POST', '/api/v1/users', bob, {
        email: 'both@example.com',
        roleIds: [roleIdsB.Cashier],
      });
      const signedIn = await helpers().signIn('both@example.com');
      expect(
        (await call('POST', '/api/v1/invitations/accept', signedIn, { token: invite.json().token }))
          .statusCode,
      ).toBe(200);
      void both;
      const list = (await call('GET', '/api/v1/auth/organizations', signedIn)).json() as Array<{
        name: string;
      }>;
      expect(list.map((o) => o.name)).toEqual(['Alpha Traders', 'Beta Foods']);
      const inA = (await helpers().switchTo(signedIn, orgA)).session as TestSession;
      const inB = (await helpers().switchTo(inA, orgB)).session as TestSession;
      expect((await call('GET', '/api/v1/organization', inB)).json().id).toBe(orgB);
      // Cashier in B cannot list users; Viewer in A cannot either: each org's roles apply.
      expect((await call('GET', '/api/v1/users', inB)).statusCode).toBe(403);
    });
  });
});
