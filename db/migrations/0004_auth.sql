-- 0004_auth
-- Users, server-side sessions and login attempts (ADR-0008, P1-LN03). Forward-only.
-- `users`, `sessions` and `login_attempts` are GLOBAL (a person may belong to several
-- organisations), so they carry no organization_id and get no tenant RLS; the CI policy check of
-- P1-LN04 must allow-list them. Tenant context is derived from `sessions.active_org_id`.

CREATE TABLE users (
  id                   uuid        PRIMARY KEY,
  email                text        NOT NULL
    CHECK (email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254),
  password_hash        text        NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
  status               text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  password_changed_at  timestamptz NOT NULL DEFAULT now(),
  -- MFA-ready (ADR-0008): TOTP enrolment is enforced for privileged roles in Phase 5.
  mfa_secret_encrypted bytea,
  mfa_enrolled_at      timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (email);

-- Users are disabled, never deleted by the application (history stays attributable).
REVOKE DELETE ON users FROM app_user;

CREATE TABLE sessions (
  id                  uuid        PRIMARY KEY,
  user_id             uuid        NOT NULL REFERENCES users (id),
  -- SHA-256 of the opaque cookie token; the token itself is never stored.
  token_hash          bytea       NOT NULL CHECK (octet_length(token_hash) = 32),
  csrf_token          text        NOT NULL,
  active_org_id       uuid        REFERENCES organizations (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at          timestamptz,
  revoked_reason      text,
  ip                  text,
  user_agent          text CHECK (char_length(user_agent) <= 512),
  CHECK (expires_at <= absolute_expires_at)
);
CREATE UNIQUE INDEX sessions_token_hash_key ON sessions (token_hash);
CREATE INDEX sessions_user_active_idx ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_active_org_idx ON sessions (active_org_id) WHERE active_org_id IS NOT NULL;

CREATE TABLE login_attempts (
  id           bigserial   PRIMARY KEY,
  -- SHA-256 of the normalised email: throttling works for unknown accounts too, without
  -- storing e-mail addresses of people who never registered.
  account_key  text        NOT NULL,
  ip           text,
  succeeded    boolean     NOT NULL,
  user_id      uuid        REFERENCES users (id),
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_account_idx ON login_attempts (account_key, attempted_at) WHERE NOT succeeded;
CREATE INDEX login_attempts_ip_idx      ON login_attempts (ip, attempted_at) WHERE NOT succeeded;
CREATE INDEX login_attempts_time_idx    ON login_attempts (attempted_at);
