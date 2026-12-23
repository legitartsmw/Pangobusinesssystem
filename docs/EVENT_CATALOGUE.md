# Event Catalogue

Events are immutable facts, named in past tense, emitted through the transactional outbox (ADR-0004). Delivery is at-least-once; consumers must be idempotent.

## 1. Envelope

```json
{
  "eventId": "01JC...uuidv7",
  "type": "SaleCompleted",
  "version": 1,
  "occurredAt": "2026-11-13T20:04:11.120Z",
  "organizationId": "uuid",
  "branchId": "uuid | null",
  "actor": { "type": "user | system | automation | ai_approved", "id": "uuid | null" },
  "aggregate": { "type": "Sale", "id": "uuid" },
  "sequence": 1,
  "correlationId": "uuid",
  "causationId": "uuid | null",
  "requestId": "req_... | null",
  "payload": { }
}
```
Defined as `EventEnvelope` in `packages/contracts/src/events.ts` (P1-LN12). `sequence` is a gapless per-aggregate counter (1, 2, 3…) assigned inside the writing transaction; `requestId` is the HTTP request that caused the event, for log correlation.

Rules: payload contains identifiers and the facts needed by consumers (amounts, quantities), never secrets. Breaking changes bump `version`; old versions are supported until consumers migrate. Events are stored in `outbox_events` (retained per policy) and are the basis of webhooks.

### Consumer contract (confirmed in P1-LN12)
- **At-least-once.** An event can be delivered more than once (crash, retry, replay). Consumers register with a unique name (`SubscriberRegistry.subscribe`) and receive `(event, tx)`.
- **Effect and marker are atomic.** The relay records `processed_events (consumer, event_id)` and runs the handler in one savepoint of the delivery transaction. A consumer's effect is applied once even when the event is redelivered because a *different* consumer failed. Consumer writes must go through the supplied `tx`; side effects outside the database (email, HTTP) are not protected by this and must be idempotent themselves.
- **Ordering.** Events of one aggregate are delivered in `sequence` order while earlier events are pending. A *dead-lettered* event stops blocking, so after a replay it can arrive after later events: consumers that need strict order compare `sequence`.
- **Failure.** A throwing consumer is rolled back alone; the event is retried with backoff (5 s doubling to 15 min) and parked as a dead letter after 8 attempts (`OUTBOX_MAX_ATTEMPTS`). Operations: `docs/runbooks/replay-dead-letters.md`.
- **Payload.** Plain JSON only (no bigint, NaN or circular values), at most 256 KiB, and keys that look like secrets (password, token, secret…) are rejected at write time.

## 2. Catalogue

Tier-1 = effect already applied in the originating transaction; event announces it. Tier-2 = consumers react asynchronously.

