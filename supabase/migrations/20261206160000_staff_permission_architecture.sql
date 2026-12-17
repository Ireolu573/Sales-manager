-- Canonical permission defaults and secure administrator staff management RPCs.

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

REVOKE ALL ON FUNCTION public.update_staff_permissions(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_staff_permissions(uuid, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.remove_staff_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_staff_member(uuid) TO authenticated;
