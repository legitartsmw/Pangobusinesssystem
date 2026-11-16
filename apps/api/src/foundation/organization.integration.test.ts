import { OrganizationService, OrganizationRepository } from '@sme/foundation';
import {
  OutboxWriter,
  VersionConflictError,
  NotFoundError,
  ValidationError,
  uuidv7,
} from '@sme/kernel';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadEnv } from '../config/env.js';
import { DatabaseService } from '../database/database.service.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';

const actor = { type: 'user' as const, id: uuidv7() };
const acme = { name: 'Acme Traders', legalName: 'Acme Traders Ltd', countryCode: 'MW' };

describe.skipIf(!testDatabaseUrl)('organisation data model against PostgreSQL', () => {
  let database: TestDatabase;
  let db: DatabaseService;
  const service = new OrganizationService(new OrganizationRepository(), new OutboxWriter());

  const asTenant = <T>(organizationId: string, fn: Parameters<typeof db.tenantTransaction<T>>[1]) =>
    db.tenantTransaction({ organizationId, userId: actor.id, requestId: null }, fn);
  // Creating an organisation is a tenant transaction for the organisation being created.
  const create = (input: unknown = acme) => asTenant(uuidv7(), (tx) => service.create(tx, input));
  const update = (organizationId: string, expectedVersion: number, patch: unknown) =>
    asTenant(organizationId, (tx) =>
      service.updateSettings(tx, { organizationId, expectedVersion, patch, actor }),
    );
  const get = (organizationId: string) =>
    asTenant(organizationId, (tx) => service.get(tx, organizationId));
  const rows = async <R extends object>(sql: string, values: unknown[] = []) =>
    (await db.executor().query<R>(sql, values)).rows;
  const events = () =>
    rows<{ type: string; payload: { changes: Record<string, unknown> }; sequence: string }>(
      'SELECT type, payload, sequence FROM outbox_events ORDER BY sequence',
    );
  const failureOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      return error as Error & { code?: string };
    }
    throw new Error('expected the operation to fail');
  };

  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    db = new DatabaseService(loadEnv({ DATABASE_URL: database.url }));
  });
  afterAll(async () => {
    await db.onModuleDestroy();
    await database.drop();
  });
  beforeEach(async () => {
    await rows(
      'TRUNCATE outbox_events, outbox_sequences, login_attempts, sessions, users, organizations CASCADE',
    );
  });

  describe('reference data', () => {
    it('seeds the first configuration as data', async () => {
      const currencies = await rows<{ code: string; minor_unit_exponent: number }>(
        'SELECT code, minor_unit_exponent FROM currencies ORDER BY code',
      );
      expect(currencies.map((c) => c.code)).toEqual(['MWK', 'TZS', 'USD', 'ZAR', 'ZMW']);
      expect(currencies.every((c) => c.minor_unit_exponent === 2)).toBe(true);
      expect(await rows('SELECT * FROM countries')).toMatchObject([
        { code: 'MW', default_currency_code: 'MWK', default_timezone: 'Africa/Blantyre' },
      ]);
    });

    it('lets a new country and currency be added with data only, no code change', async () => {
      await rows(
        `INSERT INTO currencies (code, name, minor_unit_exponent) VALUES ('XOF', 'CFA franc', 0)`,
      );
      await rows(
        `INSERT INTO countries (code, name, default_currency_code, default_timezone)
         VALUES ('SN', 'Senegal', 'XOF', 'Africa/Dakar')`,
      );
      const org = await create({ ...acme, countryCode: 'SN' });
      expect(org).toMatchObject({
        countryCode: 'SN',
        functionalCurrency: 'XOF',
        timezone: 'Africa/Dakar',
      });
      await rows(`DELETE FROM organizations WHERE country_code = 'SN'`);
      await rows(`DELETE FROM countries WHERE code = 'SN'`);
      await rows(`DELETE FROM currencies WHERE code = 'XOF'`);
    });

    it('is read-only for the application role', async () => {
      for (const sql of [
        `INSERT INTO currencies (code, name, minor_unit_exponent) VALUES ('ABC', 'Abc', 2)`,
        `UPDATE currencies SET name = 'x' WHERE code = 'MWK'`,
        `DELETE FROM countries`,
      ]) {
        const error = await failureOf(
          db.transaction(async (tx) => {
            await tx.query('SET LOCAL ROLE app_user');
            await tx.query(sql);
          }),
        );
        expect(error.message, sql).toMatch(/permission denied/);
      }
    });
  });

  describe('creating', () => {
    it('creates an organisation with MWK and Africa/Blantyre', async () => {
      const org = await create({
        ...acme,
        functionalCurrency: 'MWK',
        timezone: 'Africa/Blantyre',
        fiscalYearStartMonth: 7,
      });
      expect(org).toMatchObject({
        name: 'Acme Traders',
        legalName: 'Acme Traders Ltd',
        countryCode: 'MW',
        functionalCurrency: 'MWK',
        timezone: 'Africa/Blantyre',
        fiscalYearStartMonth: 7,
        status: 'active',
        version: 1,
      });
      expect(org.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(await get(org.id)).toEqual(org);
    });

    it('defaults currency and time zone from the country record', async () => {
      expect(await create()).toMatchObject({
        functionalCurrency: 'MWK',
        timezone: 'Africa/Blantyre',
        fiscalYearStartMonth: 1,
      });
    });

    it('rejects an unknown currency, unknown country and inactive reference data', async () => {
      const currency = await failureOf(create({ ...acme, functionalCurrency: 'XXX' }));
      expect(currency).toBeInstanceOf(ValidationError);
      expect((currency as ValidationError).details[0]).toMatchObject({
        path: 'functionalCurrency',
        code: 'unknown_currency',
      });

      const country = await failureOf(create({ ...acme, countryCode: 'ZZ' }));
      expect((country as ValidationError).details[0]).toMatchObject({ code: 'unknown_country' });

      await rows(`UPDATE currencies SET active = false WHERE code = 'USD'`);
      const inactive = await failureOf(create({ ...acme, functionalCurrency: 'USD' }));
      expect((inactive as ValidationError).details[0]?.code).toBe('unknown_currency');
      await rows(`UPDATE currencies SET active = true WHERE code = 'USD'`);

      expect(await rows('SELECT 1 FROM organizations')).toHaveLength(0);
    });

    it('rejects invalid names, time zones and fiscal months with field details', async () => {
      for (const [input, path] of [
        [{ ...acme, legalName: 'A' }, 'legalName'],
        [{ ...acme, timezone: 'Mars/Base' }, 'timezone'],
        [{ ...acme, fiscalYearStartMonth: 13 }, 'fiscalYearStartMonth'],
      ] as const) {
        const error = await failureOf(create(input));
        expect(error).toBeInstanceOf(ValidationError);
        expect(
          (error as ValidationError).details.some((d) => d.path === path),
          path,
        ).toBe(true);
      }
    });
  });

  describe('updating settings', () => {
    it('changes settings, bumps the version and records an OrganizationUpdated event', async () => {
      const org = await create();
      const updated = await update(org.id, 1, { name: 'Acme Retail', fiscalYearStartMonth: 4 });
      expect(updated).toMatchObject({ name: 'Acme Retail', fiscalYearStartMonth: 4, version: 2 });
      expect(updated.createdAt).toEqual(org.createdAt);
      expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(org.updatedAt.getTime());

      expect(await events()).toEqual([
        {
          type: 'OrganizationUpdated',
          sequence: '1',
          payload: {
            changes: {
              name: { from: 'Acme Traders', to: 'Acme Retail' },
              fiscalYearStartMonth: { from: 1, to: 4 },
            },
          },
        },
      ]);
    });

    it('normalises the time zone', async () => {
      const org = await create();
      expect((await update(org.id, 1, { timezone: 'africa/johannesburg' })).timezone).toBe(
        'Africa/Johannesburg',
      );
    });

    it('does nothing for a patch that changes nothing', async () => {
      const org = await create();
      const same = await update(org.id, 1, { name: org.name });
      expect(same.version).toBe(1);
      expect(await events()).toHaveLength(0);
    });

    it('rejects a stale version with 412 and leaves everything untouched', async () => {
      const org = await create();
      await update(org.id, 1, { name: 'First' });
      const error = await failureOf(update(org.id, 1, { name: 'Second' }));
      expect(error).toBeInstanceOf(VersionConflictError);
      expect((error as VersionConflictError).httpStatus).toBe(412);
      expect((await get(org.id)).name).toBe('First');
      expect(await events()).toHaveLength(1);
    });

    it('lets exactly one of two concurrent updates with the same version win', async () => {
      const org = await create();
      const results = await Promise.allSettled([
        update(org.id, 1, { name: 'Writer A' }),
        update(org.id, 1, { name: 'Writer B' }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const loser = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(loser.reason).toBeInstanceOf(VersionConflictError);
      expect((await get(org.id)).version).toBe(2);
      expect(await events()).toHaveLength(1);
    });

    it('returns not found for an unknown organisation, and rejects bad patches', async () => {
      expect(await failureOf(update(uuidv7(), 1, { name: 'Valid Name' }))).toBeInstanceOf(
        NotFoundError,
      );
      const org = await create();
      for (const patch of [
        {},
        { countryCode: 'ZA' },
        { functionalCurrency: 'USD' },
        { name: 'A' },
      ]) {
        expect(await failureOf(update(org.id, 1, patch))).toBeInstanceOf(ValidationError);
      }
      expect((await get(org.id)).version).toBe(1);
    });

    it('rolls the change and its event back together when the transaction fails', async () => {
      const org = await create();
      await failureOf(
        asTenant(org.id, async (tx) => {
          await service.updateSettings(tx, {
            organizationId: org.id,
            expectedVersion: 1,
            patch: { name: 'Doomed' },
            actor,
          });
          throw new Error('later step failed');
        }),
      );
      expect((await get(org.id)).name).toBe('Acme Traders');
      expect(await events()).toHaveLength(0);
    });
  });

  describe('database guards (defence in depth)', () => {
    it('forbids changing country or functional currency, even with direct SQL', async () => {
      const org = await create();
      for (const sql of [
        `UPDATE organizations SET country_code = 'MW', functional_currency = 'USD', version = 2 WHERE id = $1`,
      ]) {
        const error = await failureOf(rows(sql, [org.id]));
        expect(error.message).toMatch(/cannot change after creation/);
      }
    });

    it('forbids an invalid time zone, a version jump and an id change', async () => {
      const org = await create();
      expect(
        (
          await failureOf(
            rows(`UPDATE organizations SET timezone = 'Mars/Base', version = 2 WHERE id = $1`, [
              org.id,
            ]),
          )
        ).message,
      ).toMatch(/invalid time zone/);
      expect(
        (
          await failureOf(
            rows(`UPDATE organizations SET name = 'Other', version = 5 WHERE id = $1`, [org.id]),
          )
        ).message,
      ).toMatch(/version must increase/);
      expect(
        (
          await failureOf(
            rows(`UPDATE organizations SET id = $2, version = 2 WHERE id = $1`, [org.id, uuidv7()]),
          )
        ).message,
      ).toMatch(/immutable/);
      expect(
        await failureOf(
          rows(
            `INSERT INTO organizations (id, name, legal_name, country_code, functional_currency, timezone) VALUES ($1, 'Okay', 'Okay Ltd', 'MW', 'MWK', 'Nope/Zone')`,
            [uuidv7()],
          ),
        ),
      ).toBeDefined();
    });

    it('enforces name and fiscal-month checks in the database too', async () => {
      const insert = (name: string, month: number) =>
        rows(
          `INSERT INTO organizations (id, name, legal_name, country_code, functional_currency, timezone, fiscal_year_start_month)
           VALUES ($1, $2, 'Valid Ltd', 'MW', 'MWK', 'Africa/Blantyre', $3)`,
          [uuidv7(), name, month],
        );
      expect((await failureOf(insert('x', 1))).message).toMatch(/check constraint/);
      expect((await failureOf(insert(' padded ', 1))).message).toMatch(/check constraint/);
      expect((await failureOf(insert('Valid', 0))).message).toMatch(/check constraint/);
    });

    it('never lets the application role delete an organisation', async () => {
      const org = await create();
      const error = await failureOf(
        db.transaction(async (tx) => {
          await tx.query('SET LOCAL ROLE app_user');
          await tx.query('DELETE FROM organizations WHERE id = $1', [org.id]);
        }),
      );
      expect(error.message).toMatch(/permission denied/);
    });
  });
});
