import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryService, ModulesContainer, Reflector } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALL_PERMISSION_CODES } from '@sme/contracts';
import { SYSTEM_ROLES } from '@sme/foundation';
import type { IdentityService, OrganizationService } from '@sme/foundation';
import { ForbiddenError, createLogger, uuidv7 } from '@sme/kernel';
import { createApp } from '../app.js';
import { IS_PUBLIC } from '../auth/public.decorator.js';
import { loadEnv } from '../config/env.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { IDENTITY_SERVICE } from '../identity/identity.tokens.js';
import { ORGANIZATION_SERVICE } from '../organization/organization.tokens.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { sessionHelpers, TEST_PASSWORD } from '../testing/session.testkit.js';
import type { TestSession } from '../testing/session.testkit.js';
import { AUTHENTICATED_ONLY, REQUIRE_PERMISSION } from './require-permission.decorator.js';

type Kind = 'public' | 'authenticated' | 'permission';
interface RouteInfo {
  method: string;
  path: string;
  kind: Kind;
  permission?: string;
  label: string;
}

const METHODS: Record<number, string> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.PUT]: 'PUT',
  [RequestMethod.PATCH]: 'PATCH',
  [RequestMethod.DELETE]: 'DELETE',
};
const join = (...parts: string[]) =>
  '/' +
  parts
    .map((p) => p.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');

describe.skipIf(!testDatabaseUrl)('permission enforcement', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let db: Database;
  let admin: pg.Client;
  let routes: RouteInfo[] = [];
  const sessions = new Map<string, TestSession>();
  let orgId: string;

  const permissionsOfRole = (roleName: string): ReadonlySet<string> => {
    const role = SYSTEM_ROLES.find((r) => r.name === roleName);
    return new Set(role?.permissions === 'ALL' ? ALL_PERMISSION_CODES : role?.permissions);
  };

  const discover = (): RouteInfo[] => {
    const reflector = app.get(Reflector);
    const found: RouteInfo[] = [];
    for (const wrapper of new DiscoveryService(
      app.get(ModulesContainer, { strict: false }),
    ).getControllers()) {
      const type = wrapper.metatype;
      const instance = wrapper.instance as Record<string, unknown> | null;
      if (!type || !instance) continue;
      const base = (Reflect.getMetadata(PATH_METADATA, type) as string | undefined) ?? '';
      for (const name of Object.getOwnPropertyNames(type.prototype)) {
        const handler = type.prototype[name] as (...args: never[]) => unknown;
        const verb = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
        if (verb === undefined) continue;
        const sub = (Reflect.getMetadata(PATH_METADATA, handler) as string | undefined) ?? '';
        const flag = (key: string) => reflector.getAllAndOverride<unknown>(key, [handler, type]);
        const isPublic = flag(IS_PUBLIC) === true;
        const permission = flag(REQUIRE_PERMISSION) as string | undefined;
        const authenticated = flag(AUTHENTICATED_ONLY) === true;
        // A method-level @Public() opts out of a controller-level marker; otherwise exactly one rule.
        const declared = isPublic
          ? [true]
          : [permission !== undefined, authenticated].filter(Boolean);
        const method = METHODS[verb] ?? String(verb);
        const path = join(base, sub);
        const label = `${method} ${path}`;
        // A route must declare exactly one access rule; anything else is a build failure.
        expect(declared.length, `${label} must declare exactly one access rule`).toBe(1);
        found.push({
          method,
          path,
          label,
          kind: isPublic ? 'public' : permission ? 'permission' : 'authenticated',
          permission,
        });
      }
    }
    return found;
  };

  const request = (route: RouteInfo, session?: TestSession) =>
    app.inject({
      method: route.method as 'GET',
      url: route.path.replace(/:\w+/g, uuidv7()),
      headers: session?.headers,
      payload: route.method === 'GET' || route.method === 'DELETE' ? undefined : {},
    });

  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    app = await createApp(
      loadEnv({ NODE_ENV: 'test', DATABASE_URL: database.url, APP_ORIGINS: 'http://a.test' }),
      { logger: createLogger({ level: 'error', sink: () => undefined }) },
    );
    db = app.get<Database>(DATABASE);
    admin = new pg.Client({ connectionString: database.url });
    await admin.connect();
    routes = discover();

    const helpers = sessionHelpers(app);
    const identity = app.get<IdentityService>(IDENTITY_SERVICE);
    orgId = uuidv7();
    const ownerId = await helpers.createUser('owner@example.com');
    await db.tenantTransaction(
      { organizationId: orgId, userId: ownerId, requestId: null },
      async (tx) => {
        await app.get<OrganizationService>(ORGANIZATION_SERVICE).create(tx, {
          name: 'Matrix Co',
          legalName: 'Matrix Co Ltd',
          countryCode: 'MW',
        });
        await identity.bootstrapOwner(tx, ownerId);
      },
    );
    const owner = (await helpers.switchTo(await helpers.signIn('owner@example.com'), orgId))
      .session as TestSession;
    sessions.set('Owner', owner);

    const rolesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/roles',
      headers: owner.headers,
    });
    const roleIds = Object.fromEntries(
      (rolesRes.json() as Array<{ id: string; name: string }>).map((r) => [r.name, r.id]),
    );
    for (const role of SYSTEM_ROLES.filter((r) => r.name !== 'Owner')) {
      const email = `${role.name.toLowerCase()}@example.com`;
      const invite = await app.inject({
        method: 'POST',
        url: '/api/v1/users',
        headers: owner.headers,
        payload: { email, roleIds: [roleIds[role.name]] },
      });
      await app.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept-new',
        payload: { token: invite.json().token, password: TEST_PASSWORD },
      });
      const signedIn = await helpers.signIn(email);
      sessions.set(role.name, (await helpers.switchTo(signedIn, orgId)).session as TestSession);
    }
    // Module-gated routes answer 403 to everyone while their module is off; the matrix is about roles.
    await admin.query(
      `INSERT INTO organization_modules (organization_id, module, enabled) VALUES ($1, 'accounting', true)
       ON CONFLICT (organization_id, module) DO UPDATE SET enabled = true`,
      [orgId],
    );
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  describe('route inventory (default deny)', () => {
    it('every route is public, authenticated-only, or declares a permission', () => {
      expect(routes.length).toBeGreaterThanOrEqual(25);
      expect(
        routes
          .filter((r) => r.kind === 'public')
          .map((r) => r.label)
          .sort(),
      ).toEqual([
        'GET /health',
        'GET /ready',
        'POST /api/v1/auth/login',
        'POST /api/v1/invitations/accept-new',
        'POST /api/v1/public/organizations',
      ]);
    });

    it('every typed permission constant exists in the database catalogue and vice versa', async () => {
      const rows = await admin.query<{ code: string }>('SELECT code FROM permissions');
      expect(rows.rows.map((r) => r.code).sort()).toEqual([...ALL_PERMISSION_CODES].sort());
    });

    it('every permission a route needs is a catalogue code, and every role definition uses only catalogue codes', () => {
      const known = new Set<string>(ALL_PERMISSION_CODES);
      for (const route of routes.filter((r) => r.kind === 'permission')) {
        expect(known.has(route.permission as string), route.label).toBe(true);
      }
      for (const role of SYSTEM_ROLES) {
        if (role.permissions === 'ALL') continue;
        for (const code of role.permissions)
          expect(known.has(code), `${role.name} ${code}`).toBe(true);
      }
    });
  });

  describe('matrix: system roles x protected routes', () => {
    it('rejects every non-public route without a session (401)', async () => {
      for (const route of routes.filter((r) => r.kind !== 'public')) {
        expect((await request(route)).statusCode, route.label).toBe(401);
      }
    });

    it('allows exactly the roles that hold the permission, and no others (403)', async () => {
      const protectedRoutes = routes.filter((r) => r.kind === 'permission');
      const failures: string[] = [];
      let checked = 0;
      for (const route of protectedRoutes) {
        for (const role of SYSTEM_ROLES) {
          const expected = permissionsOfRole(role.name).has(route.permission as string);
          const status = (await request(route, sessions.get(role.name))).statusCode;
          checked += 1;
          const denied = status === 403;
          if (denied === expected) {
            failures.push(
              `${role.name} ${route.label}: expected ${expected ? 'allowed' : '403'}, got ${status}`,
            );
          }
        }
      }
      expect(failures).toEqual([]);
      expect(checked).toBe(protectedRoutes.length * SYSTEM_ROLES.length);
    });

    it('a denied response reveals nothing beyond the standard 403 envelope', async () => {
      const route = routes.find((r) => r.permission === 'users.invite') as RouteInfo;
      const res = await request(route, sessions.get('Viewer'));
      expect(res.statusCode).toBe(403);
      expect(Object.keys(res.json())).toEqual(['error']);
      expect(res.body).not.toContain('users.invite');
    });
  });

  describe('service-level authorisation', () => {
    it('a direct service call without a permission is rejected, whatever the HTTP layer did', async () => {
      const identity = app.get<IdentityService>(IDENTITY_SERVICE);
      const strangerId = uuidv7();
      await expect(
        db.tenantTransaction({ organizationId: orgId, userId: strangerId, requestId: null }, (tx) =>
          identity.listMembers(tx, strangerId),
        ),
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('reports effective permissions with scopes', async () => {
      const cashier = sessions.get('Cashier') as TestSession;
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/permissions/mine',
        headers: cashier.headers,
      });
      expect(res.statusCode).toBe(200);
      const mine = res.json() as Array<{ code: string; scope: string }>;
      expect(mine.map((p) => p.code).sort()).toEqual([...permissionsOfRole('Cashier')].sort());
      expect(new Set(mine.map((p) => p.scope))).toEqual(new Set(['organization']));
    });
  });
});
