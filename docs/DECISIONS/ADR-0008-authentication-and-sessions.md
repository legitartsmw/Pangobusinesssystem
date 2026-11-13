# ADR-0008: Authentication and sessions

- Status: Proposed (awaiting Phase 0 review)
- Date: 2026-11-13

## Decision
First-party authentication, no dependency on a hosted identity provider.
- Email (or phone) + password; passwords hashed with **Argon2id**; breached/weak password check on set.
- **Server-side sessions** stored in PostgreSQL, referenced by an opaque random token in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie. Sliding expiry, absolute maximum lifetime, rotation on privilege change, revocation on password change and on demand ("log out everywhere").
- API clients (integrations, Phase 5) use hashed, scoped API keys, never user passwords.
- CSRF protection for cookie-authenticated mutations (double-submit token or `Origin` check plus custom header).
- Login throttling per account and per IP, uniform error messages, audit events for success/failure.
- A user may belong to several organisations through `memberships`; the active organisation is chosen at login/switch and is part of the session, never client-supplied per request.
- MFA (TOTP) is designed for in the schema in Phase 1 and enforced for privileged roles in Phase 5 (P5-LN14).

## Why not JWT-only
Immediate revocation and org-switching are required; stateless tokens complicate both. Sessions in PostgreSQL also work with RLS context setup.
