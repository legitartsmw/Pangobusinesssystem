import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger, uuidv7 } from '@sme/kernel';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { GLOBAL_TABLES, evaluateRls, loadTableRls } from '../database/rls-policy-check.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { discoverRoutes } from '../testing/routes.testkit.js';
import type { RouteInfo } from '../testing/routes.testkit.js';
import { sessionHelpers, TEST_PASSWORD } from '../testing/session.testkit.js';
import type { TestSession } from '../testing/session.testkit.js';

/**
 * Phase 1 acceptance (P1-LN16). The permission matrix and the 401/403 route inventory live in
 * authz.integration.test.ts; this file adds what only a whole-system view can prove: cross-tenant
 * probes generated from the route table, schema inventory, event emission per mutation, response
 * headers and a boundary table for the shared schemas.
 */
describe.skipIf(!testDatabaseUrl)('Phase 1 acceptance', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let admin: pg.Client;
  let routes: RouteInfo[];
  let a: TestSession;
  let b: TestSession;
  const ids: Record<string, string> = {};

  const call = (
    session: TestSession,
    method: string,
    url: string,
    payload?: unknown,
    extra: Record<string, string> = {},
  ) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { ...session.headers, 'idempotency-key': uuidv7(), ...extra },
      payload: payload as object | undefined,
    });
  const must = async (res: ReturnType<typeof call>, expected = 201) => {
    const r = await res;
    expect(r.statusCode, r.body).toBe(expected);
    return r.json();
  };

  const register = async (email: string, name: string): Promise<TestSession> => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/public/organizations',
      headers: { 'idempotency-key': uuidv7() },
      payload: {
        organization: { name, legalName: `${name} Ltd`, countryCode: 'MW' },
        owner: { email, password: TEST_PASSWORD },
        acceptTerms: true,
      },
    });
    expect(res.statusCode, res.body).toBe(202);
    const helpers = sessionHelpers(app);
    const session = await helpers.signIn(email);
    const orgs = (
      await app.inject({
        method: 'GET',
        url: '/api/v1/auth/organizations',
        headers: session.headers,
      })
    ).json();
    const switched = await helpers.switchTo(session, orgs[0].organizationId);
    return switched.session as TestSession;
  };

  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    app = await createApp(
      loadEnv({ NODE_ENV: 'test', DATABASE_URL: database.url, APP_ORIGINS: 'http://a.test' }),
      { logger: createLogger({ level: 'error', sink: () => undefined }) },
    );
    admin = new pg.Client({ connectionString: database.url });
    await admin.connect();
    routes = discoverRoutes(app);
    a = await register('owner-a@example.com', 'Alpha Traders');
    b = await register('owner-b@example.com', 'Bravo Traders');

    // Organisation A's data: one of every shared entity, created through the API.
    ids.customers = (
      await must(call(a, 'POST', '/api/v1/customers', { displayName: 'Alpha Customer' }))
    ).id;
    ids.suppliers = (
      await must(call(a, 'POST', '/api/v1/suppliers', { displayName: 'Alpha Supplier' }))
    ).id;
    ids.branches = (
      await must(call(a, 'POST', '/api/v1/branches', { code: 'LIL', name: 'Lilongwe' }))
    ).id;
    ids.categories = (await must(call(a, 'POST', '/api/v1/categories', { name: 'Grocery' }))).id;
    const units = (await call(a, 'GET', '/api/v1/units')).json() as { id: string; code: string }[];
    const piece = units.find((u) => u.code === 'piece')?.id as string;
    ids.products = (
      await must(
        call(a, 'POST', '/api/v1/products', {
          sku: 'ACC-1',
          name: 'Alpha Product',
          kind: 'good',
          baseUnitId: piece,
          trackStock: true,
          barcodes: ['6001234567890'],
        }),
      )
    ).id;
    await must(call(a, 'PUT', '/api/v1/modules/accounting', { enabled: true }), 200);
    ids.accounts = (
      await must(
        call(a, 'POST', '/api/v1/accounts', { code: 'ACC1', name: 'Alpha Account', type: 'asset' }),
      )
    ).id;
    await must(call(b, 'PUT', '/api/v1/modules/accounting', { enabled: true }), 200);
    ids.periods = (
      await must(call(a, 'POST', '/api/v1/fiscal-years', { startDate: '2026-01-01' }))
    ).periods[0].id;
    const second = (
      await must(
        call(a, 'POST', '/api/v1/accounts', { code: 'ACC2', name: 'Alpha Other', type: 'asset' }),
      )
    ).id;
    ids.journals = (
      await must(
        call(a, 'POST', '/api/v1/journal-entries', {
          date: '2026-01-15',
          description: 'Alpha opening',
          lines: [
            { accountId: ids.accounts, debit: '500' },
            { accountId: second, credit: '500' },
          ],
        }),
      )
    ).id;
    ids.taxRates = (
      await must(call(a, 'POST', '/api/v1/tax-rates', { code: 'VAT', name: 'VAT', rateBps: 1650 }))
    ).id;
    ids.taxRules = (
      await must(
        call(a, 'POST', '/api/v1/tax-rules', {
          taxClass: null,
          taxRateId: ids.taxRates,
          effectiveFrom: '2026-01-01',
        }),
      )
    ).id;
    ids.paymentMethods = (
      await must(
        call(a, 'POST', '/api/v1/payment-methods', {
          code: 'CASH',
          name: 'Cash',
          kind: 'cash',
          accountId: ids.accounts,
        }),
      )
    ).id;
    ids.parties = (
      await admin.query<{ party_id: string }>('SELECT party_id FROM customers WHERE id = $1', [
        ids.customers,
      ])
    ).rows[0]?.party_id as string;
    ids.users = (
      await admin.query<{ id: string }>('SELECT id FROM memberships WHERE user_id = $1', [a.userId])
    ).rows[0]?.id as string;
    ids.roles = (
      await must(
        call(a, 'POST', '/api/v1/roles', { name: 'Probe role', permissions: ['products.view'] }),
      )
    ).id;
    ids.invitations = (
      await must(
        call(a, 'POST', '/api/v1/users', {
          email: 'invitee@example.com',
          roleIds: [ids.roles],
        }),
      )
    ).id;
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  describe('A. tenant isolation: one generated probe per route that takes an id', () => {
    // Fixture and a valid body per route family. A new id route without an entry fails the test.
    const family = (): Record<string, { key: string; body?: Record<string, unknown> }> => ({
      '/api/v1/customers/:id': { key: 'customers', body: { displayName: 'HACKED' } },
      '/api/v1/suppliers/:id': { key: 'suppliers', body: { displayName: 'HACKED' } },
      '/api/v1/branches/:id': { key: 'branches', body: { name: 'HACKED' } },
      '/api/v1/products/:id': { key: 'products', body: { name: 'HACKED' } },
      '/api/v1/categories/:id': { key: 'categories', body: { name: 'HACKED' } },
      '/api/v1/parties/:id/roles': { key: 'parties', body: { role: 'supplier' } },
      '/api/v1/users/:id': { key: 'users', body: { status: 'suspended' } },
      '/api/v1/users/:id/branches': { key: 'users', body: { branchIds: [] } },
      '/api/v1/users/:id/roles': { key: 'users', body: { roleIds: [ids.roles] } },
      '/api/v1/roles/:id': { key: 'roles', body: { name: 'HACKED' } },
      '/api/v1/roles/:id/permissions': { key: 'roles', body: { permissions: ['products.view'] } },
      '/api/v1/invitations/:id': { key: 'invitations' },
      '/api/v1/branches/:id/archive': { key: 'branches' },
      '/api/v1/customers/:id/archive': { key: 'customers' },
      '/api/v1/suppliers/:id/archive': { key: 'suppliers' },
      '/api/v1/products/:id/archive': { key: 'products' },
      '/api/v1/accounts/:id': { key: 'accounts', body: { name: 'HACKED' } },
      '/api/v1/accounts/:id/archive': { key: 'accounts' },
      '/api/v1/journal-entries/:id': { key: 'journals' },
      '/api/v1/journal-entries/:id/reverse': {
        key: 'journals',
        body: { reason: 'Probe from org B' },
      },
      '/api/v1/payment-methods/:id': {
        key: 'paymentMethods',
        body: { name: 'HACKED', accountId: ids.accounts, branchId: null, givesChange: false },
      },
      '/api/v1/payment-methods/:id/archive': { key: 'paymentMethods' },
      '/api/v1/tax-rates/:id': { key: 'taxRates', body: { name: 'HACKED' } },
      '/api/v1/tax-rates/:id/archive': { key: 'taxRates' },
      '/api/v1/tax-rules/:id/end': { key: 'taxRules', body: { effectiveTo: '2026-12-31' } },
      '/api/v1/fiscal-periods/:id/close': { key: 'periods' },
      '/api/v1/fiscal-periods/:id/lock': { key: 'periods' },
      '/api/v1/fiscal-periods/:id/reopen': {
        key: 'periods',
        body: { reason: 'Trying to reopen a foreign period' },
      },
    });
    const idRoutes = () =>
      (routes ?? []).filter((r) => r.kind !== 'public' && /:id\b/.test(r.path));

    it('every route with an id parameter has a probe fixture', () => {
      const missing = idRoutes()
        .filter((r) => family()[r.path] === undefined)
        .map((r) => r.label);
      expect(missing).toEqual([]);
      expect(idRoutes().length).toBeGreaterThanOrEqual(20);
    });

    it("organisation B's owner gets 404 for organisation A's ids and nothing changes", async () => {
      const before = JSON.stringify(
        (
          await admin.query(
            `SELECT (SELECT count(*) FROM customers WHERE status <> 'active') AS c,
                    (SELECT count(*) FROM suppliers WHERE status <> 'active') AS s,
                    (SELECT count(*) FROM branches WHERE name = 'HACKED') AS b,
                    (SELECT count(*) FROM products WHERE name = 'HACKED') AS p,
                    (SELECT count(*) FROM parties WHERE display_name = 'HACKED') AS d`,
          )
        ).rows,
      );
      const failures: string[] = [];
      for (const route of idRoutes()) {
        const fam = family()[route.path] as { key: string; body?: Record<string, unknown> };
        const url = route.path.replace(':id', ids[fam.key] as string);
        const res = await call(
          b,
          route.method,
          url,
          route.method === 'GET' ? undefined : (fam.body ?? {}),
        );
        if (res.statusCode !== 404) failures.push(`${route.label}: ${res.statusCode} ${res.body}`);
        for (const secret of ['Alpha', 'ACC-1', '6001234567890', 'LIL']) {
          if (res.body.includes(secret)) failures.push(`${route.label} leaked ${secret}`);
        }
      }
      expect(failures).toEqual([]);
      const after = JSON.stringify(
        (
          await admin.query(
            `SELECT (SELECT count(*) FROM customers WHERE status <> 'active') AS c,
                    (SELECT count(*) FROM suppliers WHERE status <> 'active') AS s,
                    (SELECT count(*) FROM branches WHERE name = 'HACKED') AS b,
                    (SELECT count(*) FROM products WHERE name = 'HACKED') AS p,
                    (SELECT count(*) FROM parties WHERE display_name = 'HACKED') AS d`,
          )
        ).rows,
      );
      expect(after).toBe(before);
    });

    it("list and lookup routes never return organisation A's rows to organisation B", async () => {
      const lists = (routes ?? []).filter(
        (r) => r.method === 'GET' && r.kind === 'permission' && !r.path.includes(':'),
      );
      expect(lists.length).toBeGreaterThanOrEqual(10);
      for (const route of lists) {
        const res = await call(b, 'GET', route.path);
        if (res.statusCode !== 200) continue;
        for (const secret of ['Alpha Customer', 'Alpha Supplier', 'Alpha Product', 'ACC-1']) {
          expect(res.body, route.label).not.toContain(secret);
        }
      }
      const lookup = await call(b, 'GET', '/api/v1/products/lookup?barcode=6001234567890');
      expect(lookup.statusCode).toBe(404);
    });
  });

  describe('B. schema inventory', () => {
    it('every table is on the global allow-list or has forced RLS with organization_id', async () => {
      const rows = await loadTableRls(admin);
      const tenantTables = rows.filter((r) => !(r.table in GLOBAL_TABLES));
      expect(tenantTables.length).toBeGreaterThanOrEqual(24);
      expect(evaluateRls(rows)).toEqual([]);
    });
  });

  describe('C. every Phase 1 mutation emits an event in the same transaction', () => {
    it('records one outbox event per entity lifecycle step', async () => {
      const c = (await must(call(a, 'POST', '/api/v1/customers', { displayName: 'Evt Cust' }))).id;
      await must(call(a, 'PATCH', `/api/v1/customers/${c}`, { displayName: 'Evt Cust 2' }), 200);
      await must(call(a, 'POST', `/api/v1/customers/${c}/archive`, {}));
      const types = (
        await admin.query<{ type: string }>(`SELECT DISTINCT type FROM outbox_events`)
      ).rows.map((r) => r.type);
      for (const expected of [
        'OrganizationRegistered',
        'CustomerCreated',
        'CustomerUpdated',
        'CustomerArchived',
        'SupplierCreated',
        'ProductCreated',
      ]) {
        expect(types, expected).toContain(expected);
      }
    });

    it('a rejected mutation emits no event and leaves no row', async () => {
      const before = Number(
        (await admin.query(`SELECT count(*) AS n FROM outbox_events`)).rows[0].n,
      );
      const bad = await call(a, 'POST', '/api/v1/customers', { displayName: '' });
      expect(bad.statusCode).toBe(400);
      const after = Number(
        (await admin.query(`SELECT count(*) AS n FROM outbox_events`)).rows[0].n,
      );
      expect(after).toBe(before);
    });

    it('retrying a create with the same idempotency key adds no second row or event', async () => {
      const key = uuidv7();
      const send = () =>
        call(
          a,
          'POST',
          '/api/v1/customers',
          { displayName: 'Retry Once' },
          { 'idempotency-key': key },
        );
      const first = await send();
      const second = await send();
      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(201);
      expect(second.json().id).toBe(first.json().id);
      const n = await admin.query(
        `SELECT (SELECT count(*) FROM parties WHERE display_name = 'Retry Once') AS p,
                (SELECT count(*) FROM outbox_events WHERE payload->>'customerId' = $1) AS e`,
        [first.json().id],
      );
      expect(Number(n.rows[0].p)).toBe(1);
      expect(Number(n.rows[0].e)).toBe(1);
    });
  });

  describe('D. traceability', () => {
    it('every mutation above left an audit row naming the actor, and audit rows cannot be altered', async () => {
      const rows = await admin.query(`SELECT count(*) AS n FROM audit_events WHERE actor_id = $1`, [
        a.userId,
      ]);
      expect(Number(rows.rows[0].n)).toBeGreaterThanOrEqual(6);
      await expect(admin.query(`UPDATE audit_events SET action = 'x'`)).rejects.toThrow();
    });
  });

  describe('E. API security', () => {
    it('API responses carry no framework banner and are not cacheable', async () => {
      const res = await call(a, 'GET', '/api/v1/customers');
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(String(res.headers['cache-control'] ?? '')).toMatch(/no-store|no-cache|private/);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });

    it('state-changing calls without the CSRF header are rejected', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/customers',
        headers: { cookie: a.headers.cookie as string, 'idempotency-key': uuidv7() },
        payload: { displayName: 'No CSRF' },
      });
      expect(res.statusCode).toBe(403);
    });

    it('unknown fields are rejected, not silently stored (mass assignment)', async () => {
      const res = await call(a, 'POST', '/api/v1/customers', {
        displayName: 'Mass',
        organizationId: uuidv7(),
        status: 'archived',
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe('F. boundary values on the shared schemas', () => {
    const cases: [string, string, Record<string, unknown>, number][] = [
      ['customer name empty', '/api/v1/customers', { displayName: '' }, 400],
      ['customer name 201 chars', '/api/v1/customers', { displayName: 'x'.repeat(201) }, 400],
      ['customer terms -1', '/api/v1/customers', { displayName: 'T', paymentTermsDays: -1 }, 400],
      ['customer terms 366', '/api/v1/customers', { displayName: 'T', paymentTermsDays: 366 }, 400],
      ['customer bad email', '/api/v1/customers', { displayName: 'T', email: 'nope' }, 400],
      ['supplier name empty', '/api/v1/suppliers', { displayName: '' }, 400],
      ['branch code empty', '/api/v1/branches', { code: '', name: 'X' }, 400],
      ['category name empty', '/api/v1/categories', { name: '' }, 400],
      ['category name 81 chars', '/api/v1/categories', { name: 'x'.repeat(81) }, 400],
      ['product no unit', '/api/v1/products', { sku: 'B-1', name: 'B', kind: 'good' }, 400],
    ];
    it.each(cases)('%s is rejected with %i', async (_name, url, body, status) => {
      expect((await call(a, 'POST', url, body)).statusCode).toBe(status);
    });
    it('the shortest valid values are accepted', async () => {
      const ok = await call(a, 'POST', '/api/v1/customers', {
        displayName: 'x',
        paymentTermsDays: 0,
      });
      expect(ok.statusCode, ok.body).toBe(201);
      const max = await call(a, 'POST', '/api/v1/customers', {
        displayName: 'y'.repeat(200),
        paymentTermsDays: 365,
      });
      expect(max.statusCode, max.body).toBe(201);
    });
  });
});
