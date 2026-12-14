import { JournalQuery, NewJournalEntry, ReverseEntry, TrialBalanceQuery } from '@sme/contracts';
import type { AccountRole, JournalEntryDto, TrialBalanceDto } from '@sme/contracts';
import {
  BusinessRuleViolation,
  ConflictError,
  NotFoundError,
  parseOrThrow,
  uuidv7,
} from '@sme/kernel';
import type { OutboxWriter, TenantExecutor } from '@sme/kernel';
import type { AuditService, IdentityService, SettingsService } from '@sme/foundation';
import type { AccountRepository } from './account.repository.js';
import type { AccountService } from './account.service.js';
import type {
  EntryRecord,
  JournalOrigin,
  JournalRepository,
  LineRecord,
} from './journal.repository.js';
import type { PeriodService } from './period.service.js';

const rule = (message: string, path: string, code: string): BusinessRuleViolation =>
  new BusinessRuleViolation(message, [{ path, code, message }]);
const NAME = /^[a-z][a-z0-9_.]{1,59}$/;
const AMOUNT = /^\d{1,18}$/;

/** One side of a posting. A module names an account role; a person picks an account. */
export interface PostingLine {
  account:
    { id: string } | { role: AccountRole; branchId?: string | null; categoryId?: string | null };
  debit?: string;
  credit?: string;
  branchId?: string | null;
  partyId?: string | null;
  memo?: string | null;
}
export interface PostingRequest {
  date: string;
  description: string;
  /** The business action behind the entry, e.g. `sale` plus the sale's id. */
  sourceType: string;
  sourceId: string;
  /** What this entry is for within the source, e.g. `revenue` or `cogs`. */
  purpose: string;
  origin: JournalOrigin;
  actorId: string | null;
  lines: PostingLine[];
}
export interface PostingResult {
  entry: JournalEntryDto;
  /** True when this source and purpose had already been posted and nothing new was written. */
  replayed: boolean;
}

export const toEntryDto = (e: EntryRecord): JournalEntryDto => ({
  id: e.id,
  entryNo: e.entryNo,
  date: e.date,
  currency: e.currency,
  description: e.description,
  sourceType: e.sourceType,
  sourceId: e.sourceId,
  purpose: e.purpose,
  reversalOf: e.reversalOf,
  reversalReason: e.reversalReason,
  reversedBy: e.reversedBy,
  origin: e.origin,
  createdBy: e.createdBy,
  postedAt: e.postedAt,
  totalDebit: e.lines.reduce((sum, l) => sum + BigInt(l.debit), 0n).toString(),
  lines: e.lines,
});

const fingerprint = (date: string, lines: LineRecord[]): string =>
  JSON.stringify([
    date,
    lines
      .map((l) => [l.accountId, l.debit, l.credit, l.branchId, l.partyId])
      .map((x) => x.join('/'))
      .sort(),
  ]);

export class JournalService {
  constructor(
    private readonly repository: JournalRepository,
    private readonly accountRepository: AccountRepository,
    private readonly accounts: AccountService,
    private readonly periods: PeriodService,
    private readonly settings: SettingsService,
    private readonly outbox: OutboxWriter,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
    private readonly newId: () => string = uuidv7,
  ) {}

  // --- reading ---------------------------------------------------------------------------------

