import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FiscalPeriodDto, FiscalYearDto } from '@sme/contracts';
import { createLogger } from '@sme/kernel';
import type { PeriodService } from '@sme/finance';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { sessionHelpers } from '../testing/session.testkit.js';
import type { TestSession } from '../testing/session.testkit.js';
import { PERIOD_SERVICE } from './accounting.tokens.js';

describe.skipIf(!testDatabaseUrl)('fiscal years, periods and the period guard (P2-LN02)', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let admin: pg.Client;
  let a: TestSession;
  let b: TestSession;
  let orgA: string;
  let year: FiscalYearDto;
  const call = (s: TestSession, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url, headers: s.headers, payload: payload as object });
  const ok = async <T>(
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
  const err = async (r: ReturnType<typeof call>) => {
    const res = await r;
    return {
      status: res.statusCode,
      code: res.json().error?.details?.[0]?.code as string | undefined,
    };
  };
  const period = (n: number) => year.periods[n - 1] as FiscalPeriodDto;
  const refresh = async () =>
    (await ok<FiscalPeriodDto[]>(a, 'GET', '/api/v1/fiscal-periods')).map((p) => p.status);

  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    app = await createApp(
      loadEnv({ NODE_ENV: 'test', DATABASE_URL: database.url, APP_ORIGINS: 'http://a.test' }),
      { logger: createLogger({ level: 'error', sink: () => undefined }) },
    );
    admin = new pg.Client({ connectionString: database.url });
    await admin.connect();
    const helpers = sessionHelpers(app);
    ({ session: a, organizationId: orgA } = await helpers.registerOrganization(
      'a@example.com',
      'Alpha',
    ));
    ({ session: b } = await helpers.registerOrganization('b@example.com', 'Bravo'));
    await ok(a, 'PUT', '/api/v1/modules/accounting', { enabled: true });
    await ok(b, 'PUT', '/api/v1/modules/accounting', { enabled: true });
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  it('creates a year of twelve monthly periods covering every day exactly once', async () => {
    year = await ok<FiscalYearDto>(
      a,
      'POST',
      '/api/v1/fiscal-years',
      { startDate: '2026-01-01' },
      201,
    );
    expect(year).toMatchObject({ name: 'FY2026', startDate: '2026-01-01', endDate: '2026-12-31' });
    expect(year.periods).toHaveLength(12);
    expect(period(2)).toMatchObject({
      startDate: '2026-02-01',
      endDate: '2026-02-28',
      status: 'open',
    });
    expect(period(12).endDate).toBe('2026-12-31');
    for (let i = 1; i < 12; i++) {
      const prev = new Date(`${period(i).endDate}T00:00:00Z`).getTime();
      expect(new Date(`${period(i + 1).startDate}T00:00:00Z`).getTime() - prev).toBe(86_400_000);
    }
  });

  it('handles leap years and a non-January start', async () => {
    const second = await ok<FiscalYearDto>(
      a,
      'POST',
      '/api/v1/fiscal-years',
      { startDate: '2027-01-01' },
      201,
    );
    expect(second.periods[1]?.endDate).toBe('2027-02-28');
    const odd = await createIsolated('2027-07-01', '2028-06-30');
    expect(odd.name).toBe('FY2027/28');
    expect(odd.periods[7]).toMatchObject({ startDate: '2028-02-01', endDate: '2028-02-29' });
  });
  const createIsolated = async (start: string, end: string) => {
    const r = await ok<FiscalYearDto>(b, 'POST', '/api/v1/fiscal-years', { startDate: start }, 201);
    expect(r.endDate).toBe(end);
    return r;
  };

  it('refuses gaps, overlaps, duplicate names and bad dates', async () => {
    const post = (body: object) => err(call(a, 'POST', '/api/v1/fiscal-years', body));
    expect(await post({ startDate: '2029-01-01' })).toMatchObject({
      status: 422,
      code: 'year_not_contiguous',
    });
    expect(await post({ startDate: '2027-01-01' })).toMatchObject({
      status: 422,
      code: 'year_not_contiguous',
    });
    expect(
      (await call(a, 'POST', '/api/v1/fiscal-years', { startDate: '2028-01-15' })).statusCode,
    ).toBe(400);
    expect(
      (await call(a, 'POST', '/api/v1/fiscal-years', { startDate: '2028-13-01' })).statusCode,
    ).toBe(422);
    expect(
      (
        await call(a, 'POST', '/api/v1/fiscal-years', {
          startDate: '2028-01-01',
          name: 'x',
          extra: 1,
        })
      ).statusCode,
    ).toBe(400);
  });

  it('closes periods in order and is idempotent', async () => {
    expect(
      await err(call(a, 'POST', `/api/v1/fiscal-periods/${period(2).id}/close`)),
    ).toMatchObject({
      status: 422,
      code: 'earlier_period_open',
    });
    const closed = await ok<FiscalPeriodDto>(
      a,
      'POST',
      `/api/v1/fiscal-periods/${period(1).id}/close`,
      undefined,
      201,
    );
    expect(closed.status).toBe('closed');
    expect(closed.closedAt).not.toBeNull();
    const again = await ok<FiscalPeriodDto>(
      a,
      'POST',
      `/api/v1/fiscal-periods/${period(1).id}/close`,
      undefined,
      201,
    );
    expect(again.closedAt).toBe(closed.closedAt);
    await ok(a, 'POST', `/api/v1/fiscal-periods/${period(2).id}/close`, undefined, 201);
    expect((await refresh()).slice(0, 3)).toEqual(['closed', 'closed', 'open']);
  });

  it('refuses to post into a closed period, in code and in the database', async () => {
    const service = app.get<PeriodService>(PERIOD_SERVICE);
    const db = app.get<Database>(DATABASE);
    const guard = (date: string) =>
      db.tenantTransaction({ organizationId: orgA, userId: a.userId, requestId: null }, (tx) =>
        service.assertPostable(tx, date),
      );
    await expect(guard('2026-01-15')).rejects.toMatchObject({
      details: [{ code: 'period_not_open' }],
    });
    await expect(guard('2031-01-01')).rejects.toMatchObject({
      details: [{ code: 'no_fiscal_period' }],
    });
    expect((await guard('2026-03-15')).name).toBe('2026-03');
    const sql = (date: string) =>
      admin.query('SELECT fiscal_period_for($1, $2::date) AS id', [orgA, date]);
    await expect(sql('2026-01-15')).rejects.toThrow('period_not_open');
    await expect(sql('2031-01-01')).rejects.toThrow('no_fiscal_period');
    expect((await sql('2026-03-15')).rows[0].id).toBe(period(3).id);
  });

  it('reopens only with its own permission and a reason, and records it', async () => {
    const url = `/api/v1/fiscal-periods/${period(1).id}/reopen`;
    expect(await err(call(a, 'POST', url, { reason: 'Corrections needed' }))).toMatchObject({
      code: 'later_period_closed',
    });
    const p2 = `/api/v1/fiscal-periods/${period(2).id}/reopen`;
    expect((await call(a, 'POST', p2, { reason: 'short' })).statusCode).toBe(400);
    expect((await call(a, 'POST', p2, {})).statusCode).toBe(400);
    const reopened = await ok<FiscalPeriodDto>(
      a,
      'POST',
      p2,
      { reason: 'Late supplier invoice found' },
      201,
    );
    expect(reopened).toMatchObject({ status: 'open', closedAt: null });
    const noop = await ok<FiscalPeriodDto>(
      a,
      'POST',
      p2,
      { reason: 'Late supplier invoice found' },
      201,
    );
    expect(noop.status).toBe('open');
    const rows = await admin.query(
      `SELECT reason, reopened_by FROM period_reopenings WHERE period_id = $1`,
      [period(2).id],
    );
    expect(rows.rows).toEqual([{ reason: 'Late supplier invoice found', reopened_by: a.userId }]);
    await admin.query('BEGIN');
    await admin.query('SET LOCAL ROLE app_user');
    await expect(
      admin.query(`UPDATE period_reopenings SET reason = 'changed afterwards'`),
    ).rejects.toThrow('permission denied');
    await admin.query('ROLLBACK');
  });

  it('locks permanently', async () => {
    await ok(a, 'POST', `/api/v1/fiscal-periods/${period(2).id}/close`, undefined, 201);
    expect(await err(call(a, 'POST', `/api/v1/fiscal-periods/${period(3).id}/lock`))).toMatchObject(
      { code: 'period_not_closed' },
    );
    const locked = await ok<FiscalPeriodDto>(
      a,
      'POST',
      `/api/v1/fiscal-periods/${period(2).id}/lock`,
      undefined,
      201,
    );
    expect(locked.status).toBe('locked');
    expect(
      await err(
        call(a, 'POST', `/api/v1/fiscal-periods/${period(2).id}/reopen`, {
          reason: 'Please reopen it',
        }),
      ),
    ).toMatchObject({ code: 'period_locked' });
    expect(
      await err(
        call(a, 'POST', `/api/v1/fiscal-periods/${period(1).id}/reopen`, {
          reason: 'Please reopen it',
        }),
      ),
    ).toMatchObject({ code: 'later_period_closed' });
  });

  it('looks periods up by date and is isolated per organisation', async () => {
    const hit = await ok<FiscalPeriodDto[]>(a, 'GET', '/api/v1/fiscal-periods?date=2026-02-10');
    expect(hit.map((p) => p.name)).toEqual(['2026-02']);
    expect(await ok<FiscalPeriodDto[]>(a, 'GET', '/api/v1/fiscal-periods?date=2040-01-01')).toEqual(
      [],
    );
    expect((await call(a, 'GET', '/api/v1/fiscal-periods?date=2026-02-30')).statusCode).toBe(422);
    expect(await ok<FiscalPeriodDto[]>(b, 'GET', '/api/v1/fiscal-periods?date=2026-02-10')).toEqual(
      [],
    );
    expect((await call(b, 'POST', `/api/v1/fiscal-periods/${period(5).id}/close`)).statusCode).toBe(
      404,
    );
    // The same dates can exist in both organisations.
    await ok(b, 'POST', '/api/v1/fiscal-years', { startDate: '2028-07-01' }, 201);
  });

  it('records events and audit rows', async () => {
    const types = (
      await admin.query<{ type: string }>(
        `SELECT DISTINCT type FROM outbox_events WHERE type LIKE 'Fiscal%' OR type LIKE 'Period%'`,
      )
    ).rows
      .map((r) => r.type)
      .sort();
    expect(types).toEqual(['FiscalYearCreated', 'PeriodClosed', 'PeriodLocked', 'PeriodReopened']);
    const actions = (
      await admin.query<{ action: string }>(
        `SELECT DISTINCT action FROM audit_events WHERE entity_type IN ('fiscal_year', 'fiscal_period')`,
      )
    ).rows
      .map((r) => r.action)
      .sort();
    expect(actions).toEqual(['closed', 'created', 'locked', 'reopened']);
  });
});
