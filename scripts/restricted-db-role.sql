-- Run as a PostgreSQL superuser (for example: sudo -u postgres psql -f scripts/restricted-db-role.sql)
-- to create the restricted application role used in production.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rati_app') THEN
    CREATE ROLE rati_app NOLOGIN;
  END IF;
END
$$;

-- Set the password and LOGIN attribute separately, then point DATABASE_URL at rati_app:
--   ALTER ROLE rati_app WITH LOGIN PASSWORD '<strong secret>';
SQL