import type { TenantExecutor } from '@sme/kernel';

export type PeriodStatus = 'open' | 'closed' | 'locked';
export interface PeriodRecord {
  id: string;
  fiscalYearId: string;
  periodNo: number;
  name: string;
  startDate: string;
  endDate: string;
  status: PeriodStatus;
  closedAt: string | null;
}
export interface YearRecord {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
}

interface PeriodRow {
  id: string;
  fiscal_year_id: string;
  period_no: number;
  name: string;
  start_date: string;
  end_date: string;
  status: PeriodStatus;
  closed_at: Date | null;
}
const PERIOD_COLUMNS = `id, fiscal_year_id, period_no, name, to_char(start_date, 'YYYY-MM-DD') AS start_date,
  to_char(end_date, 'YYYY-MM-DD') AS end_date, status, closed_at`;
const toPeriod = (r: PeriodRow): PeriodRecord => ({
  id: r.id,
  fiscalYearId: r.fiscal_year_id,
  periodNo: r.period_no,
  name: r.name,
  startDate: r.start_date,
  endDate: r.end_date,
  status: r.status,
  closedAt: r.closed_at ? r.closed_at.toISOString() : null,
});
const YEAR_COLUMNS = `id, name, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date`;
interface YearRow {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
}
const toYear = (r: YearRow): YearRecord => ({
  id: r.id,
  name: r.name,
  startDate: r.start_date,
  endDate: r.end_date,
});

export class PeriodRepository {
  async years(tx: TenantExecutor): Promise<YearRecord[]> {
    return (
      await tx.query<YearRow>(`SELECT ${YEAR_COLUMNS} FROM fiscal_years ORDER BY start_date`)
    ).rows.map(toYear);
  }

  async latestYear(tx: TenantExecutor): Promise<YearRecord | undefined> {
    const row = (
      await tx.query<YearRow>(
        `SELECT ${YEAR_COLUMNS} FROM fiscal_years ORDER BY start_date DESC LIMIT 1`,
      )
    ).rows[0];
    return row && toYear(row);
  }

  async insertYear(tx: TenantExecutor, y: YearRecord): Promise<void> {
    await tx.query(
      `INSERT INTO fiscal_years (id, organization_id, name, start_date, end_date)
       VALUES ($1, $2, $3, $4, $5)`,
      [y.id, tx.tenant.organizationId, y.name, y.startDate, y.endDate],
    );
  }

  async insertPeriod(tx: TenantExecutor, p: PeriodRecord): Promise<void> {
    await tx.query(
      `INSERT INTO fiscal_periods (id, organization_id, fiscal_year_id, period_no, name, start_date, end_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [p.id, tx.tenant.organizationId, p.fiscalYearId, p.periodNo, p.name, p.startDate, p.endDate],
    );
  }

  async periods(tx: TenantExecutor): Promise<PeriodRecord[]> {
    return (
      await tx.query<PeriodRow>(`SELECT ${PERIOD_COLUMNS} FROM fiscal_periods ORDER BY start_date`)
    ).rows.map(toPeriod);
  }

  /** Locks the row so two people closing or reopening the same period are serialised. */
  async findForUpdate(tx: TenantExecutor, id: string): Promise<PeriodRecord | undefined> {
    const row = (
      await tx.query<PeriodRow>(
        `SELECT ${PERIOD_COLUMNS} FROM fiscal_periods WHERE id = $1 FOR UPDATE`,
        [id],
      )
    ).rows[0];
    return row && toPeriod(row);
  }

  async forDate(tx: TenantExecutor, date: string): Promise<PeriodRecord | undefined> {
    const row = (
      await tx.query<PeriodRow>(
        `SELECT ${PERIOD_COLUMNS} FROM fiscal_periods WHERE $1::date BETWEEN start_date AND end_date`,
        [date],
      )
    ).rows[0];
    return row && toPeriod(row);
  }

  /** Statuses of every period that starts before (or after) the given one. */
  async statusesAround(
    tx: TenantExecutor,
    startDate: string,
    side: 'before' | 'after',
  ): Promise<PeriodStatus[]> {
    const op = side === 'before' ? '<' : '>';
    return (
      await tx.query<{ status: PeriodStatus }>(
        `SELECT status FROM fiscal_periods WHERE start_date ${op} $1::date`,
        [startDate],
      )
    ).rows.map((r) => r.status);
  }

  async setStatus(
    tx: TenantExecutor,
    id: string,
    status: PeriodStatus,
    actorId: string | null,
  ): Promise<void> {
    await tx.query(
      `UPDATE fiscal_periods
          SET status = $2, closed_at = CASE WHEN $2 = 'open' THEN NULL ELSE COALESCE(closed_at, now()) END,
              closed_by = CASE WHEN $2 = 'open' THEN NULL ELSE COALESCE(closed_by, $3::uuid) END,
              updated_at = now()
        WHERE id = $1`,
      [id, status, actorId],
    );
  }

  async recordReopening(
    tx: TenantExecutor,
    id: string,
    periodId: string,
    actorId: string,
    reason: string,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO period_reopenings (id, organization_id, period_id, reopened_by, reason)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, tx.tenant.organizationId, periodId, actorId, reason],
    );
  }
}
