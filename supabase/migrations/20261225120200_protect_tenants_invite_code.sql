-- Prevent direct anon/authenticated updates to public.tenants.invite_code
-- while preserving legitimate tenant updates and SECURITY DEFINER RPC updates.
--
-- Execution context semantics:
--   - This trigger function MUST remain SECURITY INVOKER (the default).
--   - Direct PostgREST updates execute with current_user = 'anon' or 'authenticated',
--     so changes to invite_code are rejected.
--   - public.regenerate_invite_code() is SECURITY DEFINER (owned by the migration
--     role, e.g. postgres), so current_user switches to the function owner and is
--     allowed to update invite_code.
--   - Service-role and migration maintenance execute as roles outside
--     ('anon', 'authenticated'), so they remain unaffected.

CREATE OR REPLACE FUNCTION public.prevent_direct_invite_code_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF NEW.invite_code IS DISTINCT FROM OLD.invite_code
     AND current_user IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'Invite codes can only be changed through regenerate_invite_code()';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_direct_invite_code_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prevent_direct_invite_code_update ON public.tenants;
CREATE TRIGGER trg_prevent_direct_invite_code_update
  BEFORE UPDATE OF invite_code
  ON public.tenants
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_direct_invite_code_update();
