import type { JournalQuery } from '@sme/contracts';
import type { TenantExecutor } from '@sme/kernel';

export type JournalOrigin = 'user' | 'automation' | 'import' | 'ai_approved';
export interface LineRecord {
  lineNo: number;
  accountId: string;
  debit: string;
  credit: string;
  branchId: string | null;
  partyId: string | null;
  memo: string | null;
}
export interface EntryRecord {
  id: string;
  entryNo: string;
  date: string;
  currency: string;
  description: string;
  sourceType: string;
  sourceId: string;
  purpose: string;
  reversalOf: string | null;
  reversalReason: string | null;
  reversedBy: string | null;
  origin: JournalOrigin;
  createdBy: string | null;
  postedAt: string;
  lines: LineRecord[];
}
export type EntryWrite = Omit<EntryRecord, 'reversedBy' | 'postedAt' | 'lines'> & {
  requestId: string | null;
};
export interface BalanceRow {
  accountId: string;
  code: string;
  name: string;
  type: string;
  debit: string;
  credit: string;
}

interface EntryRow {
  id: string;
  entry_no: string;
  entry_date: string;
  currency: string;
  description: string;
  source_type: string;
  source_id: string;
  purpose: string;
  reversal_of: string | null;
  reversal_reason: string | null;
  reversed_by: string | null;
  origin: JournalOrigin;
  created_by: string | null;
  posted_at: Date;
}
const ENTRY_COLUMNS = `e.id, e.entry_no, to_char(e.entry_date, 'YYYY-MM-DD') AS entry_date, e.currency,
  e.description, e.source_type, e.source_id, e.purpose, e.reversal_of, e.reversal_reason,
  (SELECT r.id FROM journal_entries r WHERE r.reversal_of = e.id) AS reversed_by,
  e.origin, e.created_by, e.posted_at`;
const toEntry = (r: EntryRow, lines: LineRecord[]): EntryRecord => ({
  id: r.id,
  entryNo: r.entry_no,
  date: r.entry_date,
  currency: r.currency.trim(),
  description: r.description,
  sourceType: r.source_type,
  sourceId: r.source_id,
  purpose: r.purpose,
  reversalOf: r.reversal_of,
  reversalReason: r.reversal_reason,
  reversedBy: r.reversed_by,
  origin: r.origin,
  createdBy: r.created_by,
  postedAt: r.posted_at.toISOString(),
  lines,
});

interface LineRow {
  entry_id: string;
  line_no: number;
  account_id: string;
  debit: string;
  credit: string;
  branch_id: string | null;
  party_id: string | null;
  memo: string | null;
}
const toLine = (r: LineRow): LineRecord => ({
  lineNo: r.line_no,
  accountId: r.account_id,
  debit: r.debit,
  credit: r.credit,
  branchId: r.branch_id,
  partyId: r.party_id,
  memo: r.memo,
});

/** Append-only: there is deliberately no update or delete here (and none in the database). */
export class JournalRepository {
  async orgCurrency(tx: TenantExecutor): Promise<string> {
    return (
      await tx.query<{ c: string }>(
        'SELECT functional_currency AS c FROM organizations WHERE id = $1',
        [tx.tenant.organizationId],
      )
    ).rows[0]?.c as string;
  }

