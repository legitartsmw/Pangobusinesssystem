import type { CategoryPatch, ProductQuery } from '@sme/contracts';
import type { TenantExecutor } from '@sme/kernel';

export interface UnitRecord {
  id: string;
  code: string;
  name: string;
}
export interface ConversionRecord {
  id: string;
  fromUnitId: string;
  toUnitId: string;
  factor: string;
}
export interface CategoryRecord {
  id: string;
  name: string;
  parentId: string | null;
}
export interface ProductRecord {
  id: string;
  sku: string;
  name: string;
  description: string;
  kind: 'good' | 'service';
  categoryId: string | null;
  baseUnitId: string;
  trackStock: boolean;
  trackBatch: boolean;
  trackExpiry: boolean;
  taxClass: string | null;
  defaultSalePriceMinor: bigint | null;
  defaultCostMinor: bigint | null;
  barcodes: string[];
  status: 'active' | 'archived';
  createdAt: Date;
  updatedAt: Date;
}
export type ProductWrite = Omit<ProductRecord, 'barcodes' | 'status' | 'createdAt' | 'updatedAt'>;

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  description: string;
  kind: 'good' | 'service';
  category_id: string | null;
  base_unit_id: string;
  track_stock: boolean;
  track_batch: boolean;
  track_expiry: boolean;
  tax_class: string | null;
  default_sale_price_minor: string | null;
  default_cost_minor: string | null;
  barcodes: string[];
  status: 'active' | 'archived';
  created_at: Date;
  updated_at: Date;
}

const PRODUCT_SELECT = `SELECT p.id, p.sku, p.name, p.description, p.kind, p.category_id, p.base_unit_id,
       p.track_stock, p.track_batch, p.track_expiry, p.tax_class, p.default_sale_price_minor,
       p.default_cost_minor, p.status, p.created_at, p.updated_at,
       COALESCE(ARRAY(SELECT b.barcode FROM product_barcodes b
                       WHERE b.product_id = p.id AND b.organization_id = p.organization_id
                       ORDER BY b.barcode), '{}') AS barcodes
  FROM products p`;

