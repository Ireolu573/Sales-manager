-- Secure invite-code regeneration RPC and persistent per-user rate limiting for join_business().

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ---------------------------------------------------------------------------
-- 1. Administrator-only invite-code regeneration
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.regenerate_invite_code()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_tenant_id uuid;
  v_new_code text;
  v_attempt integer := 0;
  v_max_attempts CONSTANT integer := 10;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_tenant_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  v_tenant_id := public.current_tenant_id();
  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Caller does not belong to a business';
  END IF;

  LOOP
    v_attempt := v_attempt + 1;
    -- 6 random bytes -> 12 lowercase hex characters (48 bits of entropy).
    v_new_code := encode(gen_random_bytes(6), 'hex');

    BEGIN
      UPDATE public.tenants
      SET invite_code = v_new_code
      WHERE id = v_tenant_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Business not found';
      END IF;

      RETURN v_new_code;
    EXCEPTION
      WHEN unique_violation THEN
        IF v_attempt >= v_max_attempts THEN
          RAISE EXCEPTION 'Unable to generate a unique invite code. Please try again.';
        END IF;
    END;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.regenerate_invite_code() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.regenerate_invite_code() TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Private per-user rate-limit state for join_business()
-- ---------------------------------------------------------------------------
-- Policy:
--   - Keyed by authenticated user_id only (no raw invite codes stored).
--   - Maximum 5 invalid attempts per 15-minute window.
--   - Successful joins do not increment the counter and clear existing state.
--   - Once the window expires, the counter resets to 0 on the next attempt.
--   - Row-level locking (FOR UPDATE) serializes concurrent attempts per user.
CREATE TABLE IF NOT EXISTS public.join_business_rate_limits (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.join_business_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.join_business_rate_limits FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Backward-compatible versioned join RPC: public.join_business_v2(text)
-- ---------------------------------------------------------------------------
-- IMPORTANT:
--   - Legacy public.join_business(text) returning uuid is intentionally left
--     UNCHANGED during the client transition window so old browsers, cached
--     PWAs, and existing Android WebViews do not treat a JSONB { ok: false }
--     payload as HTTP 200 success.
--   - Legacy public.join_business(text) is NOT rate-limited because raising an
--     exception in PostgreSQL rolls back same-transaction counter updates.
--     Until legacy public.join_business(text) is revoked or dropped after
--     client rollover, it remains a temporary rate-limit bypass.

CREATE OR REPLACE FUNCTION public.join_business_v2(p_invite_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_existing_tenant_id uuid;
  v_tenant_id uuid;
  v_normalized_code text;
  v_attempts integer;
  v_window_start timestamptz;
  v_retry_after integer;
  v_max_attempts CONSTANT integer := 5;
  v_window CONSTANT interval := interval '15 minutes';
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Sign in to join a business';
  END IF;

  SELECT p.tenant_id INTO v_existing_tenant_id
  FROM public.profiles p
  WHERE p.id = v_caller_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found';
  END IF;

  IF v_existing_tenant_id IS NOT NULL THEN
    RAISE EXCEPTION 'Your account already belongs to a business';
  END IF;

  -- Serialize concurrent attempts for the same authenticated user.
  INSERT INTO public.join_business_rate_limits (
    user_id,
    failed_attempts,
    window_started_at,
    updated_at
  )
  VALUES (v_caller_id, 0, now(), now())
  ON CONFLICT (user_id) DO NOTHING;

  SELECT r.failed_attempts, r.window_started_at
    INTO v_attempts, v_window_start
  FROM public.join_business_rate_limits r
  WHERE r.user_id = v_caller_id
  FOR UPDATE;

  IF v_window_start <= now() - v_window THEN
    v_attempts := 0;
    v_window_start := now();
    UPDATE public.join_business_rate_limits
    SET failed_attempts = 0,
        window_started_at = v_window_start,
        updated_at = now()
    WHERE user_id = v_caller_id;
  END IF;

  IF v_attempts >= v_max_attempts THEN
    v_retry_after := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_window_start + v_window) - now())))::integer);
    RETURN jsonb_build_object(
      'ok', false,
      'tenant_id', NULL,
      'error_code', 'rate_limited',
      'message', 'Too many invalid invite code attempts. Please try again later.',
      'retry_after_seconds', v_retry_after
    );
  END IF;

  v_normalized_code := lower(trim(COALESCE(p_invite_code, '')));

  IF v_normalized_code <> '' THEN
    SELECT t.id INTO v_tenant_id
    FROM public.tenants t
    WHERE t.invite_code = v_normalized_code;
  END IF;

  IF v_tenant_id IS NULL THEN
    v_attempts := v_attempts + 1;
    UPDATE public.join_business_rate_limits
    SET failed_attempts = v_attempts,
        updated_at = now()
    WHERE user_id = v_caller_id;

    IF v_attempts >= v_max_attempts THEN
      v_retry_after := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_window_start + v_window) - now())))::integer);
      RETURN jsonb_build_object(
        'ok', false,
        'tenant_id', NULL,
        'error_code', 'rate_limited',
        'message', 'Too many invalid invite code attempts. Please try again later.',
        'retry_after_seconds', v_retry_after
      );
    END IF;

    RETURN jsonb_build_object(
      'ok', false,
      'tenant_id', NULL,
      'error_code', 'invalid_code',
      'message', 'Invalid invite code',
      'retry_after_seconds', NULL
    );
  END IF;

  UPDATE public.profiles
  SET tenant_id = v_tenant_id,
      is_admin = false,
      permissions = public.default_staff_permissions()
  WHERE id = v_caller_id
    AND tenant_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Your account already belongs to a business';
  END IF;

  -- Successful joins do not count toward the limit and clear prior failures.
  DELETE FROM public.join_business_rate_limits
  WHERE user_id = v_caller_id;

  RETURN jsonb_build_object(
    'ok', true,
    'tenant_id', v_tenant_id,
    'error_code', NULL,
    'message', NULL,
    'retry_after_seconds', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.join_business_v2(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_business_v2(text) TO authenticated;
