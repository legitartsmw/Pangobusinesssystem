-- 0017_payment_methods
-- Cash, bank and mobile-money payment methods (P2-LN05). Forward-only.
-- A payment method says HOW money is received or paid and WHICH ledger account holds it. Sales,
-- invoices and supplier payments (later nodes) reference a method; the journal uses its account.

CREATE TABLE payment_methods (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code            text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 20),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  kind            text NOT NULL CHECK (kind IN ('cash', 'bank', 'mobile_money', 'card', 'other')),
  account_id      uuid NOT NULL,
  branch_id       uuid,           -- NULL = usable in every branch
  gives_change    boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT gives_change OR kind = 'cash'),
  FOREIGN KEY (organization_id, account_id) REFERENCES accounts (organization_id, id),
  FOREIGN KEY (organization_id, branch_id)  REFERENCES branches (organization_id, id)
);
CREATE UNIQUE INDEX payment_methods_code_key ON payment_methods (organization_id, lower(code));
CREATE INDEX payment_methods_account_idx ON payment_methods (organization_id, account_id);
SELECT enable_tenant_rls('payment_methods');
