# ADR-0005: Double-entry ledger integrity

- Status: Proposed (awaiting Phase 0 review)
- Date: 2026-11-13

## Decision
- `journal_entries` + `journal_lines` form the only general ledger. Lines carry `debit` and `credit` (never both), in minor units, plus account, optional cost centre, branch, and party (customer/supplier) references.
- **Balanced:** a deferred constraint trigger verifies sum(debit) = sum(credit) per entry at commit.
- **Immutable once posted:** triggers reject `UPDATE`/`DELETE` on posted entries and lines. Corrections are new entries with `reversal_of` set (full reversal) or adjusting entries.
- **Traceable:** `source_type`, `source_id`, `purpose` (e.g. `sale.revenue`, `sale.cogs`) on every entry; `created_by`, `origin` (user, automation, import, AI-proposed-and-approved) and `request_id` for audit.
- **Periods:** `fiscal_periods` have status open/closed/locked. Posting into a closed period is rejected unless an explicit permission and reopening audit record exist.
- **Account mapping:** modules never hardcode account codes. They request postings by *account role* (`inventory`, `cogs`, `sales_revenue`, `vat_output`, `accounts_receivable`, ...) resolved through per-organisation mapping.
- **Inventory is an asset:** stock purchases debit `inventory`, not an expense. Expense recognition happens through COGS on sale, or through adjustment/write-off entries.
- **Sub-ledgers:** AR/AP open items are separate tables reconciled to control accounts.

## Consequences
Auditable books suitable for statutory reporting; reversals are visible and attributable; more rows than an overwrite model, which is the point.

## Addendum (P2-LN01): account roles
The role catalogue is code (`ACCOUNT_ROLES` in contracts: allowed account types and whether a role may be narrowed by branch or product category); the mapping is per-organisation data. Resolution picks the most specific active mapping and fails with `account_role_unmapped` instead of falling back, so a missing mapping surfaces at posting time rather than as a wrong ledger. Starting charts are data (`CHART_TEMPLATES`) applied only to an empty chart. Finance code lives in `@sme/finance`, which may depend on foundation and nothing else (ADR-0011).

## Addendum (P2-LN03): how the ledger rules are enforced
Every rule above is a database rule first and an application check second, so a bug or a bypass cannot corrupt the books: balance (deferred constraint trigger), immutability (triggers plus revoked privileges), open period (the entry's date is resolved through `fiscal_period_for`; the period column cannot be chosen by the caller), postable accounts, one entry per source and purpose, one reversal per entry. Modules post through `JournalService.post`, which resolves account roles, serialises retries with an advisory lock on the source key, and returns the original entry for an identical retry. A retry with different content is a conflict, never a second entry. Reversals mirror every line and are dated in an open period; a reversal itself cannot be reversed (post a new entry). Amounts are integer minor units in the organisation's single currency; multi-currency is out of scope for Phase 2.
