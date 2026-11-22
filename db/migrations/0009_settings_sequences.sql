-- 0009_settings_sequences
-- Organisation settings, module activation and document numbering (P1-LN14). Forward-only.

INSERT INTO permissions (code, module, description) VALUES
  ('settings.view',   'foundation', 'View settings, modules and document numbering'),
  ('settings.manage', 'foundation', 'Change settings, activate modules and configure document numbering');
INSERT INTO role_permissions (organization_id, role_id, permission_code)
  SELECT organization_id, id, 'settings.view' FROM roles WHERE is_system
  ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (organization_id, role_id, permission_code)
  SELECT organization_id, id, 'settings.manage' FROM roles WHERE is_system AND name = 'Owner'
  ON CONFLICT DO NOTHING;

CREATE TABLE organization_settings (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  key             text NOT NULL CHECK (length(key) BETWEEN 1 AND 60),
  value           jsonb NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid REFERENCES users(id),
  PRIMARY KEY (organization_id, key)
);
SELECT enable_tenant_rls('organization_settings');

CREATE TABLE organization_modules (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  module          text NOT NULL CHECK (length(module) BETWEEN 1 AND 40),
  enabled         boolean NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid REFERENCES users(id),
  PRIMARY KEY (organization_id, module)
);
SELECT enable_tenant_rls('organization_modules');

CREATE TABLE document_sequences (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  doc_type        text NOT NULL CHECK (length(doc_type) BETWEEN 1 AND 40),
  prefix          text NOT NULL CHECK (prefix ~ '^[A-Za-z0-9-]{0,10}$'),
  template        text NOT NULL CHECK (length(template) BETWEEN 1 AND 60),
  padding         integer NOT NULL CHECK (padding BETWEEN 1 AND 10),
  period_reset    text NOT NULL CHECK (period_reset IN ('never', 'yearly', 'monthly')),
  branch_scoped   boolean NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX document_sequences_type_key ON document_sequences (organization_id, doc_type);
SELECT enable_tenant_rls('document_sequences');

-- One counter per sequence, branch (if scoped) and period (if it resets). The row lock taken by
-- the upsert is held until the allocating transaction ends: numbers are gap-free, and a rollback
-- gives the number back.
CREATE TABLE sequence_counters (
  organization_id uuid NOT NULL,
  sequence_id     uuid NOT NULL,
  counter_key     text NOT NULL,
  last_number     bigint NOT NULL CHECK (last_number > 0),
  PRIMARY KEY (sequence_id, counter_key),
  FOREIGN KEY (organization_id, sequence_id) REFERENCES document_sequences (organization_id, id) ON DELETE CASCADE
);
SELECT enable_tenant_rls('sequence_counters');
