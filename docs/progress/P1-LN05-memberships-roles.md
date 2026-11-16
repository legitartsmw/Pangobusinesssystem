# P1-LN05 Memberships and roles

**Status:** Tested, awaiting review · **Date:** 2026-11-16 · **Commit:** 8cba044

## Summary
People can now belong to an organisation with roles that decide what they may do. The owner can invite colleagues, give them roles, build custom roles, and suspend people. Switching organisations now works for real, and the organisation endpoints are protected by permissions.

## What was built
- **Database (migration 0006):** `memberships`, `roles`, `role_permissions`, `membership_roles`, `invitations` (all under forced row-level security), the global `permissions` catalogue (29 codes), and three narrow lookup functions for questions asked before an organisation is known.
- **System roles** seeded per organisation: Owner, Admin, Accountant, Sales, Cashier, Storekeeper, Procurement, HR, Viewer. Documented in `SECURITY_MODEL.md`.
- **Rules (in the service, not just controllers):** nobody can grant or remove a permission they do not hold; system roles are immutable; the organisation always keeps an active Owner; you cannot suspend yourself; role edits apply on the next request; suspended members hold no permissions.
- **Invitations:** single-use, 7-day expiry, only a hash stored, uniform failure for unknown/used/revoked/expired, re-checked against the inviter's current rights at acceptance. New users accept with a password (public route); existing users accept while signed in with a matching e-mail.
- **API:** `/users`, `/roles`, `/permissions`, `/invitations`, `GET /auth/organizations`; `GET`/`PATCH /organization` now need `org.view` / `org.update`.
- **Events:** `UserInvited`, `UserActivated`, `RoleChanged`.
- **Membership check:** the real database check replaces the deny-all default, so `switch-organization` works.

## Run and verify
```
pnpm db:migrate && pnpm db:check-rls      # 16 tables pass
CI=true TEST_DATABASE_URL=postgres://… pnpm test
```

## Acceptance → evidence
| Criterion | Evidence |
|---|---|
| System roles seeded with documented permission sets | `identity.integration.test.ts` "system roles" (nine roles, every code in the catalogue, Owner has all) |
| Custom role works end to end | "custom roles": create, assign, edit permissions, takes effect on the next request, event payload |
| Privilege escalation blocked | "privilege escalation": Admin cannot grant Owner, add `org.update`, strip an Owner, or grow a role beyond its own rights |
| Last Owner protected | "owners": demote and suspend blocked, self-suspend blocked, allowed with a second Owner |
| Invitations single-use, expiring, hashed | "invitations": reuse 404, 8 days later 404, revoked 404, identical error text, hash in database, token absent from events |
| Cross-org ids → 404 | "tenant boundaries": role, member, invitation and malformed ids |
| Role names unique; codes must exist | "validate names, codes and uniqueness" (409, 400 `unknown_permission`) |
| Suspended member locked out | "a suspended member is locked out immediately" |
| Two-organisation user | organisation list and per-organisation permissions |
| Only reviewed routes public | Route inventory now lists `POST /api/v1/invitations/accept-new` |
| Isolation of the new tables | Isolation suite covers all nine tenant tables; CI check passes on 16 tables |

## Deviations
- **No e-mail delivery yet.** The invitation token is returned once to the inviter to share; delivery is a later node. Nothing pretends to send mail.
- `membership_branches` and `default_branch_id` wait for branches (P1-LN13).
- Scopes (`own`, `branch`) are stored but not yet enforced.
- Owner receives the full catalogue at creation only: migrations that add permission codes must also grant them to roles (rule recorded in `SECURITY_MODEL.md`).

## Known limitations
- Accepting as a new user does not sign them in; they log in, then switch.
- Permissions are read from the database on each request (no cache), which is simple and correct but adds queries; revisit in P1-LN06.

## Carry-overs
P1-LN02 (registration) calls `IdentityService.bootstrapOwner`. P1-LN06 generalises the service-level checks into guards and matrix tests. P1-LN10 consumes the three events for audit.

## Next
P1-LN06 (permission enforcement), P1-LN02 (registration) or P1-LN15 (web shell); your call.
