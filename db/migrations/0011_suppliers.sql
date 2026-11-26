-- 0011_suppliers
-- Suppliers as a role on the shared party master (P1-LN08). Forward-only.

INSERT INTO permissions (code, module, description) VALUES
  ('suppliers.bank.read', 'foundation', 'See and change supplier bank details');
INSERT INTO role_permissions (organization_id, role_id, permission_code)
  SELECT organization_id, id, 'suppliers.bank.read' FROM roles
   WHERE is_system AND name IN ('Owner', 'Admin', 'Accountant')
  ON CONFLICT DO NOTHING;

CREATE TABLE suppliers (
  id                    uuid PRIMARY KEY,
  organization_id       uuid NOT NULL REFERENCES organizations(id),
  party_id              uuid NOT NULL,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  payment_terms_days    integer NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365),
  lead_time_days        integer NOT NULL DEFAULT 0 CHECK (lead_time_days BETWEEN 0 AND 365),
  -- Bank details are encrypted by the application (AES-256-GCM, see FieldCipher); only the bank
  -- name and the last four characters of the account are kept readable for masked display.
  bank_details_encrypted text,
  bank_name              text,
  bank_account_last4     text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, party_id) REFERENCES parties (organization_id, id),
  CHECK ((bank_details_encrypted IS NULL) = (bank_name IS NULL)
     AND (bank_details_encrypted IS NULL) = (bank_account_last4 IS NULL))
);
CREATE UNIQUE INDEX suppliers_party_key ON suppliers (organization_id, party_id);
CREATE INDEX suppliers_status_idx ON suppliers (organization_id, status);
SELECT enable_tenant_rls('suppliers');
