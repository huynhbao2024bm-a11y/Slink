-- Control Plane v2: 10-module pragmatic extensions, auditor role, VietQR, promo codes,
-- announcements, store overrides, read-only impersonation, and TOTP re-enrollment guard.

ALTER TABLE public.platform_admins
  DROP CONSTRAINT IF EXISTS platform_admins_role_check;
ALTER TABLE public.platform_admins
  ADD CONSTRAINT platform_admins_role_check CHECK (role IN ('super', 'ops', 'auditor'));

ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS impersonate_store_id uuid REFERENCES public.stores(id),
  ADD COLUMN IF NOT EXISTS impersonation_reason text;

CREATE TABLE IF NOT EXISTS public.platform_promo_codes (
  code text PRIMARY KEY,
  discount_type text NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
  discount_value bigint NOT NULL CHECK (discount_value > 0),
  max_uses integer CHECK (max_uses IS NULL OR max_uses > 0),
  used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  valid_from timestamptz,
  valid_until timestamptz,
  enabled boolean NOT NULL DEFAULT true,
  note text NOT NULL DEFAULT '',
  created_by uuid REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_promo_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_promo_codes FORCE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.platform_vietqr_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id),
  plan_months integer NOT NULL CHECK (plan_months >= 1 AND plan_months <= 60),
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  promo_code text,
  transfer_ref text UNIQUE NOT NULL,
  sender_note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by uuid REFERENCES public.users(id),
  reviewed_at timestamptz,
  review_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_vietqr_orders_status_idx ON public.platform_vietqr_orders(status, created_at DESC);
ALTER TABLE public.platform_vietqr_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_vietqr_orders FORCE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.platform_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  body text NOT NULL,
  channel text NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app', 'banner', 'email')),
  target_segment text NOT NULL DEFAULT 'all' CHECK (target_segment IN ('all', 'trial', 'pro', 'expiring_soon', 'store')),
  target_store_id uuid REFERENCES public.stores(id),
  enabled boolean NOT NULL DEFAULT true,
  starts_at timestamptz,
  ends_at timestamptz,
  created_by uuid REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_announcements FORCE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.platform_store_overrides (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id),
  tags text[] NOT NULL DEFAULT '{}',
  crm_note text NOT NULL DEFAULT '',
  feature_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid REFERENCES public.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_store_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_store_overrides FORCE ROW LEVEL SECURITY;

-- Expand public/bootstrap config keys
CREATE OR REPLACE FUNCTION public.platform_public_config(scope text DEFAULT 'public') RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT COALESCE(jsonb_object_agg(key, jsonb_build_object('value', value, 'revision', revision, 'updatedAt', updated_at)), '{}'::jsonb)
  FROM public.platform_config WHERE CASE
    WHEN scope = 'maintenance' THEN key = 'maintenance'
    WHEN scope IN ('terms', 'privacy', 'payment-policy', 'service-policy') THEN key = scope
    ELSE key IN (
      'identity', 'terms', 'privacy', 'payment-policy', 'service-policy',
      'banner', 'maintenance', 'pricing', 'flags', 'feature-flags',
      'vietqr', 'cms-home', 'guides', 'tax-rules', 'remote-config'
    )
  END
$$;
REVOKE ALL ON FUNCTION public.platform_public_config(text) FROM PUBLIC;

