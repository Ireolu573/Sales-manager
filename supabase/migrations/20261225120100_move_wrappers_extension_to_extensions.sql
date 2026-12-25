-- Record production schema state: keep the wrappers extension in the extensions
-- schema instead of public. Safe and idempotent when wrappers is absent.

CREATE SCHEMA IF NOT EXISTS extensions;

DO $$
DECLARE
  v_schema text;
BEGIN
  SELECT n.nspname
    INTO v_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'wrappers';

  IF v_schema = 'public' THEN
    ALTER EXTENSION wrappers SET SCHEMA extensions;
  END IF;
END;
$$;
