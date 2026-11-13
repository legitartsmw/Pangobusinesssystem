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
