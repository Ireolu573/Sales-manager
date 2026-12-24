-- Canonical permission defaults, staff permission enforcement (RLS + RPCs),
-- and secure administrator staff management RPCs.

CREATE OR REPLACE FUNCTION public.default_staff_permissions()
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT '{
    "can_record_sales": true,
    "can_view_history": true,
    "can_view_stock": false,
    "can_add_stock": false,
    "can_view_analytics": false,
    "can_manage_credit": false
  }'::jsonb;
$$;

CREATE OR REPLACE FUNCTION public.admin_permissions()
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT '{
    "can_record_sales": true,
    "can_view_history": true,
    "can_view_stock": true,
    "can_add_stock": true,
    "can_view_analytics": true,
    "can_manage_credit": true
  }'::jsonb;
$$;

-- Server-side permission helper used by RLS policies and SECURITY DEFINER RPCs.
-- Returns false (fail-closed) for unauthenticated callers, users without a tenant,
-- unknown permission keys, and NULL/malformed permission JSON.
CREATE OR REPLACE FUNCTION public.has_staff_permission(p_permission_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_tenant_id uuid;
  v_is_admin boolean;
  v_permissions jsonb;
  v_val jsonb;
  v_allowed_keys text[] := ARRAY[
    'can_record_sales',
    'can_view_history',
    'can_view_stock',
    'can_add_stock',
    'can_view_analytics',
    'can_manage_credit'
  ];
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN false;
  END IF;

  IF p_permission_key IS NULL OR NOT (p_permission_key = ANY(v_allowed_keys)) THEN
    RETURN false;
  END IF;

  SELECT p.tenant_id, p.is_admin, p.permissions
    INTO v_tenant_id, v_is_admin, v_permissions
  FROM public.profiles p
  WHERE p.id = v_caller_id;

  IF NOT FOUND OR v_tenant_id IS NULL THEN
    RETURN false;
  END IF;

  IF COALESCE(v_is_admin, false) THEN
    RETURN true;
  END IF;

  IF v_permissions IS NULL OR jsonb_typeof(v_permissions) <> 'object' THEN
    RETURN false;
  END IF;

  v_val := v_permissions -> p_permission_key;
  IF v_val IS NULL OR jsonb_typeof(v_val) <> 'boolean' THEN
    RETURN false;
  END IF;

  RETURN (v_val::text = 'true');
END;
$$;

ALTER TABLE public.profiles
  ALTER COLUMN permissions SET DEFAULT public.default_staff_permissions();

CREATE OR REPLACE FUNCTION public.create_business(
  p_name text, p_app_name text, p_brand_color text, p_logo_emoji text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_tenant_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NULLIF(trim(p_name), '') IS NULL THEN RAISE EXCEPTION 'A business name is required'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND tenant_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Your account already belongs to a business';
  END IF;
  INSERT INTO public.tenants(name, created_by) VALUES (trim(p_name), auth.uid()) RETURNING id INTO v_tenant_id;
  UPDATE public.profiles SET tenant_id = v_tenant_id, is_admin = true,
    permissions = public.admin_permissions()
    WHERE id = auth.uid();
  INSERT INTO public.company_settings(tenant_id, admin_id, company_name, app_name, brand_color, logo_emoji, onboarding_step, onboarding_complete)
    VALUES (v_tenant_id, auth.uid(), trim(p_name), COALESCE(NULLIF(trim(p_app_name), ''), 'Sales Manager'), COALESCE(NULLIF(trim(p_brand_color), ''), '#d97706'), COALESCE(NULLIF(trim(p_logo_emoji), ''), '🏢'), 2, false);
  RETURN v_tenant_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.join_business(p_invite_code text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_tenant_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to join a business'; END IF;
  SELECT id INTO v_tenant_id FROM public.tenants WHERE invite_code = lower(trim(p_invite_code));
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid invite code'; END IF;
  UPDATE public.profiles SET tenant_id = v_tenant_id, is_admin = false,
    permissions = public.default_staff_permissions()
    WHERE id = auth.uid() AND tenant_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Your account already belongs to a business'; END IF;
  RETURN v_tenant_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_staff_permissions(
  p_target_user_id uuid,
  p_permissions jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_caller_tenant_id uuid;
  v_target public.profiles%ROWTYPE;
  v_defaults jsonb := public.default_staff_permissions();
  v_existing jsonb;
  v_result jsonb := '{}'::jsonb;
  v_keys text[] := ARRAY[
    'can_record_sales',
    'can_view_history',
    'can_view_stock',
    'can_add_stock',
    'can_view_analytics',
    'can_manage_credit'
  ];
  v_key text;
  v_val jsonb;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_tenant_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  v_caller_tenant_id := public.current_tenant_id();
  IF v_caller_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Caller does not belong to a business';
  END IF;

  IF p_target_user_id IS NULL OR p_target_user_id = v_caller_id THEN
    RAISE EXCEPTION 'Administrators cannot modify their own permissions';
  END IF;

  IF p_permissions IS NULL OR jsonb_typeof(p_permissions) <> 'object' THEN
    RAISE EXCEPTION 'Permissions payload must be a JSON object';
  END IF;

  SELECT * INTO v_target
  FROM public.profiles
  WHERE id = p_target_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_target.tenant_id IS DISTINCT FROM v_caller_tenant_id THEN
    RAISE EXCEPTION 'Target staff member not found in your business';
  END IF;

  IF COALESCE(v_target.is_admin, false) THEN
    RAISE EXCEPTION 'Cannot modify permissions of another administrator';
  END IF;

  IF v_target.permissions IS NOT NULL AND jsonb_typeof(v_target.permissions) = 'object' THEN
    v_existing := v_target.permissions;
  ELSE
    v_existing := '{}'::jsonb;
  END IF;

  FOREACH v_key IN ARRAY v_keys LOOP
    IF p_permissions ? v_key THEN
      v_val := p_permissions -> v_key;
      IF jsonb_typeof(v_val) <> 'boolean' THEN
        RAISE EXCEPTION 'Permission % must be a boolean', v_key;
      END IF;
      v_result := v_result || jsonb_build_object(v_key, v_val);
    ELSIF (v_existing ? v_key) AND jsonb_typeof(v_existing -> v_key) = 'boolean' THEN
      v_result := v_result || jsonb_build_object(v_key, v_existing -> v_key);
    ELSE
      v_result := v_result || jsonb_build_object(v_key, v_defaults -> v_key);
    END IF;
  END LOOP;

  UPDATE public.profiles
  SET permissions = v_result
  WHERE id = p_target_user_id
    AND tenant_id = v_caller_tenant_id;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_staff_member(
  p_target_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_caller_tenant_id uuid;
  v_target public.profiles%ROWTYPE;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_tenant_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  v_caller_tenant_id := public.current_tenant_id();
  IF v_caller_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Caller does not belong to a business';
  END IF;

  IF p_target_user_id IS NULL OR p_target_user_id = v_caller_id THEN
    RAISE EXCEPTION 'Administrators cannot remove themselves';
  END IF;

  SELECT * INTO v_target
  FROM public.profiles
  WHERE id = p_target_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_target.tenant_id IS DISTINCT FROM v_caller_tenant_id THEN
    RAISE EXCEPTION 'Target staff member not found in your business';
  END IF;

  IF COALESCE(v_target.is_admin, false) THEN
    RAISE EXCEPTION 'Cannot remove another administrator';
  END IF;

  UPDATE public.profiles
  SET tenant_id = NULL,
      is_admin = false,
      permissions = public.default_staff_permissions()
  WHERE id = p_target_user_id
    AND tenant_id = v_caller_tenant_id;
END;
$$;

-- Enforce can_record_sales inside record_sales_transaction while preserving full
-- idempotency and COGS logic from 20261206070000_sales_transaction_idempotency.sql.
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
  IF NOT public.is_tenant_admin() AND NOT public.has_staff_permission('can_record_sales') THEN
    RAISE EXCEPTION 'You do not have permission to record sales';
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
      WHERE sr.tenant_id = p_tenant_id
        AND sr.product_id = v_product.id;

    v_available_base := v_available_base - COALESCE((
      SELECT SUM(COALESCE(s.base_quantity, s.quantity, 0))
      FROM public.sales s
      WHERE s.tenant_id = p_tenant_id
        AND s.product_id = v_product.id
    ), 0);

    IF v_requested_base > v_available_base AND NOT p_allow_override THEN
      RAISE EXCEPTION 'Insufficient stock for %: % base units available, % requested', v_product.name, GREATEST(v_available_base, 0), v_requested_base;
    END IF;

    SELECT COALESCE(SUM(COALESCE(sr.base_cost, sr.total_cost, 0)), 0) INTO v_available_cost
      FROM public.stock_records sr
      WHERE sr.tenant_id = p_tenant_id
        AND sr.product_id = v_product.id;

    v_available_cost := v_available_cost - COALESCE((
      SELECT SUM(COALESCE(s.cogs_amount, 0))
      FROM public.sales s
      WHERE s.tenant_id = p_tenant_id
        AND s.product_id = v_product.id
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

-- Enforce can_manage_credit inside record_credit_payment.
CREATE OR REPLACE FUNCTION public.record_credit_payment(
  p_sale_id uuid, p_amount numeric, p_payment_method text, p_note text DEFAULT NULL
)
RETURNS public.credit_payments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_sale public.sales%ROWTYPE; v_payment public.credit_payments%ROWTYPE; v_paid numeric;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT (public.is_tenant_admin() OR public.has_staff_permission('can_manage_credit')) THEN
    RAISE EXCEPTION 'Credit payment is not permitted';
  END IF;

  SELECT * INTO v_sale
  FROM public.sales s
  WHERE s.id = p_sale_id AND s.tenant_id = public.current_tenant_id()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Credit payment is not permitted';
  END IF;

  IF v_sale.payment_method IS DISTINCT FROM 'credit' THEN
    RAISE EXCEPTION 'Payments can only be recorded against credit sales';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment must be greater than zero';
  END IF;

  SELECT COALESCE(SUM(cp.amount), 0) INTO v_paid
  FROM public.credit_payments cp
  WHERE cp.sale_id = p_sale_id;

  IF p_amount > v_sale.total_amount - v_paid THEN
    RAISE EXCEPTION 'Payment exceeds the outstanding balance';
  END IF;

  INSERT INTO public.credit_payments(tenant_id, sale_id, amount, payment_method, note, received_by)
  VALUES (v_sale.tenant_id, p_sale_id, p_amount, p_payment_method, p_note, auth.uid())
  RETURNING * INTO v_payment;

  IF v_paid + p_amount >= v_sale.total_amount THEN
    UPDATE public.sales s SET paid_at = now(), paid_via = p_payment_method WHERE s.id = p_sale_id;
  END IF;

  RETURN v_payment;
END;
$$;

-- Enforce inventory/analytics read permissions inside get_inventory_summary while
-- preserving per-product low_stock_threshold from 20261123000002.
CREATE OR REPLACE FUNCTION public.get_inventory_summary(p_tenant_id uuid)
RETURNS TABLE (
  product_id uuid,
  item_name text,
  total_stock numeric,
  total_sold numeric,
  available_stock numeric,
  available_base_quantity numeric,
  status text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL OR public.current_tenant_id() IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  IF NOT (
    public.is_tenant_admin()
    OR public.has_staff_permission('can_view_stock')
    OR public.has_staff_permission('can_add_stock')
    OR public.has_staff_permission('can_view_analytics')
  ) THEN
    RAISE EXCEPTION 'You do not have permission to view inventory';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.name,
    inv.tot_stock::numeric,
    inv.tot_sold::numeric,
    GREATEST(inv.tot_stock - inv.tot_sold, 0)::numeric,
    GREATEST(inv.tot_stock - inv.tot_sold, 0)::numeric,
    CASE
      WHEN (inv.tot_stock - inv.tot_sold) <= 0 THEN 'out_of_stock'
      WHEN (inv.tot_stock - inv.tot_sold) <= p.low_stock_threshold THEN 'low_stock'
      ELSE 'in_stock'
    END::text
  FROM public.products p
  CROSS JOIN LATERAL (
    SELECT
      COALESCE((
        SELECT SUM(COALESCE(sr.base_quantity, sr.quantity, 0))
        FROM public.stock_records sr
        WHERE sr.tenant_id = p_tenant_id
          AND sr.product_id = p.id
      ), 0) AS tot_stock,
      COALESCE((
        SELECT SUM(COALESCE(s.base_quantity, s.quantity, 0))
        FROM public.sales s
        WHERE s.tenant_id = p_tenant_id
          AND s.product_id = p.id
      ), 0) AS tot_sold
  ) inv
  WHERE p.tenant_id = p_tenant_id AND p.is_active = true
  ORDER BY p.name;
END;
$$;

-- RLS enforcement for sales history, stock records, and credit payments.
DROP POLICY IF EXISTS sales_read_tenant ON public.sales;
CREATE POLICY sales_read_tenant ON public.sales FOR SELECT
  USING (
    tenant_id = public.current_tenant_id()
    AND (
      user_id = auth.uid()
      OR public.is_tenant_admin()
      OR public.has_staff_permission('can_view_history')
      OR public.has_staff_permission('can_view_analytics')
      OR (
        public.has_staff_permission('can_manage_credit')
        AND payment_method = 'credit'
      )
    )
  );

DROP POLICY IF EXISTS stock_records_read_tenant ON public.stock_records;
CREATE POLICY stock_records_read_tenant ON public.stock_records FOR SELECT
  USING (
    tenant_id = public.current_tenant_id()
    AND (
      public.is_tenant_admin()
      OR public.has_staff_permission('can_view_stock')
      OR public.has_staff_permission('can_add_stock')
      OR public.has_staff_permission('can_view_analytics')
    )
  );

DROP POLICY IF EXISTS stock_records_admin_insert ON public.stock_records;
DROP POLICY IF EXISTS stock_records_permitted_insert ON public.stock_records;
CREATE POLICY stock_records_permitted_insert ON public.stock_records FOR INSERT
  WITH CHECK (
    tenant_id = public.current_tenant_id()
    AND (
      public.is_tenant_admin()
      OR public.has_staff_permission('can_add_stock')
    )
    AND product_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.products p
      WHERE p.id = stock_records.product_id
        AND p.tenant_id = stock_records.tenant_id
    )
  );

DROP POLICY IF EXISTS stock_records_block_direct_update ON public.stock_records;
CREATE POLICY stock_records_block_direct_update ON public.stock_records FOR UPDATE
  USING (false);

DROP POLICY IF EXISTS credit_payments_tenant_access ON public.credit_payments;
CREATE POLICY credit_payments_tenant_access ON public.credit_payments FOR SELECT
  USING (
    tenant_id = public.current_tenant_id()
    AND (
      public.is_tenant_admin()
      OR public.has_staff_permission('can_manage_credit')
    )
  );

-- Explicit least-privilege function grants.
REVOKE ALL ON FUNCTION public.default_staff_permissions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.default_staff_permissions() TO authenticated;

REVOKE ALL ON FUNCTION public.admin_permissions() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.has_staff_permission(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_staff_permission(text) TO authenticated;

REVOKE ALL ON FUNCTION public.create_business(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_business(text, text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.join_business(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_business(text) TO authenticated;

REVOKE ALL ON FUNCTION public.update_staff_permissions(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_staff_permissions(uuid, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.remove_staff_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_staff_member(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.record_sales_transaction(uuid, jsonb, date, text, text, text, boolean, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_sales_transaction(uuid, jsonb, date, text, text, text, boolean, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.record_credit_payment(uuid, numeric, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_credit_payment(uuid, numeric, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_inventory_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_inventory_summary(uuid) TO authenticated;
