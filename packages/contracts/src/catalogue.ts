import { z } from 'zod';
import { MoneyDto } from './money.js';

// --- units ----------------------------------------------------------------------------------------
/** Quantities: up to 14 integer and 4 decimal digits, as a string (never a float). */
export const QuantityString = z
  .string()
  .regex(/^\d{1,14}(\.\d{1,4})?$/, 'Use a number with up to 4 decimals.');
/** Conversion factors: positive, up to 8 decimals. */
export const FactorString = z
  .string()
  .regex(/^\d{1,10}(\.\d{1,8})?$/, 'Use a number with up to 8 decimals.')
  .refine((v) => /[1-9]/.test(v), 'The factor must be greater than zero.');

export const NewUnit = z.strictObject({
  code: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_]{0,19}$/, 'Use lower-case letters, digits or _.'),
  name: z.string().trim().min(1).max(60),
});
export type NewUnit = z.infer<typeof NewUnit>;
export const UnitDto = z.object({ id: z.uuid(), code: z.string(), name: z.string() });
export type UnitDto = z.infer<typeof UnitDto>;

export const NewUnitConversion = z.strictObject({
  fromUnitId: z.uuid(),
  toUnitId: z.uuid(),
  /** 1 fromUnit = factor toUnit */
  factor: FactorString,
});
export type NewUnitConversion = z.infer<typeof NewUnitConversion>;
export const UnitConversionDto = z.object({
  id: z.uuid(),
  fromUnitId: z.uuid(),
  toUnitId: z.uuid(),
  factor: z.string(),
});
export type UnitConversionDto = z.infer<typeof UnitConversionDto>;
export const ConvertQuery = z.strictObject({
  from: z.uuid(),
  to: z.uuid(),
  quantity: QuantityString,
});
export type ConvertQuery = z.infer<typeof ConvertQuery>;

// --- categories -----------------------------------------------------------------------------------
export const NewCategory = z.strictObject({
  name: z.string().trim().min(1).max(80),
  parentId: z.uuid().nullable().default(null),
});
export type NewCategory = z.infer<typeof NewCategory>;
export const CategoryPatch = z
  .strictObject({ name: z.string().trim().min(1).max(80), parentId: z.uuid().nullable() })
  .partial()
  .refine((p) => Object.keys(p).length > 0, 'Send at least one field to change.');
export type CategoryPatch = z.infer<typeof CategoryPatch>;
export interface CategoryNode {
  id: string;
  name: string;
  parentId: string | null;
  children: CategoryNode[];
}

// --- products -------------------------------------------------------------------------------------
const Sku = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9._-]{0,39}$/, 'Use letters, digits, . _ or -, up to 40 characters.');
const Barcode = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._-]{1,64}$/, 'Use letters, digits, . _ or -.');
const Barcodes = z.array(Barcode).max(10);

export const NewProduct = z.strictObject({
  sku: Sku,
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).default(''),
  kind: z.enum(['good', 'service']),
  categoryId: z.uuid().nullable().default(null),
  baseUnitId: z.uuid(),
  trackStock: z.boolean().default(false),
  trackBatch: z.boolean().default(false),
  trackExpiry: z.boolean().default(false),
  taxClass: z.string().trim().min(1).max(40).nullable().default(null),
  defaultSalePrice: MoneyDto.nullable().default(null),
  defaultCost: MoneyDto.nullable().default(null),
  barcodes: Barcodes.default([]),
});
export type NewProduct = z.infer<typeof NewProduct>;

export const ProductPatch = z
  .strictObject({
    sku: Sku,
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000),
    categoryId: z.uuid().nullable(),
    baseUnitId: z.uuid(),
    trackStock: z.boolean(),
    trackBatch: z.boolean(),
    trackExpiry: z.boolean(),
    taxClass: z.string().trim().min(1).max(40).nullable(),
    defaultSalePrice: MoneyDto.nullable(),
    defaultCost: MoneyDto.nullable(),
    barcodes: Barcodes,
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0, 'Send at least one field to change.');
export type ProductPatch = z.infer<typeof ProductPatch>;

export const ProductQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  kind: z.enum(['good', 'service']).optional(),
  categoryId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  after: z.uuid().optional(),
});
export type ProductQuery = z.infer<typeof ProductQuery>;

export const BarcodeQuery = z.strictObject({ barcode: Barcode });

export const ProductDto = z.object({
  id: z.uuid(),
  sku: z.string(),
  name: z.string(),
  description: z.string(),
  kind: z.enum(['good', 'service']),
  categoryId: z.uuid().nullable(),
  baseUnitId: z.uuid(),
  trackStock: z.boolean(),
  trackBatch: z.boolean(),
  trackExpiry: z.boolean(),
  taxClass: z.string().nullable(),
  defaultSalePrice: MoneyDto.nullable(),
  defaultCost: MoneyDto.nullable(),
  barcodes: z.array(z.string()),
  status: z.enum(['active', 'archived']),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProductDto = z.infer<typeof ProductDto>;

export const ProductCreatedPayload = z.object({ productId: z.uuid(), sku: z.string() });
export type ProductCreatedPayload = z.infer<typeof ProductCreatedPayload>;
export const ProductUpdatedPayload = z.object({
  productId: z.uuid(),
  changed: z.array(z.string()),
});
export type ProductUpdatedPayload = z.infer<typeof ProductUpdatedPayload>;
export const ProductArchivedPayload = z.object({ productId: z.uuid() });
export type ProductArchivedPayload = z.infer<typeof ProductArchivedPayload>;