| Event | Producer | Key payload | Tier-2 consumers |
|---|---|---|---|
| OrganizationRegistered | foundation | orgId, ownerUserId, country, currency | seed defaults (settings, chart template, roles) |
| OrganizationUpdated | foundation | changes: `{ setting: { from, to } }` for name, legalName, timezone, fiscalYearStartMonth (only what changed) | audit (P1-LN10), cache invalidation |
| UserInvited | foundation | invitationId, email, roleIds, expiresAt (never the token) | notification (e-mail delivery, later node) |
| UserActivated | foundation | membershipId, userId, invitationId (null for the first Owner) | audit (P1-LN10), welcome |
| RoleChanged | foundation | change (`role_created`, `role_updated`, `permissions_changed`, `membership_roles_changed`), roleId, membershipId, added, removed | audit (P1-LN10), permission cache invalidation |
| CustomerCreated / SupplierCreated / ProductCreated | foundation | id, name, type | search index, automation |
| SaleCompleted | pos | saleId, branchId, lines[], payments[], totals, customerId? | dashboards, notifications, automation, anomaly checks, CRM activity |
| SaleRefunded | pos | refundId, saleId, lines[], method, amount | dashboards, anomaly checks |
| ShiftClosed | pos | shiftId, expected, counted, variance | alerts on variance |
| InvoiceIssued | crm-sales | invoiceId, customerId, total, dueDate | reminders schedule, statements |
| PaymentReceived | crm-sales / pos | paymentId, invoiceId?, amount, method | receipt notification, dashboards |
| QuotationAccepted | crm-sales | quotationId | create sales order (user-confirmed) |
| PurchaseOrderApproved | procurement | poId, supplierId, total | supplier notification |
| GoodsReceived | procurement | grnId, poId, lines[] with unit cost | reorder alert clearing, dashboards |
| SupplierInvoiceMatched | procurement | invoiceId, variance | alerts on price/qty variance |
| SupplierPaid | procurement | paymentId, supplierId, amount | duplicate-payment checks |
| StockMoved | inventory | movementId, productId, location, qty, unitCost, type | reorder evaluation |
| StockAdjusted | inventory | adjustmentId, reason, valueImpact | alerts, anomaly checks |
| StockBelowReorder | inventory | productId, onHand, reorderLevel | procurement suggestion, alert |
| PaymentMethodCreated | finance | paymentMethodId, code, kind | reporting |
| PaymentMethodUpdated | finance | paymentMethodId, changed | reporting |
| PaymentMethodArchived | finance | paymentMethodId | reporting |
| TaxRateCreated | finance | taxRateId, code, rateBps | reporting |
| TaxRateArchived | finance | taxRateId | reporting |
| TaxRuleCreated | finance | taxRuleId, taxClass, taxRateId | reporting |
| JournalPosted | finance | entryId, sourceType, sourceId, purpose | reporting projections |
| JournalReversed | finance | entryId, reversalOf, reason | reporting |
| PeriodClosed / PeriodReopened | finance | periodId | alerts |
| ExpenseRecorded | cost-intelligence | expenseId, category, costCentre, amount | duplicate payment and unusual spend detection, budget monitor |
| BudgetThresholdReached | finance | budgetId, pctUsed | alert |
| ApprovalRequested / ApprovalDecided | automation-ai | requestId, subjectType, subjectId, decision | notification; subject module continues its flow |
| EmployeeOnboarded | hr | employeeId, departmentId | account provisioning task |
| PayrollApproved | hr | runId, totals | journal posting (Tier-1 at approval) |
| TaskCompleted / TimeLogged | projects | taskId / entryId | job costing |
| AnomalyDetected | cost-intelligence | findingId, rule, severity | alerts |
| ReconciliationIssueRaised | platform | issueId, kind, subject | ops alert |
| WebhookDeliveryFailed | integrations | endpointId, eventId | retry/alert |

## 3. Consumer contract

```
handle(event):
  begin tx
    insert into processed_events(consumer, event_id)  -- unique; conflict => already done, skip
    perform effect (same tx)
  commit
```
Failures retry with exponential backoff; after the maximum attempts the event is moved to `dead_letter` and raises `ReconciliationIssueRaised`. Replay tooling can reprocess dead letters after a fix.

## 4. Ordering

Per-aggregate ordering is preserved by `aggregate_id` + monotonically increasing `sequence`; consumers that need strict order process by aggregate. Global ordering is not guaranteed and must not be assumed.

## Ledger (P2-LN03)

`JournalPosted {entryId, sourceType, sourceId, purpose}`, `JournalReversed {entryId, reversalOf, reason}` (aggregate `JournalEntry`; the actor is the user, or `system` for automation without one).

## Fiscal periods (P2-LN02)

`FiscalYearCreated {fiscalYearId, name}` (aggregate `FiscalYear`); `PeriodClosed`, `PeriodLocked {periodId, name}`, `PeriodReopened {periodId, name, reason}` (aggregate `FiscalPeriod`).

## Chart of accounts (P2-LN01)

`AccountCreated {accountId, code}`, `AccountUpdated {accountId, changed[]}`, `AccountArchived {accountId}` (aggregate `Account`); `AccountRoleMapped {role, accountId|null}` (aggregate `AccountMapping`, null on unmap); `ChartTemplateApplied {templateId, accounts}` (aggregate `ChartOfAccounts`, id = organisation).

## Products (P1-LN09)

`ProductCreated {productId, sku}`, `ProductUpdated {productId, changed[]}`, `ProductArchived {productId}`. Aggregate `Product`.

## Suppliers (P1-LN08)

`SupplierCreated {supplierId, partyId}`, `SupplierUpdated {supplierId, changed[]}` (bank changes appear as `bankDetails`, never with values), `SupplierArchived {supplierId}`.

## Customers (P1-LN07)

`CustomerCreated {customerId, partyId}`, `CustomerUpdated {customerId, changed[]}`, `CustomerArchived {customerId}`. Aggregate `Customer`.

## Settings (P1-LN14)

`SettingChanged {key}`, `ModuleToggled {module, enabled}`.

## Branches (P1-LN13)

`BranchCreated {branchId, code, name, isHeadOffice}`, `BranchUpdated {branchId, changed[]}`, `BranchArchived {branchId, code}`, `MembershipBranchesChanged {membershipId, added[], removed[]}`. Aggregate `Branch` (or `Membership` for the last).
