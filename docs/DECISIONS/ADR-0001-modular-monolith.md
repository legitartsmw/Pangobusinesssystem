# ADR-0001: Modular monolith

- Status: Proposed (awaiting Phase 0 review)
- Date: 2026-11-13

## Context
The product spans 12 business domains that must share one transactional model (a POS sale touches sales, inventory, ledger, CRM and reporting in one business action). The team is small, connectivity in the target market is uneven, and operational overhead must stay low.

## Decision
Build a single deployable backend (modular monolith) with one PostgreSQL database. Domains are separate modules with explicit public interfaces. Microservices are not introduced unless a documented requirement (see Revisit triggers) justifies it.

## Rules
1. A module may only import another module's `public` entry point (application-service interfaces, DTOs, event types). Deep imports are lint errors (ADR-0011).
2. A module owns its tables. Other modules never read or write them directly; they use the owner's service or subscribe to its events. Read-only reporting views are the only exception and live in the `reporting` module.
3. Cross-module foreign keys are allowed (single source of truth) but writes go through the owning module.

## Consequences
- Strong consistency for money and stock without distributed transactions.
- Simple deployment, local development and testing.
- Boundaries are enforced by tooling and review, not by the network; discipline is required.

## Revisit triggers
Independent scaling need for one module (e.g. AI inference, reporting), team growth beyond ~10 engineers on separate release cadences, or isolation requirements from a regulator.