  /** Serialises concurrent attempts at the same key for the rest of the transaction. */
  async lock(tx: TenantExecutor, ...parts: string[]): Promise<void> {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      [tx.tenant.organizationId, ...parts].join('|'),
    ]);
  }

  async insertEntry(tx: TenantExecutor, e: EntryWrite): Promise<void> {
    await tx.query(
      `INSERT INTO journal_entries (id, organization_id, entry_no, entry_date, currency, description,
         source_type, source_id, purpose, reversal_of, reversal_reason, origin, created_by, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        e.id,
        tx.tenant.organizationId,
        e.entryNo,
        e.date,
        e.currency,
        e.description,
        e.sourceType,
        e.sourceId,
        e.purpose,
        e.reversalOf,
        e.reversalReason,
        e.origin,
        e.createdBy,
        e.requestId,
      ],
    );
  }

  async insertLine(
    tx: TenantExecutor,
    id: string,
    entryId: string,
    line: LineRecord,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO journal_lines (id, organization_id, entry_id, line_no, account_id, debit, credit,
         branch_id, party_id, memo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        tx.tenant.organizationId,
        entryId,
        line.lineNo,
        line.accountId,
        line.debit,
        line.credit,
        line.branchId,
        line.partyId,
        line.memo,
      ],
    );
  }

  private async withLines(tx: TenantExecutor, rows: EntryRow[]): Promise<EntryRecord[]> {
    if (rows.length === 0) return [];
    const lines = (
      await tx.query<LineRow>(
        `SELECT entry_id, line_no, account_id, debit::text, credit::text, branch_id, party_id, memo
           FROM journal_lines WHERE entry_id = ANY($1::uuid[]) ORDER BY entry_id, line_no`,
        [rows.map((r) => r.id)],
      )
    ).rows;
    return rows.map((r) => toEntry(r, lines.filter((l) => l.entry_id === r.id).map(toLine)));
  }

  async find(tx: TenantExecutor, id: string): Promise<EntryRecord | undefined> {
    const rows = (
      await tx.query<EntryRow>(`SELECT ${ENTRY_COLUMNS} FROM journal_entries e WHERE e.id = $1`, [
        id,
      ])
    ).rows;
    return (await this.withLines(tx, rows))[0];
  }

  async findBySource(
    tx: TenantExecutor,
    sourceType: string,
    sourceId: string,
    purpose: string,
  ): Promise<EntryRecord | undefined> {
    const rows = (
      await tx.query<EntryRow>(
        `SELECT ${ENTRY_COLUMNS} FROM journal_entries e
          WHERE e.source_type = $1 AND e.source_id = $2 AND e.purpose = $3 AND e.reversal_of IS NULL`,
        [sourceType, sourceId, purpose],
      )
    ).rows;
    return (await this.withLines(tx, rows))[0];
  }

  async findReversalOf(tx: TenantExecutor, id: string): Promise<EntryRecord | undefined> {
    const rows = (
      await tx.query<EntryRow>(
        `SELECT ${ENTRY_COLUMNS} FROM journal_entries e WHERE e.reversal_of = $1`,
        [id],
      )
    ).rows;
    return (await this.withLines(tx, rows))[0];
  }

  /** Newest first; `after` is the id of the last entry already seen (ids are time-ordered). */
  async list(tx: TenantExecutor, q: JournalQuery): Promise<EntryRecord[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.from) where.push(`e.entry_date >= $${params.push(q.from)}::date`);
    if (q.to) where.push(`e.entry_date <= $${params.push(q.to)}::date`);
    if (q.sourceType) where.push(`e.source_type = $${params.push(q.sourceType)}`);
    if (q.sourceId) where.push(`e.source_id = $${params.push(q.sourceId)}`);
    if (q.after) where.push(`e.id < $${params.push(q.after)}`);
    if (q.accountId)
      where.push(
        `EXISTS (SELECT 1 FROM journal_lines l WHERE l.entry_id = e.id AND l.account_id = $${params.push(q.accountId)})`,
      );
    params.push(q.limit);
    const rows = (
      await tx.query<EntryRow>(
        `SELECT ${ENTRY_COLUMNS} FROM journal_entries e
          ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY e.id DESC LIMIT $${params.length}`,
        params,
      )
    ).rows;
    return this.withLines(tx, rows);
  }

  async balances(tx: TenantExecutor, asOf: string | null): Promise<BalanceRow[]> {
    return (
      await tx.query<BalanceRow>(
        `SELECT a.id AS "accountId", a.code, a.name, a.type,
                COALESCE(sum(l.debit), 0)::text AS debit, COALESCE(sum(l.credit), 0)::text AS credit
           FROM journal_lines l
           JOIN journal_entries e ON e.id = l.entry_id
           JOIN accounts a ON a.id = l.account_id
          WHERE ($1::date IS NULL OR e.entry_date <= $1::date)
          GROUP BY a.id, a.code, a.name, a.type ORDER BY a.code`,
        [asOf],
      )
    ).rows;
  }
}
