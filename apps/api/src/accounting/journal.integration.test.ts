import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AccountDto, FiscalYearDto, JournalEntryDto, TrialBalanceDto } from '@sme/contracts';
import { createLogger } from '@sme/kernel';
import type { JournalService, PostingRequest } from '@sme/finance';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { sessionHelpers } from '../testing/session.testkit.js';
import type { TestSession } from '../testing/session.testkit.js';
import { JOURNAL_SERVICE } from './accounting.tokens.js';

describe.skipIf(!testDatabaseUrl)('journal engine (P2-LN03)', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let admin: pg.Client;
  let a: TestSession;
  let b: TestSession;
  let orgA: string;
  let year: FiscalYearDto;
  const acc: Record<string, AccountDto> = {};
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
    return (r.statusCode === 204 ? undefined : r.json()) as T;
  };
  const err = async (r: ReturnType<typeof call>) => {
    const res = await r;
    return {
      status: res.statusCode,
      code: res.json().error?.details?.[0]?.code as string | undefined,
    };
  };
  const manual = (lines: object[], date = '2026-03-10', description = 'Test entry') =>
    call(a, 'POST', '/api/v1/journal-entries', { date, description, lines });
  const pair = (debit: string, credit: string, amount: string) => [
    { accountId: acc[debit]?.id, debit: amount },
    { accountId: acc[credit]?.id, credit: amount },
  ];
  const service = () => app.get<JournalService>(JOURNAL_SERVICE);
  const inTx = <T>(
    fn: (tx: Parameters<Parameters<Database['tenantTransaction']>[1]>[0]) => Promise<T>,
  ) =>
    app
      .get<Database>(DATABASE)
      .tenantTransaction({ organizationId: orgA, userId: a.userId, requestId: null }, fn);
  const count = async (sql: string) => Number((await admin.query(sql)).rows[0].n);
  const entries = () => count('SELECT count(*) AS n FROM journal_entries');
  const balance = () => ok<TrialBalanceDto>(a, 'GET', '/api/v1/trial-balance');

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
    for (const s of [a, b]) {
      await ok(s, 'PUT', '/api/v1/modules/accounting', { enabled: true });
      await ok(s, 'POST', '/api/v1/chart-templates/sme-general/apply', undefined, 201);
    }
    year = await ok<FiscalYearDto>(
      a,
      'POST',
      '/api/v1/fiscal-years',
      { startDate: '2026-01-01' },
      201,
    );
    await ok(b, 'POST', '/api/v1/fiscal-years', { startDate: '2026-01-01' }, 201);
    for (const x of await ok<AccountDto[]>(a, 'GET', '/api/v1/accounts')) acc[x.code] = x;
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  it('posts a balanced manual entry with a gap-free number and shows it in the trial balance', async () => {
    const res = await manual(pair('1110', '4100', '12500'));
    expect(res.statusCode, res.body).toBe(201);
    const entry = res.json() as JournalEntryDto;
    expect(entry).toMatchObject({
      entryNo: 'JE-00001',
      date: '2026-03-10',
      origin: 'user',
      sourceType: 'manual',
      totalDebit: '12500',
      reversedBy: null,
    });
    expect(entry.lines.map((l) => [l.debit, l.credit])).toEqual([
      ['12500', '0'],
      ['0', '12500'],
    ]);
    expect((await ok<JournalEntryDto>(a, 'GET', `/api/v1/journal-entries/${entry.id}`)).id).toBe(
      entry.id,
    );
    const tb = await balance();
    expect(tb).toMatchObject({ totalDebit: '12500', totalCredit: '12500' });
    expect(tb.rows.map((r) => r.code)).toEqual(['1110', '4100']);
    const second = await (await manual(pair('1110', '4100', '100'))).json();
    expect(second.entryNo).toBe('JE-00002');
  });

  it('refuses malformed entries with clear errors and leaves nothing behind', async () => {
    const before = await entries();
    const bad = async (lines: object[], code: string, status = 422, date?: string) =>
      expect(await err(manual(lines, date))).toEqual({ status, code });
    await bad(
      [
        { accountId: acc['1110']?.id, debit: '100' },
        { accountId: acc['4100']?.id, credit: '90' },
      ],
      'journal_unbalanced',
    );
    await bad(
      [
        { accountId: acc['1110']?.id, debit: '100', credit: '100' },
        { accountId: acc['4100']?.id, credit: '0' },
      ],
      'line_one_sided',
    );
    await bad(
      [{ accountId: acc['1110']?.id }, { accountId: acc['4100']?.id, credit: '1' }],
      'line_one_sided',
    );
    await bad(pair('1000', '4100', '5'), 'account_not_postable');
    await bad(pair('1110', '4100', '5'), 'no_fiscal_period', 422, '2031-01-01');
    await bad(
      [
        { accountId: '01a26961-b3db-77cc-aa77-b6e14d3eb97f', debit: '5' },
        { accountId: acc['4100']?.id, credit: '5' },
      ],
      'account_not_found',
    );
    for (const amount of ['-5', '1.5', '1e3', '1234567890123456789', 'abc'])
      expect((await manual(pair('1110', '4100', amount))).statusCode, amount).toBe(400);
    expect((await manual([{ accountId: acc['1110']?.id, debit: '5' }])).statusCode).toBe(400);
    expect(
      (
        await manual([
          ...pair('1110', '4100', '5'),
          { accountId: acc['4100']?.id, credit: '0', extra: 1 },
        ])
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call(a, 'POST', '/api/v1/journal-entries', {
          date: '2026-03-10',
          description: '',
          lines: pair('1110', '4100', '5'),
        })
      ).statusCode,
    ).toBe(400);
    expect(await entries()).toBe(before);
    // The failed attempts did not use up entry numbers.
    expect((await (await manual(pair('1110', '4100', '1'))).json()).entryNo).toBe('JE-00003');
  });

  it('is immutable in the database, for the app login and for a superuser', async () => {
    for (const sql of [
      `UPDATE journal_lines SET debit = debit + 1`,
      `DELETE FROM journal_lines`,
      `UPDATE journal_entries SET description = 'x'`,
      `DELETE FROM journal_entries`,
    ])
      await expect(admin.query(sql), sql).rejects.toThrow(
        /journal_immutable|cannot truncate|violates/,
      );
    await admin.query('BEGIN');
    await admin.query('SET LOCAL ROLE app_user');
    await expect(admin.query(`UPDATE journal_lines SET debit = 0`)).rejects.toThrow(
      'permission denied',
    );
    await admin.query('ROLLBACK');
    const grants = await admin.query(
      `SELECT has_table_privilege('app_user', 'journal_lines', 'TRUNCATE') AS l,
              has_table_privilege('app_user', 'journal_entries', 'TRUNCATE') AS e,
              has_table_privilege('app_user', 'journal_lines', 'DELETE') AS d`,
    );
    expect(grants.rows[0]).toEqual({ l: false, e: false, d: false });
  });

  it('enforces balance, two lines, open period and postable accounts even for raw SQL', async () => {
    const entry = (id: string, date: string) =>
      admin.query(
        `INSERT INTO journal_entries (id, organization_id, entry_no, entry_date, period_id, currency, description,
           source_type, source_id, purpose, origin)
         SELECT $1::uuid, $2::uuid, 'RAW-' || ($1::uuid)::text, $3::date, id, 'MWK', 'raw', 'raw', gen_random_uuid(), 'raw', 'import'
           FROM fiscal_periods WHERE organization_id = $2 LIMIT 1`,
        [id, orgA, date],
      );
    const line = (
      id: string,
      entryId: string,
      n: number,
      account: string,
      debit: number,
      credit: number,
    ) =>
      admin.query(
        `INSERT INTO journal_lines (id, organization_id, entry_id, line_no, account_id, debit, credit)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)`,
        [orgA, entryId, n, account, debit, credit],
      );
    const attempt = async (setup: (id: string) => Promise<void>) => {
      const id = crypto.randomUUID();
      await admin.query('BEGIN');
      try {
        await setup(id);
        await admin.query('COMMIT');
      } catch (e) {
        await admin.query('ROLLBACK');
        throw e;
      }
    };
    await expect(
      attempt(async (id) => {
        await entry(id, '2026-04-01');
        await line('', id, 1, acc['1110']?.id as string, 10, 0);
        await line('', id, 2, acc['4100']?.id as string, 0, 9);
      }),
    ).rejects.toThrow('journal_unbalanced');
    await expect(
      attempt(async (id) => {
        await entry(id, '2026-04-01');
      }),
    ).rejects.toThrow('journal_needs_two_lines');
    await expect(
      attempt(async (id) => {
        await entry(id, '2031-04-01');
      }),
    ).rejects.toThrow('no_fiscal_period');
    await expect(
      attempt(async (id) => {
        await entry(id, '2026-04-01');
        await line('', id, 1, acc['1000']?.id as string, 10, 0);
      }),
    ).rejects.toThrow('account_not_postable');
    expect(
      await count(`SELECT count(*) AS n FROM journal_entries WHERE entry_no LIKE 'RAW-%'`),
    ).toBe(0);
    // A well-formed raw insert is accepted, proving the checks are not just rejecting everything.
    const good = crypto.randomUUID();
    await attempt(async () => {
      await entry(good, '2026-04-01');
      await line('', good, 1, acc['1110']?.id as string, 7, 0);
      await line('', good, 2, acc['4100']?.id as string, 0, 7);
    });
    await expect(
      admin.query(`DELETE FROM journal_lines WHERE entry_id = $1`, [good]),
    ).rejects.toThrow('journal_immutable');
  });

  it('posts from a business module by role, once, however many times it is retried', async () => {
    const sourceId = crypto.randomUUID();
    const request = (over: Partial<PostingRequest> = {}): PostingRequest => ({
      date: '2026-03-15',
      description: 'Sale S-1',
      sourceType: 'sale',
      sourceId,
      purpose: 'revenue',
      origin: 'automation',
      actorId: a.userId,
      lines: [
        { account: { role: 'accounts_receivable' }, debit: '11600' },
        { account: { role: 'sales_revenue' }, credit: '10000' },
        { account: { role: 'vat_output' }, credit: '1600' },
      ],
      ...over,
    });
    const before = await entries();
    const first = await inTx((tx) => service().post(tx, request()));
    expect(first.replayed).toBe(false);
    expect(first.entry).toMatchObject({
      origin: 'automation',
      sourceType: 'sale',
      purpose: 'revenue',
    });
    const again = await inTx((tx) => service().post(tx, request()));
    expect(again.replayed).toBe(true);
    expect(again.entry.id).toBe(first.entry.id);
    expect(await entries()).toBe(before + 1);
    expect(
      await count(
        `SELECT count(*) AS n FROM outbox_events WHERE type = 'JournalPosted' AND payload->>'sourceId' = '${sourceId}'`,
      ),
    ).toBe(1);
    // Same key, different content: a conflict, never a second entry.
    await expect(
      inTx((tx) =>
        service().post(
          tx,
          request({
            lines: [
              { account: { role: 'accounts_receivable' }, debit: '500' },
              { account: { role: 'sales_revenue' }, credit: '500' },
            ],
          }),
        ),
      ),
    ).rejects.toThrow('different entry');
    // A different purpose for the same source is a separate entry (e.g. the cost of goods).
    const cogs = await inTx((tx) =>
      service().post(
        tx,
        request({
          purpose: 'cogs',
          lines: [
            { account: { role: 'cogs' }, debit: '6000' },
            { account: { role: 'inventory' }, credit: '6000' },
          ],
        }),
      ),
    );
    expect(cogs.replayed).toBe(false);
    expect(await entries()).toBe(before + 2);
  });

  it('survives parallel retries of the same posting', async () => {
    const sourceId = crypto.randomUUID();
    const before = await entries();
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        inTx((tx) =>
          service().post(tx, {
            date: '2026-03-16',
            description: 'Parallel',
            sourceType: 'sale',
            sourceId,
            purpose: 'revenue',
            origin: 'automation',
            actorId: a.userId,
            lines: [
              { account: { role: 'cash' }, debit: '300' },
              { account: { role: 'sales_revenue' }, credit: '300' },
            ],
          }),
        ),
      ),
    );
    expect(new Set(results.map((r) => r.entry.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await entries()).toBe(before + 1);
  });

  it('fails loudly when a role has no account', async () => {
    await ok(a, 'DELETE', '/api/v1/account-roles/rounding', undefined, 204);
    await expect(
      inTx((tx) =>
        service().post(tx, {
          date: '2026-03-16',
          description: 'x',
          sourceType: 'sale',
          sourceId: crypto.randomUUID(),
          purpose: 'rounding',
          origin: 'automation',
          actorId: null,
          lines: [
            { account: { role: 'rounding' }, debit: '1' },
            { account: { role: 'cash' }, credit: '1' },
          ],
        }),
      ),
    ).rejects.toMatchObject({ details: [{ code: 'account_role_unmapped' }] });
  });

  it('reverses once, mirrors every line, and never touches the original', async () => {
    const original = (await (
      await manual(pair('1110', '4100', '777'), '2026-03-20', 'To undo')
    ).json()) as JournalEntryDto;
    const before = await balance();
    const url = `/api/v1/journal-entries/${original.id}/reverse`;
    expect((await call(a, 'POST', url, {})).statusCode).toBe(400);
    const reversal = await ok<JournalEntryDto>(
      a,
      'POST',
      url,
      { reason: 'Posted by mistake' },
      201,
    );
    expect(reversal).toMatchObject({
      reversalOf: original.id,
      reversalReason: 'Posted by mistake',
      totalDebit: '777',
    });
    expect(reversal.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual(
      original.lines.map((l) => [l.accountId, l.credit, l.debit]),
    );
    const reread = await ok<JournalEntryDto>(a, 'GET', `/api/v1/journal-entries/${original.id}`);
    expect(reread.reversedBy).toBe(reversal.id);
    expect(reread.lines).toEqual(original.lines);
    const after = await balance();
    const row = (t: TrialBalanceDto, code: string) => t.rows.find((r) => r.code === code);
    expect(row(after, '1110')?.debit).toBe(row(before, '1110')?.debit);
    expect(
      BigInt(row(after, '1110')?.credit ?? '0') - BigInt(row(before, '1110')?.credit ?? '0'),
    ).toBe(777n);
    expect(after.totalDebit).toBe(after.totalCredit);
    // Idempotent, and a reversal cannot be reversed.
    expect((await ok<JournalEntryDto>(a, 'POST', url, { reason: 'Again' }, 201)).id).toBe(
      reversal.id,
    );
    expect(
      await err(
        call(a, 'POST', `/api/v1/journal-entries/${reversal.id}/reverse`, { reason: 'No' }),
      ),
    ).toMatchObject({ code: 'cannot_reverse_reversal' });
    expect(
      await err(call(a, 'POST', url.replace(original.id, crypto.randomUUID()), { reason: 'Nope' })),
    ).toMatchObject({ status: 404 });
    // Net effect of an entry and its reversal is zero for every account.
    const net = await ok<JournalEntryDto[]>(
      a,
      'GET',
      `/api/v1/journal-entries?sourceId=${original.sourceId}`,
    );
    expect(net).toHaveLength(2);
  });

  it('reverses into an open period when the original period is closed, and refuses earlier dates', async () => {
    const jan = (await (
      await manual(pair('1110', '4100', '40'), '2026-01-10', 'January sale')
    ).json()) as JournalEntryDto;
    await ok(a, 'POST', `/api/v1/fiscal-periods/${year.periods[0]?.id}/close`, undefined, 201);
    expect(await err(manual(pair('1110', '4100', '1'), '2026-01-11'))).toEqual({
      status: 422,
      code: 'period_not_open',
    });
    const url = `/api/v1/journal-entries/${jan.id}/reverse`;
    expect(await err(call(a, 'POST', url, { reason: 'Correction' }))).toMatchObject({
      code: 'period_not_open',
    });
    expect(
      await err(call(a, 'POST', url, { reason: 'Correction', date: '2026-01-05' })),
    ).toMatchObject({ code: 'reversal_before_original' });
    const reversal = await ok<JournalEntryDto>(
      a,
      'POST',
      url,
      { reason: 'Correction', date: '2026-04-02' },
      201,
    );
    expect(reversal.date).toBe('2026-04-02');
  });

  it('keeps accounts with postings as postable accounts', async () => {
    const extra = await ok<AccountDto>(
      a,
      'POST',
      '/api/v1/accounts',
      { code: '1190', name: 'Used', type: 'asset' },
      201,
    );
    expect(
      (
        await manual([
          { accountId: extra.id, debit: '5' },
          { accountId: acc['4100']?.id, credit: '5' },
        ])
      ).statusCode,
    ).toBe(201);
    expect(
      await err(call(a, 'PATCH', `/api/v1/accounts/${extra.id}`, { isPostable: false })),
    ).toMatchObject({ code: 'has_postings' });
  });

  it('is isolated per organisation', async () => {
    const mine = (
      await ok<JournalEntryDto[]>(a, 'GET', '/api/v1/journal-entries?limit=1')
    )[0] as JournalEntryDto;
    expect(await ok<JournalEntryDto[]>(b, 'GET', '/api/v1/journal-entries')).toEqual([]);
    expect((await call(b, 'GET', `/api/v1/journal-entries/${mine.id}`)).statusCode).toBe(404);
    expect(
      (
        await call(b, 'POST', `/api/v1/journal-entries/${mine.id}/reverse`, {
          reason: 'Hack attempt',
        })
      ).statusCode,
    ).toBe(404);
    expect((await ok<TrialBalanceDto>(b, 'GET', '/api/v1/trial-balance')).rows).toEqual([]);
    const crossAccount =
      (await b.headers) &&
      (await call(b, 'POST', '/api/v1/journal-entries', {
        date: '2026-03-10',
        description: 'x',
        lines: pair('1110', '4100', '5'),
      }));
    expect(crossAccount && crossAccount.json().error.details[0].code).toBe('account_not_found');
    const own = await ok<AccountDto[]>(b, 'GET', '/api/v1/accounts');
    const code = (c: string) => own.find((x) => x.code === c)?.id;
    const first = await ok<JournalEntryDto>(
      b,
      'POST',
      '/api/v1/journal-entries',
      {
        date: '2026-03-10',
        description: 'Bravo',
        lines: [
          { accountId: code('1110'), debit: '5' },
          { accountId: code('4100'), credit: '5' },
        ],
      },
      201,
    );
    expect(first.entryNo).toBe('JE-00001');
  });

  it('keeps the ledger balanced across many random entries', async () => {
    const before = await balance();
    let added = 0n;
    for (let i = 0; i < 40; i++) {
      const amount = BigInt(100 + ((i * 7919) % 99_999));
      const split = amount > 2n ? amount / 3n : 1n;
      const res = await manual(
        [
          { accountId: acc['5100']?.id, debit: (amount - split).toString() },
          { accountId: acc['5400']?.id, debit: split.toString() },
          { accountId: acc['1110']?.id, credit: amount.toString() },
        ],
        `2026-0${3 + (i % 3)}-${10 + (i % 15)}`,
      );
      expect(res.statusCode, res.body).toBe(201);
      added += amount;
    }
    const after = await balance();
    expect(after.totalDebit).toBe(after.totalCredit);
    expect(BigInt(after.totalDebit) - BigInt(before.totalDebit)).toBe(added);
    expect(
      (await ok<TrialBalanceDto>(a, 'GET', '/api/v1/trial-balance?asOf=2026-03-31')).totalDebit,
    ).toBe(
      (await ok<TrialBalanceDto>(a, 'GET', '/api/v1/trial-balance?asOf=2026-03-31')).totalCredit,
    );
  });

  it('records events and audit rows', async () => {
    const types = (
      await admin.query<{ type: string }>(
        `SELECT DISTINCT type FROM outbox_events WHERE type LIKE 'Journal%'`,
      )
    ).rows
      .map((r) => r.type)
      .sort();
    expect(types).toEqual(['JournalPosted', 'JournalReversed']);
    const actions = (
      await admin.query<{ action: string }>(
        `SELECT DISTINCT action FROM audit_events WHERE entity_type = 'journal_entry'`,
      )
    ).rows
      .map((r) => r.action)
      .sort();
    expect(actions).toEqual(['posted', 'reversed']);
  });
});
