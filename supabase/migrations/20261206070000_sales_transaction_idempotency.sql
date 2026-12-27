-- Migration: Add database-level sale transaction idempotency
-- Creates public.sales_transactions and updates public.record_sales_transaction
-- to prevent duplicate sales and duplicate inventory deductions on retries.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.sales_transactions (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  transaction_id text NOT NULL,
  user_id uuid NOT NULL,
  request_hash text NOT NULL,
  is_legacy_unverified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, transaction_id)
);

ALTER TABLE public.sales_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own sales_transactions" ON public.sales_transactions;
CREATE POLICY "Users can view their own sales_transactions"
  ON public.sales_transactions
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = public.current_tenant_id()
    AND user_id = auth.uid()
  );

REVOKE ALL ON public.sales_transactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.sales_transactions TO authenticated;

LOCK TABLE public.sales IN SHARE MODE;

CREATE INDEX IF NOT EXISTS sales_tenant_transaction_idx
  ON public.sales (tenant_id, transaction_id)
  WHERE transaction_id IS NOT NULL;

DO $$
DECLARE
  v_conflict_count integer;
BEGIN
  SELECT COUNT(*) INTO v_conflict_count
  FROM (
    SELECT tenant_id, transaction_id
    FROM public.sales
    WHERE transaction_id IS NOT NULL
    GROUP BY tenant_id, transaction_id
    HAVING COUNT(DISTINCT user_id) > 1
  ) conflicts;

  IF v_conflict_count > 0 THEN
    RAISE EXCEPTION 'Cannot backfill sales_transactions: % historical (tenant_id, transaction_id) pairs have conflicting user_id owners. Reconcile them manually before applying this migration.', v_conflict_count;
  END IF;
END $$;

INSERT INTO public.sales_transactions (tenant_id, transaction_id, user_id, request_hash, is_legacy_unverified, created_at)
SELECT
  s.tenant_id,
  s.transaction_id,
  s.user_id,
  'LEGACY_UNVERIFIED',
  true,
  MIN(s.created_at)
FROM public.sales s
WHERE s.transaction_id IS NOT NULL
  AND s.tenant_id IS NOT NULL
  AND s.user_id IS NOT NULL
