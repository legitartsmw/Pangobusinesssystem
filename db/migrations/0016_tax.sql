-- 0016_tax
-- Tax configuration (P2-LN04). Forward-only.
-- Rates are immutable once created (a rate change is a new rate); rules map a product tax class
-- to a rate for a date range. Calculation itself is pure code, so documents can snapshot results.

INSERT INTO permissions (code, module, description) VALUES
  ('accounting.tax.manage', 'finance', 'Create and archive tax rates and tax rules');
INSERT INTO role_permissions (organization_id, role_id, permission_code)
  SELECT r.organization_id, r.id, 'accounting.tax.manage'
    FROM roles r WHERE r.is_system AND r.name IN ('Owner', 'Admin', 'Accountant')
  ON CONFLICT DO NOTHING;

CREATE TABLE tax_rates (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code            text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 20),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  kind            text NOT NULL CHECK (kind IN ('standard', 'zero_rated', 'exempt')),
  rate_bps        integer NOT NULL CHECK (rate_bps BETWEEN 0 AND 100000), -- 1650 = 16.5%
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'standard' OR rate_bps = 0)
);
CREATE UNIQUE INDEX tax_rates_code_key ON tax_rates (organization_id, lower(code));
SELECT enable_tenant_rls('tax_rates');

CREATE FUNCTION tax_rate_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.rate_bps IS DISTINCT FROM OLD.rate_bps OR NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'tax_rate_frozen: code, kind and rate cannot change; create a new rate'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tax_rates_frozen BEFORE UPDATE ON tax_rates
  FOR EACH ROW EXECUTE FUNCTION tax_rate_frozen();

-- tax_class NULL is the organisation's default rule. products.tax_class is matched by value.
CREATE TABLE tax_rules (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  tax_class       text CHECK (tax_class IS NULL OR char_length(tax_class) BETWEEN 1 AND 40),
  tax_rate_id     uuid NOT NULL,
  effective_from  date NOT NULL,
  effective_to    date,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  FOREIGN KEY (organization_id, tax_rate_id) REFERENCES tax_rates (organization_id, id),
  EXCLUDE USING gist (organization_id WITH =, (coalesce(tax_class, '')) WITH =,
                      daterange(effective_from, effective_to, '[]') WITH &&)
);
SELECT enable_tenant_rls('tax_rules');
