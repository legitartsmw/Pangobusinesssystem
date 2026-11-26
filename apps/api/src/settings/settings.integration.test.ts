import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RoleDto } from '@sme/contracts';
import type { IdentityService, OrganizationService } from '@sme/foundation';
import { ManualClock, createLogger, uuidv7 } from '@sme/kernel';
import { Controller, Get } from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { SettingsService } from '@sme/foundation';
import { createApp } from '../app.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { RequiresModule } from '../settings/requires-module.decorator.js';
import { SETTINGS_SERVICE } from '../settings/settings.tokens.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { loadEnv } from '../config/env.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { ORGANIZATION_SERVICE } from '../organization/organization.tokens.js';
import { sessionHelpers, TEST_PASSWORD } from '../testing/session.testkit.js';
import type { TestSession } from '../testing/session.testkit.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { IDENTITY_SERVICE } from '../identity/identity.tokens.js';

@Controller('api/v1/_test/sales')
@RequiresTenant()
class SalesProbeController {
  @RequirePermission(PERMISSIONS.ORG_VIEW)
  @RequiresModule('sales')
  @Get()
  probe(): { ok: true } {
    return { ok: true };
  }
}

describe.skipIf(!testDatabaseUrl)('settings, modules and numbering (P1-LN14)', () => {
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
        extraControllers: [SalesProbeController],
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

  const ctx = (org = orgA) => ({ organizationId: org, userId: aliceUserId, requestId: null });
  const svc = () => app.get<SettingsService>(SETTINGS_SERVICE);
  const next = (
    docType: Parameters<SettingsService['next']>[1],
    options?: Parameters<SettingsService['next']>[2],
    org = orgA,
  ) => db.tenantTransaction(ctx(org), (tx) => svc().next(tx, docType, options));
  const auditRows = async (entityType: string) =>
    (
      await admin.query(
        `SELECT action, before, after FROM audit_events WHERE organization_id = $1 AND entity_type = $2 ORDER BY occurred_at DESC, id DESC`,
        [orgA, entityType],
      )
    ).rows;

  describe('settings', () => {
    it('lists every key with its default until it is set', async () => {
      const list = (await call('GET', '/api/v1/settings', alice)).json() as Array<{
        key: string;
        isDefault: boolean;
      }>;
      expect(list.map((s) => s.key).sort()).toEqual([
        'approval_thresholds',
        'bank_account_pattern',
        'date_format',
        'default_tax_class',
        'notifications',
        'number_format',
      ]);
      expect(list.every((s) => s.isDefault)).toBe(true);
    });

    it('validates each key against its own schema', async () => {
      const put = (key: string, value: unknown) =>
        call('PUT', `/api/v1/settings/${key}`, alice, { value });
      expect((await put('date_format', 'YYYY-MM-DD')).statusCode).toBe(200);
      expect((await put('date_format', 'DD-MM')).statusCode).toBe(400);
      expect(
        (await put('number_format', { decimalSeparator: ',', thousandsSeparator: '.' })).statusCode,
      ).toBe(200);
      expect(
        (await put('number_format', { decimalSeparator: 'x', thousandsSeparator: '.' })).statusCode,
      ).toBe(400);
      expect((await put('approval_thresholds', { discount: -1 })).statusCode).toBe(400);
      expect((await put('approval_thresholds', { discount: 5000 })).statusCode).toBe(200);
      expect((await put('nope', 1)).statusCode).toBe(404);
      expect((await call('GET', '/api/v1/settings/date_format', alice)).json()).toEqual({
        key: 'date_format',
        value: 'YYYY-MM-DD',
        isDefault: false,
      });
    });

    it('audits changes with before and after, and emits SettingChanged', async () => {
      const [latest] = await auditRows('setting');
      expect(latest).toMatchObject({
        action: 'updated',
        after: { approval_thresholds: { discount: 5000 } },
        before: { approval_thresholds: {} },
      });
      const events = await admin.query(
        `SELECT 1 FROM outbox_events WHERE organization_id = $1 AND type = 'SettingChanged'`,
        [orgA],
      );
      expect(events.rowCount).toBeGreaterThan(0);
    });

    it('lets Admin read but only Owner change settings', async () => {
      const adminUser = await join('admin@example.com', ['Admin']);
      expect((await call('GET', '/api/v1/settings', adminUser)).statusCode).toBe(200);
      expect(
        (await call('PUT', '/api/v1/settings/date_format', adminUser, { value: 'DD/MM/YYYY' }))
          .statusCode,
      ).toBe(403);
      expect(
        (await call('PUT', '/api/v1/modules/sales', adminUser, { enabled: true })).statusCode,
      ).toBe(403);
      expect(
        (await call('PUT', '/api/v1/document-sequences/receipt', adminUser, {})).statusCode,
      ).toBe(403);
    });

    it('keeps settings per organisation', async () => {
      expect((await call('GET', '/api/v1/settings/date_format', bob)).json().isDefault).toBe(true);
    });
  });

  describe('modules', () => {
    it('are off until activated, and the guard blocks their routes', async () => {
      const mods = (await call('GET', '/api/v1/modules', alice)).json() as Array<{
        enabled: boolean;
      }>;
      expect(mods.length).toBeGreaterThan(5);
      expect(mods.every((m) => !m.enabled)).toBe(true);
      const blocked = await call('GET', '/api/v1/_test/sales', alice);
      expect(blocked.statusCode).toBe(403);
      expect(JSON.stringify(blocked.json())).toContain('module_not_enabled');
    });

    it('opens the routes once enabled, audits the toggle and is per organisation', async () => {
      expect((await call('PUT', '/api/v1/modules/sales', alice, { enabled: true })).json()).toEqual(
        { module: 'sales', enabled: true },
      );
      expect((await call('GET', '/api/v1/_test/sales', alice)).statusCode).toBe(200);
      expect((await call('GET', '/api/v1/_test/sales', bob)).statusCode).toBe(403);
      expect((await auditRows('module'))[0]).toMatchObject({
        before: { sales: false },
        after: { sales: true },
      });
      await call('PUT', '/api/v1/modules/sales', alice, { enabled: false });
      expect((await call('GET', '/api/v1/_test/sales', alice)).statusCode).toBe(403);
      expect(
        (await call('PUT', '/api/v1/modules/bogus', alice, { enabled: true })).statusCode,
      ).toBe(404);
      expect(
        (await call('PUT', '/api/v1/modules/sales', alice, { enabled: 'yes' })).statusCode,
      ).toBe(400);
    });
  });

  describe('document numbering', () => {
    it('shows defaults with an example and validates configuration', async () => {
      const seq = (await call('GET', '/api/v1/document-sequences/sales_invoice', alice)).json();
      expect(seq).toMatchObject({ prefix: 'INV', example: 'INV-00001', isDefault: true });
      const put = (docType: string, body: object) =>
        call('PUT', `/api/v1/document-sequences/${docType}`, alice, body);
      const ok = {
        prefix: 'QT',
        template: '{PREFIX}/{YYYY}/{SEQ}',
        padding: 4,
        periodReset: 'yearly',
        branchScoped: false,
      };
      expect((await put('quotation', ok)).statusCode).toBe(200);
      expect((await put('quotation', { ...ok, template: '{PREFIX}-{SEQ}' })).statusCode).toBe(400); // yearly needs a year
      expect((await put('quotation', { ...ok, template: '{FOO}{SEQ}' })).statusCode).toBe(400);
      expect((await put('bogus', ok)).statusCode).toBe(404);
      expect((await auditRows('sequence'))[0]).toMatchObject({
        action: 'updated',
        after: { quotation: expect.objectContaining({ prefix: 'QT' }) },
      });
    });

    it('issues a gap-free, unique series under 50 concurrent allocations', async () => {
      const numbers = await Promise.all(Array.from({ length: 50 }, () => next('sales_invoice')));
      expect(new Set(numbers).size).toBe(50);
      expect([...numbers].sort()).toEqual(
        Array.from({ length: 50 }, (_, i) => `INV-${String(i + 1).padStart(5, '0')}`),
      );
    });

    it('gives a number back when the using transaction rolls back', async () => {
      await expect(
        db.tenantTransaction(ctx(), async (tx) => {
          expect(await svc().next(tx, 'receipt')).toBe('RC-00001');
          throw new Error('document failed to save');
        }),
      ).rejects.toThrow('document failed');
      expect(await next('receipt')).toBe('RC-00001');
      expect(await next('receipt')).toBe('RC-00002');
    });

    it('restarts per period when configured', async () => {
      expect(await next('quotation', { date: new Date('2026-12-31T10:00:00Z') })).toBe(
        'QT/2026/0001',
      );
      expect(await next('quotation', { date: new Date('2026-12-31T11:00:00Z') })).toBe(
        'QT/2026/0002',
      );
      expect(await next('quotation', { date: new Date('2027-01-01T00:00:00Z') })).toBe(
        'QT/2027/0001',
      );
    });

    it('numbers per branch when scoped', async () => {
      const ho = (
        await call('POST', '/api/v1/branches', alice, { code: 'HO', name: 'Head' })
      ).json().id;
      const llw = (
        await call('POST', '/api/v1/branches', alice, { code: 'LLW', name: 'Lilongwe' })
      ).json().id;
      const put = await call('PUT', '/api/v1/document-sequences/credit_note', alice, {
        prefix: 'CN',
        template: '{BRANCH}/{SEQ}',
        padding: 3,
        periodReset: 'never',
        branchScoped: true,
      });
      expect(put.statusCode, put.body).toBe(200);
      expect(await next('credit_note', { branchId: ho })).toBe('HO/001');
      expect(await next('credit_note', { branchId: llw })).toBe('LLW/001');
      expect(await next('credit_note', { branchId: ho })).toBe('HO/002');
      await expect(next('credit_note')).rejects.toThrow(/per branch/);
    });

    it('keeps each organisation on its own series', async () => {
      expect(await next('sales_invoice', {}, orgB)).toBe('INV-00001');
      expect(await next('sales_invoice', {}, orgB)).toBe('INV-00002');
    });
  });
});
