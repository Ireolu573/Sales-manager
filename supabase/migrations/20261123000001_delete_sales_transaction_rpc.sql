-- Apply delete_sales_transaction RPC that was missing from prod.
-- Combines 20260822144000 (initial) and 20260827000001 (authorization hardening).
-- CREATE OR REPLACE is idempotent.

-- Step 1: Initial secure delete RPC.
CREATE OR REPLACE FUNCTION public.delete_sales_transaction(
  p_sale_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_sale public.sales%ROWTYPE;
  v_current_tenant_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  -- Lock the row before reading; avoids TOCTOU with concurrent deletes.
  SELECT * INTO v_sale
  FROM public.sales
  WHERE id = p_sale_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale not found or access denied';
  END IF;

  v_current_tenant_id := public.current_tenant_id();

  -- Allow if: caller owns the sale row, OR caller is an admin in the same tenant.
  -- current_tenant_id() can be NULL when a profile row is missing; handle gracefully.
  IF v_sale.user_id = auth.uid() THEN
    NULL; -- owner, allowed
  ELSIF v_current_tenant_id IS NOT NULL
      AND v_sale.tenant_id = v_current_tenant_id
      AND public.is_tenant_admin() THEN
    NULL; -- tenant admin, allowed
  ELSE
    RAISE EXCEPTION 'Sale not found or access denied';
  END IF;

  DELETE FROM public.sales
  WHERE id = p_sale_id
    AND (
      user_id = auth.uid()
      OR (tenant_id = v_current_tenant_id AND public.is_tenant_admin())
    );

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale not found or access denied';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_sales_transaction(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_sales_transaction(uuid) TO authenticated;