  async list(tx: TenantExecutor, actorId: string, input: unknown): Promise<JournalEntryDto[]> {
    const query = parseOrThrow(JournalQuery, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    return (await this.repository.list(tx, query)).map(toEntryDto);
  }

  async get(tx: TenantExecutor, actorId: string, id: string): Promise<JournalEntryDto> {
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    const entry = await this.repository.find(tx, id);
    if (!entry) throw new NotFoundError('The journal entry was not found.');
    return toEntryDto(entry);
  }

  async trialBalance(
    tx: TenantExecutor,
    actorId: string,
    input: unknown,
  ): Promise<TrialBalanceDto> {
    const query = parseOrThrow(TrialBalanceQuery, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    const rows = await this.repository.balances(tx, query.asOf ?? null);
    const total = (side: 'debit' | 'credit') =>
      rows.reduce((sum, r) => sum + BigInt(r[side]), 0n).toString();
    return {
      asOf: query.asOf ?? null,
      currency: await this.repository.orgCurrency(tx),
      rows,
      totalDebit: total('debit'),
      totalCredit: total('credit'),
    };
  }

  // --- posting ---------------------------------------------------------------------------------

  /** A person's own entry. Needs `accounting.post`; always lands in an open period. */
  async postManual(tx: TenantExecutor, actorId: string, input: unknown): Promise<JournalEntryDto> {
    const data = parseOrThrow(NewJournalEntry, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.post');
    const result = await this.post(tx, {
      date: data.date,
      description: data.description,
      sourceType: 'manual',
      sourceId: this.newId(),
      purpose: 'manual',
      origin: 'user',
      actorId,
      lines: data.lines.map((l) => ({
        account: { id: l.accountId },
        debit: l.debit,
        credit: l.credit,
        branchId: l.branchId,
        partyId: l.partyId,
        memo: l.memo,
      })),
    });
    await this.audit.record(tx, {
      entityType: 'journal_entry',
      entityId: result.entry.id,
      action: 'posted',
      after: { entryNo: result.entry.entryNo, date: data.date, total: result.entry.totalDebit },
    });
    return result.entry;
  }

  /**
   * For business modules (sales, purchasing, payroll...): post one balanced entry for a source and
   * purpose. Safe to retry: the same source and purpose posts once, and a retry with the same
   * content returns the original; different content for the same key is a conflict, not a
   * second entry. No permission check: the calling module has already authorised the action.
   */
  async post(tx: TenantExecutor, request: PostingRequest): Promise<PostingResult> {
    if (!NAME.test(request.sourceType))
      throw rule('The source type is not valid.', 'sourceType', 'invalid_source_type');
    if (!NAME.test(request.purpose))
      throw rule('The purpose is not valid.', 'purpose', 'invalid_purpose');
    const lines = await this.resolveLines(tx, request.lines, true);
    await this.repository.lock(tx, request.sourceType, request.sourceId, request.purpose);
    const existing = await this.repository.findBySource(
      tx,
      request.sourceType,
      request.sourceId,
      request.purpose,
    );
    if (existing) {
      if (fingerprint(existing.date, existing.lines) !== fingerprint(request.date, lines))
        throw new ConflictError(
          'This source has already posted a different entry for this purpose.',
        );
      return { entry: toEntryDto(existing), replayed: true };
    }
    await this.periods.assertPostable(tx, request.date);
    const entry = await this.write(tx, {
      date: request.date,
      description: request.description,
      sourceType: request.sourceType,
      sourceId: request.sourceId,
      purpose: request.purpose,
      reversalOf: null,
      reversalReason: null,
      origin: request.origin,
      actorId: request.actorId,
      lines,
    });
    await this.emit(tx, request.actorId, 'JournalPosted', entry.id, {
      entryId: entry.id,
      sourceType: entry.sourceType,
      sourceId: entry.sourceId,
      purpose: entry.purpose,
    });
    return { entry: toEntryDto(entry), replayed: false };
  }

  /**
   * Undoes an entry by posting its mirror image; the original is never touched. An entry can be
   * reversed once (a second request returns the first reversal) and a reversal cannot itself be
   * reversed. The date defaults to the original's date and must fall in an open period.
   */
  async reverse(
    tx: TenantExecutor,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<JournalEntryDto> {
    const data = parseOrThrow(ReverseEntry, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.post');
    await this.repository.lock(tx, 'reverse', id);
    const original = await this.repository.find(tx, id);
    if (!original) throw new NotFoundError('The journal entry was not found.');
    if (original.reversalOf)
      throw rule('A reversal cannot be reversed.', 'id', 'cannot_reverse_reversal');
    const already = await this.repository.findReversalOf(tx, id);
    if (already) return toEntryDto(already);
    const date = data.date ?? original.date;
    if (date < original.date)
      throw rule(
        'A reversal cannot be dated before the entry.',
        'date',
        'reversal_before_original',
      );
    await this.periods.assertPostable(tx, date);
    const entry = await this.write(tx, {
      date,
      description: `Reversal of ${original.entryNo}: ${original.description}`.slice(0, 500),
      sourceType: original.sourceType,
      sourceId: original.sourceId,
      purpose: original.purpose,
      reversalOf: original.id,
      reversalReason: data.reason,
      origin: 'user',
      actorId,
      lines: original.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })),
    });
    await this.audit.record(tx, {
      entityType: 'journal_entry',
      entityId: original.id,
      action: 'reversed',
      after: { reversedBy: entry.id, reason: data.reason },
    });
    await this.emit(tx, actorId, 'JournalReversed', entry.id, {
      entryId: entry.id,
      reversalOf: original.id,
      reason: data.reason,
    });
    return toEntryDto(entry);
  }

  // --- internals -------------------------------------------------------------------------------

  /** Resolves roles to accounts and checks each line, so the caller gets a clear error. */
  private async resolveLines(
    tx: TenantExecutor,
    input: PostingLine[],
    requireActive: boolean,
  ): Promise<LineRecord[]> {
    if (input.length < 2)
      throw rule('An entry needs at least two lines.', 'lines', 'journal_needs_two_lines');
    const out: LineRecord[] = [];
    let debit = 0n;
    let credit = 0n;
    for (const [i, line] of input.entries()) {
      const d = line.debit ?? '0';
      const c = line.credit ?? '0';
      if (!AMOUNT.test(d) || !AMOUNT.test(c))
        throw rule('Amounts are whole numbers of minor units.', `lines.${i}`, 'invalid_amount');
      if (BigInt(d) > 0n === BigInt(c) > 0n)
        throw rule('A line has either a debit or a credit.', `lines.${i}`, 'line_one_sided');
      let accountId: string;
      if ('id' in line.account) {
        const account = await this.accountRepository.find(tx, line.account.id);
        if (!account)
          throw rule('The account was not found.', `lines.${i}.accountId`, 'account_not_found');
        if (!account.isPostable)
          throw rule(
            'A header account takes no postings.',
            `lines.${i}.accountId`,
            'account_not_postable',
          );
        if (requireActive && account.status !== 'active')
          throw rule('The account is archived.', `lines.${i}.accountId`, 'account_archived');
        accountId = account.id;
      } else {
        accountId = (
          await this.accounts.resolveRole(tx, line.account.role, {
            branchId: line.account.branchId ?? line.branchId ?? null,
            categoryId: line.account.categoryId ?? null,
          })
        ).id;
      }
      debit += BigInt(d);
      credit += BigInt(c);
      out.push({
        lineNo: i + 1,
        accountId,
        debit: d,
        credit: c,
        branchId: line.branchId ?? null,
        partyId: line.partyId ?? null,
        memo: line.memo ?? null,
      });
    }
    if (debit !== credit)
      throw rule(
        `Debits ${debit} and credits ${credit} must be equal.`,
        'lines',
        'journal_unbalanced',
      );
    return out;
  }

  private async write(
    tx: TenantExecutor,
    e: {
      date: string;
      description: string;
      sourceType: string;
      sourceId: string;
      purpose: string;
      reversalOf: string | null;
      reversalReason: string | null;
      origin: JournalOrigin;
      actorId: string | null;
      lines: LineRecord[];
    },
  ): Promise<EntryRecord> {
    const id = this.newId();
    const entryNo = await this.settings.next(tx, 'journal_entry', {
      date: new Date(`${e.date}T00:00:00Z`),
    });
    try {
      await this.repository.insertEntry(tx, {
        id,
        entryNo,
        date: e.date,
        currency: await this.repository.orgCurrency(tx),
        description: e.description,
        sourceType: e.sourceType,
        sourceId: e.sourceId,
        purpose: e.purpose,
        reversalOf: e.reversalOf,
        reversalReason: e.reversalReason,
        origin: e.origin,
        createdBy: e.actorId,
        requestId: tx.tenant.requestId ?? null,
      });
      for (const line of e.lines) await this.repository.insertLine(tx, this.newId(), id, line);
    } catch (error) {
      const message = (error as { code?: string; message?: string }).message ?? '';
      if ((error as { code?: string }).code === 'P0001') {
        for (const code of ['period_not_open', 'no_fiscal_period', 'account_not_postable'])
          if (message.includes(code)) throw rule(`Posting refused: ${code}.`, 'date', code);
      }
      throw error;
    }
    return (await this.repository.find(tx, id)) as EntryRecord;
  }

  private async emit(
    tx: TenantExecutor,
    actorId: string | null,
    type: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type,
      aggregate: { type: 'JournalEntry', id },
      payload,
      actor: actorId ? { type: 'user', id: actorId } : { type: 'system', id: null },
    });
  }
}
