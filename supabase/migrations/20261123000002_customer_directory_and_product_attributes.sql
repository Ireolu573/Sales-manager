-- Applies two previously-local-only migrations to prod:
--   20261104120000_customer_directory.sql
--   20261109042624_product_catalogue_attributes.sql
-- All DDL is idempotent (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS / CREATE OR REPLACE).

-- ============================================================
-- PART 1: Customer directory (from 20261104120000)
-- ============================================================

-- Tenant-scoped customer directory for saved contact and credit details.
CREATE TABLE IF NOT EXISTS public.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(trim(name)) > 0),
  phone text,
  address text,
  credit_limit numeric CHECK (credit_limit IS NULL OR credit_limit >= 0),
  allow_credit boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS customers_tenant_normalized_name_uidx
  ON public.customers (tenant_id, lower(trim(name)));
CREATE INDEX IF NOT EXISTS customers_tenant_name_idx
  ON public.customers (tenant_id, name);

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS customers_tenant_select ON public.customers;
DROP POLICY IF EXISTS customers_tenant_insert ON public.customers;
DROP POLICY IF EXISTS customers_tenant_update ON public.customers;
DROP POLICY IF EXISTS customers_tenant_delete ON public.customers;
CREATE POLICY customers_tenant_select ON public.customers
  FOR SELECT USING (tenant_id = public.current_tenant_id());
CREATE POLICY customers_tenant_insert ON public.customers
  FOR INSERT WITH CHECK (tenant_id = public.current_tenant_id());
CREATE POLICY customers_tenant_update ON public.customers
  FOR UPDATE USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
CREATE POLICY customers_tenant_delete ON public.customers
  FOR DELETE USING (tenant_id = public.current_tenant_id() AND public.is_tenant_admin());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.customers TO authenticated;

-- Add customer_id FK to sales (preserves existing sales rows; no data loss).
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS customer_id uuid
  REFERENCES public.customers(id) ON DELETE SET NULL;

-- Backfill: create customers from unique customer_name values in existing sales.
-- ON CONFLICT DO NOTHING makes this idempotent.
INSERT INTO public.customers (tenant_id, name)
SELECT DISTINCT ON (s.tenant_id, lower(trim(s.customer_name)))
  s.tenant_id, trim(s.customer_name)
FROM public.sales s
WHERE s.tenant_id IS NOT NULL
  AND NULLIF(trim(s.customer_name), '') IS NOT NULL
ORDER BY s.tenant_id, lower(trim(s.customer_name)), s.created_at NULLS LAST
ON CONFLICT DO NOTHING;

-- Backfill: link existing sales rows to their new customer record.
UPDATE public.sales s
SET customer_id = c.id
FROM public.customers c
WHERE s.customer_id IS NULL
  AND s.tenant_id = c.tenant_id
  AND lower(trim(s.customer_name)) = lower(trim(c.name));

-- Trigger: auto-resolve customer_id from customer_name, enforce credit rules.
CREATE OR REPLACE FUNCTION public.link_sale_to_customer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_allow_credit boolean;
  v_credit_limit numeric;
  v_outstanding numeric;
  v_new_amount numeric;
