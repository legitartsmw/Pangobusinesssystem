import type { TaxKind } from '@sme/contracts';
import type { TenantExecutor } from '@sme/kernel';

export interface TaxRateRecord {
  id: string;
  code: string;
  name: string;
  kind: TaxKind;
  rateBps: number;
  status: 'active' | 'archived';
}
export interface TaxRuleRecord {
  id: string;
  taxClass: string | null;
  taxRateId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}
interface RateRow {
  id: string;
  code: string;
  name: string;
  kind: TaxKind;
  rate_bps: number;
  status: 'active' | 'archived';
}
interface RuleRow {
  id: string;
  tax_class: string | null;
  tax_rate_id: string;
  effective_from: string;
  effective_to: string | null;
}
const RATE = 'id, code, name, kind, rate_bps, status';
const RULE = `id, tax_class, tax_rate_id, to_char(effective_from, 'YYYY-MM-DD') AS effective_from,
  to_char(effective_to, 'YYYY-MM-DD') AS effective_to`;
const toRate = (r: RateRow): TaxRateRecord => ({
  id: r.id,
  code: r.code,
  name: r.name,
  kind: r.kind,
  rateBps: r.rate_bps,
  status: r.status,
});
const toRule = (r: RuleRow): TaxRuleRecord => ({
  id: r.id,
  taxClass: r.tax_class,
  taxRateId: r.tax_rate_id,
  effectiveFrom: r.effective_from,
  effectiveTo: r.effective_to,
});

/** Row-level security scopes every statement to the request's organisation. */
export class TaxRepository {
  async rates(tx: TenantExecutor): Promise<TaxRateRecord[]> {
    return (await tx.query<RateRow>(`SELECT ${RATE} FROM tax_rates ORDER BY code`)).rows.map(
      toRate,
    );
  }
  async findRate(tx: TenantExecutor, id: string): Promise<TaxRateRecord | undefined> {
    const r = (await tx.query<RateRow>(`SELECT ${RATE} FROM tax_rates WHERE id = $1`, [id]))
      .rows[0];
    return r && toRate(r);
  }
  async codeTaken(tx: TenantExecutor, code: string): Promise<boolean> {
    return (
      (await tx.query('SELECT 1 FROM tax_rates WHERE lower(code) = lower($1)', [code])).rowCount ===
      1
    );
  }
  async insertRate(tx: TenantExecutor, r: TaxRateRecord): Promise<void> {
    await tx.query(
      `INSERT INTO tax_rates (id, organization_id, code, name, kind, rate_bps)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [r.id, tx.tenant.organizationId, r.code, r.name, r.kind, r.rateBps],
    );
  }
  async renameRate(tx: TenantExecutor, id: string, name: string): Promise<void> {
    await tx.query('UPDATE tax_rates SET name = $2, updated_at = now() WHERE id = $1', [id, name]);
  }
  async archiveRate(tx: TenantExecutor, id: string): Promise<void> {
    await tx.query(`UPDATE tax_rates SET status = 'archived', updated_at = now() WHERE id = $1`, [
      id,
    ]);
  }
  /** Rules that still apply today or later. */
  async liveRuleCount(tx: TenantExecutor, rateId: string): Promise<number> {
    return Number(
      (
        await tx.query<{ n: string }>(
          `SELECT count(*) AS n FROM tax_rules
            WHERE tax_rate_id = $1 AND (effective_to IS NULL OR effective_to >= current_date)`,
          [rateId],
        )
      ).rows[0]?.n,
    );
  }

  async rules(tx: TenantExecutor): Promise<TaxRuleRecord[]> {
    return (
      await tx.query<RuleRow>(
        `SELECT ${RULE} FROM tax_rules ORDER BY coalesce(tax_class, ''), effective_from`,
      )
    ).rows.map(toRule);
  }
  async findRule(tx: TenantExecutor, id: string): Promise<TaxRuleRecord | undefined> {
    const r = (await tx.query<RuleRow>(`SELECT ${RULE} FROM tax_rules WHERE id = $1`, [id]))
      .rows[0];
    return r && toRule(r);
  }
  async insertRule(tx: TenantExecutor, r: TaxRuleRecord): Promise<void> {
    await tx.query(
      `INSERT INTO tax_rules (id, organization_id, tax_class, tax_rate_id, effective_from, effective_to)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [r.id, tx.tenant.organizationId, r.taxClass, r.taxRateId, r.effectiveFrom, r.effectiveTo],
    );
  }
  async endRule(tx: TenantExecutor, id: string, effectiveTo: string): Promise<void> {
    await tx.query('UPDATE tax_rules SET effective_to = $2 WHERE id = $1', [id, effectiveTo]);
  }
  async ruleFor(
    tx: TenantExecutor,
    taxClass: string | null,
    date: string,
  ): Promise<TaxRuleRecord | undefined> {
    const r = (
      await tx.query<RuleRow>(
        `SELECT ${RULE} FROM tax_rules
          WHERE coalesce(tax_class, '') = coalesce($1, '')
            AND effective_from <= $2::date AND (effective_to IS NULL OR effective_to >= $2::date)`,
        [taxClass, date],
      )
    ).rows[0];
    return r && toRule(r);
  }
}
