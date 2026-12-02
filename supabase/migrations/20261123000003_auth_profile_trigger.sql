-- Wire the existing handle_new_user() function to fire on new Supabase Auth signups.
-- Without this trigger, new users get an auth.users row but no profiles row,
-- breaking all RLS policies and RPCs that read profiles for tenant_id / is_admin.
-- CREATE OR REPLACE TRIGGER is idempotent (Postgres 14+).

CREATE OR REPLACE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();