GROUP BY s.tenant_id, s.transaction_id, s.user_id
ON CONFLICT (tenant_id, transaction_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.record_sales_transaction(
  p_tenant_id uuid,
  p_items jsonb,
  p_sale_date date DEFAULT current_date,
  p_payment_method text DEFAULT 'cash',
  p_customer_name text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_allow_override boolean DEFAULT false,
  p_override_reason text DEFAULT NULL,
  p_transaction_id text DEFAULT NULL
)
RETURNS TABLE(id uuid, transaction_id text, total_amount numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
#variable_conflict use_column
DECLARE
  v_item jsonb;
  v_product public.products%ROWTYPE;
  v_unit public.product_units%ROWTYPE;
  v_requested_base numeric;
  v_available_base numeric;
  v_available_cost numeric;
  v_unit_cost numeric;
  v_cogs numeric;
  v_transaction_id text := COALESCE(NULLIF(trim(COALESCE(p_transaction_id, '')), ''), 'TXN-' || gen_random_uuid()::text);
  v_sale_id uuid;
  v_total numeric;
  v_canonical_payload text;
  v_request_hash text;
  v_inserted_txn text;
  v_existing_user_id uuid;
  v_existing_hash text;
  v_is_legacy boolean;
BEGIN
  IF auth.uid() IS NULL OR public.current_tenant_id() IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'You cannot record sales for this business';
  END IF;
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one sale item is required';
  END IF;
  IF p_allow_override AND (NOT public.is_tenant_admin() OR NULLIF(trim(COALESCE(p_override_reason, '')), '') IS NULL) THEN
    RAISE EXCEPTION 'Only an administrator may override inventory, with a reason';
  END IF;

  v_canonical_payload := jsonb_build_object(
    'tenant_id', p_tenant_id,
    'items', (
      SELECT jsonb_agg(
        jsonb_build_object(
          'product_id', item.value->>'product_id',
          'product_unit_id', item.value->>'product_unit_id',
          'quantity', trim_scale((item.value->>'quantity')::numeric),
          'unit_price', trim_scale((item.value->>'unit_price')::numeric)
        )
        ORDER BY item.ord
      )
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS item(value, ord)
    ),
    'sale_date', p_sale_date,
    'payment_method', p_payment_method,
    'customer_name', NULLIF(trim(COALESCE(p_customer_name, '')), ''),
    'notes', NULLIF(trim(COALESCE(p_notes, '')), ''),
    'allow_override', COALESCE(p_allow_override, false),
    'override_reason', NULLIF(trim(COALESCE(p_override_reason, '')), '')
  )::text;

  v_request_hash := encode(extensions.digest(convert_to(v_canonical_payload, 'UTF8'), 'sha256'), 'hex');

  INSERT INTO public.sales_transactions (tenant_id, transaction_id, user_id, request_hash)
  VALUES (p_tenant_id, v_transaction_id, auth.uid(), v_request_hash)
  ON CONFLICT (tenant_id, transaction_id) DO NOTHING
  RETURNING public.sales_transactions.transaction_id INTO v_inserted_txn;

  IF v_inserted_txn IS NULL THEN
    SELECT st.user_id, st.request_hash, st.is_legacy_unverified
      INTO v_existing_user_id, v_existing_hash, v_is_legacy
      FROM public.sales_transactions st
      WHERE st.tenant_id = p_tenant_id
        AND st.transaction_id = v_transaction_id;

    IF COALESCE(v_is_legacy, false) THEN
      RAISE EXCEPTION 'Historical transaction % is legacy-unverified and requires manual reconciliation before retry', v_transaction_id;
    END IF;

    IF v_existing_user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Transaction ID belongs to another user';
    END IF;

    IF v_existing_hash IS DISTINCT FROM v_request_hash THEN
      RAISE EXCEPTION 'Transaction ID was already used for a different sale';
    END IF;

    RETURN QUERY
      SELECT s.id, s.transaction_id, s.total_amount
      FROM public.sales s
      WHERE s.tenant_id = p_tenant_id
        AND s.transaction_id = v_transaction_id
      ORDER BY s.created_at, s.id;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.sales s
    WHERE s.tenant_id = p_tenant_id
      AND s.transaction_id = v_transaction_id
  ) THEN
    RAISE EXCEPTION 'Historical transaction % is legacy-unverified and requires manual reconciliation before retry', v_transaction_id;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(value->>'product_id'))
  FROM jsonb_array_elements(p_items)
  ORDER BY value->>'product_id';

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    SELECT * INTO v_product FROM public.products p
      WHERE p.id = (v_item->>'product_id')::uuid AND p.tenant_id = p_tenant_id AND p.is_active = true;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product is unavailable'; END IF;

    SELECT * INTO v_unit FROM public.product_units pu
      WHERE pu.id = (v_item->>'product_unit_id')::uuid AND pu.product_id = v_product.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Selected unit does not belong to this product'; END IF;

    IF COALESCE((v_item->>'quantity')::numeric, 0) <= 0 OR COALESCE((v_item->>'unit_price')::numeric, -1) < 0 THEN
      RAISE EXCEPTION 'Quantity must be positive and price cannot be negative';
    END IF;

    v_requested_base := (v_item->>'quantity')::numeric * v_unit.base_unit_quantity;

    SELECT COALESCE(SUM(COALESCE(sr.base_quantity, sr.quantity, 0)), 0) INTO v_available_base
      FROM public.stock_records sr
      WHERE (sr.tenant_id = p_tenant_id OR sr.tenant_id IS NULL)
        AND (
          sr.product_id = v_product.id
          OR LOWER(TRIM(sr.item_name)) = LOWER(TRIM(v_product.name))
          OR sr.item_name ILIKE '%' || v_product.name || '%'
        );

    v_available_base := v_available_base - COALESCE((
      SELECT SUM(COALESCE(s.base_quantity, s.quantity, 0))
      FROM public.sales s
      WHERE (s.tenant_id = p_tenant_id OR s.tenant_id IS NULL)
        AND (
          s.product_id = v_product.id
          OR LOWER(TRIM(s.item_name)) = LOWER(TRIM(v_product.name))
          OR s.item_name ILIKE '%' || v_product.name || '%'
        )
    ), 0);

    IF v_requested_base > v_available_base AND NOT p_allow_override THEN
      RAISE EXCEPTION 'Insufficient stock for %: % base units available, % requested', v_product.name, GREATEST(v_available_base, 0), v_requested_base;
    END IF;

    SELECT COALESCE(SUM(COALESCE(sr.base_cost, sr.total_cost, 0)), 0) INTO v_available_cost
      FROM public.stock_records sr
      WHERE (sr.tenant_id = p_tenant_id OR sr.tenant_id IS NULL)
        AND (
          sr.product_id = v_product.id
          OR LOWER(TRIM(sr.item_name)) = LOWER(TRIM(v_product.name))
          OR sr.item_name ILIKE '%' || v_product.name || '%'
        );

    v_available_cost := v_available_cost - COALESCE((
      SELECT SUM(COALESCE(s.cogs_amount, 0))
      FROM public.sales s
      WHERE (s.tenant_id = p_tenant_id OR s.tenant_id IS NULL)
        AND (
          s.product_id = v_product.id
          OR LOWER(TRIM(s.item_name)) = LOWER(TRIM(v_product.name))
          OR s.item_name ILIKE '%' || v_product.name || '%'
        )
    ), 0);
    v_unit_cost := CASE WHEN v_available_base > 0 THEN GREATEST(v_available_cost, 0) / v_available_base ELSE 0 END;
    v_cogs := ROUND(v_requested_base * v_unit_cost, 2);

    INSERT INTO public.sales (
      user_id, tenant_id, product_id, item_name, unit_label, quantity, unit_price,
      sale_date, payment_method, customer_name, notes, paid_at, transaction_id,
      base_quantity, cogs_amount, inventory_override, override_reason
    ) VALUES (
      auth.uid(), p_tenant_id, v_product.id, v_product.name, v_unit.unit_label,
      (v_item->>'quantity')::numeric, (v_item->>'unit_price')::numeric,
      p_sale_date, p_payment_method, p_customer_name, p_notes,
      CASE WHEN p_payment_method = 'credit' THEN NULL ELSE now() END,
      v_transaction_id, v_requested_base, v_cogs, p_allow_override,
      CASE WHEN p_allow_override THEN trim(p_override_reason) ELSE NULL END
    ) RETURNING sales.id, sales.total_amount INTO v_sale_id, v_total;

    id := v_sale_id; transaction_id := v_transaction_id; total_amount := v_total; RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.record_sales_transaction(uuid, jsonb, date, text, text, text, boolean, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_sales_transaction(uuid, jsonb, date, text, text, text, boolean, text, text) TO authenticated;

COMMIT;
