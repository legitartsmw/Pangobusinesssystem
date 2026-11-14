-- 0001_baseline
-- Extensions and the application database role (ADR-0003, ADR-0008, DATABASE_DESIGN §1).
-- Forward-only. Rollback note: nothing to roll back before any data exists; after that, restore from backup.

CREATE EXTENSION IF NOT EXISTS pgcrypto; -- gen_random_uuid(), digest()
CREATE EXTENSION IF NOT EXISTS pg_trgm;  -- trigram search for names, SKUs, barcodes

-- `app_user` is the privilege-holding role of the running application. It is NOLOGIN: a login
-- role is created per environment by the operator and granted membership
-- (GRANT app_user TO <login>), see docs/DEPLOYMENT_GUIDE.md. It can never bypass row-level
-- security and cannot create objects or roles (ADR-0003).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  ELSE
    ALTER ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END
$$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_user;

-- Tables and sequences created by later migrations (run by this same migrator role) are
-- usable by the application without per-migration GRANT boilerplate. Ledger and audit tables
-- tighten this explicitly in their own migrations (ADR-0005).
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_user;

-- The migration bookkeeping table is managed by the runner, never by the application.
REVOKE ALL ON TABLE schema_migrations FROM app_user;
