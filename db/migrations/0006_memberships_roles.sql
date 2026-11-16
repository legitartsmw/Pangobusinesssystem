-- 0006_memberships_roles
-- Memberships, roles and permissions (P1-LN05, ADR-0003 / SECURITY_MODEL §4). Forward-only.

-- Permission catalogue: global reference data (read-only for the application role). Codes are
-- added by later migrations as features land; roles reference them by code.
CREATE TABLE permissions (
  code        text PRIMARY KEY CHECK (code ~ '^[a-z]+(\.[a-z_]+)+$'),
  module      text NOT NULL,
  description text NOT NULL
);
REVOKE INSERT, UPDATE, DELETE ON permissions FROM app_user;

INSERT INTO permissions (code, module, description) VALUES
  ('org.view',               'foundation',  'View organisation settings'),
  ('org.update',             'foundation',  'Change organisation settings'),
  ('users.view',             'foundation',  'View users, memberships and invitations'),
  ('users.invite',           'foundation',  'Invite users to the organisation'),
  ('users.update',           'foundation',  'Suspend or reactivate memberships'),
  ('users.assign_roles',     'foundation',  'Assign roles to memberships'),
  ('roles.view',             'foundation',  'View roles and their permissions'),
  ('roles.manage',           'foundation',  'Create and edit custom roles'),
  ('customers.view',         'foundation',  'View customers'),
  ('customers.manage',       'foundation',  'Create and edit customers'),
  ('suppliers.view',         'foundation',  'View suppliers'),
  ('suppliers.manage',       'foundation',  'Create and edit suppliers'),
  ('products.view',          'foundation',  'View products'),
  ('products.manage',        'foundation',  'Create and edit products'),
  ('sales.view',             'sales',       'View sales'),
  ('sales.create',           'sales',       'Create sales and quotations'),
  ('sales.complete',         'sales',       'Complete (confirm) sales'),
  ('sales.void',             'sales',       'Void completed sales'),
  ('pos.operate',            'pos',         'Operate a point-of-sale till'),
  ('inventory.view',         'inventory',   'View stock and movements'),
  ('inventory.adjust',       'inventory',   'Request stock adjustments'),
  ('inventory.adjust.approve','inventory',  'Approve stock adjustments'),
  ('purchasing.view',        'procurement', 'View purchase orders and bills'),
  ('purchasing.create',      'procurement', 'Create purchase orders'),
  ('purchasing.approve',     'procurement', 'Approve purchase orders'),
  ('accounting.view',        'finance',     'View the ledger and statements'),
  ('accounting.post',        'finance',     'Post journals'),
  ('hr.view',                'hr',          'View employees and payroll'),
  ('hr.manage',              'hr',          'Manage employees and payroll'),
  ('reports.view',           'reporting',   'View reports and dashboards');

-- Memberships: a user's presence in an organisation. Global users, tenant memberships.
CREATE TABLE memberships (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships (user_id);
SELECT enable_tenant_rls('memberships');

CREATE TABLE roles (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  description     text NOT NULL DEFAULT '',
  is_system       boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX roles_name_key ON roles (organization_id, lower(name));
SELECT enable_tenant_rls('roles');

-- `scope` is stored now and enforced by P1-LN06 / P1-LN13 (branches); only 'organization' is used.
CREATE TABLE role_permissions (
  organization_id uuid NOT NULL,
  role_id         uuid NOT NULL,
  permission_code text NOT NULL REFERENCES permissions(code),
  scope           text NOT NULL DEFAULT 'organization' CHECK (scope IN ('own', 'branch', 'organization')),
  PRIMARY KEY (role_id, permission_code),
  FOREIGN KEY (organization_id, role_id) REFERENCES roles (organization_id, id) ON DELETE CASCADE
);
SELECT enable_tenant_rls('role_permissions');

CREATE TABLE membership_roles (
  organization_id uuid NOT NULL,
  membership_id   uuid NOT NULL,
  role_id         uuid NOT NULL,
  PRIMARY KEY (membership_id, role_id),
  FOREIGN KEY (organization_id, membership_id) REFERENCES memberships (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, role_id) REFERENCES roles (organization_id, id)
);
SELECT enable_tenant_rls('membership_roles');

-- Invitations: single-use, expiring; only a hash of the secret token is stored.
CREATE TABLE invitations (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  email           text NOT NULL CHECK (email = lower(email)),
  token_hash      bytea NOT NULL UNIQUE,
  role_ids        uuid[] NOT NULL CHECK (cardinality(role_ids) BETWEEN 1 AND 20),
  invited_by      uuid NOT NULL REFERENCES users(id),
  expires_at      timestamptz NOT NULL,
  accepted_at     timestamptz,
  revoked_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invitations_email_idx ON invitations (organization_id, email);
SELECT enable_tenant_rls('invitations');

-- Cross-tenant lookups that must happen BEFORE a tenant is known are narrow SECURITY DEFINER
-- functions (owned by the migrator, which bypasses RLS). They return only what the caller needs.
CREATE FUNCTION user_is_active_member(p_user uuid, p_org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM memberships m JOIN organizations o ON o.id = m.organization_id
     WHERE m.user_id = p_user AND m.organization_id = p_org
       AND m.status = 'active' AND o.status = 'active')
$$;

CREATE FUNCTION user_active_organizations(p_user uuid) RETURNS TABLE (organization_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT o.id, o.name FROM memberships m JOIN organizations o ON o.id = m.organization_id
   WHERE m.user_id = p_user AND m.status = 'active' AND o.status = 'active' ORDER BY o.name
$$;

-- Which organisation an invitation token belongs to, so accepting can open that tenant's
-- transaction. The caller must already hold the secret token (only its hash is matched).
CREATE FUNCTION invitation_organization(p_token_hash bytea) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT organization_id FROM invitations WHERE token_hash = p_token_hash
$$;

REVOKE EXECUTE ON FUNCTION user_is_active_member(uuid, uuid), user_active_organizations(uuid),
  invitation_organization(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION user_is_active_member(uuid, uuid), user_active_organizations(uuid),
  invitation_organization(bytea) TO app_user;
