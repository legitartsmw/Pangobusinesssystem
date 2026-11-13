# ADR-0006: Money, quantities and rounding

- Status: Proposed (awaiting Phase 0 review)
- Date: 2026-11-13

## Decision
- **Money** is stored as `BIGINT` in the currency's minor unit (MWK: tambala, 2 decimals) alongside a `currency_code` (ISO 4217). Minor-unit exponent comes from a `currencies` table, not code constants.
- **Quantities** are `NUMERIC(18,4)`; units of measurement carry a conversion factor to a base unit per product.
- **Unit costs** (weighted average, FIFO layers) are `NUMERIC(19,6)`; they are rounded to minor units only when a journal line is created, and the rounding difference is posted to a configured rounding account so entries always balance.
- No floating point anywhere in the money path. In TypeScript, money crosses the API as strings of integer minor units and is handled with a `Money` value object backed by `bigint`.
- Tax is calculated per line from configured tax rates (inclusive or exclusive), rounded per line, with the rule configurable per organisation.
- Multi-currency: every transaction stores transaction currency, functional currency amount and the exchange rate used. Phase 2 supports a single functional currency with MWK default; foreign-currency transactions are a configuration extension, not a schema change.

## Consequences
Exact arithmetic, deterministic rounding, no hidden currency assumptions.
