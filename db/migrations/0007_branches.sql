-- 0007_branches
-- Branches and user-branch assignment (P1-LN13). Forward-only.

INSERT INTO permissions (code, module, description) VALUES
  ('branches.view',   'foundation', 'View branches'),
  ('branches.manage', 'foundation', 'Create, edit and archive branches');

-- Rule from SECURITY_MODEL §4: a migration that adds permission codes also grants them to the
-- system roles of existing organisations (new organisations get them from the role definitions).
INSERT INTO role_permissions (organization_id, role_id, permission_code)
  SELECT organization_id, id, 'branches.view' FROM roles WHERE is_system
  ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (organization_id, role_id, permission_code)
  SELECT organization_id, id, 'branches.manage' FROM roles WHERE is_system AND name IN ('Owner', 'Admin')
  ON CONFLICT DO NOTHING;

CREATE TABLE branches (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code            text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,9}$'),
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  address         text NOT NULL DEFAULT '' CHECK (length(address) <= 200),
  is_head_office  boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- The head office is always active.
  CHECK (NOT is_head_office OR status = 'active')
);
CREATE UNIQUE INDEX branches_code_key ON branches (organization_id, code);
-- At most one head office per organisation; the service keeps it at exactly one.
CREATE UNIQUE INDEX branches_one_head_office ON branches (organization_id) WHERE is_head_office;
SELECT enable_tenant_rls('branches');

CREATE TABLE membership_branches (
  organization_id uuid NOT NULL,
  membership_id   uuid NOT NULL,
  branch_id       uuid NOT NULL,
  PRIMARY KEY (membership_id, branch_id),
  FOREIGN KEY (organization_id, membership_id) REFERENCES memberships (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, branch_id) REFERENCES branches (organization_id, id)
);
CREATE INDEX membership_branches_branch_idx ON membership_branches (branch_id);
SELECT enable_tenant_rls('membership_branches');
