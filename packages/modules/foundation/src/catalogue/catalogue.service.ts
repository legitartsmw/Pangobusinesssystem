import {
  CategoryPatch,
  BarcodeQuery,
  NewCategory,
  NewProduct,
  ProductPatch,
  ProductQuery,
} from '@sme/contracts';
import type {
  CategoryNode,
  ErrorDetail,
  ProductArchivedPayload,
  ProductCreatedPayload,
  ProductDto,
  ProductUpdatedPayload,
} from '@sme/contracts';
import {
  BusinessRuleViolation,
  ConflictError,
  NotFoundError,
  ValidationError,
  parseOrThrow,
  uuidv7,
} from '@sme/kernel';
import type { OutboxWriter, TenantExecutor } from '@sme/kernel';
import type { AuditService } from '../audit/audit.service.js';
import type { AuditRecord } from '../audit/diff.js';
import type { IdentityService } from '../identity/identity.service.js';
import type { CatalogueRepository, ProductRecord, ProductWrite } from './catalogue.repository.js';

const MAX_CATEGORY_DEPTH = 6;
const rule = (code: string, message: string): BusinessRuleViolation =>
  new BusinessRuleViolation(message, [{ path: '', code, message }]);
const field = (path: string, code: string, message: string): ErrorDetail => ({
  path,
  code,
  message,
});
const isUniqueViolation = (e: unknown): boolean =>
  (e as { code?: string } | null)?.code === '23505';

