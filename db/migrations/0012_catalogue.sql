-- 0012_catalogue
-- Units, conversions, categories, products and barcodes (P1-LN09). Forward-only.

CREATE TABLE units (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code            text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{0,19}$'),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX units_code_key ON units (organization_id, code);
SELECT enable_tenant_rls('units');

-- 1 <from> = <factor> <to>. The reverse direction is derived (and rounded) by the application.
CREATE TABLE unit_conversions (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  from_unit_id    uuid NOT NULL,
  to_unit_id      uuid NOT NULL,
  factor          numeric(18,8) NOT NULL CHECK (factor > 0),
  FOREIGN KEY (organization_id, from_unit_id) REFERENCES units (organization_id, id),
  FOREIGN KEY (organization_id, to_unit_id)   REFERENCES units (organization_id, id),
  CHECK (from_unit_id <> to_unit_id)
);
CREATE UNIQUE INDEX unit_conversions_pair_key ON unit_conversions (organization_id, from_unit_id, to_unit_id);
SELECT enable_tenant_rls('unit_conversions');

CREATE TABLE product_categories (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  parent_id       uuid,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80 AND name = btrim(name)),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX product_categories_name_key
  ON product_categories (organization_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'), lower(name));
SELECT enable_tenant_rls('product_categories');
-- Self reference added after the helper has created UNIQUE (organization_id, id).
ALTER TABLE product_categories
  ADD FOREIGN KEY (organization_id, parent_id) REFERENCES product_categories (organization_id, id);

CREATE TABLE products (
  id                       uuid PRIMARY KEY,
  organization_id          uuid NOT NULL REFERENCES organizations(id),
  sku                      text NOT NULL CHECK (sku ~ '^[A-Z0-9][A-Z0-9._-]{0,39}$'),
  name                     text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200 AND name = btrim(name)),
  description              text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  kind                     text NOT NULL CHECK (kind IN ('good', 'service')),
  category_id              uuid,
  base_unit_id             uuid NOT NULL,
  track_stock              boolean NOT NULL DEFAULT false,
  track_batch              boolean NOT NULL DEFAULT false,
  track_expiry             boolean NOT NULL DEFAULT false,
  tax_class                text CHECK (tax_class IS NULL OR char_length(tax_class) BETWEEN 1 AND 40),
  -- Minor units of the organisation's functional currency; NULL = no default.
  default_sale_price_minor bigint CHECK (default_sale_price_minor IS NULL OR default_sale_price_minor >= 0),
  default_cost_minor       bigint CHECK (default_cost_minor IS NULL OR default_cost_minor >= 0),
  status                   text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, category_id)  REFERENCES product_categories (organization_id, id),
  FOREIGN KEY (organization_id, base_unit_id) REFERENCES units (organization_id, id),
  -- Services are not stocked; batch and expiry only make sense for stocked goods.
  CHECK (kind = 'good' OR NOT (track_stock OR track_batch OR track_expiry)),
  CHECK (track_stock OR NOT (track_batch OR track_expiry))
);
CREATE UNIQUE INDEX products_sku_key ON products (organization_id, sku);
CREATE INDEX products_status_idx ON products (organization_id, status, name, id);
CREATE INDEX products_category_idx ON products (organization_id, category_id);
CREATE INDEX products_name_trgm_idx ON products USING gin (name gin_trgm_ops);
SELECT enable_tenant_rls('products');

CREATE TABLE product_barcodes (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  product_id      uuid NOT NULL,
  barcode         text NOT NULL CHECK (barcode ~ '^[A-Za-z0-9._-]{1,64}$'),
  FOREIGN KEY (organization_id, product_id) REFERENCES products (organization_id, id) ON DELETE CASCADE
);
-- The lookup path: one index probe.
CREATE UNIQUE INDEX product_barcodes_barcode_key ON product_barcodes (organization_id, barcode);
CREATE INDEX product_barcodes_product_idx ON product_barcodes (organization_id, product_id);
SELECT enable_tenant_rls('product_barcodes');

-- Common units for organisations that already exist; new organisations get the same set at registration.
INSERT INTO units (id, organization_id, code, name)
  SELECT gen_random_uuid(), o.id, u.code, u.name FROM organizations o
  CROSS JOIN (VALUES ('piece','Piece'),('kg','Kilogram'),('g','Gram'),('litre','Litre'),('ml','Millilitre'),
                     ('box','Box'),('dozen','Dozen'),('hour','Hour')) AS u(code, name);
INSERT INTO unit_conversions (id, organization_id, from_unit_id, to_unit_id, factor)
  SELECT gen_random_uuid(), a.organization_id, a.id, b.id, c.factor
    FROM (VALUES ('dozen','piece',12),('kg','g',1000),('litre','ml',1000)) AS c(f, t, factor)
    JOIN units a ON a.code = c.f JOIN units b ON b.code = c.t AND b.organization_id = a.organization_id;
