import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TaxCalcResult, TaxRateDto, TaxRuleDto } from '@sme/contracts';
import { createLogger } from '@sme/kernel';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { sessionHelpers } from '../testing/session.testkit.js';
import type { TestSession } from '../testing/session.testkit.js';

describe.skipIf(!testDatabaseUrl)('tax configuration (P2-LN04)', () => {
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
  const fail = async (s: TestSession, method: string, url: string, payload?: unknown) => {
    const r = await call(s, method, url, payload);
    return { status: r.statusCode, detail: r.json().error?.details?.[0]?.code as string };
  };
  const rate = (code: string, rateBps: number, kind = 'standard') =>
    json<TaxRateDto>(a, 'POST', '/api/v1/tax-rates', { code, name: code, kind, rateBps }, 201);
  const rule = (taxClass: string | null, taxRateId: string, from: string, to: string | null) =>
    json<TaxRuleDto>(
      a,
      'POST',
      '/api/v1/tax-rules',
      { taxClass, taxRateId, effectiveFrom: from, effectiveTo: to },
      201,
    );
  const calc = (lines: unknown[], date = '2027-03-15', s = a) =>
    json<TaxCalcResult>(s, 'POST', '/api/v1/tax/calculate', { date, lines });

  let vat: TaxRateDto;
  let zero: TaxRateDto;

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
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  it('with no tax set up, unclassed lines are untaxed and classed lines fail loudly', async () => {
    const r = await calc([{ amount: '10000' }]);
    expect(r.totals).toEqual({ net: '10000', tax: '0', gross: '10000' });
    expect(r.lines[0]?.taxRateId).toBeNull();
    expect(
      await fail(a, 'POST', '/api/v1/tax/calculate', {
        date: '2027-03-15',
        lines: [{ amount: '1', taxClass: 'food' }],
      }),
    ).toEqual({ status: 422, detail: 'tax_rule_missing' });
  });

  it('creates rates, refuses duplicates and bad shapes, and freezes the rate', async () => {
    vat = await rate('VAT', 1650);
    zero = await rate('ZERO', 0, 'zero_rated');
    await rate('EXEMPT', 0, 'exempt');
    expect(
      (await fail(a, 'POST', '/api/v1/tax-rates', { code: 'vat', name: 'x', rateBps: 1 })).status,
    ).toBe(409);
    expect(
      (
        await fail(a, 'POST', '/api/v1/tax-rates', {
          code: 'Z2',
          name: 'x',
          kind: 'exempt',
          rateBps: 5,
        })
      ).status,
    ).toBe(400);
    expect(
      (await fail(a, 'POST', '/api/v1/tax-rates', { code: 'Z3', name: 'x', rateBps: 100001 }))
        .status,
    ).toBe(400);
    const renamed = await json<TaxRateDto>(a, 'PATCH', `/api/v1/tax-rates/${vat.id}`, {
      name: 'Value added tax',
    });
    expect(renamed).toMatchObject({ code: 'VAT', rateBps: 1650, name: 'Value added tax' });
    expect((await fail(a, 'PATCH', `/api/v1/tax-rates/${vat.id}`, { rateBps: 1 })).status).toBe(
      400,
    );
    // the database itself refuses a change of rate, even for a superuser
    await expect(
      admin.query(`UPDATE tax_rates SET rate_bps = 1 WHERE id = $1`, [vat.id]),
    ).rejects.toThrow(/tax_rate_frozen/);
    await expect(
      admin.query(`UPDATE tax_rates SET code = 'X' WHERE id = $1`, [vat.id]),
    ).rejects.toThrow(/tax_rate_frozen/);
  });

  it('rules: default plus class rules by date, no overlaps, shorten only', async () => {
    const def = await rule(null, vat.id, '2027-01-01', null);
    const food = await rule('food', zero.id, '2027-01-01', '2027-06-30');
    expect(
      (
        await fail(a, 'POST', '/api/v1/tax-rules', {
          taxClass: null,
          taxRateId: vat.id,
          effectiveFrom: '2027-05-01',
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await fail(a, 'POST', '/api/v1/tax-rules', {
          taxClass: 'food',
          taxRateId: vat.id,
          effectiveFrom: '2027-06-30',
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await fail(a, 'POST', '/api/v1/tax-rules', {
          taxClass: 'x',
          taxRateId: vat.id,
          effectiveFrom: '2027-02-01',
          effectiveTo: '2027-01-01',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fail(a, 'POST', '/api/v1/tax-rules', {
          taxClass: 'x',
          taxRateId: b.userId,
          effectiveFrom: '2027-01-01',
        })
      ).status,
    ).toBe(422);
    const rules = await json<TaxRuleDto[]>(a, 'GET', '/api/v1/tax-rules');
    expect(rules.map((r) => r.id).sort()).toEqual([def.id, food.id].sort());
    expect(
      (await fail(a, 'POST', `/api/v1/tax-rules/${food.id}/end`, { effectiveTo: '2027-12-31' }))
        .detail,
    ).toBe('cannot_extend');
    expect(
      (await fail(a, 'POST', `/api/v1/tax-rules/${food.id}/end`, { effectiveTo: '2026-12-31' }))
        .detail,
    ).toBe('bad_range');
    const ended = await json<TaxRuleDto>(
      a,
      'POST',
      `/api/v1/tax-rules/${food.id}/end`,
      { effectiveTo: '2027-03-31' },
      201,
    );
    expect(ended.effectiveTo).toBe('2027-03-31');
    // after ending, a successor class rule can start the next day
    await rule('food', vat.id, '2027-04-01', null);
  });

  it('calculates per line, exclusive and inclusive, grouped by rate, by date', async () => {
    const r = await calc([
      { amount: '10000' }, // default -> VAT 16.5% exclusive
      { amount: '11650', pricing: 'inclusive' },
      { amount: '5000', taxClass: 'food' }, // zero-rated until 31 March
      { amount: '1000', pricing: 'inclusive', taxClass: 'unknown-class-with-default' },
    ]);
    expect(r.lines.map((l) => [l.net, l.tax, l.gross])).toEqual([
      ['10000', '1650', '11650'],
      ['10000', '1650', '11650'],
      ['5000', '0', '5000'],
      ['858', '142', '1000'],
    ]);
    expect(r.totals).toEqual({ net: '25858', tax: '3442', gross: '29300' });
    expect(r.byRate.find((g) => g.taxRateCode === 'VAT')).toMatchObject({
      net: '20858',
      tax: '3442',
    });
    expect(r.byRate.find((g) => g.taxRateCode === 'ZERO')).toMatchObject({ net: '5000', tax: '0' });
    // after the changeover food is taxed at the standard rate
    const later = await calc([{ amount: '10000', taxClass: 'food' }], '2027-04-01');
    expect(later.lines[0]).toMatchObject({ taxRateCode: 'VAT', tax: '1650' });
    // before any rule starts, an unclassed line is untaxed
    expect((await calc([{ amount: '10000' }], '2026-12-31')).totals.tax).toBe('0');
  });

  it('rounds each line once: totals are sums of rounded lines', async () => {
    const lines = Array.from({ length: 10 }, () => ({ amount: '3' })); // 3 * 16.5% = 0.495 -> 0 each
    const r = await calc(lines);
    expect(r.totals.tax).toBe('0');
    const lines2 = Array.from({ length: 10 }, () => ({ amount: '4' })); // 0.66 -> 1 each
    expect((await calc(lines2)).totals.tax).toBe('10');
    // one combined line would give 40 * 16.5% = 6.6 -> 7: per-line rounding is deliberately different
    expect((await calc([{ amount: '40' }])).totals.tax).toBe('7');
  });

  it('refuses malformed calculation input', async () => {
    for (const body of [
      { date: '2027-03-15', lines: [] },
      { date: '2027-02-30', lines: [{ amount: '1' }] },
      { date: '2027-03-15', lines: [{ amount: '-5' }] },
      { date: '2027-03-15', lines: [{ amount: '1.5' }] },
      { date: '2027-03-15', lines: [{ amount: '1', pricing: 'weird' }] },
      { date: '2027-03-15', lines: [{ amount: '1', extra: 1 }] },
    ])
      expect(
        (await fail(a, 'POST', '/api/v1/tax/calculate', body)).status,
        JSON.stringify(body),
      ).toBe(400);
  });

  it('archives a rate only once no live rule uses it', async () => {
    const spare = await rate('SPARE', 500);
    const r = await rule('spare', spare.id, '2027-01-01', null);
    expect((await fail(a, 'POST', `/api/v1/tax-rates/${spare.id}/archive`)).detail).toBe(
      'has_live_rules',
    );
    await json(a, 'POST', `/api/v1/tax-rules/${r.id}/end`, { effectiveTo: '2027-01-31' }, 201);
    // the rule still ends in the future relative to today only if the date is later; use the past
    await admin.query(
      `UPDATE tax_rules SET effective_to = '2020-01-01', effective_from = '2019-01-01' WHERE id = $1`,
      [r.id],
    );
    const archived = await json<TaxRateDto>(
      a,
      'POST',
      `/api/v1/tax-rates/${spare.id}/archive`,
      undefined,
      201,
    );
    expect(archived.status).toBe('archived');
    expect(
      (
        await fail(a, 'POST', '/api/v1/tax-rules', {
          taxClass: 'z',
          taxRateId: spare.id,
          effectiveFrom: '2027-01-01',
        })
      ).detail,
    ).toBe('rate_archived');
  });

  it('isolates tenants, enforces permission, and writes audit and events', async () => {
    expect(await json<TaxRateDto[]>(b, 'GET', '/api/v1/tax-rates')).toEqual([]);
    expect(await json<TaxRuleDto[]>(b, 'GET', '/api/v1/tax-rules')).toEqual([]);
    expect((await fail(b, 'PATCH', `/api/v1/tax-rates/${vat.id}`, { name: 'hijack' })).status).toBe(
      404,
    );
    expect(
      (
        await fail(b, 'POST', '/api/v1/tax-rules', {
          taxClass: null,
          taxRateId: vat.id,
          effectiveFrom: '2027-01-01',
        })
      ).status,
    ).toBe(422);
    expect((await calc([{ amount: '10000' }], '2027-03-15', b)).totals.tax).toBe('0');
    const audit = await admin.query(
      `SELECT entity_type, action, count(*)::int AS n FROM audit_events WHERE entity_type IN ('tax_rate','tax_rule') GROUP BY 1,2 ORDER BY 1,2`,
    );
    expect(audit.rows.map((r) => `${r.entity_type}:${r.action}`)).toEqual(
      expect.arrayContaining([
        'tax_rate:created',
        'tax_rate:updated',
        'tax_rate:archived',
        'tax_rule:created',
        'tax_rule:updated',
      ]),
    );
    const events = await admin.query(
      `SELECT DISTINCT type FROM outbox_events WHERE type LIKE 'Tax%'`,
    );
    expect(events.rows.map((r) => r.type).sort()).toEqual([
      'TaxRateArchived',
      'TaxRateCreated',
      'TaxRuleCreated',
    ]);
    // a read-only member (no tax permission) cannot manage
    await admin.query(
      `DELETE FROM role_permissions WHERE permission_code = 'accounting.tax.manage'`,
    );
    expect(
      (await fail(a, 'POST', '/api/v1/tax-rates', { code: 'NOPE', name: 'n', rateBps: 1 })).status,
    ).toBe(403);
    expect((await call(a, 'GET', '/api/v1/tax-rates')).statusCode).toBe(200);
  });
});
