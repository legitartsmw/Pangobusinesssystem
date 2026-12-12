import { NewFiscalYear, PeriodLookupQuery, ReopenPeriod } from '@sme/contracts';
import type { FiscalPeriodDto, FiscalYearDto } from '@sme/contracts';
import {
  BusinessRuleViolation,
  ConflictError,
  NotFoundError,
  parseOrThrow,
  uuidv7,
} from '@sme/kernel';
import type { OutboxWriter, TenantExecutor } from '@sme/kernel';
import type { AuditService, IdentityService } from '@sme/foundation';
import type { PeriodRecord, PeriodRepository, YearRecord } from './period.repository.js';

const rule = (message: string, path: string, code: string): BusinessRuleViolation =>
  new BusinessRuleViolation(message, [{ path, code, message }]);

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parse = (s: string) => new Date(`${s}T00:00:00Z`);
/** First day of the month `months` after the given first-of-month date. */
const addMonths = (start: string, months: number): Date => {
  const d = parse(start);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
};
const dayBefore = (d: Date) => new Date(d.getTime() - 86_400_000);
const dayAfter = (s: string) => iso(new Date(parse(s).getTime() + 86_400_000));
const validDate = (s: string) => iso(parse(s)) === s;

const toPeriodDto = (p: PeriodRecord): FiscalPeriodDto => ({ ...p });

export class PeriodService {
  constructor(
    private readonly repository: PeriodRepository,
    private readonly outbox: OutboxWriter,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
    private readonly newId: () => string = uuidv7,
  ) {}

  async years(tx: TenantExecutor, actorId: string): Promise<FiscalYearDto[]> {
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    const periods = await this.repository.periods(tx);
    return (await this.repository.years(tx)).map((y) => ({
      ...y,
      periods: periods.filter((p) => p.fiscalYearId === y.id).map(toPeriodDto),
    }));
  }

