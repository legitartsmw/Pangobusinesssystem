import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { CSRF_HEADER, SESSION_COOKIE_NAME, SessionInfo } from '@sme/contracts';
import type { AuthService, IdentityService, OrganizationService } from '@sme/foundation';
import { TenantContextError, createLogger, uuidv7 } from '@sme/kernel';
import { createApp } from '../app.js';
import { AUTH_SERVICE } from '../auth/auth.tokens.js';
import { loadEnv } from '../config/env.js';
import { DATABASE, DatabaseService } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import {
  GLOBAL_TABLES,
  checkAppRoleSubjectToRls,
  evaluateRls,
  isTenantTable,
  loadTableRls,
} from '../database/rls-policy-check.js';
import { IDENTITY_SERVICE } from '../identity/identity.tokens.js';
import { ORGANIZATION_SERVICE } from '../organization/organization.tokens.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';

const ORIGIN = 'http://app.test';
const PASSWORD = 'vermilion-harbour-tractor-81';

/** Tenant tables that have a dedicated isolation test below. New tenant tables MUST be added. */
const COVERED_TENANT_TABLES = [
  'organizations',
  'outbox_events',
  'outbox_sequences',
  'idempotency_keys',
  'memberships',
  'roles',
  'role_permissions',
  'membership_roles',
  'invitations',
  'branches',
  'membership_branches',
  'audit_events',
  'organization_settings',
  'organization_modules',
  'document_sequences',
  'sequence_counters',
  'parties',
  'customers',
  'suppliers',
  'units',
  'unit_conversions',
  'product_categories',
  'products',
  'product_barcodes',
  'accounts',
  'account_mappings',
  'fiscal_years',
  'fiscal_periods',
  'period_reopenings',
  'journal_entries',
  'tax_rates',
  'tax_rules',
  'payment_methods',
  'journal_lines',
];

