import { EndTaxRule, NewTaxRate, NewTaxRule, TaxCalcRequest, TaxRatePatch } from '@sme/contracts';
import type { TaxCalcResult, TaxLineResult, TaxRateDto, TaxRuleDto } from '@sme/contracts';
import {
  BusinessRuleViolation,
  ConflictError,
  NotFoundError,
  parseOrThrow,
  uuidv7,
} from '@sme/kernel';
import type { OutboxWriter, TenantExecutor } from '@sme/kernel';
import type { AuditService, IdentityService } from '@sme/foundation';
import { taxForLine } from './tax-calculator.js';
import type { TaxRateRecord, TaxRepository, TaxRuleRecord } from './tax.repository.js';

const rule = (message: string, path: string, code: string): BusinessRuleViolation =>
  new BusinessRuleViolation(message, [{ path, code, message }]);
const dbCode = (e: unknown): string | undefined => (e as { code?: string }).code;

export interface ResolvedTax {
  taxRateId: string | null;
  taxRateCode: string | null;
  kind: TaxRateRecord['kind'] | null;
  rateBps: number;
}
const UNTAXED: ResolvedTax = { taxRateId: null, taxRateCode: null, kind: null, rateBps: 0 };

export class TaxService {
  constructor(
    private readonly repository: TaxRepository,
    private readonly outbox: OutboxWriter,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
    private readonly newId: () => string = uuidv7,
  ) {}

  // --- rates -----------------------------------------------------------------------------------

  async rates(tx: TenantExecutor, actorId: string): Promise<TaxRateDto[]> {
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    return (await this.repository.rates(tx)).map((r) => ({ ...r }));
  }

