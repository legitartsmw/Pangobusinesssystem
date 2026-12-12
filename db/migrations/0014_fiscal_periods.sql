-- 0014_fiscal_periods
-- Fiscal years, periods and the period guard (P2-LN02). Forward-only.
-- The journal tables (P2-LN03) call fiscal_period_for() from a trigger so a posting into a
-- closed or locked period is refused even if application code is bypassed.

CREATE EXTENSION IF NOT EXISTS btree_gist; -- non-overlapping date ranges

INSERT INTO permissions (code, module, description) VALUES
  ('accounting.periods.manage', 'finance', 'Create fiscal years, close and lock periods'),
  ('accounting.periods.reopen', 'finance', 'Reopen a closed period (always recorded with a reason)');
INSERT INTO role_permissions (organization_id, role_id, permission_code)
  SELECT r.organization_id, r.id, p.code
    FROM roles r
    JOIN (VALUES ('Owner', 'accounting.periods.manage'), ('Admin', 'accounting.periods.manage'),
                 ('Accountant', 'accounting.periods.manage'),
                 ('Owner', 'accounting.periods.reopen'), ('Admin', 'accounting.periods.reopen'))
         AS p(role_name, code) ON p.role_name = r.name
   WHERE r.is_system
  ON CONFLICT DO NOTHING;

CREATE TABLE fiscal_years (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  start_date      date NOT NULL,
  end_date        date NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date > start_date),
  EXCLUDE USING gist (organization_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
);
CREATE UNIQUE INDEX fiscal_years_name_key ON fiscal_years (organization_id, lower(name));
SELECT enable_tenant_rls('fiscal_years');

CREATE TABLE fiscal_periods (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fiscal_year_id  uuid NOT NULL,
  period_no       integer NOT NULL CHECK (period_no BETWEEN 1 AND 60),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  start_date      date NOT NULL,
  end_date        date NOT NULL,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'locked')),
  closed_at       timestamptz,
  closed_by       uuid REFERENCES users(id),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, fiscal_year_id) REFERENCES fiscal_years (organization_id, id),
  UNIQUE (organization_id, fiscal_year_id, period_no),
  CHECK (end_date >= start_date),
  CHECK ((status = 'open') = (closed_at IS NULL)),
  EXCLUDE USING gist (organization_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
);
CREATE INDEX fiscal_periods_range_idx ON fiscal_periods (organization_id, start_date, end_date);
SELECT enable_tenant_rls('fiscal_periods');

-- Every reopening is a row: who, when, why. Append-only like the audit log.
CREATE TABLE period_reopenings (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  period_id       uuid NOT NULL,
  reopened_by     uuid NOT NULL REFERENCES users(id),
  reason          text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 500),
  reopened_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, period_id) REFERENCES fiscal_periods (organization_id, id)
);
SELECT enable_tenant_rls('period_reopenings');
REVOKE UPDATE, DELETE, TRUNCATE ON period_reopenings FROM app_user;

-- The period a date falls in, but only if it is open; raises otherwise. Used by the journal trigger.
CREATE FUNCTION fiscal_period_for(org uuid, on_date date) RETURNS uuid
LANGUAGE plpgsql STABLE AS $$
DECLARE p record;
BEGIN
  SELECT id, status INTO p FROM fiscal_periods
   WHERE organization_id = org AND on_date BETWEEN start_date AND end_date;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no_fiscal_period' USING ERRCODE = 'P0001', DETAIL = on_date::text;
  END IF;
  IF p.status <> 'open' THEN
    RAISE EXCEPTION 'period_not_open' USING ERRCODE = 'P0001', DETAIL = on_date::text;
  END IF;
  RETURN p.id;
END $$;
