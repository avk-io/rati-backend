-- Restricted application role bootstrap.
--
-- Run scripts/restricted-db-role.sql as a PostgreSQL superuser first to create
-- rati_app. This migration then grants the restricted privileges when that
-- role exists; otherwise it is a no-op so normal migrate deploy runs succeed.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rati_app') THEN
    RAISE NOTICE 'Role rati_app does not exist yet; skipping grants. Run scripts/restricted-db-role.sql as a superuser.';
    RETURN;
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO rati_app', current_database());
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rati_app') THEN
    RETURN;
  END IF;

  EXECUTE 'GRANT USAGE ON SCHEMA public TO rati_app';
  EXECUTE 'REVOKE CREATE ON SCHEMA public FROM rati_app';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rati_app';
  EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "AuditLog", "LedgerEntry" FROM rati_app';
  EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO rati_app';
END
$$;