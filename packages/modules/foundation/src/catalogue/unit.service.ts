import { ConvertQuery, NewUnit, NewUnitConversion } from '@sme/contracts';
import type { UnitConversionDto, UnitDto } from '@sme/contracts';
import {
  BusinessRuleViolation,
  ConflictError,
  NotFoundError,
  ValidationError,
  parseOrThrow,
  uuidv7,
} from '@sme/kernel';
import type { TenantExecutor } from '@sme/kernel';
import type { AuditService } from '../audit/audit.service.js';
import type { IdentityService } from '../identity/identity.service.js';
import type { CatalogueRepository } from './catalogue.repository.js';
import { divideDecimal, multiplyDecimal } from './decimal.js';

/** Units every organisation starts with (the migration seeds the same set for existing ones). */
export const DEFAULT_UNITS = [
  ['piece', 'Piece'],
  ['kg', 'Kilogram'],
  ['g', 'Gram'],
  ['litre', 'Litre'],
  ['ml', 'Millilitre'],
  ['box', 'Box'],
  ['dozen', 'Dozen'],
  ['hour', 'Hour'],
] as const;
/** 1 <from> = <factor> <to> */
export const DEFAULT_CONVERSIONS = [
  ['dozen', 'piece', '12'],
  ['kg', 'g', '1000'],
  ['litre', 'ml', '1000'],
] as const;

export class UnitService {
  constructor(
    private readonly repository: CatalogueRepository,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
    private readonly newId: () => string = uuidv7,
  ) {}

  async list(tx: TenantExecutor, actorId: string): Promise<UnitDto[]> {
    await this.identity.requirePermission(tx, actorId, 'products.view');
    return this.repository.units(tx);
  }

  async create(tx: TenantExecutor, actorId: string, input: unknown): Promise<UnitDto> {
    const data = parseOrThrow(NewUnit, input);
    await this.identity.requirePermission(tx, actorId, 'products.manage');
    if (await this.repository.unitCodeTaken(tx, data.code))
      throw new ConflictError('A unit with this code already exists.');
    const unit = { id: this.newId(), ...data };
    await this.repository.insertUnit(tx, unit);
    await this.audit.record(tx, {
      entityType: 'unit',
      entityId: unit.id,
      action: 'created',
      after: data,
    });
    return unit;
  }

  async conversions(tx: TenantExecutor, actorId: string): Promise<UnitConversionDto[]> {
    await this.identity.requirePermission(tx, actorId, 'products.view');
    return this.repository.conversions(tx);
  }

  async addConversion(
    tx: TenantExecutor,
    actorId: string,
    input: unknown,
  ): Promise<UnitConversionDto> {
    const data = parseOrThrow(NewUnitConversion, input);
    await this.identity.requirePermission(tx, actorId, 'products.manage');
    if (data.fromUnitId === data.toUnitId) {
      throw new ValidationError('The units must differ.', [
        { path: 'toUnitId', code: 'same_unit', message: 'Choose two different units.' },
      ]);
    }
    for (const [path, id] of [
      ['fromUnitId', data.fromUnitId],
      ['toUnitId', data.toUnitId],
    ] as const) {
      if (!(await this.repository.findUnit(tx, id))) {
        throw new ValidationError('A unit was not found.', [
          { path, code: 'unit_not_found', message: 'Unknown unit.' },
        ]);
      }
    }
    if (await this.repository.conversionBetween(tx, data.fromUnitId, data.toUnitId)) {
      throw new ConflictError('A conversion between these units already exists.');
    }
    const conversion = { id: this.newId(), ...data };
    await this.repository.insertConversion(tx, conversion);
    await this.audit.record(tx, {
      entityType: 'unit',
      entityId: conversion.id,
      action: 'created',
      after: { conversion: `1 ${data.fromUnitId} = ${data.factor} ${data.toUnitId}` },
    });
    return conversion;
  }

  /**
   * Converts a quantity with exact decimal arithmetic. A stored conversion works both ways; the
   * reverse direction is a division rounded half up to 4 decimals. No chaining through a third unit.
   */
  async convert(
    tx: TenantExecutor,
    actorId: string,
    input: unknown,
  ): Promise<{ quantity: string }> {
    const q = parseOrThrow(ConvertQuery, input);
    await this.identity.requirePermission(tx, actorId, 'products.view');
    for (const id of [q.from, q.to]) {
      if (!(await this.repository.findUnit(tx, id)))
        throw new NotFoundError('The unit was not found.');
    }
    if (q.from === q.to) return { quantity: multiplyDecimal(q.quantity, '1') };
    const found = await this.repository.conversionBetween(tx, q.from, q.to);
    if (!found) {
      throw new BusinessRuleViolation('There is no conversion between these units.', [
        { path: '', code: 'no_conversion', message: 'There is no conversion between these units.' },
      ]);
    }
    return {
      quantity: found.inverse
        ? divideDecimal(q.quantity, found.record.factor)
        : multiplyDecimal(q.quantity, found.record.factor),
    };
  }

  /** Gives a new organisation the common units and conversions. No permission check: registration only. */
  async seedDefaults(tx: TenantExecutor): Promise<void> {
    const ids = new Map<string, string>();
    for (const [code, name] of DEFAULT_UNITS) {
      const id = this.newId();
      ids.set(code, id);
      await this.repository.insertUnit(tx, { id, code, name });
    }
    for (const [from, to, factor] of DEFAULT_CONVERSIONS) {
      await this.repository.insertConversion(tx, {
        id: this.newId(),
        fromUnitId: ids.get(from) as string,
        toUnitId: ids.get(to) as string,
        factor,
      });
    }
  }
}
