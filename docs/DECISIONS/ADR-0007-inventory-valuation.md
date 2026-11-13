# ADR-0007: Inventory ledger and valuation

- Status: Proposed (awaiting Phase 0 review)
- Date: 2026-11-13

## Decision
- `stock_movements` is an append-only ledger of quantity changes per product, location and (optionally) batch. Movement types: receipt, sale, sale_return, adjustment_in/out, transfer_out/in, damage, loss, count_correction.
- `stock_balances` is a maintained projection updated in the same transaction (row lock per product+location) and verified against the movement sum by reconciliation.
- Default valuation is **weighted average cost**, configurable per organisation to **FIFO** (cost layers in `stock_cost_layers`). Valuation method changes apply prospectively and require a documented switch date.
- Each movement stores `unit_cost` and `total_cost` at the time it occurred; COGS journals use that value.
- Negative stock is controlled by a per-organisation/product setting (default: disallowed for online POS; allowed-with-flag for offline sync conflicts, producing a reconciliation issue).
- Reservations (`stock_reservations`) reduce *available* quantity without changing *on-hand*.

## Consequences
Valuation is reproducible from the ledger; goods receipts and sales share one movement service so no module touches balances directly.