  async createRate(tx: TenantExecutor, actorId: string, input: unknown): Promise<TaxRateDto> {
    const data = parseOrThrow(NewTaxRate, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.tax.manage');
    if (await this.repository.codeTaken(tx, data.code))
      throw new ConflictError('A tax rate with this code already exists.');
    const record: TaxRateRecord = { id: this.newId(), ...data, status: 'active' };
    await this.repository.insertRate(tx, record);
    await this.audit.record(tx, {
      entityType: 'tax_rate',
      entityId: record.id,
      action: 'created',
      after: data,
    });
    await this.emit(tx, actorId, 'TaxRateCreated', 'TaxRate', record.id, {
      taxRateId: record.id,
      code: record.code,
      rateBps: record.rateBps,
    });
    return { ...record };
  }

  /** Only the name changes: the code, kind and rate are frozen so history stays true. */
  async renameRate(
    tx: TenantExecutor,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<TaxRateDto> {
    const patch = parseOrThrow(TaxRatePatch, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.tax.manage');
    const before = await this.requireRate(tx, id);
    if (before.name !== patch.name) {
      await this.repository.renameRate(tx, id, patch.name);
      await this.audit.record(tx, {
        entityType: 'tax_rate',
        entityId: id,
        action: 'updated',
        before: { name: before.name },
        after: { name: patch.name },
      });
    }
    return { ...before, name: patch.name };
  }

  async archiveRate(tx: TenantExecutor, actorId: string, id: string): Promise<TaxRateDto> {
    await this.identity.requirePermission(tx, actorId, 'accounting.tax.manage');
    const rate = await this.requireRate(tx, id);
    if (rate.status === 'archived') return { ...rate };
    if ((await this.repository.liveRuleCount(tx, id)) > 0)
      throw rule('End the rules that use this rate first.', 'id', 'has_live_rules');
    await this.repository.archiveRate(tx, id);
    await this.audit.record(tx, {
      entityType: 'tax_rate',
      entityId: id,
      action: 'archived',
      before: { status: 'active' },
      after: { status: 'archived' },
    });
    await this.emit(tx, actorId, 'TaxRateArchived', 'TaxRate', id, { taxRateId: id });
    return { ...rate, status: 'archived' };
  }

  // --- rules -----------------------------------------------------------------------------------

  async rules(tx: TenantExecutor, actorId: string): Promise<TaxRuleDto[]> {
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    return (await this.repository.rules(tx)).map((r) => ({ ...r }));
  }

  async createRule(tx: TenantExecutor, actorId: string, input: unknown): Promise<TaxRuleDto> {
    const data = parseOrThrow(NewTaxRule, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.tax.manage');
    const rate = await this.requireRate(tx, data.taxRateId, 'taxRateId');
    if (rate.status !== 'active')
      throw rule('The tax rate is archived.', 'taxRateId', 'rate_archived');
    const record: TaxRuleRecord = { id: this.newId(), ...data };
    await this.writeRule(() => this.repository.insertRule(tx, record));
    await this.audit.record(tx, {
      entityType: 'tax_rule',
      entityId: record.id,
      action: 'created',
      after: data,
    });
    await this.emit(tx, actorId, 'TaxRuleCreated', 'TaxRule', record.id, {
      taxRuleId: record.id,
      taxClass: record.taxClass,
      taxRateId: record.taxRateId,
    });
    return { ...record };
  }

  /** A rule is never deleted: it is ended, so what applied on a past date stays answerable. */
  async endRule(
    tx: TenantExecutor,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<TaxRuleDto> {
    const data = parseOrThrow(EndTaxRule, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.tax.manage');
    const before = await this.repository.findRule(tx, id);
    if (!before) throw new NotFoundError('Tax rule not found.');
    if (data.effectiveTo < before.effectiveFrom)
      throw rule('The end date cannot be before the start date.', 'effectiveTo', 'bad_range');
    if (before.effectiveTo !== null && data.effectiveTo > before.effectiveTo)
      throw rule('A rule can be shortened, not extended.', 'effectiveTo', 'cannot_extend');
    if (before.effectiveTo !== data.effectiveTo) {
      await this.repository.endRule(tx, id, data.effectiveTo);
      await this.audit.record(tx, {
        entityType: 'tax_rule',
        entityId: id,
        action: 'updated',
        before: { effectiveTo: before.effectiveTo },
        after: { effectiveTo: data.effectiveTo },
      });
    }
    return { ...before, effectiveTo: data.effectiveTo };
  }

  // --- resolution and calculation ---------------------------------------------------------------

  /**
   * The rate that applies to a tax class on a date. A class without a rule of its own uses the
   * default rule. With no default either, an unclassed product is untaxed (the organisation has
   * not set tax up), but a classed one fails loudly: that is a configuration mistake.
   */
  async resolve(tx: TenantExecutor, taxClass: string | null, date: string): Promise<ResolvedTax> {
    const found =
      (taxClass === null ? undefined : await this.repository.ruleFor(tx, taxClass, date)) ??
      (await this.repository.ruleFor(tx, null, date));
    if (!found) {
      if (taxClass === null) return UNTAXED;
      throw rule(
        `No tax rule applies to class "${taxClass}" on ${date}.`,
        'taxClass',
        'tax_rule_missing',
      );
    }
    const rate = await this.requireRate(tx, found.taxRateId);
    return { taxRateId: rate.id, taxRateCode: rate.code, kind: rate.kind, rateBps: rate.rateBps };
  }

  async calculate(tx: TenantExecutor, actorId: string, input: unknown): Promise<TaxCalcResult> {
    const req = parseOrThrow(TaxCalcRequest, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    return this.calculateLines(tx, req);
  }

  /** For sales, purchases and POS: resolve each line, round once per line, total the rounded lines. */
  async calculateLines(tx: TenantExecutor, req: TaxCalcRequest): Promise<TaxCalcResult> {
    const cache = new Map<string, ResolvedTax>();
    const lines: TaxLineResult[] = [];
    const groups = new Map<
      string,
      { taxRateId: string | null; taxRateCode: string | null; net: bigint; tax: bigint }
    >();
    let net = 0n;
    let tax = 0n;
    for (const line of req.lines) {
      const key = line.taxClass ?? '\u0000';
      let resolved = cache.get(key);
      if (!resolved) {
        resolved = await this.resolve(tx, line.taxClass, req.date);
        cache.set(key, resolved);
      }
      const t = taxForLine(BigInt(line.amount), resolved.rateBps, line.pricing);
      lines.push({
        taxRateId: resolved.taxRateId,
        taxRateCode: resolved.taxRateCode,
        kind: resolved.kind,
        rateBps: resolved.rateBps,
        net: String(t.net),
        tax: String(t.tax),
        gross: String(t.gross),
      });
      const g = groups.get(resolved.taxRateId ?? '') ?? {
        taxRateId: resolved.taxRateId,
        taxRateCode: resolved.taxRateCode,
        net: 0n,
        tax: 0n,
      };
      g.net += t.net;
      g.tax += t.tax;
      groups.set(resolved.taxRateId ?? '', g);
      net += t.net;
      tax += t.tax;
    }
    return {
      lines,
      byRate: [...groups.values()].map((g) => ({
        taxRateId: g.taxRateId,
        taxRateCode: g.taxRateCode,
        net: String(g.net),
        tax: String(g.tax),
      })),
      totals: { net: String(net), tax: String(tax), gross: String(net + tax) },
    };
  }

  // --- internals -------------------------------------------------------------------------------

  private async writeRule(write: () => Promise<void>): Promise<void> {
    try {
      await write();
    } catch (e) {
      if (dbCode(e) === '23P01')
        throw new ConflictError('Another rule for this tax class overlaps these dates.');
      throw e;
    }
  }

  private async requireRate(tx: TenantExecutor, id: string, path = 'id'): Promise<TaxRateRecord> {
    const r = await this.repository.findRate(tx, id);
    if (!r) {
      if (path === 'id') throw new NotFoundError('Tax rate not found.');
      throw rule('Tax rate not found.', path, 'not_found');
    }
    return r;
  }

  private async emit(
    tx: TenantExecutor,
    actorId: string,
    type: string,
    aggregateType: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type,
      aggregate: { type: aggregateType, id },
      payload,
      actor: { type: 'user', id: actorId },
    });
  }
}