BEGIN
  IF auth.uid() IS NULL OR NEW.tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'You cannot link customers outside your business';
  END IF;

  IF NEW.customer_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = NEW.customer_id AND c.tenant_id = NEW.tenant_id
    ) THEN
      RAISE EXCEPTION 'Customer does not belong to this business';
    END IF;
  ELSIF NEW.tenant_id IS NOT NULL AND NULLIF(trim(NEW.customer_name), '') IS NOT NULL THEN
    SELECT c.id INTO NEW.customer_id
    FROM public.customers c
    WHERE c.tenant_id = NEW.tenant_id
      AND lower(trim(c.name)) = lower(trim(NEW.customer_name))
    LIMIT 1;
  END IF;

  -- Enforce credit rules at the DB level.
  IF NEW.payment_method = 'credit'
     AND (TG_OP = 'INSERT' OR (
       TG_OP = 'UPDATE'
       AND (
         NEW.payment_method IS DISTINCT FROM OLD.payment_method
         OR NEW.quantity IS DISTINCT FROM OLD.quantity
         OR NEW.unit_price IS DISTINCT FROM OLD.unit_price
       )
     )) THEN
    IF NEW.customer_id IS NULL THEN
      RAISE EXCEPTION 'Add this customer to the customer directory before recording a credit sale';
    END IF;

    SELECT c.allow_credit, c.credit_limit
      INTO v_allow_credit, v_credit_limit
    FROM public.customers c
    WHERE c.id = NEW.customer_id AND c.tenant_id = NEW.tenant_id
    FOR UPDATE;

    IF NOT FOUND OR NOT COALESCE(v_allow_credit, false) THEN
      RAISE EXCEPTION 'Credit purchases are not enabled for this customer';
    END IF;

    SELECT COALESCE(SUM(GREATEST(
      s.total_amount - COALESCE((
        SELECT SUM(cp.amount) FROM public.credit_payments cp WHERE cp.sale_id = s.id
      ), 0), 0
    )), 0)
    INTO v_outstanding
    FROM public.sales s
    WHERE s.tenant_id = NEW.tenant_id
      AND s.customer_id = NEW.customer_id
      AND s.payment_method = 'credit';

    v_new_amount := COALESCE(NEW.quantity, 0) * COALESCE(NEW.unit_price, 0);
    IF v_credit_limit IS NOT NULL AND v_outstanding + v_new_amount > v_credit_limit THEN
      RAISE EXCEPTION 'This sale would exceed the customer credit limit of %', v_credit_limit;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sales_link_customer ON public.sales;
CREATE TRIGGER sales_link_customer
  BEFORE INSERT OR UPDATE OF customer_id, customer_name, tenant_id, payment_method, quantity, unit_price
  ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.link_sale_to_customer();

COMMENT ON TABLE public.customers IS 'Saved customer contact and credit settings, isolated by tenant.';
COMMENT ON COLUMN public.customers.credit_limit IS 'Optional maximum outstanding credit in the tenant currency; NULL means no configured limit.';

-- Trigger: keep customers.updated_at current on UPDATE.
CREATE OR REPLACE FUNCTION public.set_customer_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS customers_set_updated_at ON public.customers;
CREATE TRIGGER customers_set_updated_at
  BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.set_customer_updated_at();

-- Trigger: when a customer is added, back-link any matching historical sales.
CREATE OR REPLACE FUNCTION public.link_existing_sales_to_customer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NEW.tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'You cannot link sales outside your business';
  END IF;

  UPDATE public.sales s
  SET customer_id = NEW.id
  WHERE s.tenant_id = NEW.tenant_id
    AND s.customer_id IS NULL
    AND lower(trim(s.customer_name)) = lower(trim(NEW.name));

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.link_existing_sales_to_customer() FROM PUBLIC;

DROP TRIGGER IF EXISTS customers_link_existing_sales ON public.customers;
CREATE TRIGGER customers_link_existing_sales
  AFTER INSERT OR UPDATE OF name ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.link_existing_sales_to_customer();

-- ============================================================
-- PART 2: Product catalogue attributes (from 20261109042624)
-- ============================================================

-- Add grouping category and per-product low-stock threshold.
-- Existing products receive safe neutral defaults.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'other',
  ADD COLUMN IF NOT EXISTS low_stock_threshold numeric NOT NULL DEFAULT 5
    CHECK (low_stock_threshold >= 0);

COMMENT ON COLUMN public.products.category IS 'Inventory grouping: feeds, livestock, drugs, or other.';
COMMENT ON COLUMN public.products.low_stock_threshold IS 'Reorder alert threshold expressed in the product base unit.';

-- Update get_inventory_summary to use per-product low_stock_threshold instead of
-- the old hardcoded value of 5. Also tightens stock matching to tenant-scoped
-- product_id OR normalised item_name (removes the ILIKE wildcard for consistency
-- with the stricter version in 20261109042624).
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
          AND (sr.product_id = p.id OR LOWER(TRIM(sr.item_name)) = LOWER(TRIM(p.name)))
      ), 0) AS tot_stock,
      COALESCE((
        SELECT SUM(COALESCE(s.base_quantity, s.quantity, 0))
        FROM public.sales s
        WHERE s.tenant_id = p_tenant_id
          AND (s.product_id = p.id OR LOWER(TRIM(s.item_name)) = LOWER(TRIM(p.name)))
      ), 0) AS tot_sold
  ) inv
  WHERE p.tenant_id = p_tenant_id AND p.is_active = true
  ORDER BY p.name;
END;
$$;

REVOKE ALL ON FUNCTION public.get_inventory_summary(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_inventory_summary(uuid) TO authenticated;
