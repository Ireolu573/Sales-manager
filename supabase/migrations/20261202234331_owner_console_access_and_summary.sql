-- Platform-level access is intentionally separate from tenant administration.
-- Bootstrap the first owner from the Supabase SQL editor after deployment:
-- INSERT INTO public.platform_admins (user_id)
-- SELECT id FROM auth.users WHERE email = 'owner@example.com';

CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS platform_admins_read_own ON public.platform_admins;
CREATE POLICY platform_admins_read_own ON public.platform_admins
  FOR SELECT TO authenticated
  USING ((select auth.uid()) = user_id);

GRANT SELECT ON public.platform_admins TO authenticated;

CREATE OR REPLACE FUNCTION public.is_platform_owner()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.platform_admins
    WHERE user_id = auth.uid()
  );
$$;

REVOKE ALL ON FUNCTION public.is_platform_owner() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_platform_owner() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_owner_dashboard_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_platform_owner() THEN
    RAISE EXCEPTION 'Owner access is required';
  END IF;

  SELECT jsonb_build_object(
    'total_tenants', (SELECT COUNT(*) FROM public.tenants),
    'active_tenants', (SELECT COUNT(*) FROM public.company_settings WHERE onboarding_complete = true),
    'total_users', (SELECT COUNT(*) FROM public.profiles),
    'total_sales', (SELECT COUNT(*) FROM public.sales),
    'total_revenue', (SELECT COALESCE(SUM(total_amount), 0) FROM public.sales),
    'revenue_last_30_days', (
      SELECT COALESCE(SUM(total_amount), 0)
      FROM public.sales
      WHERE sale_date >= current_date - 29
    ),
    'outstanding_credit', (
      SELECT COALESCE(SUM(GREATEST(
        s.total_amount - COALESCE((
          SELECT SUM(cp.amount) FROM public.credit_payments cp WHERE cp.sale_id = s.id
        ), 0), 0
      )), 0)
      FROM public.sales s
      WHERE s.payment_method = 'credit'
    ),
    'recent_tenants', COALESCE((
      SELECT jsonb_agg(to_jsonb(row))
      FROM (
        SELECT
          t.id,
          t.name,
          t.created_at,
          COALESCE(cs.onboarding_complete, false) AS onboarding_complete,
          COUNT(DISTINCT p.id) AS user_count,
          COALESCE(SUM(s.total_amount), 0) AS revenue
        FROM public.tenants t
        LEFT JOIN public.company_settings cs ON cs.tenant_id = t.id
        LEFT JOIN public.profiles p ON p.tenant_id = t.id
        LEFT JOIN public.sales s ON s.tenant_id = t.id
        GROUP BY t.id, t.name, t.created_at, cs.onboarding_complete
        ORDER BY t.created_at DESC
        LIMIT 8
      ) row
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_owner_dashboard_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_owner_dashboard_summary() TO authenticated;
