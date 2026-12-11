import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACCOUNT_ROLE_CODES } from '@sme/contracts';
import type { AccountDto, AccountRoleDto } from '@sme/contracts';
import { createLogger } from '@sme/kernel';
import type { AccountService } from '@sme/finance';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { sessionHelpers } from '../testing/session.testkit.js';
import type { TestSession } from '../testing/session.testkit.js';
import { ACCOUNT_SERVICE } from './accounting.tokens.js';

describe.skipIf(!testDatabaseUrl)('chart of accounts and account roles (P2-LN01)', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let admin: pg.Client;
  let a: TestSession;
  let b: TestSession;
  let orgA: string;
  const call = (s: TestSession, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url, headers: s.headers, payload: payload as object });
  const json = async <T>(
    s: TestSession,
    method: string,
    url: string,
    payload?: unknown,
    code = 200,
  ) => {
    const r = await call(s, method, url, payload);
    expect(r.statusCode, `${method} ${url} ${r.body}`).toBe(code);
    return (r.statusCode === 204 ? undefined : r.json()) as T;
  };
  const errorCode = async (r: ReturnType<typeof call>) => {
    const res = await r;
    return {
      status: res.statusCode,
      details: res.json().error?.details?.[0]?.code,
      code: res.json().error?.code,
    };
  };

  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    app = await createApp(
      loadEnv({ NODE_ENV: 'test', DATABASE_URL: database.url, APP_ORIGINS: 'http://a.test' }),
      {
        logger: createLogger({
          level: 'error',
          sink: () => undefined,
        }),
      },
    );
    admin = new pg.Client({ connectionString: database.url });
    await admin.connect();
    const helpers = sessionHelpers(app);
    ({ session: a, organizationId: orgA } = await helpers.registerOrganization(
      'a@example.com',
      'Alpha',
    ));
    ({ session: b } = await helpers.registerOrganization('b@example.com', 'Bravo'));
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  const accounts = () => json<AccountDto[]>(a, 'GET', '/api/v1/accounts');
  const byCode = async (code: string) =>
    (await accounts()).find((x) => x.code === code) as AccountDto;

  it('is unavailable until the accounting module is switched on', async () => {
    expect(await errorCode(call(a, 'GET', '/api/v1/accounts'))).toMatchObject({
      status: 403,
      code: 'module_not_enabled',
    });
    await json(a, 'PUT', '/api/v1/modules/accounting', { enabled: true });
    expect(await accounts()).toEqual([]);
  });

  it('applies a template once, mapping every role, and refuses a second application', async () => {
    const templates = await json<{ id: string }[]>(a, 'GET', '/api/v1/chart-templates');
    expect(templates.map((t) => t.id)).toContain('sme-general');
    const created = await json<AccountDto[]>(
      a,
      'POST',
      '/api/v1/chart-templates/sme-general/apply',
      undefined,
      201,
    );
    expect(created.length).toBeGreaterThan(15);
    const roles = await json<AccountRoleDto[]>(a, 'GET', '/api/v1/account-roles');
    expect(roles.map((r) => r.role).sort()).toEqual([...ACCOUNT_ROLE_CODES].sort());
    for (const role of roles) expect(role.mappings, role.role).toHaveLength(1);
    expect(
      await errorCode(call(a, 'POST', '/api/v1/chart-templates/sme-general/apply')),
    ).toMatchObject({ status: 422, details: 'chart_not_empty' });
    expect((await call(a, 'POST', '/api/v1/chart-templates/nope/apply')).statusCode).toBe(404);
    // Normal side follows the type; control accounts are postable.
    expect(await byCode('1110')).toMatchObject({
      type: 'asset',
      normalSide: 'debit',
      isPostable: true,
    });
    expect(await byCode('4100')).toMatchObject({ type: 'income', normalSide: 'credit' });
    expect(await byCode('1200')).toMatchObject({ isControl: true });
    expect(await byCode('1000')).toMatchObject({ isPostable: false });
  });

  it('creates accounts under header accounts of the same type only', async () => {
    const header = await byCode('1100');
    const ok = await json<AccountDto>(
      a,
      'POST',
      '/api/v1/accounts',
      {
        code: '1115',
        name: 'Petty cash',
        type: 'asset',
        parentId: header.id,
      },
      201,
    );
    expect(ok.parentId).toBe(header.id);
    const post = (over: object) =>
      errorCode(
        call(a, 'POST', '/api/v1/accounts', { code: '9001', name: 'X', type: 'asset', ...over }),
      );
    expect(await post({ code: '1115' })).toMatchObject({ status: 409 });
    expect(await post({ code: '1116', parentId: (await byCode('1110')).id })).toMatchObject({
      status: 422,
      details: 'parent_postable',
    });
    expect(await post({ parentId: (await byCode('2000')).id })).toMatchObject({
      status: 422,
      details: 'type_mismatch',
    });
    expect(await post({ isControl: true, isPostable: false })).toMatchObject({ status: 422 });
    expect(
      (
        await call(a, 'POST', '/api/v1/accounts', {
          code: '1',
          name: 'X',
          type: 'asset',
          normalSide: 'credit',
        })
      ).statusCode,
    ).toBe(400);
  });

  it('keeps the tree sound: no cycles, no postable parents, type is fixed', async () => {
    const assets = await byCode('1000');
    const cash = await byCode('1100');
    expect(
      await errorCode(call(a, 'PATCH', `/api/v1/accounts/${assets.id}`, { parentId: cash.id })),
    ).toMatchObject({
      status: 422,
      details: 'cycle',
    });
    expect(
      await errorCode(call(a, 'PATCH', `/api/v1/accounts/${cash.id}`, { isPostable: true })),
    ).toMatchObject({
      status: 422,
      details: 'has_children',
    });
    expect(
      (await call(a, 'PATCH', `/api/v1/accounts/${cash.id}`, { type: 'income' })).statusCode,
    ).toBe(400);
    const renamed = await json<AccountDto>(a, 'PATCH', `/api/v1/accounts/${cash.id}`, {
      name: 'Cash and bank accounts',
    });
    expect(renamed.name).toBe('Cash and bank accounts');
  });

  it('maps roles only to active postable accounts of an allowed type', async () => {
    const put = (role: string, body: object) =>
      errorCode(call(a, 'PUT', `/api/v1/account-roles/${role}`, body));
    expect(await put('cash', { accountId: (await byCode('4100')).id })).toMatchObject({
      details: 'wrong_account_type',
    });
    expect(await put('cash', { accountId: (await byCode('1000')).id })).toMatchObject({
      details: 'not_postable',
    });
    expect(
      await put('cash', { accountId: (await byCode('1115')).id, branchId: null }),
    ).toMatchObject({ status: 200 });
    expect(
      await put('bank', {
        accountId: (await byCode('1120')).id,
        categoryId: '0194a000-0000-7000-8000-000000000000',
      }),
    ).toMatchObject({
      details: 'not_scopable',
    });
    expect(
      (
        await call(a, 'PUT', '/api/v1/account-roles/nonsense', {
          accountId: (await byCode('1120')).id,
        })
      ).statusCode,
    ).toBe(404);
    // An account that plays a role cannot be archived or turned into a header.
    const petty = await byCode('1115');
    expect(await errorCode(call(a, 'POST', `/api/v1/accounts/${petty.id}/archive`))).toMatchObject({
      details: 'is_mapped',
    });
    expect(
      await errorCode(call(a, 'PATCH', `/api/v1/accounts/${petty.id}`, { isPostable: false })),
    ).toMatchObject({ details: 'is_mapped' });
    // Remap the role, then the old account can be archived (idempotently).
    await json(a, 'PUT', '/api/v1/account-roles/cash', { accountId: (await byCode('1110')).id });
    const archived = await json<AccountDto>(
      a,
      'POST',
      `/api/v1/accounts/${petty.id}/archive`,
      undefined,
      201,
    );
    expect(archived.status).toBe('archived');
    await json<AccountDto>(a, 'POST', `/api/v1/accounts/${petty.id}/archive`, undefined, 201);
    expect(
      await errorCode(call(a, 'PUT', '/api/v1/account-roles/cash', { accountId: petty.id })),
    ).toMatchObject({ details: 'account_archived' });
    // A header with active sub-accounts cannot be archived.
    expect(
      await errorCode(call(a, 'POST', `/api/v1/accounts/${(await byCode('1100')).id}/archive`)),
    ).toMatchObject({ details: 'has_children' });
  });

  it('resolves the most specific mapping and fails loudly when none exists', async () => {
    const branch = (await json<{ id: string }[]>(a, 'GET', '/api/v1/branches'))[0] as {
      id: string;
    };
    const category = await json<{ id: string }>(
      a,
      'POST',
      '/api/v1/categories',
      { name: 'Drinks' },
      201,
    );
    const second = await json<AccountDto>(
      a,
      'POST',
      '/api/v1/accounts',
      { code: '4110', name: 'Drinks sales', type: 'income', parentId: (await byCode('4000')).id },
      201,
    );
    const third = await json<AccountDto>(
      a,
      'POST',
      '/api/v1/accounts',
      {
        code: '4120',
        name: 'Head office drinks',
        type: 'income',
        parentId: (await byCode('4000')).id,
      },
      201,
    );
    await json(a, 'PUT', '/api/v1/account-roles/sales_revenue', {
      accountId: second.id,
      categoryId: category.id,
    });
    await json(a, 'PUT', '/api/v1/account-roles/sales_revenue', {
      accountId: third.id,
      categoryId: category.id,
      branchId: branch.id,
    });
    const service = app.get<AccountService>(ACCOUNT_SERVICE);
    const db = app.get<Database>(DATABASE);
    const resolve = (scope: { branchId?: string; categoryId?: string }) =>
      db.tenantTransaction({ organizationId: orgA, userId: a.userId, requestId: null }, (tx) =>
        service.resolveRole(tx, 'sales_revenue', scope),
      );
    expect((await resolve({})).code).toBe('4100');
    expect((await resolve({ categoryId: category.id })).code).toBe('4110');
    expect((await resolve({ categoryId: category.id, branchId: branch.id })).code).toBe('4120');
    expect((await resolve({ branchId: branch.id })).code).toBe('4100');
    await json(
      a,
      'DELETE',
      `/api/v1/account-roles/sales_revenue?categoryId=${category.id}&branchId=${branch.id}`,
      undefined,
      204,
    );
    expect((await resolve({ categoryId: category.id, branchId: branch.id })).code).toBe('4110');
    expect(
      (
        await call(
          a,
          'DELETE',
          '/api/v1/account-roles/sales_revenue?categoryId=' +
            category.id +
            '&branchId=' +
            branch.id,
        )
      ).statusCode,
    ).toBe(404);
    await json(a, 'DELETE', '/api/v1/account-roles/rounding', undefined, 204);
    await expect(
      db.tenantTransaction({ organizationId: orgA, userId: a.userId, requestId: null }, (tx) =>
        service.resolveRole(tx, 'rounding'),
      ),
    ).rejects.toMatchObject({ details: [{ code: 'account_role_unmapped' }] });
  });

  it('is isolated per organisation', async () => {
    await json(b, 'PUT', '/api/v1/modules/accounting', { enabled: true });
    expect(await json<AccountDto[]>(b, 'GET', '/api/v1/accounts')).toEqual([]);
    const mine = await byCode('1110');
    expect((await call(b, 'GET', `/api/v1/accounts/${mine.id}`)).statusCode).toBe(404);
    expect(
      (await call(b, 'PATCH', `/api/v1/accounts/${mine.id}`, { name: 'HACKED' })).statusCode,
    ).toBe(404);
    expect((await call(b, 'POST', `/api/v1/accounts/${mine.id}/archive`)).statusCode).toBe(404);
    expect(
      await errorCode(call(b, 'PUT', '/api/v1/account-roles/cash', { accountId: mine.id })),
    ).toMatchObject({ status: 400 });
    const roles = await json<AccountRoleDto[]>(b, 'GET', '/api/v1/account-roles');
    expect(roles.flatMap((r) => r.mappings)).toEqual([]);
    // Org B can load its own chart; codes do not collide across organisations.
    await json(b, 'POST', '/api/v1/chart-templates/sme-general/apply', undefined, 201);
    expect((await byCode('1110')).name).toBe('Cash on hand');
  });

  it('records events and audit rows for every change', async () => {
    const types = (
      await admin.query<{ type: string }>(
        `SELECT DISTINCT type FROM outbox_events WHERE aggregate_type = 'Account' OR type LIKE 'Account%' OR type = 'ChartTemplateApplied'`,
      )
    ).rows.map((r) => r.type);
    for (const t of [
      'AccountCreated',
      'AccountUpdated',
      'AccountArchived',
      'AccountRoleMapped',
      'ChartTemplateApplied',
    ])
      expect(types, t).toContain(t);
    const audit = (
      await admin.query<{ action: string }>(
        `SELECT DISTINCT action FROM audit_events WHERE entity_type IN ('account', 'account_mapping')`,
      )
    ).rows.map((r) => r.action);
    expect(audit.sort()).toEqual([
      'archived',
      'created',
      'mapped',
      'template_applied',
      'unmapped',
      'updated',
    ]);
  });
});
