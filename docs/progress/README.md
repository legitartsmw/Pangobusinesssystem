# Build Progress Reports

One report per leaf node, written when the node reaches **Tested**. Each says what was built, where it lives, how to run and verify it, the evidence, deviations, limitations and what comes next. The authoritative status stays in `docs/LEAF_NODE_REGISTER.md`; these files are the readable record.

| Node | Name | Status | Report | Commit |
|---|---|---|---|---|
| P1-LN00 | Repository scaffold | Tested (awaiting review) | [P1-LN00](P1-LN00-scaffold.md) | 90be7d7 |
| P1-LN11 | Platform kernel | Tested (awaiting review) | [P1-LN11](P1-LN11-platform-kernel.md) | 8bb68dd |
| P1-LN12 | Outbox, idempotency, event primitives | Tested (awaiting review) | [P1-LN12](P1-LN12-outbox-idempotency.md) | d13e1db |
| P1-LN01 | Organisation data model | Tested (awaiting review) | [P1-LN01](P1-LN01-organisation-data-model.md) | 7070d44 |
| P1-LN03 | Authentication foundation | Tested (awaiting review) | [P1-LN03](P1-LN03-authentication.md) | c37fda7 |
| P1-LN04 | Tenant isolation | Tested (awaiting review) | [P1-LN04](P1-LN04-tenant-isolation.md) | c085452 |
| P1-LN05 | Memberships and roles | Tested (awaiting review) | [P1-LN05](P1-LN05-memberships-roles.md) | 8cba044 |

**Phase 1 so far: 7 of 17 nodes tested. Next: your choice (P1-LN06 permission enforcement, P1-LN02 registration or P1-LN15 web shell).**

Report template for new nodes: Summary · What was built · Where it lives · Run and verify · Acceptance → evidence · Deviations · Known limitations · Carry-overs to later nodes · Next.
