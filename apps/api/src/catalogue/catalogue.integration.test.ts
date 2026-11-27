import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RoleDto } from '@sme/contracts';
import type { IdentityService, OrganizationService } from '@sme/foundation';
import { ManualClock, createLogger, uuidv7 } from '@sme/kernel';
import { CatalogueRepository } from '@sme/foundation';
import type { CatalogueService, UnitService } from '@sme/foundation';
import { createApp } from '../app.js';
import { CATALOGUE_SERVICE, UNIT_SERVICE } from './catalogue.tokens.js';
import { loadEnv } from '../config/env.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { ORGANIZATION_SERVICE } from '../organization/organization.tokens.js';
import { sessionHelpers, TEST_PASSWORD } from '../testing/session.testkit.js';
import type { TestSession } from '../testing/session.testkit.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
import { IDENTITY_SERVICE } from '../identity/identity.tokens.js';

describe.skipIf(!testDatabaseUrl)('catalogue (P1-LN09)', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let db: Database;
  let admin: pg.Client;
  let clock: ManualClock;
  let orgA: string;
  let orgB: string;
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
    alice = a.session;
    bob = b.session;
    roleIds = await rolesByName(alice);
    // Test organisations are made without registration, so give them the units registration seeds.
    const units = app.get<UnitService>(UNIT_SERVICE);
    for (const id of [orgA, orgB]) {
      await db.tenantTransaction({ organizationId: id, userId: null, requestId: null }, (tx) =>
        units.seedDefaults(tx),
      );
    }
  });
  afterAll(async () => {
    await admin?.end();
    await app?.close();
    await database?.drop();
  });

  type Unit = { id: string; code: string };
  type Product = {
    id: string;
    sku: string;
    name: string;
    status: string;
    barcodes: string[];
    kind: string;
    defaultSalePrice: { amount: string; currency: string } | null;
  };
  let unit: Record<string, string> = {};
  const get = async (path: string, session: TestSession = alice) =>
    (await call('GET', path, session)).json();
  const postProduct = (session: TestSession, body: object) =>
    call('POST', '/api/v1/products', session, body);
  const good = (extra: object = {}) => ({
    sku: 'rice-1kg',
    name: 'Rice 1kg',
    kind: 'good',
    baseUnitId: unit['piece'],
    trackStock: true,
    ...extra,
  });
  let rice: Product;

  it('gives a new organisation the common units and conversions', async () => {
    const units = (await get('/api/v1/units')) as Unit[];
    unit = Object.fromEntries(units.map((u) => [u.code, u.id]));
    expect(Object.keys(unit).sort()).toEqual([
      'box',
      'dozen',
      'g',
      'hour',
      'kg',
      'litre',
      'ml',
      'piece',
    ]);
    expect(((await get('/api/v1/units/conversions')) as unknown[]).length).toBe(3);
    expect((await get('/api/v1/units', bob)).length).toBe(8); // each organisation has its own set
  });

  it('converts with exact decimals, both directions', async () => {
    const conv = async (from: string, to: string, quantity: string) =>
      (
        await call(
          'GET',
          `/api/v1/units/convert?from=${unit[from]}&to=${unit[to]}&quantity=${quantity}`,
          alice,
        )
      ).json().quantity;
    expect(await conv('dozen', 'piece', '2.5')).toBe('30.0000');
    expect(await conv('dozen', 'piece', '0.1')).toBe('1.2000');
    expect(await conv('piece', 'dozen', '30')).toBe('2.5000');
    expect(await conv('piece', 'dozen', '1')).toBe('0.0833'); // derived direction rounds half up at 4 decimals
    expect(await conv('kg', 'g', '0.001')).toBe('1.0000');
    expect(await conv('kg', 'kg', '3')).toBe('3.0000');
    const none = await call(
      'GET',
      `/api/v1/units/convert?from=${unit['piece']}&to=${unit['box']}&quantity=1`,
      alice,
    );
    expect(none.statusCode).toBe(422);
    expect(JSON.stringify(none.json())).toContain('no_conversion');
    expect(
      (
        await call(
          'GET',
          `/api/v1/units/convert?from=${unit['kg']}&to=${unit['g']}&quantity=1e3`,
          alice,
        )
      ).statusCode,
    ).toBe(400);
  });

  it('adds units and conversions with validation', async () => {
    const created = await call('POST', '/api/v1/units', alice, { code: ' Crate ', name: 'Crate' });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().code).toBe('crate');
    expect(
      (await call('POST', '/api/v1/units', alice, { code: 'crate', name: 'Dup' })).statusCode,
    ).toBe(409);
    expect(
      (await call('POST', '/api/v1/units', alice, { code: '1bad', name: 'x' })).statusCode,
    ).toBe(400);
    const crate = created.json().id as string;
    const add = (body: object) => call('POST', '/api/v1/units/conversions', alice, body);
    expect(
      (await add({ fromUnitId: crate, toUnitId: unit['piece'], factor: '24' })).statusCode,
    ).toBe(201);
    expect(
      (await add({ fromUnitId: crate, toUnitId: unit['piece'], factor: '25' })).statusCode,
    ).toBe(409);
    expect(
      (await add({ fromUnitId: unit['piece'], toUnitId: crate, factor: '0.5' })).statusCode,
    ).toBe(409); // reverse pair exists
    expect((await add({ fromUnitId: crate, toUnitId: unit['box'], factor: '0' })).statusCode).toBe(
      400,
    );
    expect(
      (await add({ fromUnitId: crate, toUnitId: unit['box'], factor: '0.000000001' })).statusCode,
    ).toBe(400);
    expect((await add({ fromUnitId: crate, toUnitId: crate, factor: '1' })).statusCode).toBe(400);
    expect((await add({ fromUnitId: crate, toUnitId: unit['box'], factor: '-2' })).statusCode).toBe(
      400,
    );
    expect(
      (
        await add({
          fromUnitId: crate,
          toUnitId: '0191f4b0-0000-7000-8000-000000000000',
          factor: '2',
        })
      ).statusCode,
    ).toBe(400);
  });

  it('keeps categories in a tree without cycles', async () => {
    const mk = async (name: string, parentId: string | null = null) =>
      (await call('POST', '/api/v1/categories', alice, { name, parentId })).json() as {
        id: string;
      };
    const food = await mk('Food');
    const grains = await mk('Grains', food.id);
    const rices = await mk('Rice', grains.id);
    expect((await call('POST', '/api/v1/categories', alice, { name: 'food' })).statusCode).toBe(
      409,
    );
    expect(
      (await call('POST', '/api/v1/categories', alice, { name: 'Grains', parentId: food.id }))
        .statusCode,
    ).toBe(409);
    expect((await mk('Grains')).id).toBeTruthy(); // same name under another parent is fine
    const tree = (await get('/api/v1/categories')) as Array<{
      name: string;
      children: Array<{ name: string; children: Array<{ name: string }> }>;
    }>;
    const root = tree.find((n) => n.name === 'Food');
    expect(root?.children[0]?.name).toBe('Grains');
    expect(root?.children[0]?.children[0]?.name).toBe('Rice');
    expect(
      (await call('PATCH', `/api/v1/categories/${food.id}`, alice, { parentId: rices.id }))
        .statusCode,
    ).toBe(422);
    expect(
      (await call('PATCH', `/api/v1/categories/${food.id}`, alice, { parentId: food.id }))
        .statusCode,
    ).toBe(422);
    expect(
      (
        await call('PATCH', `/api/v1/categories/${rices.id}`, alice, {
          name: 'Rices',
          parentId: food.id,
        })
      ).statusCode,
    ).toBe(200);
    let parent = food.id;
    let last = 200;
    for (let i = 0; i < 6 && last < 400; i++) {
      const r = await call('POST', '/api/v1/categories', alice, {
        name: `Deep ${i}`,
        parentId: parent,
      });
      last = r.statusCode;
      if (last === 201) parent = r.json().id;
    }
    expect(last).toBe(422); // depth limit
    (globalThis as Record<string, unknown>)['foodCategory'] = food.id;
  });

  it('creates goods and services with normalised SKU, barcodes and default prices', async () => {
    const category = (globalThis as Record<string, unknown>)['foodCategory'] as string;
    const res = await postProduct(
      alice,
      good({
        categoryId: category,
        barcodes: ['6001234567890', '6001234567891', '6001234567890'],
        defaultSalePrice: { amount: '250000', currency: 'MWK' },
        defaultCost: { amount: '180000', currency: 'MWK' },
        taxClass: 'standard',
      }),
    );
    expect(res.statusCode, res.body).toBe(201);
    rice = res.json();
    expect(rice).toMatchObject({
      sku: 'RICE-1KG',
      barcodes: ['6001234567890', '6001234567891'],
      trackStock: true,
      taxClass: 'standard',
      defaultSalePrice: { amount: '250000', currency: 'MWK' },
    });
    const service = await postProduct(alice, {
      sku: 'DELIVERY',
      name: 'Delivery',
      kind: 'service',
      baseUnitId: unit['hour'],
    });
    expect(service.statusCode, service.body).toBe(201);
    expect(service.json()).toMatchObject({ kind: 'service', trackStock: false });
  });

  it('enforces the catalogue rules: services unstocked, batch needs stock, units, prices', async () => {
    const codes = async (body: object) =>
      ((await postProduct(alice, body)).json().error?.details ?? []).map(
        (d: { code: string }) => d.code,
      );
    expect(
      await codes({
        sku: 'S1',
        name: 'Svc',
        kind: 'service',
        baseUnitId: unit['hour'],
        trackStock: true,
      }),
    ).toContain('service_not_stockable');
    expect(
      await codes({
        sku: 'S2',
        name: 'Svc',
        kind: 'service',
        baseUnitId: unit['hour'],
        trackExpiry: true,
      }),
    ).toContain('service_not_stockable');
    expect(
      await codes({
        sku: 'G1',
        name: 'G',
        kind: 'good',
        baseUnitId: unit['piece'],
        trackBatch: true,
      }),
    ).toContain('tracking_requires_stock');
    expect(
      await codes({
        sku: 'G2',
        name: 'G',
        kind: 'good',
        baseUnitId: '0191f4b0-0000-7000-8000-000000000000',
      }),
    ).toContain('unit_not_found');
    expect(
      await codes({
        sku: 'G3',
        name: 'G',
        kind: 'good',
        baseUnitId: unit['piece'],
        categoryId: '0191f4b0-0000-7000-8000-000000000000',
      }),
    ).toContain('category_not_found');
    expect(
      await codes({
        sku: 'G4',
        name: 'G',
        kind: 'good',
        baseUnitId: unit['piece'],
        defaultSalePrice: { amount: '100', currency: 'USD' },
      }),
    ).toContain('invalid_price');
    expect(
      await codes({
        sku: 'G5',
        name: 'G',
        kind: 'good',
        baseUnitId: unit['piece'],
        defaultCost: { amount: '-1', currency: 'MWK' },
      }),
    ).toContain('invalid_price');
    expect(
      (
        await postProduct(alice, {
          sku: 'bad sku!',
          name: 'G',
          kind: 'good',
          baseUnitId: unit['piece'],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await postProduct(alice, {
          sku: 'G6',
          name: 'G',
          kind: 'good',
          baseUnitId: unit['piece'],
          barcodes: ['has space'],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await postProduct(alice, { sku: 'G7', name: 'G', kind: 'thing', baseUnitId: unit['piece'] }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await postProduct(alice, {
          sku: 'G8',
          name: 'G',
          kind: 'good',
          baseUnitId: unit['piece'],
          extra: 1,
        })
      ).statusCode,
    ).toBe(400);
  });

  it('keeps SKU and barcode unique per organisation', async () => {
    expect((await postProduct(alice, good({ sku: 'Rice-1KG' }))).statusCode).toBe(409);
    const clash = await postProduct(alice, good({ sku: 'OTHER', barcodes: ['6001234567891'] }));
    expect(clash.statusCode).toBe(409);
    expect(JSON.stringify(clash.json())).toContain('barcode_exists');
    expect((await get('/api/v1/products?q=OTHER')).length).toBe(0); // nothing half-written
    const bobUnit = ((await get('/api/v1/units', bob)) as Unit[]).find(
      (u) => u.code === 'piece',
    ) as Unit;
    const theirs = await postProduct(bob, {
      sku: 'RICE-1KG',
      name: 'Bob rice',
      kind: 'good',
      baseUnitId: bobUnit.id,
      barcodes: ['6001234567890'],
    });
    expect(theirs.statusCode, theirs.body).toBe(201); // same SKU and barcode in another organisation
  });

  it('finds a product by barcode, active products only', async () => {
    expect(
      (await call('GET', '/api/v1/products/lookup?barcode=6001234567891', alice)).json(),
    ).toMatchObject({ id: rice.id });
    expect((await call('GET', '/api/v1/products/lookup?barcode=000', alice)).statusCode).toBe(404);
    expect((await call('GET', '/api/v1/products/lookup', alice)).statusCode).toBe(400);
    expect(
      (await call('GET', '/api/v1/products/lookup?barcode=6001234567891', undefined)).statusCode,
    ).toBe(401);
  });

  it('records price edits in the audit trail with before and after', async () => {
    const res = await call('PATCH', `/api/v1/products/${rice.id}`, alice, {
      defaultSalePrice: { amount: '275000', currency: 'MWK' },
      barcodes: ['6001234567890', '6009999999999'],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      defaultSalePrice: { amount: '275000' },
      barcodes: ['6001234567890', '6009999999999'],
    });
    const row = (
      await admin.query(
        `SELECT before, after FROM audit_events WHERE organization_id = $1 AND entity_type = 'product' AND entity_id = $2 AND action = 'updated'`,
        [orgA, rice.id],
      )
    ).rows[0];
    expect(row.before).toMatchObject({ defaultSalePriceMinor: '250000' });
    expect(row.after).toMatchObject({ defaultSalePriceMinor: '275000' });
    expect((await call('PATCH', `/api/v1/products/${rice.id}`, alice, {})).statusCode).toBe(400);
    expect(
      (await call('PATCH', `/api/v1/products/${rice.id}`, alice, { kind: 'service' })).statusCode,
    ).toBe(400); // kind is fixed
    expect(
      (
        await call('PATCH', `/api/v1/products/${rice.id}`, alice, {
          trackStock: false,
          trackBatch: true,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await call('GET', '/api/v1/products/lookup?barcode=6001234567891', alice)).statusCode,
    ).toBe(404); // old barcode released
  });

  it('archives (idempotently) and then excludes the product from selection and sale', async () => {
    const first = await call('POST', `/api/v1/products/${rice.id}/archive`, alice);
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json().status).toBe('archived');
    expect((await call('POST', `/api/v1/products/${rice.id}/archive`, alice)).statusCode).toBe(201);
    expect(
      (await call('PATCH', `/api/v1/products/${rice.id}`, alice, { name: 'x' })).statusCode,
    ).toBe(422);
    expect(((await get('/api/v1/products')) as Product[]).some((p) => p.id === rice.id)).toBe(
      false,
    );
    expect(((await get('/api/v1/products?status=archived')) as Product[]).map((p) => p.id)).toEqual(
      [rice.id],
    );
    expect(
      (await call('GET', '/api/v1/products/lookup?barcode=6001234567890', alice)).statusCode,
    ).toBe(404);
    expect((await call('GET', `/api/v1/products/${rice.id}`, alice)).statusCode).toBe(200);
    const catalogue = app.get<CatalogueService>(CATALOGUE_SERVICE);
    await expect(
      db.tenantTransaction({ organizationId: orgA, userId: null, requestId: null }, (tx) =>
        catalogue.assertSellable(tx, rice.id),
      ),
    ).rejects.toThrow(/archived/);
    const types = (
      await admin.query<{ type: string }>(
        `SELECT DISTINCT type FROM outbox_events WHERE organization_id = $1 AND type LIKE 'Product%'`,
        [orgA],
      )
    ).rows.map((r) => r.type);
    expect(types.sort()).toEqual(['ProductArchived', 'ProductCreated', 'ProductUpdated']);
  });

  it('searches by name (typo tolerant), SKU, barcode, kind and category, and pages', async () => {
    await postProduct(
      alice,
      good({ sku: 'MAIZE-5KG', name: 'Maize flour 5kg', barcodes: ['5551110001'] }),
    );
    await postProduct(alice, good({ sku: 'SUGAR-1KG', name: 'Sugar 1kg' }));
    const names = async (q: string) =>
      ((await get(`/api/v1/products?q=${encodeURIComponent(q)}`)) as Product[]).map((p) => p.name);
    expect(await names('maize')).toEqual(['Maize flour 5kg']);
    expect(await names('Maise flour')).toContain('Maize flour 5kg');
    expect(await names('sugar-1')).toEqual(['Sugar 1kg']);
    expect(await names('5551110001')).toEqual(['Maize flour 5kg']);
    expect(await names('%')).toEqual([]);
    expect(((await get('/api/v1/products?kind=service')) as Product[]).map((p) => p.sku)).toEqual([
      'DELIVERY',
    ]);
    const all = (await get('/api/v1/products')) as Product[];
    expect(all.map((p) => p.name)).toEqual([...all.map((p) => p.name)].sort());
    const p1 = (await get('/api/v1/products?limit=2')) as Product[];
    const p2 = (await get(`/api/v1/products?limit=2&after=${p1[1]?.id}`)) as Product[];
    expect(p2.map((p) => p.id)).toEqual(all.slice(2, 4).map((p) => p.id));
    expect((await call('GET', '/api/v1/products?limit=0', alice)).statusCode).toBe(400);
  });

  it('can be referenced by id from other tables, only within the organisation', async () => {
    const maize = ((await get('/api/v1/products?q=maize')) as Product[])[0] as Product;
    await admin.query(
      'CREATE TABLE probe_line (organization_id uuid, product_id uuid, FOREIGN KEY (organization_id, product_id) REFERENCES products (organization_id, id))',
    );
    await admin.query('INSERT INTO probe_line VALUES ($1, $2)', [orgA, maize.id]);
    await expect(
      admin.query('INSERT INTO probe_line VALUES ($1, $2)', [orgB, maize.id]),
    ).rejects.toThrow(/foreign key/);
    await admin.query('DROP TABLE probe_line');
  });

  it('enforces permissions and tenant isolation', async () => {
    const viewer = await join('viewer@example.com', ['Viewer']);
    expect((await call('GET', '/api/v1/products', viewer)).statusCode).toBe(200);
    expect((await postProduct(viewer, good({ sku: 'NOPE' }))).statusCode).toBe(403);
    expect((await call('POST', '/api/v1/units', viewer, { code: 'x', name: 'x' })).statusCode).toBe(
      403,
    );
    expect((await call('POST', '/api/v1/categories', viewer, { name: 'x' })).statusCode).toBe(403);
    expect((await call('GET', '/api/v1/products', undefined)).statusCode).toBe(401);
    const bobsProducts = (await get('/api/v1/products', bob)) as Product[];
    expect(bobsProducts.map((p) => p.name)).toEqual(['Bob rice']);
    const maize = ((await get('/api/v1/products?q=maize')) as Product[])[0] as Product;
    expect((await call('GET', `/api/v1/products/${maize.id}`, bob)).statusCode).toBe(404);
    expect(
      (await call('PATCH', `/api/v1/products/${maize.id}`, bob, { name: 'pwn' })).statusCode,
    ).toBe(404);
    expect((await call('GET', '/api/v1/products/lookup?barcode=5551110001', bob)).statusCode).toBe(
      404,
    );
    expect(((await get('/api/v1/categories', bob)) as unknown[]).length).toBe(0);
  });

  it('looks up a barcode in under 50 ms with 100,000 products', async () => {
    const piece = unit['piece'];
    await admin.query(
      `INSERT INTO products (id, organization_id, sku, name, kind, base_unit_id)
         SELECT gen_random_uuid(), $1, 'BULK-' || n, 'Bulk product ' || n, 'good', $2 FROM generate_series(1, 100000) n`,
      [orgA, piece],
    );
    await admin.query(
      `INSERT INTO product_barcodes (id, organization_id, product_id, barcode)
         SELECT gen_random_uuid(), $1, id, 'BULK' || substr(sku, 6) FROM products WHERE organization_id = $1 AND sku LIKE 'BULK-%'`,
      [orgA],
    );
    await admin.query('ANALYZE products');
    await admin.query('ANALYZE product_barcodes');
    const ctx = { organizationId: orgA, userId: null, requestId: null };
    const repository = new CatalogueRepository();
    const times: number[] = [];
    for (const n of [
      1, 500, 25000, 99999, 77777, 1234, 54321, 88888, 4321, 66666, 3, 42, 31337, 9999, 100000,
    ]) {
      const start = performance.now();
      const found = await db.tenantTransaction(ctx, (tx) => repository.lookup(tx, `BULK${n}`));
      times.push(performance.now() - start);
      expect(found?.sku).toBe(`BULK-${n}`);
    }
    times.sort((a, b) => a - b);
    expect(times[Math.floor(times.length / 2)] as number).toBeLessThan(50);
    expect(times[times.length - 1] as number).toBeLessThan(250); // generous ceiling for the slowest (cold) probe
  });
});
