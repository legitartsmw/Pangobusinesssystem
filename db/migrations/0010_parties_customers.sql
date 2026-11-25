-- 0010_parties_customers
-- Shared party master and customers (P1-LN07). Forward-only.

-- Needed to normalise national phone numbers to E.164 from the organisation's country.
ALTER TABLE countries ADD COLUMN calling_code text CHECK (calling_code ~ '^\+[1-9][0-9]{0,3}$');
UPDATE countries SET calling_code = '+265' WHERE code = 'MW';

-- One row per real-world person or company, whatever roles it plays (customer now, supplier in
-- P1-LN08). The tax id is unique per organisation so a taxpayer can never be two parties.
CREATE TABLE parties (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  display_name    text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 200 AND display_name = btrim(display_name)),
  legal_name      text CHECK (legal_name IS NULL OR char_length(legal_name) BETWEEN 1 AND 200),
  tax_id          text CHECK (tax_id IS NULL OR char_length(tax_id) BETWEEN 1 AND 40),
  email           text CHECK (email IS NULL OR (char_length(email) <= 254 AND email = lower(email))),
  phones          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(phones) <= 5),
  addresses       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(addresses) = 'array' AND jsonb_array_length(addresses) <= 5),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX parties_tax_id_key ON parties (organization_id, tax_id) WHERE tax_id IS NOT NULL;
CREATE INDEX parties_email_idx ON parties (organization_id, email) WHERE email IS NOT NULL;
CREATE INDEX parties_phones_idx ON parties USING gin (phones);
CREATE INDEX parties_name_idx ON parties (organization_id, display_name, id);
CREATE INDEX parties_name_trgm_idx ON parties USING gin (display_name gin_trgm_ops);
SELECT enable_tenant_rls('parties');

CREATE TABLE customers (
  id                 uuid PRIMARY KEY,
  organization_id    uuid NOT NULL REFERENCES organizations(id),
  party_id           uuid NOT NULL,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  payment_terms_days integer NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365),
  -- Minor units of the organisation's functional currency; NULL means no limit.
  credit_limit_minor bigint CHECK (credit_limit_minor IS NULL OR credit_limit_minor >= 0),
  tags               text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 10),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, party_id) REFERENCES parties (organization_id, id)
);
CREATE UNIQUE INDEX customers_party_key ON customers (organization_id, party_id);
CREATE INDEX customers_status_idx ON customers (organization_id, status);
CREATE INDEX customers_tags_idx ON customers USING gin (tags);
SELECT enable_tenant_rls('customers');