describe.skipIf(!testDatabaseUrl)('tenant isolation (ADR-0003)', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let db: Database;
  let admin: pg.Client;
  let orgA: string;
  let orgB: string;
  let sessionA: Record<string, string>;
  let sessionB: Record<string, string>;

  const ctx = (organizationId: string) => ({ organizationId, userId: null, requestId: null });
  const adminCount = async (sql: string) =>
    Number((await admin.query<{ n: string }>(sql)).rows[0]?.n);

  const signIn = async (email: string) => {
    const auth = app.get<AuthService>(AUTH_SERVICE);
    const user = await db.transaction((tx) => auth.createUser(tx, { email, password: PASSWORD }));
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: PASSWORD },
    });
    const token = login.cookies.find((c) => c.name === SESSION_COOKIE_NAME)?.value as string;
    const csrf = SessionInfo.parse(login.json()).csrfToken;
    return { userId: user.id, token, csrf };
  };
  const switchTo = async (
    s: { token: string; csrf: string },
    organizationId: string,
  ): Promise<{ statusCode: number; headers: Record<string, string>; token?: string }> => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-organization',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${s.token}`, [CSRF_HEADER]: s.csrf },
      payload: { organizationId },
    });
    const token = res.cookies.find((c) => c.name === SESSION_COOKIE_NAME)?.value;
    return {
      statusCode: res.statusCode,
      headers: token
        ? {
            cookie: `${SESSION_COOKIE_NAME}=${token}`,
            [CSRF_HEADER]: res.statusCode === 200 ? SessionInfo.parse(res.json()).csrfToken : '',
          }
        : {},
      token,
    };
  };

  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    app = await createApp(
      loadEnv({ NODE_ENV: 'test', DATABASE_URL: database.url, APP_ORIGINS: ORIGIN }),
      {
        logger: createLogger({ level: 'error', sink: () => undefined }),
      },
    );
    db = app.get<Database>(DATABASE);
    admin = new pg.Client({ connectionString: database.url });
    await admin.connect();

    const orgs = app.get<OrganizationService>(ORGANIZATION_SERVICE);
    orgA = uuidv7();
    orgB = uuidv7();
    await db.tenantTransaction(ctx(orgA), (tx) =>
      orgs.create(tx, { name: 'Alpha Traders', legalName: 'Alpha Ltd', countryCode: 'MW' }),
    );
    await db.tenantTransaction(ctx(orgB), (tx) =>
      orgs.create(tx, { name: 'Beta Foods', legalName: 'Beta Ltd', countryCode: 'MW' }),
    );
    const a = await signIn('alpha@example.com');
    const b = await signIn('beta@example.com');
    const identity = app.get<IdentityService>(IDENTITY_SERVICE);
    await db.tenantTransaction(ctx(orgA), (tx) => identity.bootstrapOwner(tx, a.userId));
    await db.tenantTransaction(ctx(orgB), (tx) => identity.bootstrapOwner(tx, b.userId));
    const sa = await switchTo(a, orgA);
    const sb = await switchTo(b, orgB);
    expect(sa.statusCode).toBe(200);
    expect(sb.statusCode).toBe(200);
    sessionA = sa.headers;
    sessionB = sb.headers;
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  describe('endpoint', () => {
    it('each session sees only its own organisation, with an ETag', async () => {
      const a = await app.inject({ method: 'GET', url: '/api/v1/organization', headers: sessionA });
      const b = await app.inject({ method: 'GET', url: '/api/v1/organization', headers: sessionB });
      expect(a.json().id).toBe(orgA);
      expect(b.json().id).toBe(orgB);
      expect(a.headers.etag).toBe('"1"');
    });

    it('never takes the organisation from headers or the body', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/v1/organization',
        headers: { ...sessionA, 'if-match': '"1"', 'x-organization-id': orgB },
        payload: { name: 'Alpha Renamed', organizationId: orgB, organization_id: orgB },
      });
      expect([200, 400]).toContain(res.statusCode);
      const b = await admin.query('SELECT name, version FROM organizations WHERE id = $1', [orgB]);
      expect(b.rows[0]).toMatchObject({ name: 'Beta Foods', version: 1 });
      const get = await app.inject({
        method: 'GET',
        url: '/api/v1/organization',
        headers: { ...sessionA, 'x-organization-id': orgB },
      });
      expect(get.json().id).toBe(orgA);
    });

    it('requires If-Match, answers 412 for a stale version, and emits OrganizationUpdated', async () => {
      const none = await app.inject({
        method: 'PATCH',
        url: '/api/v1/organization',
        headers: sessionB,
        payload: { name: 'Beta Two' },
      });
      expect(none.statusCode).toBe(400);
      expect(none.json().error.details[0].code).toBe('if_match_required');

      const ok = await app.inject({
        method: 'PATCH',
        url: '/api/v1/organization',
        headers: { ...sessionB, 'if-match': '"1"' },
        payload: { name: 'Beta Two' },
      });
      expect(ok.statusCode, ok.body).toBe(200);
      expect(ok.headers.etag).toBe('"2"');

      const stale = await app.inject({
        method: 'PATCH',
        url: '/api/v1/organization',
        headers: { ...sessionB, 'if-match': '"1"' },
        payload: { name: 'Beta Three' },
      });
      expect(stale.statusCode).toBe(412);

      const events = await admin.query(
        `SELECT 1 FROM outbox_events WHERE organization_id = $1 AND type = 'OrganizationUpdated'`,
        [orgB],
      );
      expect(events.rowCount).toBe(1);
    });

    it('401 without a session, 403 without an active organisation, CSRF required on PATCH', async () => {
      expect((await app.inject({ method: 'GET', url: '/api/v1/organization' })).statusCode).toBe(
        401,
      );

      const c = await signIn('gamma@example.com');
      const noOrg = await app.inject({
        method: 'GET',
        url: '/api/v1/organization',
        headers: { cookie: `${SESSION_COOKIE_NAME}=${c.token}` },
      });
      expect(noOrg.statusCode).toBe(403);

      const noCsrf = await app.inject({
        method: 'PATCH',
        url: '/api/v1/organization',
        headers: { cookie: sessionA.cookie as string, 'if-match': '"1"' },
        payload: { name: 'x' },
      });
      expect(noCsrf.statusCode).toBe(403);
    });

    it('switching to an organisation you are not a member of is 404, and a real one rotates the token', async () => {
      const d = await signIn('delta@example.com');
      expect((await switchTo(d, orgA)).statusCode).toBe(404); // not a member yet
      expect((await switchTo(d, orgB)).statusCode).toBe(404);
      expect((await switchTo(d, uuidv7())).statusCode).toBe(404);

      // Alpha's owner invites delta as a Viewer; delta accepts while signed in.
      const roles = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: sessionA });
      const viewer = (roles.json() as Array<{ id: string; name: string }>).find(
        (r) => r.name === 'Viewer',
      );
      const invite = await app.inject({
        method: 'POST',
        url: '/api/v1/users',
        headers: sessionA,
        payload: { email: 'delta@example.com', roleIds: [viewer?.id] },
      });
      expect(invite.statusCode, invite.body).toBe(201);
      const accept = await app.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { cookie: `${SESSION_COOKIE_NAME}=${d.token}`, [CSRF_HEADER]: d.csrf },
        payload: { token: invite.json().token },
      });
      expect(accept.statusCode, accept.body).toBe(200);
      const ok = await switchTo(d, orgA);
      expect(ok.statusCode).toBe(200);
      expect(ok.token).not.toBe(d.token);
      const old = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: `${SESSION_COOKIE_NAME}=${d.token}` },
      });
      expect(old.statusCode).toBe(401);
    });
  });

  describe('database', () => {
    const asApp = async <T>(
      organizationId: string | null,
      fn: (q: pg.Client) => Promise<T>,
    ): Promise<T> => {
      const client = new pg.Client({ connectionString: database.url });
      await client.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE app_user');
        if (organizationId)
          await client.query(`SELECT set_config('app.org_id', $1, true)`, [organizationId]);
        const result = await fn(client);
        await client.query('ROLLBACK');
        return result;
      } finally {
        await client.end();
      }
    };

    it('fails closed: with no tenant set, every tenant table is empty', async () => {
      await asApp(null, async (c) => {
        for (const table of COVERED_TENANT_TABLES) {
          expect((await c.query(`SELECT 1 FROM ${table}`)).rowCount, table).toBe(0);
        }
      });
    });

    it('tenant A cannot see, update, delete or insert into tenant B on any tenant table', async () => {
      // Make sure B has a row in every table.
      await db.tenantTransaction(ctx(orgB), async (tx) => {
        await tx.query(
          `INSERT INTO idempotency_keys (organization_id, key, endpoint, request_hash, response_status, response_body, expires_at)
           VALUES ($1, $2, 'POST /x', 'h', 200, '{}', now() + interval '1 day')`,
          [orgB, uuidv7()],
        );
      });
      await asApp(orgA, async (c) => {
        for (const table of COVERED_TENANT_TABLES) {
          const col = table === 'organizations' ? 'id' : 'organization_id';
          expect(
            (await c.query(`SELECT 1 FROM ${table} WHERE ${col} = $1`, [orgB])).rowCount,
            table,
          ).toBe(0);
        }
        expect(
          (await c.query(`UPDATE organizations SET name = 'pwn' WHERE id = $1`, [orgB])).rowCount,
        ).toBe(0);
        expect(
          (await c.query(`DELETE FROM idempotency_keys WHERE organization_id = $1`, [orgB]))
            .rowCount,
        ).toBe(0);
        await expect(
          c.query(
            `INSERT INTO idempotency_keys (organization_id, key, endpoint, request_hash, response_status, response_body, expires_at)
             VALUES ($1, $2, 'POST /x', 'h', 200, '{}', now())`,
            [orgB, uuidv7()],
          ),
        ).rejects.toThrow(/row-level security/);
      });
      expect(await adminCount(`SELECT count(*) AS n FROM organizations WHERE name = 'pwn'`)).toBe(
        0,
      );
    });

    it('does not leak tenant context across pooled connections', async () => {
      const single = new DatabaseService(
        loadEnv({ DATABASE_URL: database.url, DATABASE_POOL_MAX: '1' }),
      );
      try {
        const seen = await single.tenantTransaction(ctx(orgA), async (tx) =>
          (await tx.query<{ id: string }>('SELECT id FROM organizations')).rows.map((r) => r.id),
        );
        expect(seen).toEqual([orgA]);
        // Same physical connection: no role, no tenant.
        const after = await single
          .executor()
          .query<{ r: string; o: string | null }>(
            `SELECT current_user AS r, nullif(current_setting('app.org_id', true), '') AS o`,
          );
        expect(after.rows[0]?.o).toBeNull();
        expect(after.rows[0]?.r).not.toBe('app_user');
      } finally {
        await single.onModuleDestroy();
      }
    });

    it('refuses tenant code outside a tenant transaction and a nested transaction for another org', async () => {
      expect(() => db.tenantExecutor()).toThrow(TenantContextError);
      await expect(
        db.tenantTransaction(ctx(orgA), () => db.tenantTransaction(ctx(orgB), async () => 1)),
      ).rejects.toThrow(TenantContextError);
      await expect(
        db.tenantTransaction(
          { organizationId: 'not-a-uuid', userId: null, requestId: null },
          async () => 1,
        ),
      ).rejects.toThrow(TenantContextError);
    });
  });

  describe('policy check', () => {
    it('passes on the real schema and covers every tenant table with a test', async () => {
      const rows = await loadTableRls(db.executor());
      expect(evaluateRls(rows)).toEqual([]);
      expect(await checkAppRoleSubjectToRls(db.executor())).toEqual([]);
      const tenant = rows
        .filter(isTenantTable)
        .map((r) => r.table)
        .sort();
      expect(tenant).toEqual([...COVERED_TENANT_TABLES].sort());
      for (const table of Object.keys(GLOBAL_TABLES)) expect(tenant).not.toContain(table);
    });

    it('fails a tenant table without forced RLS, without a policy, or allow-listed', () => {
      const base = {
        table: 'invoices',
        hasOrganizationId: true,
        rlsEnabled: true,
        rlsForced: true,
        policyCount: 1,
      };
      expect(evaluateRls([base], {})).toEqual([]);
      expect(evaluateRls([{ ...base, rlsForced: false }], {})[0]?.problem).toMatch(/not forced/);
      expect(evaluateRls([{ ...base, rlsEnabled: false }], {})[0]?.problem).toMatch(/not enabled/);
      expect(evaluateRls([{ ...base, policyCount: 0 }], {})[0]?.problem).toMatch(/no policy/);
      expect(evaluateRls([base], { invoices: 'because' })[0]?.problem).toMatch(
        /allow-listed as global/,
      );
      const unknown = { ...base, table: 'mystery', hasOrganizationId: false };
      expect(evaluateRls([unknown], {})[0]?.problem).toMatch(/global allow-list/);
      expect(evaluateRls([], { ghost: 'x' })[0]?.problem).toMatch(/stale/);
    });
  });
});
