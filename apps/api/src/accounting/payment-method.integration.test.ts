import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AccountDto, PaymentMethodDto } from '@sme/contracts';
import { createLogger } from '@sme/kernel';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { sessionHelpers } from '../testing/session.testkit.js';
import type { TestSession } from '../testing/session.testkit.js';

describe.skipIf(!testDatabaseUrl)('payment methods (P2-LN05)', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let admin: pg.Client;
  let a: TestSession;
  let b: TestSession;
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
    return r.json() as T;
  };
  let cash: AccountDto;
  let bank: AccountDto;
  let header: AccountDto;
  let revenue: AccountDto;
  let branchId: string;
  const create = (payload: unknown, code = 201, s = a) =>
    json<PaymentMethodDto>(s, 'POST', '/api/v1/payment-methods', payload, code);

  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    app = await createApp(
      loadEnv({ NODE_ENV: 'test', DATABASE_URL: database.url, APP_ORIGINS: 'http://a.test' }),
      { logger: createLogger({ level: 'error', sink: () => undefined }) },
    );
    admin = new pg.Client({ connectionString: database.url });
    await admin.connect();
    const helpers = sessionHelpers(app);
    ({ session: a } = await helpers.registerOrganization('a@example.com', 'Alpha'));
    ({ session: b } = await helpers.registerOrganization('b@example.com', 'Bravo'));
    for (const o of [a, b])
      await admin.query(
        `INSERT INTO organization_modules (organization_id, module, enabled)
         SELECT organization_id, 'accounting', true FROM memberships WHERE user_id = $1
         ON CONFLICT (organization_id, module) DO UPDATE SET enabled = true`,
        [o.userId],
      );
    await json(a, 'POST', '/api/v1/chart-templates/sme-general/apply', undefined, 201);
    const accounts = await json<AccountDto[]>(a, 'GET', '/api/v1/accounts');
    const by = (pred: (x: AccountDto) => boolean) => accounts.find(pred) as AccountDto;
    cash = by((x) => x.type === 'asset' && x.isPostable && /cash/i.test(x.name));
    bank = by((x) => x.type === 'asset' && x.isPostable && /bank/i.test(x.name));
    revenue = by((x) => x.type === 'income' && x.isPostable);
    header = await json<AccountDto>(
      a,
      'POST',
      '/api/v1/accounts',
      { code: '9999', name: 'Hdr', type: 'asset', isPostable: false },
      201,
    );
    branchId = (
      await json<{ id: string }>(
        a,
        'POST',
        '/api/v1/branches',
        { code: 'B1', name: 'Branch One' },
        201,
      )
    ).id;
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  it('creates cash, bank and mobile-money methods tied to ledger accounts', async () => {
    const c = await create({
      code: 'CASH',
      name: 'Cash',
      kind: 'cash',
      accountId: cash.id,
      givesChange: true,
    });
    const k = await create({
      code: 'BANK',
      name: 'National Bank',
      kind: 'bank',
      accountId: bank.id,
    });
    const m = await create({
      code: 'AIRTEL',
      name: 'Airtel Money',
      kind: 'mobile_money',
      accountId: bank.id,
      branchId,
    });
    expect(c).toMatchObject({ kind: 'cash', givesChange: true, branchId: null, status: 'active' });
    expect(m.branchId).toBe(branchId);
    const all = await json<PaymentMethodDto[]>(a, 'GET', '/api/v1/payment-methods');
    expect(all.map((x) => x.code).sort()).toEqual(['AIRTEL', 'BANK', 'CASH']);
    expect(
      (await json<PaymentMethodDto[]>(a, 'GET', '/api/v1/payment-methods?kind=bank')).map(
        (x) => x.id,
      ),
    ).toEqual([k.id]);
    // a branch sees its own plus the all-branch methods
    const other = (
      await json<{ id: string }>(a, 'POST', '/api/v1/branches', { code: 'B2', name: 'Two' }, 201)
    ).id;
    expect(
      (await json<PaymentMethodDto[]>(a, 'GET', `/api/v1/payment-methods?branchId=${other}`))
        .map((x) => x.code)
        .sort(),
    ).toEqual(['BANK', 'CASH']);
  });

  it('refuses bad accounts, duplicate codes and bad shapes', async () => {
    const bad = async (payload: unknown) => {
      const r = await call(a, 'POST', '/api/v1/payment-methods', payload);
      return { status: r.statusCode, detail: r.json().error?.details?.[0]?.code as string };
    };
    expect(await bad({ code: 'X1', name: 'x', kind: 'bank', accountId: revenue.id })).toEqual({
      status: 422,
      detail: 'not_asset',
    });
    expect(await bad({ code: 'X2', name: 'x', kind: 'bank', accountId: header.id })).toEqual({
      status: 422,
      detail: 'not_postable',
    });
    expect(
      (await bad({ code: 'X3', name: 'x', kind: 'bank', accountId: cash.id.replace(/.$/, '0') }))
        .status,
    ).toBe(422);
    expect((await bad({ code: 'cash', name: 'x', kind: 'cash', accountId: cash.id })).status).toBe(
      409,
    );
    expect(
      (await bad({ code: 'X4', name: 'x', kind: 'bank', accountId: bank.id, givesChange: true }))
        .status,
    ).toBe(400);
    expect((await bad({ code: 'X5', name: 'x', kind: 'weird', accountId: bank.id })).status).toBe(
      400,
    );
    expect(
      (await bad({ code: 'X6', name: 'x', kind: 'cash', accountId: cash.id, branchId: cash.id }))
        .status,
    ).toBe(400); // unknown branch is a validation error
  });

  it('updates name, account and branch only; archives; archived methods are not usable', async () => {
    const m = await create({
      code: 'TNM',
      name: 'TNM Mpamba',
      kind: 'mobile_money',
      accountId: bank.id,
    });
    const up = await json<PaymentMethodDto>(a, 'PATCH', `/api/v1/payment-methods/${m.id}`, {
      name: 'TNM Mpamba wallet',
      accountId: cash.id,
      branchId,
      givesChange: false,
    });
    expect(up).toMatchObject({
      name: 'TNM Mpamba wallet',
      accountId: cash.id,
      branchId,
      code: 'TNM',
      kind: 'mobile_money',
    });
    expect(
      (
        await call(a, 'PATCH', `/api/v1/payment-methods/${m.id}`, {
          name: 'x',
          accountId: bank.id,
          branchId: null,
          givesChange: true,
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (await call(a, 'PATCH', `/api/v1/payment-methods/${m.id}`, { kind: 'cash' })).statusCode,
    ).toBe(400);
    const archived = await json<PaymentMethodDto>(
      a,
      'POST',
      `/api/v1/payment-methods/${m.id}/archive`,
      undefined,
      201,
    );
    expect(archived.status).toBe('archived');
    expect(
      (
        await call(a, 'PATCH', `/api/v1/payment-methods/${m.id}`, {
          name: 'again',
          accountId: bank.id,
          branchId: null,
          givesChange: false,
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (await json<PaymentMethodDto[]>(a, 'GET', '/api/v1/payment-methods?status=archived')).map(
        (x) => x.id,
      ),
    ).toEqual([m.id]);
  });

  it('protects the ledger account a method uses', async () => {
    const r = await call(a, 'POST', `/api/v1/accounts/${cash.id}/archive`);
    expect(r.statusCode).toBe(422);
    expect(r.json().error?.details?.[0]?.code).toBe('is_mapped');
    const h = await call(a, 'PATCH', `/api/v1/accounts/${cash.id}`, { isPostable: false });
    expect(h.statusCode).toBe(422);
    // the database refuses a method pointing at another organisation's account
    const [alien] = (
      await admin.query(
        `SELECT a.id, a.organization_id FROM accounts a WHERE a.organization_id <> (SELECT organization_id FROM payment_methods LIMIT 1) LIMIT 1`,
      )
    ).rows;
    if (alien) {
      const org = (await admin.query(`SELECT organization_id FROM payment_methods LIMIT 1`)).rows[0]
        .organization_id;
      await expect(
        admin.query(
          `INSERT INTO payment_methods (id, organization_id, code, name, kind, account_id) VALUES (gen_random_uuid(), $1, 'ALIEN', 'x', 'bank', $2)`,
          [org, alien.id],
        ),
      ).rejects.toThrow(/foreign key/);
    }
  });

  it('isolates tenants, enforces permission, writes audit and events', async () => {
    expect(await json<PaymentMethodDto[]>(b, 'GET', '/api/v1/payment-methods')).toEqual([]);
    const some = (
      await json<PaymentMethodDto[]>(a, 'GET', '/api/v1/payment-methods')
    )[0] as PaymentMethodDto;
    expect(
      (
        await call(b, 'PATCH', `/api/v1/payment-methods/${some.id}`, {
          name: 'x',
          accountId: some.accountId,
          branchId: null,
          givesChange: false,
        })
      ).statusCode,
    ).toBe(404);
    expect((await call(b, 'POST', `/api/v1/payment-methods/${some.id}/archive`)).statusCode).toBe(
      404,
    );
    const audit = await admin.query(
      `SELECT DISTINCT action FROM audit_events WHERE entity_type = 'payment_method'`,
    );
    expect(audit.rows.map((r) => r.action).sort()).toEqual(['archived', 'created', 'updated']);
    const ev = await admin.query(
      `SELECT DISTINCT type FROM outbox_events WHERE type LIKE 'PaymentMethod%'`,
    );
    expect(ev.rows.map((r) => r.type).sort()).toEqual([
      'PaymentMethodArchived',
      'PaymentMethodCreated',
      'PaymentMethodUpdated',
    ]);
    await admin.query(
      `DELETE FROM role_permissions WHERE permission_code = 'accounting.accounts.manage'`,
    );
    expect(
      (
        await call(a, 'POST', '/api/v1/payment-methods', {
          code: 'NOPE',
          name: 'n',
          kind: 'cash',
          accountId: cash.id,
        })
      ).statusCode,
    ).toBe(403);
    expect((await call(a, 'GET', '/api/v1/payment-methods')).statusCode).toBe(200);
  });
});
