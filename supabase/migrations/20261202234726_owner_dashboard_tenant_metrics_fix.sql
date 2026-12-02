-- Avoid multiplying each tenant's sales by its number of staff members in
-- the recent-shops rollup.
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
          (SELECT COUNT(*) FROM public.profiles p WHERE p.tenant_id = t.id) AS user_count,
          (SELECT COALESCE(SUM(s.total_amount), 0) FROM public.sales s WHERE s.tenant_id = t.id) AS revenue
        FROM public.tenants t
        LEFT JOIN public.company_settings cs ON cs.tenant_id = t.id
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
