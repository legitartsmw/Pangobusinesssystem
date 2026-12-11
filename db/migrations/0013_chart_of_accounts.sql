-- 0013_chart_of_accounts
-- Chart of accounts and account-role mappings (P2-LN01). Forward-only.
-- No journal tables yet: the journal engine (P2-LN03) adds them and the "account has postings"
-- guard on archive and type changes.

INSERT INTO permissions (code, module, description) VALUES
  ('accounting.accounts.manage', 'finance', 'Create and change accounts and account-role mappings');
INSERT INTO role_permissions (organization_id, role_id, permission_code)
  SELECT organization_id, id, 'accounting.accounts.manage' FROM roles
   WHERE is_system AND name IN ('Owner', 'Admin', 'Accountant')
  ON CONFLICT DO NOTHING;

CREATE TABLE accounts (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code            text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$'),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  type            text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  -- Derived, never entered: assets and expenses grow on the debit side, the rest on the credit side.
  normal_side     text GENERATED ALWAYS AS (
                    CASE WHEN type IN ('asset', 'expense') THEN 'debit' ELSE 'credit' END) STORED,
  parent_id       uuid,
  -- Header accounts group others and take no postings; control accounts are fed by sub-ledgers.
  is_postable     boolean NOT NULL DEFAULT true,
  is_control      boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT (is_control AND NOT is_postable)),
  CHECK (parent_id IS DISTINCT FROM id)
);
CREATE UNIQUE INDEX accounts_code_key ON accounts (organization_id, lower(code));
CREATE INDEX accounts_parent_idx ON accounts (organization_id, parent_id);
SELECT enable_tenant_rls('accounts');
ALTER TABLE accounts ADD FOREIGN KEY (organization_id, parent_id)
  REFERENCES accounts (organization_id, id);

-- Modules ask for an account by role; this table says which account plays the role. A mapping can
-- be narrowed to a branch and/or a product category; the most specific match wins.
CREATE TABLE account_mappings (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  role            text NOT NULL CHECK (role ~ '^[a-z][a-z0-9_]{1,39}$'),
  account_id      uuid NOT NULL,
  branch_id       uuid,
  category_id     uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, account_id)  REFERENCES accounts (organization_id, id),
  FOREIGN KEY (organization_id, branch_id)   REFERENCES branches (organization_id, id),
  FOREIGN KEY (organization_id, category_id) REFERENCES product_categories (organization_id, id)
);
CREATE UNIQUE INDEX account_mappings_scope_key ON account_mappings (
  organization_id, role,
  COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'),
  COALESCE(category_id, '00000000-0000-0000-0000-000000000000'));
CREATE INDEX account_mappings_account_idx ON account_mappings (organization_id, account_id);
SELECT enable_tenant_rls('account_mappings');
