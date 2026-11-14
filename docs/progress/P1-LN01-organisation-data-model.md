# P1-LN01 Organisation data model

**Status:** Tested, awaiting review · **Date:** 2026-11-14

## Summary
The tenant root exists: an organisation has a country, a functional currency, a time zone and a fiscal-year start, and all of these come from data. Malawi and MWK are simply the first rows; adding another country is one database insert, not a code change.

## What was built
- **Database (migration 0003):** `organizations`, `currencies`, `countries`; seeded with MWK, USD, ZAR, ZMW, TZS and Malawi (default MWK, `Africa/Blantyre`).
- **Database guards:** valid IANA time zone, name rules (2–200 characters, trimmed), fiscal month 1–12, version must rise by exactly one, id immutable, **country and functional currency cannot change after creation** (every posted amount depends on them). Reference tables are read-only for the application role; organisations cannot be deleted by it.
- **Foundation module** (`packages/modules/foundation`): `Organization` entity, `OrganizationRepository` (SQL, compare-and-swap update), `OrganizationService` (`create`, `get`, `updateSettings`).
  - `create` checks country and currency exist and are active; currency and time zone default from the country.
  - `updateSettings` validates, applies the `If-Match` version check, does nothing (no version bump, no event) when nothing changes, and writes an `OrganizationUpdated` event in the same transaction.
- **Contracts:** `NewOrganization`, `OrganizationSettingsPatch`, `OrganizationDto`, `OrganizationUpdatedPayload`, `canonicalTimeZone`.
- **Guard test** (`tools/tests/no-country-hardcoding.test.ts`): fails the build if any application source mentions Malawi, MWK, Blantyre, Kwacha, Lilongwe or Limbe outside tests and comments.

## Run and verify
```
DATABASE_MIGRATOR_URL=postgres://… pnpm db:migrate
CI=true TEST_DATABASE_URL=postgres://… pnpm test
```
Docs: `docs/DATABASE_DESIGN.md` §4, `docs/EVENT_CATALOGUE.md` (OrganizationUpdated), `docs/leaf-nodes/PHASE_1_SPECS.md` P1-LN01.

## Acceptance → evidence
| Criterion | Evidence |
|---|---|
| Organisation created via service with MWK and `Africa/Blantyre` | `organization.integration.test.ts` "creates an organisation with MWK and Africa/Blantyre"; defaults-from-country test |
| Invalid currency rejected | Unknown, unknown-country and **inactive** currency tests return field-level `unknown_currency` / `unknown_country`; nothing written |
| No Malawi-specific rule in code | `no-country-hardcoding.test.ts` (and the detector is itself tested) |
| Currency must exist; timezone valid; fiscal month 1–12; legal name 2–200 | Contracts unit tests, service tests, and the same rules re-checked by direct SQL against the database |
| Update respects version | Stale version → 412 `version_conflict`, nothing changed; two concurrent updates with the same version → exactly one wins |
| Another country can be added without code | Test inserts Senegal/XOF (exponent 0) and creates an organisation from data alone |
| Event written atomically | Rollback test: failed transaction leaves neither the change nor the event |

## Deviations
- **`GET /organization` and `PATCH /organization` are not exposed yet.** They need the authenticated tenant, and the organisation id must never come from a client header. They move to P1-LN04, which will call the finished service. The wire schemas are ready.
- Country and functional currency are immutable (a decision, not in the original card).

## Known limitations
- No row-level security on `organizations` yet (P1-LN04).
- Time zone is validated by the JavaScript runtime and then by PostgreSQL; an exotic alias known to one but not the other would be rejected by the database with a generic error.
- Fiscal-year start can change freely for now; once accounting periods exist (Phase 2) that change must be blocked or require a closing procedure.
- `OrganizationRegistered` and organisation creation over HTTP belong to P1-LN02.

## Next
P1-LN03 (authentication), then P1-LN04 (tenant isolation) which also delivers the two organisation endpoints.
