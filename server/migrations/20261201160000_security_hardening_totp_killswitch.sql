ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 1 CHECK (token_version >= 1);

ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS session_kind text NOT NULL DEFAULT 'shop' CHECK (session_kind IN ('shop', 'admin')),
  ADD COLUMN IF NOT EXISTS last_activity_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.platform_admins
  ADD COLUMN IF NOT EXISTS totp_secret_enc text,
  ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS totp_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS totp_last_step bigint,
  ADD COLUMN IF NOT EXISTS totp_pending_secret_enc text,
  ADD COLUMN IF NOT EXISTS totp_pending_expires_at timestamptz;

CREATE TABLE IF NOT EXISTS public.platform_ai_global_usage (
  day date PRIMARY KEY,
  calls integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  killswitch_tripped_at timestamptz
);
ALTER TABLE public.platform_ai_global_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_ai_global_usage FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.platform_is_super_admin(target_email text DEFAULT NULL, target_user uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.platform_admins a
    JOIN public.users u ON u.id = a.user_id
    WHERE a.enabled AND a.role = 'super' AND u.status = 'active'
      AND (
        (target_user IS NOT NULL AND u.id = target_user)
        OR (target_email IS NOT NULL AND u.email_normalized = lower(trim(target_email)))
      )
  )
$$;
REVOKE ALL ON FUNCTION public.platform_is_super_admin(text, uuid) FROM PUBLIC;

