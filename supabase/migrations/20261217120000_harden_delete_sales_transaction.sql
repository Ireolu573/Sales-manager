-- Harden delete_sales_transaction and protect credit payment history.
--
-- Fixes:
--  1. A staff member who recorded a sale could delete it even after being removed
--     from the business (or moved to another one): the "owner" branch never checked
--     tenant membership. The caller must now belong to the sale's tenant, always.
--  2. Deleting a sale cascade-deleted its credit_payments, silently destroying
--     payment history. The RPC now refuses, and the foreign key no longer cascades
--     from sales to credit_payments, so no code path can do it by accident.
--  3. anon no longer has EXECUTE on this function (explicit grants from the initial
--     schema were not removed by REVOKE ... FROM PUBLIC).
--
-- Deliberately unchanged (product decision, see notes in the PR/hand-off):
--  - Staff may still delete a sale they recorded themselves, within their own business.
--  - The sales_transactions idempotency row is kept after a delete (a tombstone), so a
--    late offline retry cannot resurrect a deleted sale.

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
  v_tenant_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  v_tenant_id := public.current_tenant_id();
  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sale not found or access denied';
  END IF;

  -- Scoping the lookup to the caller's tenant means "not yours" and "does not
  -- exist" produce the same error, so sale ids from other businesses are not revealed.
  SELECT * INTO v_sale
  FROM public.sales
  WHERE id = p_sale_id
    AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale not found or access denied';
  END IF;

  IF NOT (COALESCE(public.is_tenant_admin(), false) OR v_sale.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Sale not found or access denied';
  END IF;

  IF EXISTS (SELECT 1 FROM public.credit_payments cp WHERE cp.sale_id = p_sale_id) THEN
    RAISE EXCEPTION 'This sale has recorded credit payments and cannot be deleted';
  END IF;

  DELETE FROM public.sales
  WHERE id = p_sale_id
    AND tenant_id = v_tenant_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_sales_transaction(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_sales_transaction(uuid) TO authenticated;

-- NO ACTION (not RESTRICT): the check runs at the end of the statement, so deleting a
-- whole tenant (which cascades to both sales and credit_payments) still works.
ALTER TABLE public.credit_payments
  DROP CONSTRAINT IF EXISTS credit_payments_sale_id_fkey;
ALTER TABLE public.credit_payments
  ADD CONSTRAINT credit_payments_sale_id_fkey
  FOREIGN KEY (sale_id) REFERENCES public.sales(id) ON DELETE NO ACTION;
