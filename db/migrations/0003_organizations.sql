-- 0003_organizations
-- Tenant root and the reference data that makes country/currency configuration data, not code
-- (DATABASE_DESIGN, P1-LN01). Forward-only.
-- RLS: `organizations` is keyed by its own id; the policy (id = current_org_id()) arrives with
-- P1-LN04. `currencies` and `countries` are global, read-only reference data for the application.

CREATE TABLE currencies (
  code                char(3)  PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  name                text     NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  minor_unit_exponent smallint NOT NULL CHECK (minor_unit_exponent BETWEEN 0 AND 6),
  active              boolean  NOT NULL DEFAULT true
);

CREATE TABLE countries (
  code                  char(2) PRIMARY KEY CHECK (code ~ '^[A-Z]{2}$'),
  name                  text    NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  default_currency_code char(3) NOT NULL REFERENCES currencies (code),
  default_timezone      text    NOT NULL,
  active                boolean NOT NULL DEFAULT true
);

-- Reference data changes through migrations, never through the running application.
REVOKE INSERT, UPDATE, DELETE ON currencies, countries FROM app_user;

CREATE TABLE organizations (
  id                      uuid        PRIMARY KEY,
  name                    text        NOT NULL
    CHECK (char_length(name) BETWEEN 2 AND 200 AND name = btrim(name)),
  legal_name              text        NOT NULL
    CHECK (char_length(legal_name) BETWEEN 2 AND 200 AND legal_name = btrim(legal_name)),
  country_code            char(2)     NOT NULL REFERENCES countries (code),
  functional_currency     char(3)     NOT NULL REFERENCES currencies (code),
  timezone                text        NOT NULL,
  fiscal_year_start_month smallint    NOT NULL DEFAULT 1
    CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  status                  text        NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended', 'closed')),
  version                 integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX organizations_country_idx  ON organizations (country_code);
CREATE INDEX organizations_currency_idx ON organizations (functional_currency);

-- Organisations are closed, never deleted (history must stay attributable).
REVOKE DELETE ON organizations FROM app_user;

CREATE FUNCTION organizations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'invalid time zone: %', NEW.timezone USING ERRCODE = '22023';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id THEN
      RAISE EXCEPTION 'organization id is immutable' USING ERRCODE = '23514';
    END IF;
    -- Every posted amount is denominated in the functional currency and tied to the country's
    -- rules; changing either would silently change the meaning of historical records.
    IF NEW.country_code <> OLD.country_code OR NEW.functional_currency <> OLD.functional_currency THEN
      RAISE EXCEPTION 'country and functional currency cannot change after creation'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'version must increase by exactly one' USING ERRCODE = '23514';
    END IF;
    NEW.created_at := OLD.created_at;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER organizations_guard
  BEFORE INSERT OR UPDATE ON organizations
  FOR EACH ROW EXECUTE FUNCTION organizations_guard();

-- Reference data. Adding another country or currency is one more INSERT in a later migration.
INSERT INTO currencies (code, name, minor_unit_exponent) VALUES
  ('MWK', 'Malawian Kwacha',        2),
  ('USD', 'United States Dollar',   2),
  ('ZAR', 'South African Rand',     2),
  ('ZMW', 'Zambian Kwacha',         2),
  ('TZS', 'Tanzanian Shilling',     2);

INSERT INTO countries (code, name, default_currency_code, default_timezone) VALUES
  ('MW', 'Malawi', 'MWK', 'Africa/Blantyre');