CREATE FUNCTION public.platform_admin_totp(op text, payload jsonb DEFAULT '{}'::jsonb)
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
    UPDATE public.platform_admins
    SET totp_pending_secret_enc = payload->>'secretEnc',
        totp_pending_expires_at = now() + interval '15 minutes'
    WHERE user_id = actor;
    RETURN jsonb_build_object('saved', true);
  ELSIF op = 'enable' THEN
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
      RETURN jsonb_build_object('accepted', false, 'reason', 'replay');
    END IF;
    UPDATE public.platform_admins SET totp_last_step = step_val WHERE user_id = actor;
    RETURN jsonb_build_object('accepted', true);
  ELSE
    RAISE EXCEPTION 'invalid_action' USING ERRCODE = '22023';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.platform_admin_totp(text, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.platform_ai_access(shop uuid, task_key text, reserve boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  setup jsonb;
  settings jsonb;
  flags jsonb;
  shop_created timestamptz;
  access_row public.platform_store_access%ROWTYPE;
  global_row public.platform_ai_global_usage%ROWTYPE;
  quota integer;
  used bigint;
  day_local date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  trial_active boolean;
  global_limit integer;
  used_bonus boolean := false;
BEGIN
  IF task_key NOT IN ('ai-order', 'ai-invoice', 'ai-voice') OR NOT EXISTS (
    SELECT 1 FROM public.memberships m JOIN public.stores s ON s.id = m.store_id
    WHERE m.store_id = shop AND m.status = 'active' AND s.status = 'active'
      AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT value INTO setup FROM public.platform_config WHERE key = task_key;
  SELECT value INTO flags FROM public.platform_config WHERE key = 'flags';
  IF setup->>'enabled' = 'false' OR flags->>(CASE task_key WHEN 'ai-voice' THEN 'orderAi' WHEN 'ai-invoice' THEN 'purchaseAi' ELSE 'channelAi' END) = 'false' THEN
    RETURN jsonb_build_object('denied', 'disabled');
  END IF;
  IF NOT reserve THEN RETURN COALESCE(setup, '{}'::jsonb); END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('platform-ai-global:' || day_local::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('platform-ai:' || shop::text, 0));

  SELECT value INTO settings FROM public.platform_config WHERE key = 'pricing';
  INSERT INTO public.platform_ai_global_usage(day) VALUES(day_local) ON CONFLICT DO NOTHING;
  SELECT * INTO global_row FROM public.platform_ai_global_usage WHERE day = day_local FOR UPDATE;

  IF global_row.killswitch_tripped_at IS NOT NULL THEN
    RETURN jsonb_build_object('denied', 'global_killswitch', 'tripped', false);
  END IF;

  global_limit := COALESCE((settings->>'globalAiDailyLimit')::integer, 1500);
  IF settings->>'enforceGlobalAiKillSwitch' = 'true' AND global_row.calls >= global_limit THEN
    UPDATE public.platform_ai_global_usage SET killswitch_tripped_at = now() WHERE day = day_local;
    INSERT INTO public.platform_config(key, value)
    VALUES('flags', jsonb_build_object('orderAi', false, 'purchaseAi', false, 'channelAi', false, 'trainingSamples', COALESCE((flags->>'trainingSamples')::boolean, false)))
    ON CONFLICT (key) DO UPDATE
      SET value = platform_config.value || '{"orderAi":false,"purchaseAi":false,"channelAi":false}'::jsonb,
          revision = platform_config.revision + 1,
          updated_at = now();
    RETURN jsonb_build_object('denied', 'global_killswitch', 'tripped', true, 'dailyCalls', global_row.calls, 'limit', global_limit);
  END IF;

  IF settings->>'enforceAiQuota' = 'true' THEN
    SELECT created_at INTO shop_created FROM public.stores WHERE id = shop;
    SELECT * INTO access_row FROM public.platform_store_access WHERE store_id = shop FOR UPDATE;
    trial_active := greatest(shop_created + make_interval(days => (settings->>'trialDays')::integer), access_row.trial_until) > now();
    IF access_row.pro_until > now() OR NOT trial_active THEN
      quota := (settings->>(CASE WHEN access_row.pro_until > now() THEN 'proAi' ELSE 'freeAi' END))::integer;
      SELECT COALESCE(sum(calls), 0) INTO used FROM public.platform_ai_usage WHERE store_id = shop AND day >= date_trunc('month', day_local::timestamp)::date;
    ELSE
      quota := (settings->>'trialAi')::integer;
      SELECT COALESCE(sum(calls), 0) INTO used FROM public.platform_ai_usage WHERE store_id = shop;
    END IF;
    IF used >= quota THEN
      UPDATE public.platform_store_access SET ai_bonus = ai_bonus - 1 WHERE store_id = shop AND ai_bonus > 0;
      IF NOT FOUND THEN RETURN jsonb_build_object('denied', 'quota'); END IF;
      used_bonus := true;
    END IF;
  END IF;

  INSERT INTO public.platform_ai_usage(store_id, day, task, calls) VALUES(shop, day_local, task_key, 1)
    ON CONFLICT(store_id, day, task) DO UPDATE SET calls = platform_ai_usage.calls + 1;
  UPDATE public.platform_ai_global_usage SET calls = calls + 1 WHERE day = day_local;
  RETURN COALESCE(setup, '{}'::jsonb) || jsonb_build_object('usedBonus', used_bonus);
END $$;
REVOKE ALL ON FUNCTION public.platform_ai_access(uuid, text, boolean) FROM PUBLIC;

CREATE FUNCTION public.platform_ai_release(shop uuid, task_key text, refund_bonus boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  day_local date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
BEGIN
  IF task_key NOT IN ('ai-order', 'ai-invoice', 'ai-voice') OR NOT EXISTS (
    SELECT 1 FROM public.memberships m WHERE m.store_id = shop AND m.status = 'active'
      AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  ) THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform-ai-global:' || day_local::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('platform-ai:' || shop::text, 0));
  UPDATE public.platform_ai_usage SET calls = greatest(0, calls - 1)
    WHERE store_id = shop AND day = day_local AND task = task_key;
  UPDATE public.platform_ai_global_usage SET calls = greatest(0, calls - 1)
    WHERE day = day_local;
  IF refund_bonus THEN
    UPDATE public.platform_store_access SET ai_bonus = ai_bonus + 1 WHERE store_id = shop;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.platform_ai_release(uuid, text, boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.platform_ai_record_tokens(shop uuid, task_key text, input_count integer, output_count integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  day_local date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  in_tok integer := greatest(0, input_count);
  out_tok integer := greatest(0, output_count);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.memberships WHERE store_id = shop AND status = 'active'
      AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid) THEN
    RETURN;
  END IF;
  UPDATE public.platform_ai_usage
  SET input_tokens = input_tokens + in_tok, output_tokens = output_tokens + out_tok
  WHERE store_id = shop AND task = task_key AND day = day_local;
  UPDATE public.platform_ai_global_usage
  SET input_tokens = input_tokens + in_tok, output_tokens = output_tokens + out_tok
  WHERE day = day_local;
END $$;
REVOKE ALL ON FUNCTION public.platform_ai_record_tokens(uuid, text, integer, integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.platform_admin_execute(op text, target uuid DEFAULT NULL, payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  result jsonb; old_status text; new_status text; why text;
  page_offset integer := greatest(0, least(100000, COALESCE((payload->>'offset')::integer, 0)));
  term text := left(COALESCE(payload->>'search', ''), 120);
  request_key uuid;
  admin_role text;
  config_key text;
  current_revision integer;
  before_data jsonb;
  after_data jsonb;
  next_expiry timestamptz;
  prior_expiry timestamptz;
  base_trial timestamptz;
  amount bigint;
  duration integer;
  reference_code text;
  prior public.platform_admin_events%ROWTYPE;
  audit_payload jsonb;
  reward public.platform_referral_rewards%ROWTYPE;
  referrer uuid;
  referral_rules jsonb;
  eligible_count integer;
  required_count integer;
  price bigint;
  privacy_item public.platform_privacy_requests%ROWTYPE;
  privacy_reply text;
  privacy_proof text;
  store_row public.stores%ROWTYPE;
  today_local date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
BEGIN
  IF op = 'admin-role' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('platform-admin-roster', 0));
  END IF;
  admin_role := public.platform_admin_role();
  IF admin_role IS NULL OR (admin_role = 'ops' AND op NOT IN
    ('overview','stores','events','settings','payments','traction','trial-extension','ai-usage','referrals','referral-proposal','subscription-checkouts','demo-reset')) THEN
    RAISE EXCEPTION 'platform_admin_required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.sessions s JOIN public.users u ON u.id = s.user_id
    WHERE s.user_id = actor AND encode(s.token_digest, 'hex') = current_setting('app.platform_session', true)
      AND s.revoked_at IS NULL AND s.expires_at > now() AND s.platform_verified_until > now()
      AND s.token_version = u.token_version
  ) THEN
    RAISE EXCEPTION 'platform_otp_required' USING ERRCODE = '42501';
  END IF;

  IF op = 'referrals' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT p.*, registration.source, invited.name AS name, referrer.name AS referrer_name
      FROM public.platform_referral_progress() p
      JOIN public.platform_referrals registration ON registration.invitee_id = p.invitee_id
      JOIN public.stores invited ON invited.id = p.invitee_id JOIN public.stores referrer ON referrer.id = p.referrer_id
      WHERE invited.name ILIKE '%' || term || '%' OR referrer.name ILIKE '%' || term || '%'
        OR p.invitee_id::text = term OR p.referrer_id::text = term
      ORDER BY p.linked_at DESC, p.invitee_id LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'ai-usage' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT u.store_id, s.name AS store_name, u.day, u.task, u.calls,
        u.input_tokens::text, u.output_tokens::text,
        CASE WHEN (c.value->>'inputPerMillionVnd') IS NOT NULL AND (c.value->>'outputPerMillionVnd') IS NOT NULL
          THEN round((u.input_tokens::numeric * (c.value->>'inputPerMillionVnd')::numeric
                    + u.output_tokens::numeric * (c.value->>'outputPerMillionVnd')::numeric) / 1000000)::text END AS estimated_cost_vnd,
        (u.calls >= COALESCE((p.value->>'aiAnomalyCalls')::integer, 100)
          OR ((c.value->>'inputPerMillionVnd') IS NOT NULL AND (c.value->>'outputPerMillionVnd') IS NOT NULL
              AND round((u.input_tokens::numeric * (c.value->>'inputPerMillionVnd')::numeric
                       + u.output_tokens::numeric * (c.value->>'outputPerMillionVnd')::numeric) / 1000000)
                  >= COALESCE((p.value->>'aiAnomalyCostVnd')::bigint, 100000))
        ) AS is_anomalous
      FROM public.platform_ai_usage u
      JOIN public.stores s ON s.id = u.store_id
      LEFT JOIN public.platform_config c ON c.key = u.task
      LEFT JOIN public.platform_config p ON p.key = 'pricing'
      ORDER BY u.day DESC, u.calls DESC, u.store_id, u.task LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'ai-samples' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC, r.id), '[]'::jsonb) INTO result FROM (
      SELECT id, task, state, created_at, (input ? 'image') AS has_image
      FROM public.platform_ai_samples WHERE term = '' OR id::text = term
      ORDER BY created_at DESC, id LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'ai-sample-detail' THEN
    SELECT jsonb_build_object('id', id, 'task', task, 'state', state, 'input', input, 'output', output)
      INTO result FROM public.platform_ai_samples WHERE id = target AND state IN ('pending', 'approved');
    IF NOT FOUND THEN RAISE EXCEPTION 'sample_not_found' USING ERRCODE = 'P0002'; END IF;
    RETURN result;
  ELSIF op = 'ai-sample-export' THEN
    RETURN public.platform_ai_sample_export(actor, payload->>'task', (payload->>'after')::uuid, trim(payload->>'reason'));
  ELSIF op = 'overview' THEN
    RETURN jsonb_build_object(
      'users', (SELECT count(*) FROM public.users),
      'stores', (SELECT count(*) FROM public.stores),
      'activeStores', (SELECT count(*) FROM public.stores WHERE status = 'active'),
      'disabledUsers', (SELECT count(*) FROM public.users WHERE status = 'disabled'),
      'proStores', (SELECT count(*) FROM public.stores s JOIN public.platform_store_access a ON a.store_id = s.id WHERE s.status = 'active' AND a.pro_until > now()),
      'expiringStores', (SELECT count(*) FROM public.stores s JOIN public.platform_store_access a ON a.store_id = s.id WHERE s.status = 'active' AND a.pro_until > now() AND a.pro_until < now() + interval '3 days'),
      'pendingSamples', (SELECT count(*) FROM public.platform_ai_samples WHERE state = 'pending'),
      'openPrivacyRequests', (SELECT count(*) FROM public.platform_privacy_requests WHERE state IN ('received', 'reviewing', 'approved')),
      'globalAiTodayCalls', COALESCE((SELECT g.calls FROM public.platform_ai_global_usage g WHERE g.day = today_local), 0),
      'globalAiDailyLimit', COALESCE((SELECT (value->>'globalAiDailyLimit')::integer FROM public.platform_config WHERE key = 'pricing'), 1500),
      'killswitchTripped', COALESCE((SELECT g.killswitch_tripped_at IS NOT NULL FROM public.platform_ai_global_usage g WHERE g.day = today_local), false),
      'anomalousAiToday', (SELECT count(*) FROM public.platform_ai_usage u
        LEFT JOIN public.platform_config c ON c.key = u.task
        LEFT JOIN public.platform_config p ON p.key = 'pricing'
        WHERE u.day = today_local AND (
          u.calls >= COALESCE((p.value->>'aiAnomalyCalls')::integer, 100)
          OR ((c.value->>'inputPerMillionVnd') IS NOT NULL AND (c.value->>'outputPerMillionVnd') IS NOT NULL
              AND round((u.input_tokens::numeric * (c.value->>'inputPerMillionVnd')::numeric + u.output_tokens::numeric * (c.value->>'outputPerMillionVnd')::numeric) / 1000000) >= COALESCE((p.value->>'aiAnomalyCostVnd')::bigint, 100000))
        ))
    );
  ELSIF op = 'security-summary' THEN
    RETURN jsonb_build_object(
      'admins', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', u.id, 'email', u.email, 'displayName', u.display_name,
          'role', a.role, 'enabled', a.enabled,
          'totpEnabled', a.totp_enabled, 'totpVerifiedAt', a.totp_verified_at
        ) ORDER BY a.role DESC, u.email)
        FROM public.platform_admins a JOIN public.users u ON u.id = a.user_id
      ), '[]'::jsonb),
      'activeAdminSessions', (SELECT count(*) FROM public.sessions WHERE session_kind = 'admin' AND revoked_at IS NULL AND expires_at > now()),
      'failedLogins24h', (SELECT count(*) FROM public.user_security_events WHERE event_type = 'login_failed' AND occurred_at >= now() - interval '24 hours'),
      'globalAiTodayCalls', COALESCE((SELECT calls FROM public.platform_ai_global_usage WHERE day = today_local), 0),
      'globalAiDailyLimit', COALESCE((SELECT (value->>'globalAiDailyLimit')::integer FROM public.platform_config WHERE key = 'pricing'), 1500),
      'enforceGlobalAiKillSwitch', COALESCE((SELECT (value->>'enforceGlobalAiKillSwitch')::boolean FROM public.platform_config WHERE key = 'pricing'), false),
      'killswitchTrippedAt', (SELECT killswitch_tripped_at FROM public.platform_ai_global_usage WHERE day = today_local),
      'flags', COALESCE((SELECT value FROM public.platform_config WHERE key = 'flags'), '{}'::jsonb),
      'maintenance', COALESCE((SELECT value FROM public.platform_config WHERE key = 'maintenance'), '{}'::jsonb)
    );
  ELSIF op = 'settings' THEN
    SELECT COALESCE(jsonb_object_agg(key, jsonb_build_object('value', value, 'revision', revision, 'updatedAt', updated_at)), '{}'::jsonb)
    INTO result FROM public.platform_config
    WHERE admin_role = 'super' OR key NOT IN ('flags', 'ai-order', 'ai-invoice', 'ai-voice', 'maintenance');
    RETURN result;
  ELSIF op = 'payment-export' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT movements.reference, movements.amount_vnd::text, movements.months, movements.paid_at, movements.kind, s.name AS store_name
      FROM (
        SELECT id, store_id, reference, amount_vnd, months, paid_at, 'receipt'::text AS kind FROM public.platform_subscription_payments
        UNION ALL
        SELECT id, store_id, reference, -amount_vnd, NULL, recorded_at, CASE WHEN payment_id IS NULL THEN 'checkout-refund' ELSE 'refund' END
          FROM public.platform_subscription_refunds
      ) movements JOIN public.stores s ON s.id = movements.store_id
      WHERE movements.paid_at >= (payload->>'from')::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
         AND movements.paid_at < ((payload->>'to')::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
      ORDER BY movements.paid_at, movements.id LIMIT 50001
    ) r;
    RETURN result;
  ELSIF op = 'privacy-requests' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT c.id, c.kind, c.state, c.subject_note, c.public_reply, c.evidence_ref, c.revision, c.created_at, c.updated_at,
        u.email, s.name AS store_name
      FROM public.platform_privacy_requests c JOIN public.users u ON u.id = c.user_id
      LEFT JOIN public.stores s ON s.id = c.store_id
      WHERE term = '' OR u.email ILIKE '%' || term || '%' OR c.id::text = term OR s.name ILIKE '%' || term || '%'
      ORDER BY CASE WHEN c.state IN ('received', 'reviewing', 'awaiting-user', 'approved') THEN 0 ELSE 1 END, c.created_at DESC, c.id
      LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'subscription-checkouts' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT c.order_code, s.name AS store_name, c.amount_vnd, c.months, c.created_at, c.expires_at,
        totals.received, totals.refunded,
        greatest(0, totals.received - totals.refunded - CASE WHEN c.payment_id IS NOT NULL THEN c.amount_vnd ELSE 0 END) AS refundable_vnd,
        CASE WHEN totals.received - totals.refunded > c.amount_vnd THEN 'review'
          WHEN c.payment_id IS NOT NULL THEN 'paid'
          WHEN totals.refunded > 0 THEN CASE WHEN totals.received = totals.refunded THEN 'refunded' ELSE 'review' END
          WHEN c.cancelled_at IS NOT NULL THEN CASE WHEN totals.received > 0 THEN 'review' ELSE 'cancelled' END
          WHEN totals.received > 0 THEN 'partial'
          WHEN c.expires_at <= now() THEN 'expired' ELSE 'pending' END AS status
      FROM public.platform_subscription_checkouts c JOIN public.stores s ON s.id = c.store_id
      CROSS JOIN LATERAL (
        SELECT COALESCE((SELECT sum(amount_vnd) FROM public.platform_subscription_transfers WHERE order_code = c.order_code), 0) AS received,
          COALESCE((SELECT sum(amount_vnd) FROM public.platform_subscription_refunds WHERE order_code = c.order_code), 0) AS refunded
      ) totals
      WHERE term = '' OR s.name ILIKE '%' || term || '%' OR c.order_code::text = term
      ORDER BY c.created_at DESC, c.order_code DESC LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'payments' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT p.id, p.reference, p.amount_vnd::text, p.months, p.paid_at, s.name AS store_name,
        COALESCE(r.total, 0)::text AS refunded_vnd, (p.amount_vnd - COALESCE(r.total, 0))::text AS refundable_vnd,
        (p.entitlement_baseline_known AND a.pro_until = p.resulting_pro_until AND NOT EXISTS(
          SELECT 1 FROM public.platform_subscription_payments newer
            WHERE newer.store_id = p.store_id AND (newer.paid_at, newer.id) > (p.paid_at, p.id)
        )) AS may_revoke
      FROM public.platform_subscription_payments p JOIN public.stores s ON s.id = p.store_id
      LEFT JOIN public.platform_store_access a ON a.store_id = p.store_id
      LEFT JOIN LATERAL (SELECT sum(amount_vnd) AS total FROM public.platform_subscription_refunds WHERE payment_id = p.id) r ON true
      ORDER BY p.paid_at DESC, p.id LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'traction' THEN
    RETURN jsonb_build_object(
      'signupsDay', (SELECT count(*) FROM public.stores WHERE created_at >= now() - interval '1 day'),
      'signupsWeek', (SELECT count(*) FROM public.stores WHERE created_at >= now() - interval '7 days'),
      'signupsMonth', (SELECT count(*) FROM public.stores WHERE created_at >= now() - interval '30 days'),
      'dau', (SELECT count(DISTINCT store_id) FROM public.orders WHERE created_at >= now() - interval '1 day' AND status <> 'voided'),
      'wau', (SELECT count(DISTINCT store_id) FROM public.orders WHERE created_at >= now() - interval '7 days' AND status <> 'voided'),
      'orders', (SELECT count(*) FROM public.orders WHERE status <> 'voided'),
      'retention7', (SELECT jsonb_build_object('eligible', count(*), 'returned', count(*) FILTER (WHERE returned)) FROM (
        SELECT EXISTS (SELECT 1 FROM public.orders o WHERE o.store_id = s.id AND o.status <> 'voided' AND
          o.created_at >= s.created_at + interval '7 days' AND o.created_at < s.created_at + interval '8 days') AS returned
        FROM public.stores s WHERE s.created_at <= now() - interval '8 days') cohort),
      'retention30', (SELECT jsonb_build_object('eligible', count(*), 'returned', count(*) FILTER (WHERE returned)) FROM (
        SELECT EXISTS (SELECT 1 FROM public.orders o WHERE o.store_id = s.id AND o.status <> 'voided' AND
          o.created_at >= s.created_at + interval '30 days' AND o.created_at < s.created_at + interval '31 days') AS returned
        FROM public.stores s WHERE s.created_at <= now() - interval '31 days') cohort),
      'monthlyEquivalentVnd', (SELECT COALESCE(sum(round(p.amount_vnd::numeric / p.months)), 0)::text FROM (
        SELECT DISTINCT ON(p.store_id) p.store_id, p.amount_vnd - COALESCE(r.total, 0) AS amount_vnd, p.months, p.resulting_pro_until
        FROM public.platform_subscription_payments p
        LEFT JOIN LATERAL (SELECT sum(amount_vnd) AS total FROM public.platform_subscription_refunds WHERE payment_id = p.id) r ON true
        ORDER BY p.store_id, p.paid_at DESC, p.id DESC
      ) p JOIN public.platform_store_access a ON a.store_id = p.store_id WHERE p.resulting_pro_until > now() AND a.pro_until > now()),
      'payingStores', (SELECT count(DISTINCT store_id) FROM public.platform_subscription_payments),
      'trialConversion', (SELECT jsonb_build_object('eligible', count(*), 'converted', count(*) FILTER (WHERE converted)) FROM (
        SELECT EXISTS(SELECT 1 FROM public.platform_subscription_payments p WHERE p.store_id = s.id AND
          p.paid_at < s.created_at + make_interval(days => (c.value->>'trialDays')::integer) + interval '1 day') AS converted
        FROM public.stores s JOIN public.platform_config c ON c.key = 'pricing'
        WHERE (c.value->>'trialDays')::integer > 0 AND s.created_at <= now() - make_interval(days => (c.value->>'trialDays')::integer) - interval '1 day'
      ) finalized),
      'revenueVnd', ((SELECT COALESCE(sum(amount_vnd), 0) FROM public.platform_subscription_payments)
        - (SELECT COALESCE(sum(amount_vnd), 0) FROM public.platform_subscription_refunds WHERE payment_id IS NOT NULL))::text,
      'dailySeries', (
        SELECT jsonb_agg(jsonb_build_object(
          'day', to_char(d.day, 'YYYY-MM-DD'),
          'signups', (SELECT count(*) FROM public.stores s WHERE (s.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = d.day),
          'orders', (SELECT count(*) FROM public.orders o WHERE o.status <> 'voided' AND (o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = d.day),
          'aiCalls', COALESCE((SELECT sum(u.calls) FROM public.platform_ai_usage u WHERE u.day = d.day), 0),
          'revenueVnd', (
            (SELECT COALESCE(sum(p.amount_vnd), 0) FROM public.platform_subscription_payments p WHERE (p.paid_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = d.day)
            - (SELECT COALESCE(sum(rf.amount_vnd), 0) FROM public.platform_subscription_refunds rf WHERE rf.payment_id IS NOT NULL AND (rf.recorded_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = d.day)
          )::text
        ) ORDER BY d.day)
        FROM (SELECT (today_local - g.i) AS day FROM generate_series(13, 0, -1) AS g(i)) d
      )
    );
  ELSIF op = 'users' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT u.id, u.email, u.display_name, u.status, u.created_at, u.token_version,
        u.email_verified_at IS NOT NULL AS verified,
        a.enabled AS is_admin, a.role AS admin_role,
        COALESCE(a.totp_enabled, false) AS totp_enabled
      FROM public.users u LEFT JOIN public.platform_admins a ON a.user_id = u.id WHERE u.email ILIKE '%' || term || '%' OR u.display_name ILIKE '%' || term || '%'
      ORDER BY u.created_at DESC, u.id LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'stores' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT s.id, s.name, s.status, s.is_demo_sandbox, s.created_at, a.trial_until, a.pro_until, a.ai_bonus,
        (SELECT jsonb_build_object('percent', r.percent, 'monthsLeft', r.months_left) FROM public.platform_referral_rewards r WHERE r.store_id = s.id AND r.months_left > 0) AS reward,
        (SELECT count(*) FROM public.platform_referrals r WHERE r.referrer_id = s.id AND r.status = 'approved') AS approved_referrals,
        (SELECT count(*) FROM public.platform_store_devices d WHERE d.store_id = s.id) AS device_count,
        CASE WHEN s.status <> 'active' THEN 'locked'
          WHEN a.pro_until > now() AND a.pro_until < now() + interval '3 days' THEN 'expiring'
          WHEN a.pro_until > now() THEN 'pro'
          WHEN greatest(a.trial_until, s.created_at + make_interval(days => COALESCE((c.value->>'trialDays')::integer, 0))) > now() THEN 'trial'
          ELSE 'free' END AS access_status,
        (SELECT COALESCE(sum(u.calls), 0) FROM public.platform_ai_usage u WHERE u.store_id = s.id AND u.day >= date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS ai_calls_month,
        (SELECT count(*) FROM public.orders o WHERE o.store_id = s.id AND o.status <> 'voided') AS order_count,
        (SELECT max(o.created_at) FROM public.orders o WHERE o.store_id = s.id AND o.status <> 'voided') AS last_sale_at,
        (SELECT string_agg(u.email, ', ' ORDER BY u.email) FROM public.memberships m JOIN public.users u ON u.id = m.user_id
         WHERE m.store_id = s.id AND m.role = 'owner') AS owner_email
      FROM public.stores s LEFT JOIN public.platform_store_access a ON a.store_id = s.id LEFT JOIN public.platform_config c ON c.key = 'pricing'
      WHERE (s.name ILIKE '%' || term || '%' OR s.phone ILIKE '%' || term || '%' OR s.id::text = term OR EXISTS (
        SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
        WHERE m.store_id = s.id AND m.role = 'owner' AND u.email ILIKE '%' || term || '%'))
      AND (payload->>'filter' IS NULL OR payload->>'filter' = CASE WHEN s.status <> 'active' THEN 'locked'
          WHEN a.pro_until > now() AND a.pro_until < now() + interval '3 days' THEN 'expiring'
          WHEN a.pro_until > now() THEN 'pro'
          WHEN greatest(a.trial_until, s.created_at + make_interval(days => COALESCE((c.value->>'trialDays')::integer, 0))) > now() THEN 'trial'
          ELSE 'free' END)
      ORDER BY s.created_at DESC, s.id LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'events' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT e.id, e.action, e.target_id, e.reason, e.created_at,
        CASE WHEN admin_role = 'super' OR e.action NOT IN ('config', 'admin-role', 'ai-killswitch-reset', 'admin-totp-enabled') THEN e.before_value END AS before_value,
        CASE WHEN admin_role = 'super' OR e.action NOT IN ('config', 'admin-role', 'ai-killswitch-reset', 'admin-totp-enabled') THEN e.after_value END AS after_value,
        u.email AS actor_email FROM public.platform_admin_events e JOIN public.users u ON u.id = e.actor_id
      WHERE (term = '' OR u.email ILIKE '%' || term || '%' OR e.action ILIKE '%' || term || '%')
        AND (payload->>'from' IS NULL OR e.created_at >= (payload->>'from')::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND (payload->>'to' IS NULL OR e.created_at < ((payload->>'to')::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND (admin_role = 'super' OR e.action NOT IN ('privacy-review', 'privacy-execute-erasure', 'ai-sample-review', 'ai-sample-export', 'ai-killswitch-reset', 'admin-totp-enabled'))
      ORDER BY e.created_at DESC, e.id LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  END IF;

  audit_payload := CASE WHEN op IN ('privacy-review', 'privacy-execute-erasure') AND payload ? 'reply' THEN
    (payload - 'reply') || jsonb_build_object('replyDigest', encode(sha256(convert_to(payload->>'reply', 'UTF8')), 'hex'))
    ELSE payload END;
  request_key := (payload->>'requestId')::uuid;
  IF request_key IS NULL THEN RAISE EXCEPTION 'request_id_required' USING ERRCODE = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text || request_key::text, 0));
  SELECT * INTO prior FROM public.platform_admin_events WHERE actor_id = actor AND request_id = request_key;
  IF FOUND THEN
    IF prior.action <> op OR prior.target_id IS DISTINCT FROM target OR prior.request_payload IS DISTINCT FROM audit_payload THEN
      RAISE EXCEPTION 'request_content_changed' USING ERRCODE = '40001';
    END IF;
    RETURN prior.after_value;
  END IF;
  why := trim(COALESCE(payload->>'reason', ''));
  IF length(why) < 3 OR length(why) > 500 THEN RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023'; END IF;

  IF op = 'cache-clear' THEN
    before_data := jsonb_build_object('cache', 'active');
    after_data := jsonb_build_object('cleared', true);
  ELSIF op = 'ai-killswitch-reset' THEN
    before_data := jsonb_build_object(
      'killswitchTrippedAt', (SELECT killswitch_tripped_at FROM public.platform_ai_global_usage WHERE day = today_local),
      'flags', (SELECT value FROM public.platform_config WHERE key = 'flags')
    );
    UPDATE public.platform_ai_global_usage SET killswitch_tripped_at = NULL WHERE day = today_local;
    IF COALESCE((payload->>'reEnableFlags')::boolean, false) THEN
      INSERT INTO public.platform_config(key, value)
      VALUES('flags', '{"orderAi":true,"purchaseAi":true,"channelAi":true,"trainingSamples":false}'::jsonb)
      ON CONFLICT (key) DO UPDATE
        SET value = platform_config.value || '{"orderAi":true,"purchaseAi":true,"channelAi":true}'::jsonb,
            revision = platform_config.revision + 1,
            updated_at = now();
    END IF;
    after_data := jsonb_build_object('killswitchReset', true, 'reEnabledFlags', COALESCE((payload->>'reEnableFlags')::boolean, false));
  ELSIF op = 'demo-reset' THEN
    SELECT * INTO store_row FROM public.stores WHERE id = target FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
    IF NOT store_row.is_demo_sandbox THEN RAISE EXCEPTION 'demo_reset_not_sandbox' USING ERRCODE = '22023'; END IF;
    before_data := jsonb_build_object(
      'storeId', target, 'isDemoSandbox', true,
      'orders', (SELECT count(*) FROM public.orders WHERE store_id = target),
      'customers', (SELECT count(*) FROM public.customers WHERE store_id = target)
    );
    PERFORM set_config('app.demo_reset_store_id', target::text, true),
            set_config('app.demo_reset_token', 'authorized-demo-sandbox-reset', true);
    DELETE FROM public.offline_operation_receipts WHERE store_id = target;
    DELETE FROM public.promotion_redemptions WHERE store_id = target;
    DELETE FROM public.order_internal_notes WHERE store_id = target;
    DELETE FROM public.order_tag_events WHERE store_id = target;
    DELETE FROM public.customer_tag_events WHERE store_id = target;
    DELETE FROM public.pos_prebill_events WHERE store_id = target;
    DELETE FROM public.customer_point_ledger_entries WHERE store_id = target;
    DELETE FROM public.product_serial_codes WHERE store_id = target;
    DELETE FROM public.integration_webhook_events WHERE store_id = target;
    DELETE FROM public.channel_order_events WHERE store_id = target;
    DELETE FROM public.channel_order_lines WHERE store_id = target;
    DELETE FROM public.channel_orders WHERE store_id = target;
    DELETE FROM public.refunds WHERE store_id = target;
    DELETE FROM public.return_lines WHERE store_id = target;
    DELETE FROM public.returns WHERE store_id = target;
    DELETE FROM public.payments WHERE store_id = target;
    DELETE FROM public.order_lines WHERE store_id = target;
    DELETE FROM public.orders WHERE store_id = target;
    DELETE FROM public.purchase_order_lines WHERE store_id = target;
    DELETE FROM public.purchase_orders WHERE store_id = target;
    DELETE FROM public.purchase_lines WHERE store_id = target;
    DELETE FROM public.purchases WHERE store_id = target;
    DELETE FROM public.warehouse_transfer_lines WHERE store_id = target;
    DELETE FROM public.warehouse_transfers WHERE store_id = target;
    DELETE FROM public.customer_ledger_entries WHERE store_id = target;
    DELETE FROM public.supplier_ledger_entries WHERE store_id = target;
    DELETE FROM public.cash_movements WHERE store_id = target AND reverses_movement_id IS NOT NULL;
    DELETE FROM public.cash_movements WHERE store_id = target;
    DELETE FROM public.inventory_movements WHERE store_id = target;
    DELETE FROM public.product_batches WHERE store_id = target;
    DELETE FROM public.cash_register_sessions WHERE store_id = target;
    DELETE FROM public.staff_payslips WHERE store_id = target;
    DELETE FROM public.staff_shifts WHERE store_id = target;
    DELETE FROM public.promotions WHERE store_id = target;
    DELETE FROM public.customer_saved_segments WHERE store_id = target;
    DELETE FROM public.customers WHERE store_id = target;
    DELETE FROM public.audit_events WHERE store_id = target;
    DELETE FROM public.idempotency_records WHERE store_id = target;
    UPDATE public.inventory_balances SET on_hand = 20, reserved = 0, version = version + 1, updated_at = now()
      WHERE store_id = target;
    UPDATE public.store_sequences SET next_order_number = 1001, next_return_number = 1001, next_purchase_number = 1001
      WHERE store_id = target;
    after_data := jsonb_build_object('storeId', target, 'demoReset', true);
  ELSIF op = 'privacy-execute-erasure' THEN
    SELECT * INTO privacy_item FROM public.platform_privacy_requests WHERE id = target FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'privacy_not_found' USING ERRCODE = 'P0002'; END IF;
    IF privacy_item.kind NOT IN ('erase-account', 'erase-store') OR privacy_item.state <> 'approved' THEN
      RAISE EXCEPTION 'privacy_invalid_transition' USING ERRCODE = '40001';
    END IF;
    IF privacy_item.revision IS DISTINCT FROM (payload->>'revision')::integer THEN
      RAISE EXCEPTION 'privacy_request_changed' USING ERRCODE = '40001';
    END IF;
    privacy_reply := trim(COALESCE(payload->>'reply', ''));
    privacy_proof := trim(COALESCE(payload->>'evidenceRef', ''));
    IF length(privacy_reply) > 1000 OR length(privacy_reply) < 3 OR privacy_proof !~ '^[A-Za-z0-9_./-]{3,120}$' THEN
      RAISE EXCEPTION 'privacy_evidence_required' USING ERRCODE = '22023';
    END IF;

    IF privacy_item.kind = 'erase-account' THEN
      IF EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = privacy_item.user_id AND enabled) THEN
        RAISE EXCEPTION 'admin_account_protected' USING ERRCODE = '22023';
      END IF;
      PERFORM 1 FROM public.users WHERE id = privacy_item.user_id FOR UPDATE;
      UPDATE public.users
      SET email = 'erased-' || privacy_item.user_id || '@deleted.slink.invalid',
          email_normalized = 'erased-' || privacy_item.user_id || '@deleted.slink.invalid',
          display_name = 'Tài khoản đã xóa',
          password_hash = '!erased!',
          firebase_uid = NULL,
          auth_provider = 'password',
          status = 'disabled',
          email_verified_at = NULL,
          token_version = token_version + 1,
          updated_at = now()
      WHERE id = privacy_item.user_id;
      UPDATE public.sessions SET revoked_at = now(), platform_otp_digest = NULL, platform_verified_until = NULL
        WHERE user_id = privacy_item.user_id;
      DELETE FROM public.password_reset_tokens WHERE user_id = privacy_item.user_id;
      DELETE FROM public.email_verification_tokens WHERE user_id = privacy_item.user_id;
      UPDATE public.memberships SET phone = NULL, note = '', status = 'suspended'
        WHERE user_id = privacy_item.user_id;
      UPDATE public.platform_ai_samples SET state = 'withdrawn', input = NULL, output = NULL, updated_at = now()
        WHERE submitted_by = privacy_item.user_id AND state IN ('pending', 'approved');
    ELSE
      PERFORM 1 FROM public.memberships
      WHERE user_id = privacy_item.user_id AND store_id = privacy_item.store_id AND role = 'owner' AND status = 'active' FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'privacy_owner_required' USING ERRCODE = '42501'; END IF;
      PERFORM 1 FROM public.stores WHERE id = privacy_item.store_id FOR UPDATE;
      UPDATE public.stores
      SET name = 'Cửa hàng đã xóa (' || left(privacy_item.store_id::text, 8) || ')',
          phone = '', address = '', receipt_footer = '',
          integration_secrets_enc = '',
          bank_bin = '', bank_code = '', bank_name = '', bank_account_number = '', bank_account_name = '',
          bank_webhook_provider = 'none', einvoice_provider = 'none', tax_code = '',
          einvoice_template_code = '', einvoice_serial = '', shipping_provider = 'none',
          status = 'closed', updated_at = now()
      WHERE id = privacy_item.store_id;
      UPDATE public.customers
      SET name = 'Khách hàng đã xóa', phone = NULL, phone_normalized = NULL, email = NULL,
          shipping_address = '', note = '', customer_code = NULL, birthday = NULL,
          gender = NULL, company_name = '', tax_code = '', status = 'archived', updated_at = now()
      WHERE store_id = privacy_item.store_id;
      UPDATE public.suppliers
      SET name = 'Nhà cung cấp đã xóa', phone = NULL, email = NULL, note = '', status = 'archived', updated_at = now()
      WHERE store_id = privacy_item.store_id;
      DELETE FROM public.store_invitations WHERE store_id = privacy_item.store_id;
      UPDATE public.platform_ai_samples SET state = 'withdrawn', input = NULL, output = NULL, updated_at = now()
        WHERE store_id = privacy_item.store_id AND state IN ('pending', 'approved');
    END IF;

    UPDATE public.platform_privacy_requests
    SET state = 'fulfilled', public_reply = privacy_reply, evidence_ref = privacy_proof,
        revision = revision + 1, updated_at = now()
    WHERE id = privacy_item.id RETURNING * INTO privacy_item;
    before_data := jsonb_build_object('state', 'approved', 'kind', privacy_item.kind);
    after_data := jsonb_build_object('id', privacy_item.id, 'kind', privacy_item.kind, 'state', privacy_item.state,
      'revision', privacy_item.revision, 'evidenceRef', privacy_item.evidence_ref, 'erasedPii', true);
  ELSIF op = 'config' THEN
    config_key := payload->>'key';
    IF config_key IS NULL OR config_key NOT IN ('identity','terms','privacy','payment-policy','service-policy','banner','maintenance','pricing','flags','ai-order','ai-invoice','ai-voice','referral') THEN
      RAISE EXCEPTION 'invalid_config' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('platform-config:' || config_key, 0));
    SELECT value, revision INTO before_data, current_revision FROM public.platform_config WHERE key = config_key;
    IF COALESCE(current_revision, 0) IS DISTINCT FROM (payload->>'revision')::integer THEN
      RAISE EXCEPTION 'stale_config' USING ERRCODE = '40001';
    END IF;
    INSERT INTO public.platform_config(key, value) VALUES(config_key, payload->'value')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, revision = platform_config.revision + 1, updated_at = now();
    after_data := jsonb_build_object('key', config_key, 'value', payload->'value', 'revision', COALESCE(current_revision, 0) + 1);
    before_data := jsonb_build_object('key', config_key, 'value', before_data, 'revision', COALESCE(current_revision, 0));
  ELSIF op = 'referral-link' THEN
    referrer := (payload->>'referrerId')::uuid;
    IF referrer IS NULL OR target = referrer OR NOT EXISTS(
      SELECT 1 FROM public.stores a JOIN public.stores b ON b.id = referrer
      WHERE a.id = target AND a.created_at >= b.created_at AND a.status = 'active' AND b.status = 'active'
    ) THEN RAISE EXCEPTION 'invalid_referral' USING ERRCODE = '22023'; END IF;
    INSERT INTO public.platform_referrals(invitee_id, referrer_id) VALUES(target, referrer);
    after_data := jsonb_build_object('referrerId', referrer, 'status', 'recorded');
  ELSIF op IN ('referral-proposal', 'referral-review') THEN
    SELECT p.referrer_id INTO referrer FROM public.platform_referrals p WHERE p.invitee_id = target;
    IF referrer IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('platform-referral:' || referrer::text, 0));
    SELECT to_jsonb(r) INTO before_data FROM public.platform_referrals r WHERE r.invitee_id = target FOR UPDATE;
    IF before_data->>'status' NOT IN ('recorded', 'proposed') THEN RAISE EXCEPTION 'already_reviewed' USING ERRCODE = '40001'; END IF;
    IF op = 'referral-review' AND payload->>'status' = 'rejected' THEN
      UPDATE public.platform_referrals SET status = 'rejected' WHERE invitee_id = target;
      after_data := jsonb_build_object('status', 'rejected', 'referrerId', referrer);
    ELSE
      SELECT value INTO referral_rules FROM public.platform_config WHERE key = 'referral';
      required_count := COALESCE((referral_rules->>'shops')::integer, 5);
      IF NOT EXISTS (SELECT 1 FROM public.platform_referral_progress() p WHERE p.invitee_id = target
        AND p.invoice_paid AND p.operating_days AND p.has_orders AND NOT p.same_contact
        AND NOT COALESCE(p.same_address, false) AND NOT COALESCE(p.same_device, false)) THEN
        RAISE EXCEPTION 'referral_not_eligible' USING ERRCODE = '22023';
      END IF;
      IF op = 'referral-proposal' THEN
        UPDATE public.platform_referrals SET status = 'proposed' WHERE invitee_id = target;
        after_data := jsonb_build_object('status', 'proposed', 'referrerId', referrer);
      ELSE
        UPDATE public.platform_referrals SET status = 'approved' WHERE invitee_id = target;
        SELECT count(*) INTO eligible_count FROM public.platform_referrals WHERE referrer_id = referrer AND status = 'approved';
        IF eligible_count >= required_count THEN
          INSERT INTO public.platform_referral_rewards(store_id, percent, months_left) VALUES(referrer,
            COALESCE((referral_rules->>'percent')::integer, 40), COALESCE((referral_rules->>'months')::integer, 3)) ON CONFLICT DO NOTHING;
        END IF;
        after_data := jsonb_build_object('status', 'approved', 'referrerId', referrer, 'approvedShops', eligible_count, 'requiredShops', required_count);
      END IF;
    END IF;
  ELSIF op = 'privacy-review' THEN
    after_data := public.platform_privacy_review(target, payload);
    before_data := jsonb_build_object('state', after_data->'from');
  ELSIF op = 'ai-sample-review' THEN
    after_data := public.platform_ai_sample_review(target, payload->>'status', payload->>'expectedStatus');
    before_data := jsonb_build_object('state', after_data->'from');
  ELSIF op IN ('subscription-refund', 'checkout-refund') THEN
    after_data := public.platform_record_subscription_refund(actor, target, (payload->>'orderCode')::bigint,
      upper(trim(payload->>'reference')), (payload->>'amountVnd')::bigint, COALESCE((payload->>'revokeEntitlement')::boolean, false));
    before_data := jsonb_build_object('refundedVnd', after_data->'previousRefundedVnd');
  ELSIF op = 'admin-role' THEN
    IF target = actor THEN
      RAISE EXCEPTION 'admin_account_protected' USING ERRCODE = '22023';
    END IF;
    SELECT jsonb_build_object('role', role, 'enabled', enabled)
    INTO before_data FROM public.platform_admins WHERE user_id = target FOR UPDATE;
    IF payload->>'role' IN ('ops', 'super') THEN
      SELECT lower(email) INTO reference_code FROM public.users
      WHERE id = target AND status = 'active' AND email_verified_at IS NOT NULL FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
      IF payload->>'role' = 'super' AND NOT (
        COALESCE(NULLIF(current_setting('app.platform_super_emails', true), '')::jsonb, '[]'::jsonb) ? reference_code
      ) THEN
        RAISE EXCEPTION 'super_email_not_allowed' USING ERRCODE = '42501';
      END IF;
      INSERT INTO public.platform_admins (user_id, role) VALUES(target, payload->>'role')
      ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role, enabled = true;
      after_data := jsonb_build_object('role', payload->>'role', 'enabled', true);
    ELSIF payload->>'role' = 'revoked' AND before_data->>'enabled' = 'true' THEN
      UPDATE public.platform_admins SET enabled = false WHERE user_id = target;
      after_data := jsonb_build_object('role', before_data->>'role', 'enabled', false);
    ELSE RAISE EXCEPTION 'invalid_role' USING ERRCODE = '22023';
    END IF;
    IF before_data IS DISTINCT FROM after_data THEN
      IF payload->>'role' = 'revoked' THEN
        UPDATE public.sessions SET revoked_at = now() WHERE user_id = target AND session_kind = 'admin' AND revoked_at IS NULL;
      END IF;
      UPDATE public.sessions SET platform_verified_until = NULL, platform_otp_digest = NULL,
        platform_otp_expires_at = NULL, platform_otp_attempts = 0 WHERE user_id = target AND revoked_at IS NULL;
    END IF;
  ELSIF op IN ('trial-extension', 'ai-bonus', 'pro-extension', 'payment') THEN
    PERFORM 1 FROM public.stores WHERE id = target AND status <> 'closed' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
    INSERT INTO public.platform_store_access(store_id) VALUES(target) ON CONFLICT DO NOTHING;
    SELECT to_jsonb(a) INTO before_data FROM public.platform_store_access a WHERE store_id = target FOR UPDATE;
    duration := (payload->>'duration')::integer;
    IF op = 'trial-extension' THEN
      IF duration IS NULL OR duration < 1 OR duration > (CASE WHEN admin_role = 'ops' THEN 7 ELSE 365 END) THEN
        RAISE EXCEPTION 'invalid_duration' USING ERRCODE = '22023';
      END IF;
      SELECT greatest(a.trial_until, s.created_at + make_interval(days => COALESCE((c.value->>'trialDays')::integer, 0)))
      INTO base_trial FROM public.stores s JOIN public.platform_store_access a ON a.store_id = s.id
      LEFT JOIN public.platform_config c ON c.key = 'pricing' WHERE s.id = target;
      IF admin_role = 'ops' AND EXISTS (SELECT 1 FROM public.platform_admin_events WHERE target_id = target AND action = 'trial-extension'
        AND created_at >= now() - interval '30 days') THEN
        RAISE EXCEPTION 'trial_limit' USING ERRCODE = '22023';
      END IF;
      UPDATE public.platform_store_access SET trial_until = greatest(now(), base_trial) + make_interval(days => duration) WHERE store_id = target;
    ELSIF op = 'ai-bonus' THEN
      IF duration IS NULL OR duration NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'invalid_bonus' USING ERRCODE = '22023'; END IF;
      UPDATE public.platform_store_access SET ai_bonus = ai_bonus + duration WHERE store_id = target;
    ELSIF op = 'pro-extension' THEN
      IF duration IS NULL OR duration NOT BETWEEN 1 AND 730 THEN RAISE EXCEPTION 'invalid_duration' USING ERRCODE = '22023'; END IF;
      UPDATE public.platform_store_access SET pro_until = greatest(now(), pro_until) + make_interval(days => duration) WHERE store_id = target;
    ELSE
      reference_code := trim(payload->>'reference');
      amount := (payload->>'amountVnd')::bigint;
      IF amount IS NULL OR amount NOT BETWEEN 1 AND 1000000000 OR duration IS NULL OR duration NOT IN (1, 6, 12)
         OR reference_code IS NULL OR length(reference_code) NOT BETWEEN 3 AND 120 THEN
        RAISE EXCEPTION 'invalid_payment' USING ERRCODE = '22023';
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('platform-bank-reference:' || upper(reference_code), 0));
      IF EXISTS (SELECT 1 FROM public.platform_subscription_transfers WHERE reference = upper(reference_code))
        OR EXISTS (SELECT 1 FROM public.platform_subscription_refunds WHERE reference = upper(reference_code)) THEN
        RAISE EXCEPTION 'subscription_reference_already_received' USING ERRCODE = '23505';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.platform_subscription_checkouts c WHERE c.store_id = target AND c.payment_id IS NULL AND c.cancelled_at IS NULL
          AND ((c.expires_at > now() AND NOT EXISTS (SELECT 1 FROM public.platform_subscription_refunds r WHERE r.order_code = c.order_code))
            OR COALESCE((SELECT sum(t.amount_vnd) FROM public.platform_subscription_transfers t WHERE t.order_code = c.order_code), 0)
              > COALESCE((SELECT sum(r.amount_vnd) FROM public.platform_subscription_refunds r WHERE r.order_code = c.order_code), 0))
      ) THEN RAISE EXCEPTION 'subscription_checkout_requires_review' USING ERRCODE = '40001'; END IF;
      SELECT * INTO reward FROM public.platform_referral_rewards WHERE store_id = target AND months_left > 0 FOR UPDATE;
      IF FOUND THEN
        SELECT COALESCE((plan->>'promoVnd')::bigint, (plan->>'priceVnd')::bigint) INTO price
        FROM public.platform_config c CROSS JOIN LATERAL jsonb_array_elements(c.value->'plans') plan
        WHERE c.key = 'pricing' AND (plan->>'months')::integer = duration;
        IF price IS NULL THEN RAISE EXCEPTION 'configure_pricing_first' USING ERRCODE = '22023'; END IF;
        price := greatest(1, price - round(price::numeric * reward.percent * least(duration, reward.months_left) / (100 * duration))::bigint);
        IF amount <> price THEN RAISE EXCEPTION 'reward_price_mismatch' USING ERRCODE = '22023'; END IF;
        UPDATE public.platform_referral_rewards SET months_left = greatest(0, months_left - duration) WHERE store_id = target;
      END IF;
      SELECT pro_until INTO prior_expiry FROM public.platform_store_access WHERE store_id = target;
      UPDATE public.platform_store_access SET pro_until = greatest(now(), pro_until) + make_interval(months => duration)
        WHERE store_id = target RETURNING pro_until INTO next_expiry;
      INSERT INTO public.platform_subscription_payments(store_id, reference, amount_vnd, months, resulting_pro_until, prior_pro_until, entitlement_baseline_known)
        VALUES(target, upper(reference_code), amount, duration, next_expiry, prior_expiry, true);
    END IF;
    SELECT to_jsonb(a) INTO after_data FROM public.platform_store_access a WHERE store_id = target;
    IF op = 'payment' THEN
      after_data := after_data || jsonb_build_object('reference', upper(reference_code), 'amountVnd', amount::text, 'months', duration);
    END IF;
  ELSIF op IN ('user-status', 'revoke-sessions') THEN
    IF EXISTS(SELECT 1 FROM public.platform_admins WHERE user_id = target AND enabled) THEN
      RAISE EXCEPTION 'admin_account_protected' USING ERRCODE = '22023';
    END IF;
    SELECT status INTO old_status FROM public.users WHERE id = target FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
    IF op = 'user-status' THEN
      new_status := payload->>'status';
      IF new_status NOT IN ('active', 'disabled') OR new_status IS NULL OR old_status = 'pending' THEN
        RAISE EXCEPTION 'invalid_status' USING ERRCODE = '22023';
      END IF;
      IF old_status <> payload->>'expectedStatus' OR payload->>'expectedStatus' IS NULL THEN
        RAISE EXCEPTION 'stale_status' USING ERRCODE = '40001';
      END IF;
      UPDATE public.users SET status = new_status, token_version = token_version + 1, updated_at = now() WHERE id = target;
    ELSE
      UPDATE public.users SET token_version = token_version + 1, updated_at = now() WHERE id = target;
    END IF;
    UPDATE public.sessions SET revoked_at = now() WHERE user_id = target AND revoked_at IS NULL;
  ELSIF op = 'store-status' THEN
    SELECT status INTO old_status FROM public.stores WHERE id = target FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
    new_status := payload->>'status';
    IF new_status NOT IN ('active', 'suspended') OR new_status IS NULL OR old_status = 'closed' THEN
      RAISE EXCEPTION 'invalid_status' USING ERRCODE = '22023';
    END IF;
    IF old_status <> payload->>'expectedStatus' OR payload->>'expectedStatus' IS NULL THEN
      RAISE EXCEPTION 'stale_status' USING ERRCODE = '40001';
    END IF;
    UPDATE public.stores SET status = new_status, updated_at = now() WHERE id = target;
  ELSE RAISE EXCEPTION 'invalid_action' USING ERRCODE = '22023';
  END IF;

  before_data := COALESCE(before_data, jsonb_build_object('status', old_status));
  after_data := COALESCE(after_data, jsonb_build_object('status', COALESCE(new_status, old_status)));
  INSERT INTO public.platform_admin_events(actor_id, action, target_id, reason, before_value, after_value, request_id, request_payload)
    VALUES(actor, op, target, why, before_data, after_data, request_key, audit_payload);
  RETURN after_data;
END $$;
REVOKE ALL ON FUNCTION public.platform_admin_execute(text, uuid, jsonb) FROM PUBLIC;