-- Defense-in-depth TOTP re-enrollment guard inside SECURITY DEFINER function
CREATE OR REPLACE FUNCTION public.platform_admin_totp(op text, payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  admin_row public.platform_admins%ROWTYPE;
  step_val bigint;
BEGIN
  IF actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.sessions s JOIN public.users u ON u.id = s.user_id
    WHERE s.user_id = actor
      AND encode(s.token_digest, 'hex') = current_setting('app.platform_session', true)
      AND s.revoked_at IS NULL AND s.expires_at > now() AND s.token_version = u.token_version
      AND u.status = 'active' AND u.email_verified_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'platform_admin_required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO admin_row FROM public.platform_admins WHERE user_id = actor AND enabled FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform_admin_required' USING ERRCODE = '42501';
  END IF;

  IF op = 'status' THEN
    RETURN jsonb_build_object(
      'role', admin_row.role,
      'totpEnabled', admin_row.totp_enabled,
      'totpVerifiedAt', admin_row.totp_verified_at,
      'hasPending', admin_row.totp_pending_secret_enc IS NOT NULL AND admin_row.totp_pending_expires_at > now()
    );
  ELSIF op = 'get-secret' THEN
    RETURN jsonb_build_object(
      'role', admin_row.role,
      'totpEnabled', admin_row.totp_enabled,
      'secretEnc', admin_row.totp_secret_enc,
      'pendingSecretEnc', admin_row.totp_pending_secret_enc,
      'pendingExpiresAt', admin_row.totp_pending_expires_at,
      'lastStep', admin_row.totp_last_step
    );
  ELSIF op = 'save-pending' THEN
    IF admin_row.totp_enabled AND NOT COALESCE((payload->>'reauthed')::boolean, false) THEN
      RAISE EXCEPTION 'totp_reauth_required' USING ERRCODE = '42501';
    END IF;
    UPDATE public.platform_admins
    SET totp_pending_secret_enc = payload->>'secretEnc',
        totp_pending_expires_at = now() + interval '15 minutes'
    WHERE user_id = actor;
    RETURN jsonb_build_object('saved', true);
  ELSIF op = 'enable' THEN
    IF admin_row.totp_enabled AND NOT COALESCE((payload->>'reauthed')::boolean, false) THEN
      RAISE EXCEPTION 'totp_reauth_required' USING ERRCODE = '42501';
    END IF;
    step_val := (payload->>'step')::bigint;
    IF admin_row.totp_pending_secret_enc IS NULL OR admin_row.totp_pending_expires_at IS NULL OR admin_row.totp_pending_expires_at <= now() THEN
      RAISE EXCEPTION 'totp_setup_expired' USING ERRCODE = '40001';
    END IF;
    UPDATE public.platform_admins
    SET totp_secret_enc = admin_row.totp_pending_secret_enc,
        totp_enabled = true,
        totp_verified_at = now(),
        totp_last_step = step_val,
        totp_pending_secret_enc = NULL,
        totp_pending_expires_at = NULL
    WHERE user_id = actor;
    INSERT INTO public.platform_admin_events(actor_id, action, target_id, reason, before_value, after_value, request_id)
    VALUES(actor, 'admin-totp-enabled', actor, 'Kích hoạt xác thực 2 lớp Google Authenticator',
      jsonb_build_object('totpEnabled', admin_row.totp_enabled),
      jsonb_build_object('totpEnabled', true),
      gen_random_uuid());
    RETURN jsonb_build_object('totpEnabled', true);
  ELSIF op = 'mark-step' THEN
    step_val := (payload->>'step')::bigint;
    IF NOT admin_row.totp_enabled OR step_val IS NULL THEN
      RETURN jsonb_build_object('accepted', false);
    END IF;
    IF admin_row.totp_last_step IS NOT NULL AND admin_row.totp_last_step >= step_val THEN
      RETURN jsonb_build_object('accepted', false);
    END IF;
    UPDATE public.platform_admins
    SET totp_last_step = step_val, totp_verified_at = now()
    WHERE user_id = actor;
    RETURN jsonb_build_object('accepted', true);
  END IF;

  RAISE EXCEPTION 'invalid_totp_op' USING ERRCODE = '22023';
END;
$$;
REVOKE ALL ON FUNCTION public.platform_admin_totp(text, jsonb) FROM PUBLIC;

-- Allow flexible plan durations (1..60 months)
ALTER TABLE public.platform_subscription_payments
  DROP CONSTRAINT IF EXISTS platform_subscription_payments_months_check;
ALTER TABLE public.platform_subscription_payments
  ADD CONSTRAINT platform_subscription_payments_months_check CHECK (months >= 1 AND months <= 60);

-- Save extended Control Plane config keys with optimistic locking, audit log & LISTEN/NOTIFY
CREATE OR REPLACE FUNCTION public.platform_control_plane_save_config(
  config_key text,
  expected_revision integer,
  new_value jsonb,
  reason text DEFAULT 'Cập nhật cấu hình Control Plane'
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  admin_row public.platform_admins%ROWTYPE;
  before_data jsonb;
  current_revision integer;
  after_data jsonb;
BEGIN
  IF actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.sessions s JOIN public.users u ON u.id = s.user_id
    WHERE s.user_id = actor
      AND encode(s.token_digest, 'hex') = current_setting('app.platform_session', true)
      AND s.revoked_at IS NULL AND s.expires_at > now() AND s.token_version = u.token_version
      AND u.status = 'active' AND u.email_verified_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'platform_admin_required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO admin_row FROM public.platform_admins WHERE user_id = actor AND enabled;
  IF NOT FOUND OR admin_row.role <> 'super' THEN
    RAISE EXCEPTION 'platform_admin_required' USING ERRCODE = '42501';
  END IF;

  IF config_key IS NULL OR config_key NOT IN (
    'identity','terms','privacy','payment-policy','service-policy',
    'banner','maintenance','pricing','flags','ai-order','ai-invoice','ai-voice','referral',
    'feature-flags','vietqr','cms-home','guides','tax-rules','remote-config'
  ) THEN
    RAISE EXCEPTION 'invalid_config' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('platform-config:' || config_key, 0));
  SELECT value, revision INTO before_data, current_revision FROM public.platform_config WHERE key = config_key;
  IF COALESCE(current_revision, 0) IS DISTINCT FROM expected_revision THEN
    RAISE EXCEPTION 'stale_config' USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.platform_config(key, value) VALUES(config_key, new_value)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, revision = public.platform_config.revision + 1, updated_at = now();

  before_data := jsonb_build_object('key', config_key, 'value', before_data, 'revision', COALESCE(current_revision, 0));
  after_data := jsonb_build_object('key', config_key, 'value', new_value, 'revision', COALESCE(current_revision, 0) + 1);

  INSERT INTO public.platform_admin_events(actor_id, action, target_id, reason, before_value, after_value, request_id)
  VALUES(actor, 'config', NULL, COALESCE(NULLIF(trim(reason), ''), 'Cập nhật cấu hình Control Plane'), before_data, after_data, gen_random_uuid());

  PERFORM pg_notify('slink_config_changed', config_key);
  RETURN after_data;
END;
$$;
REVOKE ALL ON FUNCTION public.platform_control_plane_save_config(text, integer, jsonb, text) FROM PUBLIC;

-- RLS policies & restricted app role grants (works on both native PostgreSQL slink_app and PGlite)
CREATE POLICY cp_promos_app_all ON public.platform_promo_codes FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY cp_vietqr_app_all ON public.platform_vietqr_orders FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY cp_announcements_app_all ON public.platform_announcements FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY cp_overrides_app_all ON public.platform_store_overrides FOR ALL USING (true) WITH CHECK (true);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    GRANT SELECT, INSERT, UPDATE ON public.platform_promo_codes, public.platform_vietqr_orders, public.platform_announcements, public.platform_store_overrides TO slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_control_plane_save_config(text, integer, jsonb, text) TO slink_app;
  END IF;
END $$;

-- Audit log & VietQR 1-tap approval helpers (SECURITY DEFINER for strict slink_app isolation)
CREATE OR REPLACE FUNCTION public.platform_control_plane_log(
  action_name text,
  target_uuid uuid,
  reason_text text,
  after_json jsonb DEFAULT '{}'::jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF actor IS NULL THEN
    RAISE EXCEPTION 'platform_admin_required' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.platform_admin_events(actor_id, action, target_id, reason, after_value, request_id)
  VALUES(actor, action_name, target_uuid, COALESCE(NULLIF(trim(reason_text), ''), action_name), after_json, gen_random_uuid());
END;
$$;
REVOKE ALL ON FUNCTION public.platform_control_plane_log(text, uuid, text, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.platform_control_plane_review_vietqr(
  order_id uuid,
  decision text,
  note_text text DEFAULT ''
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  admin_row public.platform_admins%ROWTYPE;
  v_order public.platform_vietqr_orders%ROWTYPE;
  cur_pro timestamptz;
  base_ts timestamptz;
  next_pro timestamptz;
BEGIN
  IF actor IS NULL THEN
    RAISE EXCEPTION 'platform_admin_required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO admin_row FROM public.platform_admins WHERE user_id = actor AND enabled;
  IF NOT FOUND OR admin_row.role NOT IN ('super', 'ops') THEN
    RAISE EXCEPTION 'platform_admin_required' USING ERRCODE = '42501';
  END IF;
  IF decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.platform_vietqr_orders WHERE id = order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_order.status <> 'pending' THEN RAISE EXCEPTION 'already_reviewed' USING ERRCODE = '40001'; END IF;

  IF decision = 'approved' THEN
    SELECT pro_until INTO cur_pro FROM public.platform_store_access WHERE store_id = v_order.store_id FOR UPDATE;
    base_ts := GREATEST(COALESCE(cur_pro, now()), now());
    next_pro := base_ts + make_interval(days => v_order.plan_months * 30);
    INSERT INTO public.platform_store_access(store_id, pro_until) VALUES(v_order.store_id, next_pro)
    ON CONFLICT (store_id) DO UPDATE SET pro_until = EXCLUDED.pro_until;
    INSERT INTO public.platform_subscription_payments(store_id, reference, amount_vnd, months, resulting_pro_until)
    VALUES(v_order.store_id, v_order.transfer_ref, v_order.amount_vnd, v_order.plan_months, next_pro);
    IF v_order.promo_code IS NOT NULL THEN
      UPDATE public.platform_promo_codes SET used_count = used_count + 1 WHERE code = v_order.promo_code;
    END IF;
  END IF;

  UPDATE public.platform_vietqr_orders
  SET status = decision, reviewed_by = actor, reviewed_at = now(), review_note = COALESCE(note_text, '')
  WHERE id = order_id;

  INSERT INTO public.platform_admin_events(actor_id, action, target_id, reason, after_value, request_id)
  VALUES(actor, 'vietqr-review', v_order.store_id, COALESCE(NULLIF(trim(note_text), ''), 'Duyệt VietQR ' || v_order.transfer_ref || ': ' || decision),
    jsonb_build_object('transferRef', v_order.transfer_ref, 'decision', decision, 'amountVnd', v_order.amount_vnd::text), gen_random_uuid());

  RETURN jsonb_build_object('status', decision, 'transferRef', v_order.transfer_ref);
END;
$$;
REVOKE ALL ON FUNCTION public.platform_control_plane_review_vietqr(uuid, text, text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    GRANT EXECUTE ON FUNCTION public.platform_control_plane_log(text, uuid, text, jsonb) TO slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_control_plane_review_vietqr(uuid, text, text) TO slink_app;
  END IF;
END $$;
