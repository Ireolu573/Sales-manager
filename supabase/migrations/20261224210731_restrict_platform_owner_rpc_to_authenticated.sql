-- Owner RPCs perform their own platform-owner authorization checks.
-- Prevent anonymous callers from reaching SECURITY DEFINER functions.
REVOKE ALL ON FUNCTION public.is_platform_owner() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_owner_dashboard_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_platform_owner() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_owner_dashboard_summary() TO authenticated;
