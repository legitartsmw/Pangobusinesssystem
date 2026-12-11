# Phase 1 completion report (2026-12-11)

All 17 Phase 1 nodes are **Tested**, awaiting review. Evidence: `docs/LEAF_NODE_REGISTER.md` (rows P1-LN15, P1-LN16) and `docs/TESTING_STRATEGY.md` section 8.

**Proven:** every tenant table has forced RLS; every id route returns 404 for another organisation's ids; every route declares exactly one access rule and the role matrix holds; mutations emit events and audit rows; creates are retry-safe; API headers and CSRF checks hold; migrations 0001-0012 apply to a fresh database and the app runs as a non-superuser.

**Open before calling Phase 1 complete:** OWASP ZAP baseline; Lighthouse; E2E in CI; email delivery for invitations; audit of sign-in events; branch-scope role editing and user-branch UI; key re-encryption job; live deployment (Railway + Supabase) awaiting secrets.
