-- 029_revoke_public_api_access.sql
-- Close the public API roles out of the public schema.
--
-- The frontend ships the anon key and uses it for sign-in only. Every table read
-- and write goes through the backend's service_role key. Supabase still grants
-- anon and authenticated full rights on each table, so row-level security was
-- the only thing in the way, and the runner's own schema_migrations table was
-- created without it. Anyone holding the anon key could delete a row there and
-- make the next deploy re-run an old migration.
--
-- Default privileges are changed too, so a table created later by this role does
-- not come back with the same grants.
--
-- Impact
-- ------
-- None for the backend. The runner connects as the table owner, which row-level
-- security does not restrict. A future feature that reads a table straight from
-- the browser needs an explicit GRANT and a policy.
--
-- Rollback
-- --------
--   ALTER TABLE public.schema_migrations DISABLE ROW LEVEL SECURITY;
--   GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;
--   GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;
--   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
--   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
--
-- Idempotent.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;

COMMIT;
