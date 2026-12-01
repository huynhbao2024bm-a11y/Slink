ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS is_demo_sandbox boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.protect_store_demo_sandbox() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.is_demo_sandbox IS DISTINCT FROM OLD.is_demo_sandbox
     AND current_user = 'slink_app' THEN
    RAISE EXCEPTION 'store_sandbox_immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER stores_protect_demo_sandbox
  BEFORE UPDATE ON public.stores
  FOR EACH ROW EXECUTE FUNCTION public.protect_store_demo_sandbox();

CREATE OR REPLACE FUNCTION public.reject_history_mutation() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND NULLIF(current_setting('app.demo_reset_store_id', true), '') = OLD.store_id::text
     AND current_setting('app.demo_reset_token', true) = 'authorized-demo-sandbox-reset'
     AND EXISTS (SELECT 1 FROM public.stores WHERE id = OLD.store_id AND is_demo_sandbox = true) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'History records are append-only; write a reversing or adjustment record instead.';
END;
$$;

CREATE TABLE IF NOT EXISTS public.platform_store_devices (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  device_id uuid NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, device_id)
);
CREATE INDEX IF NOT EXISTS platform_store_devices_recent
  ON public.platform_store_devices(store_id, last_seen_at DESC);
ALTER TABLE public.platform_store_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_store_devices FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.platform_record_store_device(shop uuid, dev uuid, occurred_at timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  settings jsonb;
  shop_created timestamptz;
  access_row public.platform_store_access%ROWTYPE;
  check_time timestamptz := least(now(), COALESCE(occurred_at, now()));
  pro_at_time boolean := false;
  trial_at_time boolean := false;
  enforce_limit boolean := false;
  max_devices integer;
  current_count integer;
BEGIN
  IF shop IS NULL OR dev IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.memberships m JOIN public.stores s ON s.id = m.store_id
    WHERE m.store_id = shop AND m.user_id = actor AND m.status = 'active' AND s.status = 'active'
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('platform-devices:' || shop::text, 0));

  IF EXISTS (SELECT 1 FROM public.platform_store_devices WHERE store_id = shop AND device_id = dev) THEN
    UPDATE public.platform_store_devices SET last_seen_at = greatest(last_seen_at, now())
      WHERE store_id = shop AND device_id = dev;
    SELECT count(*)::integer INTO current_count FROM public.platform_store_devices WHERE store_id = shop;
    RETURN jsonb_build_object('allowed', true, 'existing', true, 'count', current_count);
  END IF;

  SELECT value INTO settings FROM public.platform_config WHERE key = 'pricing';
  enforce_limit := (settings->>'enforceDeviceSyncLimit') = 'true';

  IF enforce_limit THEN
    SELECT created_at INTO shop_created FROM public.stores WHERE id = shop;
    SELECT * INTO access_row FROM public.platform_store_access WHERE store_id = shop;
    pro_at_time := (access_row.pro_until IS NOT NULL AND (access_row.pro_until > now() OR access_row.pro_until > check_time));
    trial_at_time := greatest(
      access_row.trial_until,
      shop_created + make_interval(days => COALESCE((settings->>'trialDays')::integer, 0))
    ) > now()
    OR greatest(
      access_row.trial_until,
      shop_created + make_interval(days => COALESCE((settings->>'trialDays')::integer, 0))
    ) > check_time;

    max_devices := CASE
      WHEN pro_at_time OR trial_at_time THEN COALESCE((settings->>'maxProDevices')::integer, 10)
      ELSE COALESCE((settings->>'maxFreeDevices')::integer, 1)
    END;
    SELECT count(*)::integer INTO current_count FROM public.platform_store_devices WHERE store_id = shop;
    IF current_count >= max_devices THEN
      RETURN jsonb_build_object('allowed', false, 'existing', false, 'count', current_count, 'limit', max_devices);
    END IF;
  END IF;

  INSERT INTO public.platform_store_devices(store_id, device_id) VALUES(shop, dev)
    ON CONFLICT (store_id, device_id) DO UPDATE SET last_seen_at = greatest(platform_store_devices.last_seen_at, now());
  SELECT count(*)::integer INTO current_count FROM public.platform_store_devices WHERE store_id = shop;
  RETURN jsonb_build_object('allowed', true, 'existing', false, 'count', current_count);
END $$;
REVOKE ALL ON FUNCTION public.platform_record_store_device(uuid, uuid, timestamptz) FROM PUBLIC;