const big = (v: string | null): bigint | null => (v === null ? null : BigInt(v));
const toProduct = (r: ProductRow): ProductRecord => ({
  id: r.id,
  sku: r.sku,
  name: r.name,
  description: r.description,
  kind: r.kind,
  categoryId: r.category_id,
  baseUnitId: r.base_unit_id,
  trackStock: r.track_stock,
  trackBatch: r.track_batch,
  trackExpiry: r.track_expiry,
  taxClass: r.tax_class,
  defaultSalePriceMinor: big(r.default_sale_price_minor),
  defaultCostMinor: big(r.default_cost_minor),
  barcodes: r.barcodes,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** SQL for units, conversions, categories, products and barcodes. */
export class CatalogueRepository {
  // --- units ---------------------------------------------------------------------------------------
  async units(tx: TenantExecutor): Promise<UnitRecord[]> {
    return (await tx.query<UnitRecord>('SELECT id, code, name FROM units ORDER BY code')).rows;
  }
  async findUnit(tx: TenantExecutor, id: string): Promise<UnitRecord | undefined> {
    return (await tx.query<UnitRecord>('SELECT id, code, name FROM units WHERE id = $1', [id]))
      .rows[0];
  }
  async unitCodeTaken(tx: TenantExecutor, code: string): Promise<boolean> {
    return (await tx.query('SELECT 1 FROM units WHERE code = $1', [code])).rowCount === 1;
  }
  async insertUnit(tx: TenantExecutor, unit: UnitRecord): Promise<void> {
    await tx.query('INSERT INTO units (id, organization_id, code, name) VALUES ($1, $2, $3, $4)', [
      unit.id,
      tx.tenant.organizationId,
      unit.code,
      unit.name,
    ]);
  }
  async conversions(tx: TenantExecutor): Promise<ConversionRecord[]> {
    return (
      await tx.query<{ id: string; from_unit_id: string; to_unit_id: string; factor: string }>(
        'SELECT id, from_unit_id, to_unit_id, factor FROM unit_conversions ORDER BY id',
      )
    ).rows.map((r) => ({
      id: r.id,
      fromUnitId: r.from_unit_id,
      toUnitId: r.to_unit_id,
      factor: r.factor,
    }));
  }
  /** A stored conversion between the two units, in either direction. */
  async conversionBetween(
    tx: TenantExecutor,
    a: string,
    b: string,
  ): Promise<{ record: ConversionRecord; inverse: boolean } | undefined> {
    const row = (
      await tx.query<{ id: string; from_unit_id: string; to_unit_id: string; factor: string }>(
        `SELECT id, from_unit_id, to_unit_id, factor FROM unit_conversions
          WHERE (from_unit_id = $1 AND to_unit_id = $2) OR (from_unit_id = $2 AND to_unit_id = $1)`,
        [a, b],
      )
    ).rows[0];
    return (
      row && {
        record: {
          id: row.id,
          fromUnitId: row.from_unit_id,
          toUnitId: row.to_unit_id,
          factor: row.factor,
        },
        inverse: row.from_unit_id !== a,
      }
    );
  }
  async insertConversion(tx: TenantExecutor, c: ConversionRecord): Promise<void> {
    await tx.query(
      `INSERT INTO unit_conversions (id, organization_id, from_unit_id, to_unit_id, factor) VALUES ($1, $2, $3, $4, $5)`,
      [c.id, tx.tenant.organizationId, c.fromUnitId, c.toUnitId, c.factor],
    );
  }

  // --- categories ----------------------------------------------------------------------------------
  async categories(tx: TenantExecutor): Promise<CategoryRecord[]> {
    return (
      await tx.query<{ id: string; name: string; parent_id: string | null }>(
        'SELECT id, name, parent_id FROM product_categories ORDER BY lower(name), id',
      )
    ).rows.map((r) => ({ id: r.id, name: r.name, parentId: r.parent_id }));
  }
  async findCategory(tx: TenantExecutor, id: string): Promise<CategoryRecord | undefined> {
    const r = (
      await tx.query<{ id: string; name: string; parent_id: string | null }>(
        'SELECT id, name, parent_id FROM product_categories WHERE id = $1',
        [id],
      )
    ).rows[0];
    return r && { id: r.id, name: r.name, parentId: r.parent_id };
  }
  async insertCategory(tx: TenantExecutor, c: CategoryRecord): Promise<void> {
    await tx.query(
      'INSERT INTO product_categories (id, organization_id, parent_id, name) VALUES ($1, $2, $3, $4)',
      [c.id, tx.tenant.organizationId, c.parentId, c.name],
    );
  }
  async updateCategory(tx: TenantExecutor, id: string, c: Required<CategoryPatch>): Promise<void> {
    await tx.query(
      'UPDATE product_categories SET name = $2, parent_id = $3, updated_at = now() WHERE id = $1',
      [id, c.name, c.parentId],
    );
  }
  /** Ancestor ids of a category, nearest first (the category itself excluded). */
  async ancestors(tx: TenantExecutor, id: string): Promise<string[]> {
    return (
      await tx.query<{ id: string }>(
        `WITH RECURSIVE up AS (
           SELECT id, parent_id, 0 AS depth FROM product_categories WHERE id = $1
           UNION ALL
           SELECT c.id, c.parent_id, up.depth + 1 FROM product_categories c JOIN up ON c.id = up.parent_id)
         SELECT id FROM up WHERE id <> $1 ORDER BY depth`,
        [id],
      )
    ).rows.map((r) => r.id);
  }
  async categoryNameTaken(
    tx: TenantExecutor,
    name: string,
    parentId: string | null,
    exceptId?: string,
  ): Promise<boolean> {
    return (
      (
        await tx.query(
          `SELECT 1 FROM product_categories
            WHERE lower(name) = lower($1) AND parent_id IS NOT DISTINCT FROM $2 AND ($3::uuid IS NULL OR id <> $3)`,
          [name, parentId, exceptId ?? null],
        )
      ).rowCount === 1
    );
  }

  // --- products ------------------------------------------------------------------------------------
  async orgCurrency(tx: TenantExecutor): Promise<string> {
    return (
      await tx.query<{ c: string }>(
        'SELECT functional_currency AS c FROM organizations WHERE id = $1',
        [tx.tenant.organizationId],
      )
    ).rows[0]?.c as string;
  }
  async insertProduct(tx: TenantExecutor, p: ProductWrite): Promise<void> {
    await tx.query(
      `INSERT INTO products (id, organization_id, sku, name, description, kind, category_id, base_unit_id,
                             track_stock, track_batch, track_expiry, tax_class, default_sale_price_minor, default_cost_minor)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        p.id,
        tx.tenant.organizationId,
        p.sku,
        p.name,
        p.description,
        p.kind,
        p.categoryId,
        p.baseUnitId,
        p.trackStock,
        p.trackBatch,
        p.trackExpiry,
        p.taxClass,
        p.defaultSalePriceMinor?.toString() ?? null,
        p.defaultCostMinor?.toString() ?? null,
      ],
    );
  }
  async updateProduct(tx: TenantExecutor, p: ProductWrite): Promise<void> {
    await tx.query(
      `UPDATE products SET sku = $2, name = $3, description = $4, category_id = $5, base_unit_id = $6,
              track_stock = $7, track_batch = $8, track_expiry = $9, tax_class = $10,
              default_sale_price_minor = $11, default_cost_minor = $12, updated_at = now() WHERE id = $1`,
      [
        p.id,
        p.sku,
        p.name,
        p.description,
        p.categoryId,
        p.baseUnitId,
        p.trackStock,
        p.trackBatch,
        p.trackExpiry,
        p.taxClass,
        p.defaultSalePriceMinor?.toString() ?? null,
        p.defaultCostMinor?.toString() ?? null,
      ],
    );
  }
  async archiveProduct(tx: TenantExecutor, id: string): Promise<void> {
    await tx.query(`UPDATE products SET status = 'archived', updated_at = now() WHERE id = $1`, [
      id,
    ]);
  }
  async findProduct(tx: TenantExecutor, id: string): Promise<ProductRecord | undefined> {
    const row = (await tx.query<ProductRow>(`${PRODUCT_SELECT} WHERE p.id = $1`, [id])).rows[0];
    return row && toProduct(row);
  }
  async productBySku(
    tx: TenantExecutor,
    sku: string,
    exceptId?: string,
  ): Promise<string | undefined> {
    return (
      await tx.query<{ id: string }>(
        'SELECT id FROM products WHERE sku = $1 AND ($2::uuid IS NULL OR id <> $2)',
        [sku, exceptId ?? null],
      )
    ).rows[0]?.id;
  }
  /** Barcodes from the list that already belong to a different product. */
  async takenBarcodes(
    tx: TenantExecutor,
    barcodes: string[],
    exceptProductId?: string,
  ): Promise<string[]> {
    if (barcodes.length === 0) return [];
    return (
      await tx.query<{ barcode: string }>(
        `SELECT barcode FROM product_barcodes WHERE barcode = ANY ($1::text[]) AND ($2::uuid IS NULL OR product_id <> $2)`,
        [barcodes, exceptProductId ?? null],
      )
    ).rows.map((r) => r.barcode);
  }
  async replaceBarcodes(
    tx: TenantExecutor,
    productId: string,
    ids: string[],
    barcodes: string[],
  ): Promise<void> {
    await tx.query('DELETE FROM product_barcodes WHERE product_id = $1', [productId]);
    for (const [i, barcode] of barcodes.entries()) {
      await tx.query(
        'INSERT INTO product_barcodes (id, organization_id, product_id, barcode) VALUES ($1, $2, $3, $4)',
        [ids[i], tx.tenant.organizationId, productId, barcode],
      );
    }
  }
  /** Single index probe on (organization_id, barcode); active products only. */
  async lookup(tx: TenantExecutor, barcode: string): Promise<ProductRecord | undefined> {
    const row = (
      await tx.query<ProductRow>(
        `${PRODUCT_SELECT} WHERE p.status = 'active' AND p.id = (SELECT product_id FROM product_barcodes WHERE barcode = $1)`,
        [barcode],
      )
    ).rows[0];
    return row && toProduct(row);
  }

  async search(tx: TenantExecutor, query: ProductQuery): Promise<ProductRecord[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (query.status !== 'all') add('p.status = ?', query.status);
    if (query.kind) add('p.kind = ?', query.kind);
    if (query.categoryId) add('p.category_id = ?', query.categoryId);
    if (query.q) {
      params.push(`%${escapeLike(query.q)}%`, query.q);
      const [l, q] = [params.length - 1, params.length];
      where.push(
        `(p.name ILIKE $${l} OR p.sku ILIKE $${l} OR p.name % $${q}
          OR EXISTS (SELECT 1 FROM product_barcodes b WHERE b.product_id = p.id AND b.barcode = $${q}))`,
      );
    }
    if (query.after) {
      add('(p.name, p.id) > (SELECT p2.name, p2.id FROM products p2 WHERE p2.id = ?)', query.after);
    }
    params.push(query.limit);
    return (
      await tx.query<ProductRow>(
        `${PRODUCT_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.name, p.id LIMIT $${params.length}`,
        params,
      )
    ).rows.map(toProduct);
  }
}
