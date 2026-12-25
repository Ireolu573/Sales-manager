-- Baseline migration for production function public.generate_invite_code() and
-- its BEFORE INSERT trigger on public.tenants. Both already exist in production
-- and are required by historical migrations 20261108225326 and 20261108225337.

CREATE OR REPLACE FUNCTION public.generate_invite_code()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.invite_code IS NULL THEN
    NEW.invite_code := lower(substring(replace(gen_random_uuid()::text, '-', '') from 1 for 8));
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS set_invite_code ON public.tenants;
CREATE TRIGGER set_invite_code
  BEFORE INSERT ON public.tenants
  FOR EACH ROW
  EXECUTE FUNCTION public.generate_invite_code();
