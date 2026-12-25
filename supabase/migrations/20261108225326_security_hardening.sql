REVOKE EXECUTE ON FUNCTION public.create_business(text, text, text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.join_business(text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.record_sales_transaction(uuid, jsonb, date, text, text, text, boolean, text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.record_credit_payment(uuid, numeric, text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.delete_sales_transaction(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.get_inventory_summary(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.generate_invite_code() FROM anon;

REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM anon, authenticated;
DO $$
BEGIN
  IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM anon, authenticated';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.has_permission(p_key text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT COALESCE((permissions ->> p_key)::boolean, false)
  FROM public.profiles
  WHERE id = auth.uid()
$$;
REVOKE EXECUTE ON FUNCTION public.has_permission(text) FROM anon;
GRANT EXECUTE ON FUNCTION public.has_permission(text) TO authenticated;

DROP POLICY IF EXISTS sales_read_tenant ON public.sales;
CREATE POLICY sales_read_tenant ON public.sales
  FOR SELECT
  USING (
    tenant_id = public.current_tenant_id()
    AND (
      public.is_tenant_admin()
      OR user_id = auth.uid()
      OR public.has_permission('can_view_analytics')
      OR public.has_permission('can_manage_credit')
    )
  );