  /** The period a date falls in (any status), or all periods when no date is given. */
  async periods(tx: TenantExecutor, actorId: string, input: unknown): Promise<FiscalPeriodDto[]> {
    const query = parseOrThrow(PeriodLookupQuery, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    if (!query.date) return (await this.repository.periods(tx)).map(toPeriodDto);
    if (!validDate(query.date)) throw rule('That is not a real date.', 'date', 'invalid_date');
    const period = await this.repository.forDate(tx, query.date);
    return period ? [toPeriodDto(period)] : [];
  }

  /** Creates a year of twelve monthly periods, directly after the previous year (no gaps). */
  async createYear(tx: TenantExecutor, actorId: string, input: unknown): Promise<FiscalYearDto> {
    const data = parseOrThrow(NewFiscalYear, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.periods.manage');
    if (!validDate(data.startDate))
      throw rule('That is not a real date.', 'startDate', 'invalid_date');
    const latest = await this.repository.latestYear(tx);
    if (latest && data.startDate !== dayAfter(latest.endDate))
      throw rule(
        `The next fiscal year must start on ${dayAfter(latest.endDate)}.`,
        'startDate',
        'year_not_contiguous',
      );
    const end = dayBefore(addMonths(data.startDate, 12));
    const startYear = parse(data.startDate).getUTCFullYear();
    const startsInJanuary = data.startDate.slice(5, 7) === '01';
    const year: YearRecord = {
      id: this.newId(),
      name:
        data.name ??
        (startsInJanuary ? `FY${startYear}` : `FY${startYear}/${pad((startYear + 1) % 100)}`),
      startDate: data.startDate,
      endDate: iso(end),
    };
    try {
      await this.repository.insertYear(tx, year);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === '23P01' || code === '23505')
        throw new ConflictError('A fiscal year with this name or dates already exists.');
      throw e;
    }
    const periods: PeriodRecord[] = [];
    for (let i = 0; i < 12; i++) {
      const start = addMonths(data.startDate, i);
      const period: PeriodRecord = {
        id: this.newId(),
        fiscalYearId: year.id,
        periodNo: i + 1,
        name: `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}`,
        startDate: iso(start),
        endDate: iso(dayBefore(addMonths(data.startDate, i + 1))),
        status: 'open',
        closedAt: null,
      };
      await this.repository.insertPeriod(tx, period);
      periods.push(period);
    }
    await this.audit.record(tx, {
      entityType: 'fiscal_year',
      entityId: year.id,
      action: 'created',
      after: { name: year.name, startDate: year.startDate, endDate: year.endDate },
    });
    await this.emit(tx, actorId, 'FiscalYearCreated', year.id, 'FiscalYear', {
      fiscalYearId: year.id,
      name: year.name,
    });
    return { ...year, periods: periods.map(toPeriodDto) };
  }

  /** Periods close in order: nothing can be closed while an earlier period is still open. */
  async close(tx: TenantExecutor, actorId: string, id: string): Promise<FiscalPeriodDto> {
    await this.identity.requirePermission(tx, actorId, 'accounting.periods.manage');
    const period = await this.require(tx, id);
    if (period.status !== 'open') return toPeriodDto(period);
    const earlier = await this.repository.statusesAround(tx, period.startDate, 'before');
    if (earlier.includes('open'))
      throw rule('Close the earlier periods first.', 'id', 'earlier_period_open');
    return this.transition(tx, actorId, period, 'closed', 'PeriodClosed', 'closed');
  }

  /** Locking is permanent: a locked period can never be reopened. */
  async lock(tx: TenantExecutor, actorId: string, id: string): Promise<FiscalPeriodDto> {
    await this.identity.requirePermission(tx, actorId, 'accounting.periods.manage');
    const period = await this.require(tx, id);
    if (period.status === 'locked') return toPeriodDto(period);
    if (period.status !== 'closed')
      throw rule('Close the period before locking it.', 'id', 'period_not_closed');
    return this.transition(tx, actorId, period, 'locked', 'PeriodLocked', 'locked');
  }

  /** Needs its own permission and a reason; later periods must still be open. */
  async reopen(
    tx: TenantExecutor,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<FiscalPeriodDto> {
    const data = parseOrThrow(ReopenPeriod, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.periods.reopen');
    const period = await this.require(tx, id);
    if (period.status === 'open') return toPeriodDto(period);
    if (period.status === 'locked')
      throw rule('A locked period cannot be reopened.', 'id', 'period_locked');
    const later = await this.repository.statusesAround(tx, period.startDate, 'after');
    if (later.some((s) => s !== 'open'))
      throw rule('Reopen the later periods first.', 'id', 'later_period_closed');
    await this.repository.recordReopening(tx, this.newId(), id, actorId, data.reason);
    await this.repository.setStatus(tx, id, 'open', null);
    await this.audit.record(tx, {
      entityType: 'fiscal_period',
      entityId: id,
      action: 'reopened',
      before: { status: 'closed' },
      after: { status: 'open', reason: data.reason },
    });
    await this.emit(tx, actorId, 'PeriodReopened', id, 'FiscalPeriod', {
      periodId: id,
      name: period.name,
      reason: data.reason,
    });
    return toPeriodDto({ ...period, status: 'open', closedAt: null });
  }

  /**
   * The guard other modules call before posting: the open period containing `date`, or a
   * business-rule error naming why not. The database function `fiscal_period_for` is the same
   * rule enforced below the application.
   */
  async assertPostable(tx: TenantExecutor, date: string): Promise<FiscalPeriodDto> {
    const period = await this.repository.forDate(tx, date);
    if (!period) throw rule(`No fiscal period covers ${date}.`, 'date', 'no_fiscal_period');
    if (period.status !== 'open')
      throw rule(`The period ${period.name} is ${period.status}.`, 'date', 'period_not_open');
    return toPeriodDto(period);
  }

  private async transition(
    tx: TenantExecutor,
    actorId: string,
    period: PeriodRecord,
    status: 'closed' | 'locked',
    eventType: string,
    action: 'closed' | 'locked',
  ): Promise<FiscalPeriodDto> {
    await this.repository.setStatus(tx, period.id, status, actorId);
    await this.audit.record(tx, {
      entityType: 'fiscal_period',
      entityId: period.id,
      action,
      before: { status: period.status },
      after: { status },
    });
    await this.emit(tx, actorId, eventType, period.id, 'FiscalPeriod', {
      periodId: period.id,
      name: period.name,
    });
    return toPeriodDto((await this.repository.findForUpdate(tx, period.id)) as PeriodRecord);
  }

  private async require(tx: TenantExecutor, id: string): Promise<PeriodRecord> {
    const period = await this.repository.findForUpdate(tx, id);
    if (!period) throw new NotFoundError('The fiscal period was not found.');
    return period;
  }

  private async emit(
    tx: TenantExecutor,
    actorId: string,
    type: string,
    id: string,
    aggregateType: string,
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