export function toProductDto(p: ProductRecord, currency: string): ProductDto {
  const money = (minor: bigint | null) =>
    minor === null ? null : { amount: minor.toString(), currency };
  return {
    id: p.id,
    sku: p.sku,
    name: p.name,
    description: p.description,
    kind: p.kind,
    categoryId: p.categoryId,
    baseUnitId: p.baseUnitId,
    trackStock: p.trackStock,
    trackBatch: p.trackBatch,
    trackExpiry: p.trackExpiry,
    taxClass: p.taxClass,
    defaultSalePrice: money(p.defaultSalePriceMinor),
    defaultCost: money(p.defaultCostMinor),
    barcodes: p.barcodes,
    status: p.status,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

const auditView = (p: ProductRecord): AuditRecord => ({
  sku: p.sku,
  name: p.name,
  description: p.description,
  categoryId: p.categoryId,
  baseUnitId: p.baseUnitId,
  trackStock: p.trackStock,
  trackBatch: p.trackBatch,
  trackExpiry: p.trackExpiry,
  taxClass: p.taxClass,
  // Prices are business data and stay visible in the trail: who changed a price, from what to what.
  defaultSalePriceMinor: p.defaultSalePriceMinor?.toString() ?? null,
  defaultCostMinor: p.defaultCostMinor?.toString() ?? null,
  barcodes: p.barcodes,
  status: p.status,
});

/** Categories (a tree) and the product master: goods and services with SKUs and barcodes. */
export class CatalogueService {
  constructor(
    private readonly repository: CatalogueRepository,
    private readonly outbox: OutboxWriter,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
    private readonly newId: () => string = uuidv7,
  ) {}

  // --- categories -----------------------------------------------------------------------------------

  async categoryTree(tx: TenantExecutor, actorId: string): Promise<CategoryNode[]> {
    await this.identity.requirePermission(tx, actorId, 'products.view');
    const nodes = new Map<string, CategoryNode>();
    const all = await this.repository.categories(tx);
    for (const c of all) nodes.set(c.id, { ...c, children: [] });
    const roots: CategoryNode[] = [];
    for (const c of all) {
      const node = nodes.get(c.id) as CategoryNode;
      const parent = c.parentId ? nodes.get(c.parentId) : undefined;
      (parent ? parent.children : roots).push(node);
    }
    return roots;
  }

  async createCategory(tx: TenantExecutor, actorId: string, input: unknown): Promise<CategoryNode> {
    const data = parseOrThrow(NewCategory, input);
    await this.identity.requirePermission(tx, actorId, 'products.manage');
    if (data.parentId) {
      if (!(await this.repository.findCategory(tx, data.parentId)))
        throw new NotFoundError('The parent category was not found.');
      if ((await this.repository.ancestors(tx, data.parentId)).length + 2 > MAX_CATEGORY_DEPTH) {
        throw rule(
          'category_too_deep',
          `Categories can be nested ${MAX_CATEGORY_DEPTH} levels deep at most.`,
        );
      }
    }
    await this.assertCategoryNameFree(tx, data.name, data.parentId);
    const category = { id: this.newId(), name: data.name, parentId: data.parentId };
    await this.repository.insertCategory(tx, category);
    await this.audit.record(tx, {
      entityType: 'category',
      entityId: category.id,
      action: 'created',
      after: { name: data.name, parentId: data.parentId },
    });
    return { ...category, children: [] };
  }

  async updateCategory(
    tx: TenantExecutor,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<CategoryNode> {
    const patch = parseOrThrow(CategoryPatch, input);
    await this.identity.requirePermission(tx, actorId, 'products.manage');
    const before = await this.repository.findCategory(tx, id);
    if (!before) throw new NotFoundError('The category was not found.');
    const next = {
      name: patch.name ?? before.name,
      parentId: patch.parentId !== undefined ? patch.parentId : before.parentId,
    };
    if (next.parentId) {
      if (next.parentId === id || !(await this.repository.findCategory(tx, next.parentId))) {
        if (next.parentId === id)
          throw rule('category_cycle', 'A category cannot be its own parent.');
        throw new NotFoundError('The parent category was not found.');
      }
      const above = await this.repository.ancestors(tx, next.parentId);
      if (above.includes(id))
        throw rule('category_cycle', 'A category cannot move under its own descendant.');
      // Depth of the subtree below this category plus the new chain must stay within the limit.
      const all = await this.repository.categories(tx);
      const below = (cid: string): number =>
        1 + Math.max(0, ...all.filter((c) => c.parentId === cid).map((c) => below(c.id)));
      if (above.length + 1 + below(id) > MAX_CATEGORY_DEPTH) {
        throw rule(
          'category_too_deep',
          `Categories can be nested ${MAX_CATEGORY_DEPTH} levels deep at most.`,
        );
      }
    }
    await this.assertCategoryNameFree(tx, next.name, next.parentId, id);
    await this.repository.updateCategory(tx, id, next);
    await this.audit.record(tx, {
      entityType: 'category',
      entityId: id,
      action: 'updated',
      before: { name: before.name, parentId: before.parentId },
      after: next,
    });
    return { id, ...next, children: [] };
  }

  // --- products -------------------------------------------------------------------------------------

  async list(tx: TenantExecutor, actorId: string, input: unknown): Promise<ProductDto[]> {
    const query = parseOrThrow(ProductQuery, input);
    await this.identity.requirePermission(tx, actorId, 'products.view');
    const currency = await this.repository.orgCurrency(tx);
    return (await this.repository.search(tx, query)).map((p) => toProductDto(p, currency));
  }

  async get(tx: TenantExecutor, actorId: string, id: string): Promise<ProductDto> {
    await this.identity.requirePermission(tx, actorId, 'products.view');
    return toProductDto(await this.existing(tx, id), await this.repository.orgCurrency(tx));
  }

  /** Barcode scan: the active product carrying this barcode. Archived or unknown barcodes are "not found". */
  async lookup(tx: TenantExecutor, actorId: string, input: unknown): Promise<ProductDto> {
    const { barcode } = parseOrThrow(BarcodeQuery, input);
    await this.identity.requirePermission(tx, actorId, 'products.view');
    const product = await this.repository.lookup(tx, barcode);
    if (!product) throw new NotFoundError('No active product has this barcode.');
    return toProductDto(product, await this.repository.orgCurrency(tx));
  }

  /** For selling modules: archived products cannot be sold. */
  async assertSellable(tx: TenantExecutor, productId: string): Promise<ProductRecord> {
    const product = await this.existing(tx, productId);
    if (product.status !== 'active')
      throw rule('product_archived', 'This product is archived and cannot be sold.');
    return product;
  }

  async create(tx: TenantExecutor, actorId: string, input: unknown): Promise<ProductDto> {
    const data = parseOrThrow(NewProduct, input);
    await this.identity.requirePermission(tx, actorId, 'products.manage');
    const currency = await this.repository.orgCurrency(tx);
    const write: ProductWrite = {
      id: this.newId(),
      sku: data.sku,
      name: data.name,
      description: data.description,
      kind: data.kind,
      categoryId: data.categoryId,
      baseUnitId: data.baseUnitId,
      trackStock: data.trackStock,
      trackBatch: data.trackBatch,
      trackExpiry: data.trackExpiry,
      taxClass: data.taxClass,
      defaultSalePriceMinor: this.price('defaultSalePrice', data.defaultSalePrice, currency),
      defaultCostMinor: this.price('defaultCost', data.defaultCost, currency),
    };
    const barcodes = [...new Set(data.barcodes)];
    await this.validate(tx, write);
    await this.assertSkuFree(tx, write.sku);
    await this.assertBarcodesFree(tx, barcodes);
    try {
      await this.repository.insertProduct(tx, write);
      await this.repository.replaceBarcodes(
        tx,
        write.id,
        barcodes.map(() => this.newId()),
        barcodes,
      );
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictError('This SKU or barcode is already in use.');
      throw e;
    }
    const created = await this.existing(tx, write.id);
    const payload: ProductCreatedPayload = { productId: created.id, sku: created.sku };
    await this.emit(tx, 'ProductCreated', created.id, payload, actorId);
    await this.audit.record(tx, {
      entityType: 'product',
      entityId: created.id,
      action: 'created',
      after: auditView(created),
    });
    return toProductDto(created, currency);
  }

  async update(
    tx: TenantExecutor,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<ProductDto> {
    const patch = parseOrThrow(ProductPatch, input);
    await this.identity.requirePermission(tx, actorId, 'products.manage');
    const before = await this.existing(tx, id);
    if (before.status === 'archived')
      throw rule('product_archived', 'Archived products cannot change.');
    const currency = await this.repository.orgCurrency(tx);
    const write: ProductWrite = {
      id,
      sku: patch.sku ?? before.sku,
      name: patch.name ?? before.name,
      description: patch.description ?? before.description,
      kind: before.kind,
      categoryId: patch.categoryId !== undefined ? patch.categoryId : before.categoryId,
      baseUnitId: patch.baseUnitId ?? before.baseUnitId,
      trackStock: patch.trackStock ?? before.trackStock,
      trackBatch: patch.trackBatch ?? before.trackBatch,
      trackExpiry: patch.trackExpiry ?? before.trackExpiry,
      taxClass: patch.taxClass !== undefined ? patch.taxClass : before.taxClass,
      defaultSalePriceMinor:
        patch.defaultSalePrice !== undefined
          ? this.price('defaultSalePrice', patch.defaultSalePrice, currency)
          : before.defaultSalePriceMinor,
      defaultCostMinor:
        patch.defaultCost !== undefined
          ? this.price('defaultCost', patch.defaultCost, currency)
          : before.defaultCostMinor,
    };
    const barcodes = patch.barcodes ? [...new Set(patch.barcodes)] : before.barcodes;
    await this.validate(tx, write);
    if (write.sku !== before.sku) await this.assertSkuFree(tx, write.sku, id);
    await this.assertBarcodesFree(tx, barcodes, id);
    try {
      await this.repository.updateProduct(tx, write);
      if (patch.barcodes)
        await this.repository.replaceBarcodes(
          tx,
          id,
          barcodes.map(() => this.newId()),
          barcodes,
        );
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictError('This SKU or barcode is already in use.');
      throw e;
    }
    const after = await this.existing(tx, id);
    const b = auditView(before);
    const a = auditView(after);
    const changed = Object.keys(a).filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]));
    if (changed.length > 0) {
      const payload: ProductUpdatedPayload = { productId: id, changed };
      await this.emit(tx, 'ProductUpdated', id, payload, actorId);
      await this.audit.record(tx, {
        entityType: 'product',
        entityId: id,
        action: 'updated',
        before: b,
        after: a,
      });
    }
    return toProductDto(after, currency);
  }

  async archive(tx: TenantExecutor, actorId: string, id: string): Promise<ProductDto> {
    await this.identity.requirePermission(tx, actorId, 'products.manage');
    const product = await this.existing(tx, id);
    const currency = await this.repository.orgCurrency(tx);
    if (product.status === 'archived') return toProductDto(product, currency);
    await this.repository.archiveProduct(tx, id);
    const payload: ProductArchivedPayload = { productId: id };
    await this.emit(tx, 'ProductArchived', id, payload, actorId);
    await this.audit.record(tx, {
      entityType: 'product',
      entityId: id,
      action: 'archived',
      before: { status: 'active' },
      after: { status: 'archived' },
    });
    return toProductDto(await this.existing(tx, id), currency);
  }

  // --- internals --------------------------------------------------------------------------------

  private async validate(tx: TenantExecutor, p: ProductWrite): Promise<void> {
    const problems: ErrorDetail[] = [];
    if (p.kind === 'service' && (p.trackStock || p.trackBatch || p.trackExpiry)) {
      problems.push(
        field(
          'trackStock',
          'service_not_stockable',
          'Services cannot track stock, batches or expiry.',
        ),
      );
    }
    if (!p.trackStock && (p.trackBatch || p.trackExpiry) && p.kind === 'good') {
      problems.push(
        field(
          'trackBatch',
          'tracking_requires_stock',
          'Batch and expiry tracking need stock tracking.',
        ),
      );
    }
    if (!(await this.repository.findUnit(tx, p.baseUnitId)))
      problems.push(field('baseUnitId', 'unit_not_found', 'Unknown unit.'));
    if (p.categoryId && !(await this.repository.findCategory(tx, p.categoryId))) {
      problems.push(field('categoryId', 'category_not_found', 'Unknown category.'));
    }
    if (problems.length > 0) throw new ValidationError('One or more fields are invalid.', problems);
  }

  private price(
    path: string,
    money: { amount: string; currency: string } | null,
    currency: string,
  ): bigint | null {
    if (money === null) return null;
    const fail = (message: string) =>
      new ValidationError('The price is invalid.', [field(path, 'invalid_price', message)]);
    if (money.currency !== currency) throw fail(`Prices are in ${currency}.`);
    const minor = BigInt(money.amount);
    if (minor < 0n) throw fail('A price cannot be negative.');
    return minor;
  }

  private async assertSkuFree(tx: TenantExecutor, sku: string, exceptId?: string): Promise<void> {
    if (await this.repository.productBySku(tx, sku, exceptId)) {
      throw new ConflictError('A product with this SKU already exists.', 'conflict', [
        field('sku', 'sku_exists', 'This SKU is already in use.'),
      ]);
    }
  }

  private async assertBarcodesFree(
    tx: TenantExecutor,
    barcodes: string[],
    exceptProductId?: string,
  ): Promise<void> {
    const taken = await this.repository.takenBarcodes(tx, barcodes, exceptProductId);
    if (taken.length > 0) {
      throw new ConflictError(
        'A barcode is already used by another product.',
        'conflict',
        taken.map((_, i) =>
          field(
            `barcodes`,
            'barcode_exists',
            `Barcode number ${i + 1} of the clashing ones is already in use.`,
          ),
        ),
      );
    }
  }

  private async assertCategoryNameFree(
    tx: TenantExecutor,
    name: string,
    parentId: string | null,
    exceptId?: string,
  ): Promise<void> {
    if (await this.repository.categoryNameTaken(tx, name, parentId, exceptId)) {
      throw new ConflictError('A category with this name already exists here.');
    }
  }

  private async existing(tx: TenantExecutor, id: string): Promise<ProductRecord> {
    const product = await this.repository.findProduct(tx, id);
    if (!product) throw new NotFoundError('The product was not found.');
    return product;
  }

  private async emit(
    tx: TenantExecutor,
    type: string,
    id: string,
    payload: object,
    actorId: string,
  ): Promise<void> {
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type,
      aggregate: { type: 'Product', id },
      payload,
      actor: { type: 'user', id: actorId },
    });
  }
}
