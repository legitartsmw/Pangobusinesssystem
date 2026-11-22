import type { TenantExecutor } from '@sme/kernel';

export interface SequenceRow {
  id: string;
  docType: string;
  prefix: string;
  template: string;
  padding: number;
  periodReset: 'never' | 'yearly' | 'monthly';
  branchScoped: boolean;
}

interface DbSequence {
  id: string;
  doc_type: string;
  prefix: string;
  template: string;
  padding: number;
  period_reset: SequenceRow['periodReset'];
  branch_scoped: boolean;
}
const toSequence = (r: DbSequence): SequenceRow => ({
  id: r.id,
  docType: r.doc_type,
  prefix: r.prefix,
  template: r.template,
  padding: r.padding,
  periodReset: r.period_reset,
  branchScoped: r.branch_scoped,
});
const SEQ_COLUMNS = 'id, doc_type, prefix, template, padding, period_reset, branch_scoped';

export class SettingsRepository {
  async settings(tx: TenantExecutor): Promise<Map<string, unknown>> {
    const rows = (
      await tx.query<{ key: string; value: unknown }>(
        'SELECT key, value FROM organization_settings',
      )
    ).rows;
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  async setSetting(
    tx: TenantExecutor,
    key: string,
    value: unknown,
    userId: string | null,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO organization_settings (organization_id, key, value, updated_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (organization_id, key) DO UPDATE SET value = $3, updated_at = now(), updated_by = $4`,
      [tx.tenant.organizationId, key, JSON.stringify(value), userId],
    );
  }

  async modules(tx: TenantExecutor): Promise<Map<string, boolean>> {
    const rows = (
      await tx.query<{ module: string; enabled: boolean }>(
        'SELECT module, enabled FROM organization_modules',
      )
    ).rows;
    return new Map(rows.map((r) => [r.module, r.enabled]));
  }

  async setModule(
    tx: TenantExecutor,
    module: string,
    enabled: boolean,
    userId: string | null,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO organization_modules (organization_id, module, enabled, updated_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (organization_id, module) DO UPDATE SET enabled = $3, updated_at = now(), updated_by = $4`,
      [tx.tenant.organizationId, module, enabled, userId],
    );
  }

  async sequences(tx: TenantExecutor): Promise<SequenceRow[]> {
    return (await tx.query<DbSequence>(`SELECT ${SEQ_COLUMNS} FROM document_sequences`)).rows.map(
      toSequence,
    );
  }

  async sequence(tx: TenantExecutor, docType: string): Promise<SequenceRow | undefined> {
    const row = (
      await tx.query<DbSequence>(
        `SELECT ${SEQ_COLUMNS} FROM document_sequences WHERE doc_type = $1`,
        [docType],
      )
    ).rows[0];
    return row && toSequence(row);
  }

  /** Creates the configuration if it does not exist yet; concurrent callers converge on one row. */
  async ensureSequence(
    tx: TenantExecutor,
    id: string,
    docType: string,
    c: Omit<SequenceRow, 'id' | 'docType'>,
  ): Promise<SequenceRow> {
    await tx.query(
      `INSERT INTO document_sequences (id, organization_id, doc_type, prefix, template, padding, period_reset, branch_scoped)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (organization_id, doc_type) DO NOTHING`,
      [
        id,
        tx.tenant.organizationId,
        docType,
        c.prefix,
        c.template,
        c.padding,
        c.periodReset,
        c.branchScoped,
      ],
    );
    return (await this.sequence(tx, docType)) as SequenceRow;
  }

  async updateSequence(
    tx: TenantExecutor,
    docType: string,
    c: Omit<SequenceRow, 'id' | 'docType'>,
  ): Promise<void> {
    await tx.query(
      `UPDATE document_sequences SET prefix = $2, template = $3, padding = $4, period_reset = $5,
              branch_scoped = $6, updated_at = now() WHERE doc_type = $1`,
      [docType, c.prefix, c.template, c.padding, c.periodReset, c.branchScoped],
    );
  }

  /** Takes the counter's row lock until the transaction ends, then returns the issued number. */
  async allocate(tx: TenantExecutor, sequenceId: string, key: string): Promise<number> {
    const row = (
      await tx.query<{ last_number: string }>(
        `INSERT INTO sequence_counters (organization_id, sequence_id, counter_key, last_number)
         VALUES ($1, $2, $3, 1)
         ON CONFLICT (sequence_id, counter_key) DO UPDATE SET last_number = sequence_counters.last_number + 1
         RETURNING last_number`,
        [tx.tenant.organizationId, sequenceId, key],
      )
    ).rows[0];
    return Number(row?.last_number);
  }

  async branchCode(tx: TenantExecutor, branchId: string): Promise<string | undefined> {
    return (await tx.query<{ code: string }>('SELECT code FROM branches WHERE id = $1', [branchId]))
      .rows[0]?.code;
  }
}
