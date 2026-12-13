-- SIK AI Assistant: 2-phase pending actions (10m expiry, 1x idempotent confirm, 10m undo window)
-- plus allow 'ai-sik' config key in Control Plane hot-swap adapter settings.

CREATE TABLE IF NOT EXISTS public.sik_pending_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  action_type text NOT NULL CHECK (action_type IN ('receive_stock', 'record_expense', 'update_price', 'transfer_stock')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'undone', 'expired', 'cancelled')),
  idempotency_key text CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 8 AND 128),
  summary_text text NOT NULL CHECK (length(summary_text) BETWEEN 1 AND 500),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  before_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  after_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_summary text NOT NULL DEFAULT '' CHECK (length(result_summary) <= 500),
  entity_type text NOT NULL DEFAULT '' CHECK (length(entity_type) <= 80),
  entity_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '10 minutes'),
  confirmed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  confirmed_at timestamptz,
  undo_deadline_at timestamptz,
  undone_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  undone_at timestamptz,
  UNIQUE (store_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS sik_pending_actions_store_status_idx
  ON public.sik_pending_actions (store_id, status, created_at DESC);

ALTER TABLE public.sik_pending_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sik_pending_actions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_scope ON public.sik_pending_actions;
CREATE POLICY tenant_scope ON public.sik_pending_actions
  USING (store_id = (SELECT NULLIF(current_setting('app.store_id', true), '')::uuid))
  WITH CHECK (store_id = (SELECT NULLIF(current_setting('app.store_id', true), '')::uuid));

REVOKE ALL ON public.sik_pending_actions FROM PUBLIC;

DO $$
DECLARE api_role text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON public.sik_pending_actions FROM slink_app;
    GRANT SELECT, INSERT, UPDATE ON public.sik_pending_actions TO slink_app;
  END IF;
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON public.sik_pending_actions FROM %I', api_role);
  END LOOP;
END $$;

-- Allow 'ai-sik' hot-swap adapter & circuit breaker config inside platform_control_plane_save_config_unchecked
CREATE OR REPLACE FUNCTION public.platform_control_plane_save_config_unchecked(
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
    'banner','maintenance','pricing','flags','ai-order','ai-invoice','ai-voice','ai-sik','referral',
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
REVOKE ALL ON FUNCTION public.platform_control_plane_save_config_unchecked(text, integer, jsonb, text) FROM PUBLIC;

DO $$
DECLARE api_role text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE EXECUTE ON FUNCTION public.platform_control_plane_save_config_unchecked(text, integer, jsonb, text) FROM slink_app;
  END IF;
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.platform_control_plane_save_config_unchecked(text, integer, jsonb, text) FROM %I', api_role);
  END LOOP;
END $$;

-- Read private SIK hot-swap adapter settings for authenticated app runtime
CREATE OR REPLACE FUNCTION public.platform_sik_runtime_config()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT COALESCE(
    (SELECT jsonb_build_object('value', value, 'revision', revision, 'updatedAt', updated_at)
     FROM public.platform_config WHERE key = 'ai-sik'),
    '{}'::jsonb
  );
$$;
REVOKE ALL ON FUNCTION public.platform_sik_runtime_config() FROM PUBLIC;

DO $$
DECLARE api_role text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    GRANT EXECUTE ON FUNCTION public.platform_sik_runtime_config() TO slink_app;
  END IF;
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.platform_sik_runtime_config() FROM %I', api_role);
  END LOOP;
END $$;
