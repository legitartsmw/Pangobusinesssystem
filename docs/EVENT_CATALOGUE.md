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
  "actor": { "type": "user | system | automation | ai_approved", "id": "uuid", "ipRequestId": "req_..." },
  "aggregate": { "type": "Sale", "id": "uuid" },
  "correlationId": "uuid",
  "causationId": "uuid | null",
  "payload": { }
}
```
Rules: payload contains identifiers and the facts needed by consumers (amounts, quantities), never secrets. Breaking changes bump `version`; old versions are supported until consumers migrate. Events are stored in `outbox_events` (retained per policy) and are the basis of webhooks.

## 2. Catalogue

Tier-1 = effect already applied in the originating transaction; event announces it. Tier-2 = consumers react asynchronously.

| Event | Producer | Key payload | Tier-2 consumers |
|---|---|---|---|
| OrganizationRegistered | foundation | orgId, ownerUserId, country, currency | seed defaults (settings, chart template, roles) |
| UserInvited / UserActivated | foundation | userId, roles | notification |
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
