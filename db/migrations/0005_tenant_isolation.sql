-- 0005_tenant_isolation
-- Row-level security for every tenant table (ADR-0003, P1-LN04). Forward-only.
--
-- Model: the application runs each request as role `app_user` (SET LOCAL ROLE) with
-- `app.org_id` set for the transaction. A statement with no tenant set sees zero rows (fail
-- closed). The outbox relay is the one legitimate cross-tenant actor and gets its own narrowly
-- scoped role. NOTE for operators: the migrator role must be a superuser or have BYPASSRLS,
-- because FORCE ROW LEVEL SECURITY also binds table owners.

CREATE FUNCTION current_org_id() RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;

CREATE FUNCTION current_user_id() RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outbox_relay') THEN
    CREATE ROLE outbox_relay NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  ELSE
    ALTER ROLE outbox_relay NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA public TO outbox_relay;

-- Every later migration that creates a tenant table calls this once:
--   SELECT enable_tenant_rls('table_name');
-- It enables and FORCES row-level security, installs the standard policy, and (when the table
-- has an `id`) adds UNIQUE (organization_id, id) so other tenant tables can reference it with a
-- composite foreign key (organization_id, parent_id) -> parent (organization_id, id), which makes
-- a cross-tenant reference impossible even by mistake.
CREATE FUNCTION enable_tenant_rls(target regclass) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  table_name text := (SELECT relname FROM pg_class WHERE oid = target);
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = target AND attname = 'organization_id' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'table % has no organization_id column', target;
  END IF;

  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', target);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s FOR ALL TO app_user
       USING (organization_id = current_org_id()) WITH CHECK (organization_id = current_org_id())',
    target);

  IF EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid = target AND attname = 'id' AND NOT attisdropped
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = target AND conname = table_name || '_org_id_key'
  ) THEN
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I UNIQUE (organization_id, id)',
                   target, table_name || '_org_id_key');
  END IF;
END
$$;
REVOKE ALL ON FUNCTION enable_tenant_rls(regclass) FROM PUBLIC;

SELECT enable_tenant_rls('outbox_events');
SELECT enable_tenant_rls('outbox_sequences');
SELECT enable_tenant_rls('idempotency_keys');

-- The organisation row is its own tenant: visible and writable only for the current organisation.
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON organizations FOR ALL TO app_user
  USING (id = current_org_id()) WITH CHECK (id = current_org_id());

-- Least privilege on the outbox. Requests may only append events and read their own; delivery
-- state belongs to the relay.
REVOKE UPDATE, DELETE ON outbox_events FROM app_user;

CREATE POLICY relay_access ON outbox_events FOR ALL TO outbox_relay USING (true) WITH CHECK (true);
GRANT SELECT, DELETE ON outbox_events TO outbox_relay;
GRANT UPDATE (status, attempts, available_at, last_error, delivered_at) ON outbox_events TO outbox_relay;

-- Relay bookkeeping: no organization_id, never touched by requests.
REVOKE ALL ON processed_events FROM app_user;
GRANT SELECT, INSERT, DELETE ON processed_events TO outbox_relay;
