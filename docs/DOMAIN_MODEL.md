# Domain Model and Module Map

## 1. Modules (bounded contexts)

| Module | Prompt ref | Owns (aggregates / tables) | Publishes (examples) |
|---|---|---|---|
| foundation | A | organizations, branches, users, memberships, roles, permissions, customers, suppliers, products, units, document_sequences, settings, audit_events | CustomerCreated, SupplierCreated, ProductCreated, UserInvited |
| finance | F | chart_of_accounts, account_mappings, fiscal_periods, journal_entries/lines, tax_rates, cash_bank_accounts, ar_items, ap_items, budgets, bank_reconciliations | JournalPosted, PeriodClosed, BudgetExceeded |
| inventory | D | warehouses/locations, stock_movements, stock_balances, cost_layers, reservations, stock_counts, fixed_assets, batches | StockMoved, StockAdjusted, StockBelowReorder |
| crm-sales | B | leads, opportunities, quotations, sales_orders, invoices, invoice_payments, recurring_invoices | InvoiceIssued, PaymentReceived, QuotationAccepted |
| pos | C | pos_terminals, shifts, carts, sales, sale_lines, sale_payments, receipts, refunds | SaleCompleted, SaleRefunded, ShiftClosed |
| procurement | E | requisitions, supplier_quotations, purchase_orders, goods_received_notes, supplier_invoices, supplier_payments | PurchaseOrderApproved, GoodsReceived, SupplierInvoiceMatched |
| cost-intelligence | G | expenses, recurring_expenses, cost_centres, anomaly_findings, savings_recommendations | ExpenseRecorded, AnomalyDetected |
| hr | H | employees, departments, attendance, leave, payroll_runs, employee_expenses | EmployeeOnboarded, PayrollApproved |
| projects | I | projects, tasks, time_entries, material_consumption, job_costs | TaskCompleted, ProjectCostPosted |
| reporting | J | read models, materialised views, saved reports | (consumer only) |
| automation-ai | K | workflows, rules, rule_runs, approvals engine, ai_sessions, ai_action_proposals | ApprovalRequested, ApprovalDecided |
| integrations | L | provider connections, webhooks, api_keys, import_jobs, delivery logs | WebhookDelivered |

Approval requests (generic) live in `automation-ai` and are consumed by `inventory`, `procurement`, `hr`, `finance` through a small public interface (introduced as the minimal primitive in P2-LN08).

## 2. Allowed dependency direction

`A → B` means A may import B's public API.

```mermaid
flowchart LR
  kernel --- foundation
  finance --> foundation
  inventory --> foundation
  inventory --> finance
  crm-sales --> foundation
  crm-sales --> finance
  crm-sales --> inventory
  pos --> crm-sales
  pos --> inventory
  pos --> finance
  pos --> foundation
  procurement --> inventory
  procurement --> finance
  procurement --> foundation
  cost-intelligence --> finance
  cost-intelligence --> foundation
  hr --> finance
  hr --> foundation
  projects --> inventory
  projects --> finance
  projects --> hr
  reporting --> foundation
  automation-ai --> foundation
  integrations --> foundation
```

Rules: `foundation` imports nothing except `kernel`; `finance` never imports sales, POS, procurement or inventory (they call finance, not the reverse); `reporting` reads through views and events, never through other modules' write services; `automation-ai` reaches other modules only via the permission-checked tool/command layer. Cycles are forbidden and checked in CI.

## 3. Orchestration points (where Tier-1 effects are composed)

| Use case | Orchestrator | Calls |
|---|---|---|
| CompleteSale | pos | sales persist → inventory.recordSaleMovements → finance.postSaleJournals → outbox |
| IssueInvoice | crm-sales | persist → (if stock items and ship-on-invoice) inventory movements → finance.post → AR item |
| RecordInvoicePayment | crm-sales | payment + allocation → finance.post → AR item update |
| ReceiveGoods | procurement | GRN persist → inventory.receive (valuation) → finance.post (Dr Inventory, Cr GRNI) |
| PostSupplierInvoice | procurement | match to GRN → finance.post (Dr GRNI, Cr AP) → AP item |
| ApproveStockAdjustment | inventory | approval granted → movement → finance.post (Dr/Cr inventory vs loss/gain) |

## 4. Accounting treatment (default Malawi configuration, to be verified by an accountant)

| Event | Debit | Credit |
|---|---|---|
| Cash sale | Cash/Bank/Mobile money; COGS | Sales revenue; VAT output; Inventory |
| Credit sale / invoice | Accounts receivable; COGS | Sales revenue; VAT output; Inventory |
| Invoice payment | Cash/Bank | Accounts receivable |
| Goods received (before invoice) | Inventory | GRNI (goods received not invoiced) |
| Supplier invoice | GRNI; VAT input | Accounts payable |
| Supplier payment | Accounts payable | Cash/Bank |
| Stock write-off / loss | Inventory loss expense | Inventory |
| Stock gain (count) | Inventory | Inventory gain/adjustment |
| Sale return | Sales returns/revenue; Inventory | Cash/AR; COGS |

Account codes are never hardcoded; roles are mapped per organisation (ADR-0005).

## 5. Shared entities

Customers, suppliers, products, units, branches and users are owned by `foundation` and referenced by ID everywhere. A "party" that is both customer and supplier is a single `parties` row with role flags, so balances can be netted deliberately instead of duplicated.