DROP FUNCTION public.platform_referral_progress();
CREATE FUNCTION public.platform_referral_progress() RETURNS TABLE (
  invitee_id uuid, referrer_id uuid, status text, linked_at timestamptz, invoice_paid boolean,
  operating_days boolean, has_orders boolean, same_contact boolean, same_address boolean, same_device boolean
) LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT r.invitee_id, r.referrer_id, r.status, r.linked_at,
    EXISTS(SELECT 1 FROM public.platform_subscription_payments p WHERE p.store_id = r.invitee_id AND p.amount_vnd >= 99000),
    (SELECT count(DISTINCT (o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
       FROM public.orders o WHERE o.store_id = r.invitee_id AND o.status <> 'voided' AND o.created_at >= r.linked_at) >= 7,
    EXISTS(SELECT 1 FROM public.orders o WHERE o.store_id = r.invitee_id AND o.status <> 'voided' AND o.created_at >= r.linked_at),
    (NULLIF(regexp_replace(COALESCE(invited.phone,''),'[^0-9]','','g'),'') IS NOT DISTINCT FROM
     NULLIF(regexp_replace(COALESCE(referrer.phone,''),'[^0-9]','','g'),'')
     AND NULLIF(regexp_replace(COALESCE(invited.phone,''),'[^0-9]','','g'),'') IS NOT NULL)
       OR EXISTS(SELECT 1 FROM public.memberships a JOIN public.memberships b ON a.user_id = b.user_id
                 WHERE a.store_id = r.invitee_id AND b.store_id = r.referrer_id AND a.role = 'owner' AND b.role = 'owner'),
    NULLIF(lower(trim(invited.address)),'') IS NOT NULL AND lower(trim(invited.address)) = lower(trim(referrer.address)),
    EXISTS(
      SELECT 1 FROM (
        SELECT device_id FROM public.platform_store_devices WHERE store_id = r.invitee_id
        UNION
        SELECT device_id FROM public.offline_operation_receipts WHERE store_id = r.invitee_id
      ) d1
      JOIN (
        SELECT device_id FROM public.platform_store_devices WHERE store_id = r.referrer_id
        UNION
        SELECT device_id FROM public.offline_operation_receipts WHERE store_id = r.referrer_id
      ) d2 ON d1.device_id = d2.device_id
    )
  FROM public.platform_referrals r
  JOIN public.stores invited ON invited.id = r.invitee_id
  JOIN public.stores referrer ON referrer.id = r.referrer_id
$$;
REVOKE ALL ON FUNCTION public.platform_referral_progress() FROM PUBLIC;

ALTER TABLE public.platform_subscription_checkouts
  ADD COLUMN IF NOT EXISTS applied_reward_months integer NOT NULL DEFAULT 0 CHECK (applied_reward_months >= 0),
  ADD COLUMN IF NOT EXISTS applied_reward_percent integer NOT NULL DEFAULT 0 CHECK (applied_reward_percent >= 0),
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

CREATE OR REPLACE FUNCTION public.platform_subscription_owner(shop uuid, operation text, payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  checkout public.platform_subscription_checkouts%ROWTYPE;
  reward public.platform_referral_rewards%ROWTYPE;
  plan_price bigint;
  reward_months integer := 0;
  reward_percent integer := 0;
  cycle integer;
  key uuid;
  received bigint;
  refunded bigint;
  payment_refunded bigint;
BEGIN
  IF operation = 'reserve' OR operation = 'cancel' THEN
    PERFORM 1 FROM public.stores WHERE id = shop FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.memberships m JOIN public.stores s ON s.id = m.store_id
    WHERE m.user_id = actor AND m.store_id = shop AND m.status = 'active' AND m.role = 'owner' AND s.status = 'active'
    FOR SHARE OF m, s;
    IF NOT FOUND THEN RAISE EXCEPTION 'subscription_owner_required' USING ERRCODE = '42501'; END IF;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.memberships m JOIN public.stores s ON s.id = m.store_id
    WHERE m.user_id = actor AND m.store_id = shop AND m.status = 'active' AND m.role = 'owner' AND s.status = 'active'
  ) THEN RAISE EXCEPTION 'subscription_owner_required' USING ERRCODE = '42501'; END IF;

  IF operation = 'reserve' THEN
    key := (payload->>'requestId')::uuid;
    cycle := (payload->>'months')::integer;
    SELECT * INTO checkout FROM public.platform_subscription_checkouts WHERE store_id = shop AND request_id = key;
    IF FOUND THEN
      IF checkout.months <> cycle OR checkout.cancelled_at IS NOT NULL THEN
        RAISE EXCEPTION 'subscription_request_changed' USING ERRCODE = '40001';
      END IF;
    ELSE
      SELECT * INTO checkout FROM public.platform_subscription_checkouts
      WHERE store_id = shop AND payment_id IS NULL AND cancelled_at IS NULL AND (
        (expires_at > now() AND NOT EXISTS (
          SELECT 1 FROM public.platform_subscription_refunds r WHERE r.order_code = platform_subscription_checkouts.order_code
        )) OR COALESCE((SELECT sum(t.amount_vnd) FROM public.platform_subscription_transfers t WHERE t.order_code = platform_subscription_checkouts.order_code), 0)
          > COALESCE((SELECT sum(r.amount_vnd) FROM public.platform_subscription_refunds r WHERE r.order_code = platform_subscription_checkouts.order_code), 0)
      ) ORDER BY created_at DESC LIMIT 1;
      IF FOUND THEN RAISE EXCEPTION 'subscription_checkout_open' USING ERRCODE = '40001'; END IF;

      SELECT COALESCE((plan->>'promoVnd')::bigint, (plan->>'priceVnd')::bigint) INTO plan_price
      FROM public.platform_config c CROSS JOIN LATERAL jsonb_array_elements(c.value->'plans') plan
      WHERE c.key = 'pricing' AND (plan->>'months')::integer = cycle;
      IF plan_price IS NULL THEN RAISE EXCEPTION 'subscription_price_missing' USING ERRCODE = '22023'; END IF;

      SELECT * INTO reward FROM public.platform_referral_rewards WHERE store_id = shop AND months_left > 0;
      IF FOUND THEN
        reward_months := least(cycle, reward.months_left);
        reward_percent := reward.percent;
        plan_price := greatest(1, plan_price - round(plan_price::numeric * reward.percent * reward_months / (100 * cycle))::bigint);
      END IF;

      IF plan_price IS DISTINCT FROM (payload->>'expectedAmount')::bigint THEN
        RAISE EXCEPTION 'subscription_price_changed' USING ERRCODE = '40001';
      END IF;
      INSERT INTO public.platform_subscription_checkouts(
        store_id, request_id, months, amount_vnd, applied_reward_months, applied_reward_percent
      ) VALUES(shop, key, cycle, plan_price, reward_months, reward_percent) RETURNING * INTO checkout;
    END IF;
    IF checkout.amount_vnd IS DISTINCT FROM (payload->>'expectedAmount')::bigint THEN
      RAISE EXCEPTION 'subscription_price_changed' USING ERRCODE = '40001';
    END IF;
  ELSIF operation = 'cancel' THEN
    SELECT * INTO checkout FROM public.platform_subscription_checkouts
    WHERE store_id = shop AND order_code = (payload->>'orderCode')::bigint FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'subscription_not_found' USING ERRCODE = 'P0002'; END IF;
    IF checkout.cancelled_at IS NULL THEN
      IF checkout.payment_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM public.platform_subscription_transfers WHERE order_code = checkout.order_code)
        OR EXISTS (SELECT 1 FROM public.platform_subscription_refunds WHERE order_code = checkout.order_code)
        OR checkout.expires_at <= now() THEN
        RAISE EXCEPTION 'subscription_checkout_open' USING ERRCODE = '40001';
      END IF;
      UPDATE public.platform_subscription_checkouts
      SET cancelled_at = now(), expires_at = least(expires_at, now())
      WHERE order_code = checkout.order_code RETURNING * INTO checkout;
    END IF;
  ELSIF operation = 'latest' THEN
    SELECT * INTO checkout FROM public.platform_subscription_checkouts WHERE store_id = shop ORDER BY created_at DESC, order_code DESC LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSIF operation = 'reward' THEN
    RETURN (SELECT jsonb_build_object('percent', r.percent, 'monthsLeft', r.months_left)
      FROM public.platform_referral_rewards r WHERE r.store_id = shop AND r.months_left > 0);
  ELSIF operation IN ('attach', 'status') THEN
    SELECT * INTO checkout FROM public.platform_subscription_checkouts
    WHERE store_id = shop AND order_code = (payload->>'orderCode')::bigint;
    IF NOT FOUND THEN RAISE EXCEPTION 'subscription_not_found' USING ERRCODE = 'P0002'; END IF;
    IF operation = 'attach' THEN
      IF checkout.link_id IS NOT NULL AND checkout.link_id <> payload->>'linkId' THEN
        RAISE EXCEPTION 'subscription_link_changed' USING ERRCODE = '40001';
      END IF;
      UPDATE public.platform_subscription_checkouts SET link_id = payload->>'linkId', checkout_url = payload->>'checkoutUrl'
        WHERE order_code = checkout.order_code RETURNING * INTO checkout;
    END IF;
  ELSE
    RAISE EXCEPTION 'subscription_invalid_operation' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(sum(amount_vnd), 0) INTO received FROM public.platform_subscription_transfers
    WHERE order_code = checkout.order_code;
  SELECT COALESCE(sum(amount_vnd), 0) INTO refunded FROM public.platform_subscription_refunds WHERE order_code = checkout.order_code;
  SELECT COALESCE(sum(amount_vnd), 0) INTO payment_refunded FROM public.platform_subscription_refunds WHERE payment_id = checkout.payment_id;
  RETURN jsonb_build_object(
    'orderCode', checkout.order_code, 'requestId', checkout.request_id, 'amount', checkout.amount_vnd, 'months', checkout.months,
    'expiresAt', checkout.expires_at, 'received', received, 'refunded', refunded, 'paymentRefunded', payment_refunded,
    'checkoutUrl', checkout.checkout_url,
    'discountPercent', checkout.applied_reward_percent, 'discountMonths', checkout.applied_reward_months,
    'status', CASE WHEN received - refunded > checkout.amount_vnd THEN 'review'
      WHEN checkout.payment_id IS NOT NULL THEN CASE WHEN payment_refunded = checkout.amount_vnd THEN 'refunded' ELSE 'paid' END
      WHEN refunded > 0 THEN CASE WHEN received = refunded THEN 'refunded' ELSE 'review' END
      WHEN checkout.cancelled_at IS NOT NULL THEN CASE WHEN received > 0 THEN 'review' ELSE 'cancelled' END
      WHEN received > 0 THEN 'partial'
      WHEN checkout.expires_at <= now() THEN 'expired' ELSE 'pending' END
  );
END $$;
REVOKE ALL ON FUNCTION public.platform_subscription_owner(uuid, text, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.platform_subscription_receive(code bigint, link text, bank_ref text, received bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  shop uuid;
  checkout public.platform_subscription_checkouts%ROWTYPE;
  previous public.platform_subscription_transfers%ROWTYPE;
  total bigint;
  next_expiry timestamptz;
  prior_expiry timestamptz;
  paid_id uuid;
BEGIN
  IF code IS NULL OR link IS NULL OR link !~ '^[0-9a-fA-F]{32}$'
     OR bank_ref IS NULL OR bank_ref !~ '^[A-Z0-9_-]{3,120}$' OR received IS NULL OR received NOT BETWEEN 1 AND 1000000000 THEN
    RAISE EXCEPTION 'subscription_invalid_transfer' USING ERRCODE = '22023';
  END IF;
  SELECT store_id INTO shop FROM public.platform_subscription_checkouts WHERE order_code = code;
  IF NOT FOUND THEN RETURN 'unmatched'; END IF;
  PERFORM 1 FROM public.stores WHERE id = shop FOR UPDATE;
  SELECT * INTO checkout FROM public.platform_subscription_checkouts WHERE order_code = code FOR UPDATE;
  IF checkout.link_id IS NULL THEN RETURN 'awaiting_link'; END IF;
  IF checkout.link_id <> link THEN RETURN 'mismatch'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform-bank-reference:' || bank_ref, 0));
  IF EXISTS (SELECT 1 FROM public.platform_subscription_refunds WHERE reference = bank_ref) THEN RETURN 'mismatch'; END IF;
  IF EXISTS (SELECT 1 FROM public.platform_subscription_payments WHERE reference = bank_ref)
    AND NOT EXISTS (SELECT 1 FROM public.platform_subscription_transfers WHERE reference = bank_ref) THEN
    RETURN 'mismatch';
  END IF;
  INSERT INTO public.platform_subscription_transfers(reference, order_code, amount_vnd)
    VALUES(bank_ref, code, received) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO previous FROM public.platform_subscription_transfers WHERE reference = bank_ref;
    IF previous.order_code <> code OR previous.amount_vnd <> received THEN RETURN 'mismatch'; END IF;
    RETURN 'duplicate';
  END IF;
  SELECT COALESCE(sum(amount_vnd), 0) INTO total FROM public.platform_subscription_transfers WHERE order_code = code;
  IF checkout.cancelled_at IS NOT NULL THEN RETURN 'review'; END IF;
  IF EXISTS (SELECT 1 FROM public.platform_subscription_refunds WHERE order_code = code) THEN RETURN 'review'; END IF;
  IF total < checkout.amount_vnd THEN RETURN 'partial'; END IF;
  IF total > checkout.amount_vnd OR checkout.payment_id IS NOT NULL THEN RETURN 'review'; END IF;
  IF checkout.applied_reward_months > 0 THEN
    UPDATE public.platform_referral_rewards
    SET months_left = greatest(0, months_left - checkout.applied_reward_months)
    WHERE store_id = shop AND months_left > 0;
  END IF;
  SELECT pro_until INTO prior_expiry FROM public.platform_store_access WHERE store_id = shop;
  INSERT INTO public.platform_store_access(store_id, pro_until) VALUES(shop, now() + make_interval(months => checkout.months))
  ON CONFLICT (store_id) DO UPDATE SET pro_until = greatest(now(), platform_store_access.pro_until) + make_interval(months => checkout.months)
  RETURNING pro_until INTO next_expiry;
  INSERT INTO public.platform_subscription_payments(store_id, reference, amount_vnd, months, resulting_pro_until, prior_pro_until, entitlement_baseline_known)
    VALUES(shop, bank_ref, checkout.amount_vnd, checkout.months, next_expiry, prior_expiry, true) RETURNING id INTO paid_id;
  UPDATE public.platform_subscription_checkouts SET payment_id = paid_id WHERE order_code = code;
  RETURN 'paid';
END $$;
REVOKE ALL ON FUNCTION public.platform_subscription_receive(bigint, text, text, bigint) FROM PUBLIC;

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
BEGIN
  IF op = 'admin-role' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('platform-admin-roster', 0));
  END IF;
  admin_role := public.platform_admin_role();
  IF admin_role IS NULL OR (admin_role = 'ops' AND op NOT IN
    ('overview','stores','events','settings','payments','traction','trial-extension','ai-usage','referrals','referral-proposal','subscription-checkouts','demo-reset')) THEN
    RAISE EXCEPTION 'platform_admin_required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sessions
      WHERE user_id = actor AND encode(token_digest, 'hex') = current_setting('app.platform_session', true)
        AND revoked_at IS NULL AND expires_at > now() AND platform_verified_until > now()) THEN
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
    RETURN jsonb_build_object('users', (SELECT count(*) FROM public.users),
      'stores', (SELECT count(*) FROM public.stores),
      'activeStores', (SELECT count(*) FROM public.stores WHERE status = 'active'),
      'disabledUsers', (SELECT count(*) FROM public.users WHERE status = 'disabled'));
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
        - (SELECT COALESCE(sum(amount_vnd), 0) FROM public.platform_subscription_refunds WHERE payment_id IS NOT NULL))::text);
  ELSIF op = 'users' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT u.id, u.email, u.display_name, u.status, u.created_at,
        u.email_verified_at IS NOT NULL AS verified,
        a.enabled AS is_admin, a.role AS admin_role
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
        CASE WHEN admin_role = 'super' OR e.action NOT IN ('config', 'admin-role') THEN e.before_value END AS before_value,
        CASE WHEN admin_role = 'super' OR e.action NOT IN ('config', 'admin-role') THEN e.after_value END AS after_value,
        u.email AS actor_email FROM public.platform_admin_events e JOIN public.users u ON u.id = e.actor_id
      WHERE (term = '' OR u.email ILIKE '%' || term || '%' OR e.action ILIKE '%' || term || '%')
        AND (payload->>'from' IS NULL OR e.created_at >= (payload->>'from')::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND (payload->>'to' IS NULL OR e.created_at < ((payload->>'to')::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND (admin_role = 'super' OR e.action NOT IN ('privacy-review', 'privacy-execute-erasure', 'ai-sample-review', 'ai-sample-export'))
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
      UPDATE public.sessions SET platform_verified_until = NULL, platform_otp_digest = NULL,
        platform_otp_expires_at = NULL, platform_otp_attempts = 0 WHERE user_id = target;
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
      UPDATE public.users SET status = new_status, updated_at = now() WHERE id = target;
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
