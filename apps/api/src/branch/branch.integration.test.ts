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

describe.skipIf(!testDatabaseUrl)('branches (P1-LN13)', () => {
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
    alice = a.session;
    bob = b.session;
    roleIds = await rolesByName(alice);
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  const create = (session: TestSession, code: string, name = `Branch ${code}`) =>
    call('POST', '/api/v1/branches', session, { code, name });
  let ho: string;
  let lilongwe: string;
  let mzuzu: string;

  describe('management', () => {
    it('makes the first branch the head office and later ones ordinary', async () => {
      const first = await create(alice, ' ho ', 'Head Office');
      expect(first.statusCode, first.body).toBe(201);
      expect(first.json()).toMatchObject({ code: 'HO', isHeadOffice: true, status: 'active' });
      ho = first.json().id;
      const second = await create(alice, 'LLW', 'Lilongwe');
      expect(second.json().isHeadOffice).toBe(false);
      lilongwe = second.json().id;
      mzuzu = (await create(alice, 'MZ', 'Mzuzu')).json().id;
    });

    it('rejects duplicate codes (case-insensitively) and bad input', async () => {
      expect((await create(alice, 'llw')).statusCode).toBe(409);
      expect((await create(alice, 'bad code!')).statusCode).toBe(400);
      expect(
        (await call('POST', '/api/v1/branches', alice, { code: 'X', name: '' })).statusCode,
      ).toBe(400);
      expect((await call('PATCH', '/api/v1/branches/' + mzuzu, alice, {})).statusCode).toBe(400);
      expect(
        (await call('PATCH', '/api/v1/branches/' + mzuzu, alice, { code: 'LLW' })).statusCode,
      ).toBe(409);
    });

    it('moves the head-office flag so there is always exactly one', async () => {
      const moved = await call('PATCH', '/api/v1/branches/' + lilongwe, alice, {
        isHeadOffice: true,
      });
      expect(moved.json().isHeadOffice).toBe(true);
      const list = (await call('GET', '/api/v1/branches', alice)).json() as Array<{
        isHeadOffice: boolean;
      }>;
      expect(list.filter((b) => b.isHeadOffice)).toHaveLength(1);
      expect(
        (await call('PATCH', '/api/v1/branches/' + lilongwe, alice, { isHeadOffice: false }))
          .statusCode,
      ).toBe(400);
      await call('PATCH', '/api/v1/branches/' + ho, alice, { isHeadOffice: true });
    });

    it('refuses to archive the head office or a branch that still has users', async () => {
      const headOffice = await call('POST', `/api/v1/branches/${ho}/archive`, alice);
      expect(headOffice.statusCode).toBe(422);
      const member = await memberId('alice@example.com');
      const assign = await call('PUT', `/api/v1/users/${member}/branches`, alice, {
        branchIds: [mzuzu],
      });
      expect(assign.statusCode, assign.body).toBe(200);
      const blocked = await call('POST', `/api/v1/branches/${mzuzu}/archive`, alice);
      expect(blocked.statusCode).toBe(422);
      expect(blocked.json().errors?.[0]?.code ?? blocked.body).toMatch(/branch_has_users/);
      await call('PUT', `/api/v1/users/${member}/branches`, alice, { branchIds: [ho] });
      const ok = await call('POST', `/api/v1/branches/${mzuzu}/archive`, alice);
      expect(ok.statusCode, ok.body).toBe(201);
      expect(ok.json().status).toBe('archived');
      expect((await call('POST', `/api/v1/branches/${mzuzu}/archive`, alice)).statusCode).toBe(201);
      expect(
        (await call('PATCH', '/api/v1/branches/' + mzuzu, alice, { name: 'x' })).statusCode,
      ).toBe(422);
    });

    it('only assigns active branches', async () => {
      const member = await memberId('alice@example.com');
      const res = await call('PUT', `/api/v1/users/${member}/branches`, alice, {
        branchIds: [mzuzu],
      });
      expect(res.statusCode).toBe(404);
      expect((await call('GET', `/api/v1/users/${member}/branches`, alice)).json()).toEqual({
        branchIds: [ho],
      });
    });

    it('emits BranchCreated, BranchUpdated and BranchArchived', async () => {
      const types = (
        await admin.query<{ type: string }>(
          `SELECT DISTINCT type FROM outbox_events WHERE organization_id = $1 AND type LIKE 'Branch%'`,
          [orgA],
        )
      ).rows.map((r) => r.type);
      expect(types.sort()).toEqual(['BranchArchived', 'BranchCreated', 'BranchUpdated']);
    });
  });

  describe('branch scope and permissions', () => {
    let clerk: TestSession;
    it('a branch-scoped viewer sees only the branches they are assigned to', async () => {
      const role = await call('POST', '/api/v1/roles', alice, {
        name: 'Branch Viewer',
        permissions: ['org.view', 'branches.view'],
      });
      expect(role.statusCode, role.body).toBe(201);
      await admin.query(
        `UPDATE role_permissions SET scope = 'branch' WHERE role_id = $1 AND permission_code = 'branches.view'`,
        [role.json().id],
      );
      clerk = await join('clerk@example.com', [role.json().id]);
      // Unassigned: sees nothing.
      expect((await call('GET', '/api/v1/branches', clerk)).json()).toEqual([]);
      const member = await memberId('clerk@example.com');
      expect(
        (await call('PUT', `/api/v1/users/${member}/branches`, alice, { branchIds: [lilongwe] }))
          .statusCode,
      ).toBe(200);
      const seen = (await call('GET', '/api/v1/branches', clerk)).json() as Array<{ id: string }>;
      expect(seen.map((b) => b.id)).toEqual([lilongwe]);
      expect((await call('GET', `/api/v1/branches/${lilongwe}`, clerk)).statusCode).toBe(200);
      expect((await call('GET', `/api/v1/branches/${ho}`, clerk)).statusCode).toBe(404);
    });

    it('cannot manage branches or assign users without the permission', async () => {
      expect((await create(clerk, 'NEW')).statusCode).toBe(403);
      expect((await call('POST', `/api/v1/branches/${lilongwe}/archive`, clerk)).statusCode).toBe(
        403,
      );
    });

    it('does not show one organisation the branches of another', async () => {
      await create(bob, 'BHO', 'Beta HQ');
      const mine = (await call('GET', '/api/v1/branches', alice)).json() as Array<{ code: string }>;
      expect(mine.map((b) => b.code)).not.toContain('BHO');
      expect((await call('GET', `/api/v1/branches/${ho}`, bob)).statusCode).toBe(404);
      expect((await call('PATCH', `/api/v1/branches/${ho}`, bob, { name: 'pwn' })).statusCode).toBe(
        404,
      );
    });
  });
});
