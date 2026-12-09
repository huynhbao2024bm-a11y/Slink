-- Support Free / Pro / Business subscription tiers & billing cycles end-to-end across payOS and VietQR
ALTER TABLE public.platform_store_access
  ADD COLUMN IF NOT EXISTS plan_tier text NOT NULL DEFAULT 'pro' CHECK (plan_tier IN ('pro', 'business'));

ALTER TABLE public.platform_subscription_checkouts
  ADD COLUMN IF NOT EXISTS plan_tier text NOT NULL DEFAULT 'pro' CHECK (plan_tier IN ('pro', 'business')),
  ADD COLUMN IF NOT EXISTS plan_code text;

ALTER TABLE public.platform_subscription_payments
  ADD COLUMN IF NOT EXISTS plan_tier text NOT NULL DEFAULT 'pro' CHECK (plan_tier IN ('pro', 'business')),
  ADD COLUMN IF NOT EXISTS plan_code text;

ALTER TABLE public.platform_vietqr_orders
  ADD COLUMN IF NOT EXISTS plan_tier text NOT NULL DEFAULT 'pro' CHECK (plan_tier IN ('pro', 'business')),
  ADD COLUMN IF NOT EXISTS plan_code text;

CREATE OR REPLACE FUNCTION public.platform_subscription_owner(shop uuid, operation text, payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  checkout public.platform_subscription_checkouts%ROWTYPE;
  reward public.platform_referral_rewards%ROWTYPE;
  plan_price bigint;
  matched_code text;
  matched_tier text;
  reward_months integer := 0;
  reward_percent integer := 0;
  cycle integer;
  req_tier text := COALESCE(NULLIF(lower(trim(payload->>'tier')), ''), 'pro');
  req_code text := NULLIF(lower(trim(payload->>'planCode')), '');
  key uuid;
  received bigint;
  refunded bigint;
  payment_refunded bigint;
  default_plans constant jsonb := '[
    {"code":"pro_monthly","tier":"pro","months":1,"priceVnd":99000},
    {"code":"pro_yearly","tier":"pro","months":12,"priceVnd":1188000,"promoVnd":990000},
    {"code":"business_monthly","tier":"business","months":1,"priceVnd":179000},
    {"code":"business_yearly","tier":"business","months":12,"priceVnd":2148000,"promoVnd":1779000}
  ]'::jsonb;
BEGIN
  IF req_tier NOT IN ('pro', 'business') THEN
    RAISE EXCEPTION 'subscription_invalid' USING ERRCODE = '22023';
  END IF;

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
      IF checkout.months <> cycle OR COALESCE(checkout.plan_tier, 'pro') <> req_tier OR checkout.cancelled_at IS NOT NULL THEN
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

      SELECT
        COALESCE((plan->>'promoVnd')::bigint, (plan->>'priceVnd')::bigint),
        COALESCE(NULLIF(lower(trim(plan->>'tier')), ''), req_tier),
        NULLIF(lower(trim(plan->>'code')), '')
      INTO plan_price, matched_tier, matched_code
      FROM jsonb_array_elements(
        COALESCE((SELECT cfg.value->'plans' FROM public.platform_config cfg WHERE cfg.key = 'pricing'), default_plans)
      ) plan
      WHERE plan->>'hidden' IS DISTINCT FROM 'true'
        AND (
          (req_code IS NOT NULL AND lower(COALESCE(plan->>'code', '')) = req_code)
          OR (
            (req_code IS NULL OR NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(
                COALESCE((SELECT cfg2.value->'plans' FROM public.platform_config cfg2 WHERE cfg2.key = 'pricing'), default_plans)
              ) p2 WHERE lower(COALESCE(p2->>'code', '')) = req_code
            ))
            AND (plan->>'months')::integer = cycle
            AND COALESCE(NULLIF(lower(trim(plan->>'tier')), ''), 'pro') = req_tier
          )
        )
      LIMIT 1;
      IF plan_price IS NULL THEN RAISE EXCEPTION 'subscription_price_missing' USING ERRCODE = '22023'; END IF;
      IF matched_tier NOT IN ('pro', 'business') THEN matched_tier := req_tier; END IF;
      matched_code := COALESCE(matched_code, req_code, matched_tier || '_' || cycle::text || 'm');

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
        store_id, request_id, months, amount_vnd, applied_reward_months, applied_reward_percent, plan_tier, plan_code
      ) VALUES(shop, key, cycle, plan_price, reward_months, reward_percent, matched_tier, matched_code) RETURNING * INTO checkout;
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
    'tier', COALESCE(checkout.plan_tier, 'pro'), 'planCode', checkout.plan_code,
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
  target_tier text;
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
  target_tier := COALESCE(checkout.plan_tier, 'pro');
  SELECT pro_until INTO prior_expiry FROM public.platform_store_access WHERE store_id = shop;
  INSERT INTO public.platform_store_access(store_id, pro_until, plan_tier)
  VALUES(shop, now() + make_interval(months => checkout.months), target_tier)
  ON CONFLICT (store_id) DO UPDATE SET
    pro_until = greatest(now(), platform_store_access.pro_until) + make_interval(months => checkout.months),
    plan_tier = CASE
      WHEN target_tier = 'business' THEN 'business'
      WHEN platform_store_access.pro_until > now() AND platform_store_access.plan_tier = 'business' THEN 'business'
      ELSE target_tier
    END
  RETURNING pro_until INTO next_expiry;
  INSERT INTO public.platform_subscription_payments(store_id, reference, amount_vnd, months, resulting_pro_until, prior_pro_until, entitlement_baseline_known, plan_tier, plan_code)
    VALUES(shop, bank_ref, checkout.amount_vnd, checkout.months, next_expiry, prior_expiry, true, target_tier, checkout.plan_code) RETURNING id INTO paid_id;
  UPDATE public.platform_subscription_checkouts SET payment_id = paid_id WHERE order_code = code;
  RETURN 'paid';
END $$;
REVOKE ALL ON FUNCTION public.platform_subscription_receive(bigint, text, text, bigint) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.platform_control_plane_store(op text, shop uuid, args jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  member_role text;
  promo public.platform_promo_codes%ROWTYPE;
  promo_key text := NULLIF(trim(args->>'code'), '');
  req_tier text := COALESCE(NULLIF(lower(trim(args->>'tier')), ''), 'pro');
  req_code text := NULLIF(lower(trim(args->>'planCode')), '');
  matched_tier text := 'pro';
  matched_code text := NULL;
  access public.platform_store_access%ROWTYPE;
  created public.platform_vietqr_orders%ROWTYPE;
  amount bigint;
  base bigint;
  trial_days integer;
  bank jsonb;
  result jsonb;
  default_plans constant jsonb := '[
    {"code":"pro_monthly","tier":"pro","months":1,"priceVnd":99000},
    {"code":"pro_yearly","tier":"pro","months":12,"priceVnd":1188000,"promoVnd":990000},
    {"code":"business_monthly","tier":"business","months":1,"priceVnd":179000},
    {"code":"business_yearly","tier":"business","months":12,"priceVnd":2148000,"promoVnd":1779000}
  ]'::jsonb;
BEGIN
  SELECT m.role INTO member_role FROM public.memberships m
  JOIN public.stores s ON s.id = m.store_id JOIN public.users u ON u.id = m.user_id
  WHERE m.user_id = actor AND m.store_id = shop AND m.status = 'active'
    AND s.status = 'active' AND u.status = 'active';
  IF NOT FOUND OR (op IN ('orders', 'create-order') AND member_role <> 'owner') THEN
    RAISE EXCEPTION 'store_access_required' USING ERRCODE = '42501';
  END IF;

  IF op = 'announcements' THEN
    SELECT * INTO access FROM public.platform_store_access WHERE store_id = shop;
    SELECT COALESCE((value->>'trialDays')::integer, 0) INTO trial_days FROM public.platform_config WHERE key = 'pricing';
    SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC), '[]') INTO result FROM (
      SELECT a.id, a.title, a.body, a.channel, a.target_segment, a.starts_at, a.ends_at, a.created_at
      FROM public.platform_announcements a WHERE a.enabled
        AND (a.starts_at IS NULL OR a.starts_at <= now()) AND (a.ends_at IS NULL OR a.ends_at > now())
        AND (a.target_segment = 'all' OR (a.target_segment = 'store' AND a.target_store_id = shop)
          OR (a.target_segment = 'pro' AND access.pro_until > now())
          OR (a.target_segment = 'expiring_soon' AND access.pro_until > now() AND access.pro_until <= now() + interval '3 days')
          OR (a.target_segment = 'trial' AND (access.pro_until IS NULL OR access.pro_until <= now())
            AND greatest(access.trial_until, (SELECT created_at FROM public.stores WHERE id = shop)
              + make_interval(days => COALESCE(trial_days,0))) > now()))
      ORDER BY a.created_at DESC LIMIT 10
    ) r;
    RETURN result;
  ELSIF op = 'orders' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC), '[]') INTO result FROM (
      SELECT id, plan_months, COALESCE(plan_tier, 'pro') AS plan_tier, plan_code, amount_vnd::text, promo_code, transfer_ref, sender_note, status, review_note, created_at, reviewed_at
      FROM public.platform_vietqr_orders WHERE store_id = shop ORDER BY created_at DESC LIMIT 20
    ) r;
    RETURN result;
  END IF;

  IF op = 'create-order' THEN
    IF req_tier NOT IN ('pro', 'business') THEN
      RAISE EXCEPTION 'invalid_plan' USING ERRCODE = '22023';
    END IF;
    SELECT value INTO bank FROM public.platform_config WHERE key = 'vietqr';
    IF bank->>'enabled' IS DISTINCT FROM 'true' OR COALESCE(bank->>'bankBin','') = '' OR COALESCE(bank->>'accountNo','') = '' THEN
      RAISE EXCEPTION 'vietqr_disabled' USING ERRCODE = '22023';
    END IF;
    SELECT
      COALESCE((plan->>'promoVnd')::bigint, (plan->>'priceVnd')::bigint),
      COALESCE(NULLIF(lower(trim(plan->>'tier')), ''), req_tier),
      NULLIF(lower(trim(plan->>'code')), '')
    INTO base, matched_tier, matched_code
    FROM jsonb_array_elements(COALESCE((SELECT value->'plans' FROM public.platform_config WHERE key = 'pricing'), default_plans)) plan
    WHERE plan->>'hidden' IS DISTINCT FROM 'true'
      AND (
        (req_code IS NOT NULL AND lower(COALESCE(plan->>'code', '')) = req_code)
        OR (
          (req_code IS NULL OR NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE((SELECT value->'plans' FROM public.platform_config WHERE key = 'pricing'), default_plans)) p2
            WHERE lower(COALESCE(p2->>'code', '')) = req_code
          ))
          AND plan->>'months' = args->>'months'
          AND COALESCE(NULLIF(lower(trim(plan->>'tier')), ''), 'pro') = req_tier
        )
      )
    LIMIT 1;
    IF matched_tier NOT IN ('pro', 'business') THEN matched_tier := req_tier; END IF;
    matched_code := COALESCE(matched_code, req_code, matched_tier || '_' || COALESCE(args->>'months', '1') || 'm');
  ELSIF op = 'promo-preview' THEN
    base := (args->>'amount')::bigint;
  ELSE
    RAISE EXCEPTION 'invalid_operation' USING ERRCODE = '22023';
  END IF;
  IF base IS NULL AND op = 'create-order' THEN RAISE EXCEPTION 'plan_not_found' USING ERRCODE = 'P0002'; END IF;
  IF base IS NULL OR base < 1 OR base > 1000000000000 THEN
    RAISE EXCEPTION 'invalid_plan' USING ERRCODE = '22023';
  END IF;
  amount := base;
  IF promo_key IS NOT NULL THEN
    SELECT * INTO promo FROM public.platform_promo_codes WHERE code = promo_key;
    IF NOT FOUND OR NOT promo.enabled THEN RAISE EXCEPTION 'promo_not_found' USING ERRCODE = 'P0002'; END IF;
    IF promo.valid_from > now() THEN RAISE EXCEPTION 'promo_not_started' USING ERRCODE = '22023'; END IF;
    IF promo.valid_until <= now() THEN RAISE EXCEPTION 'promo_expired' USING ERRCODE = '22023'; END IF;
    IF promo.used_count >= promo.max_uses THEN RAISE EXCEPTION 'promo_exhausted' USING ERRCODE = '22023'; END IF;
    amount := greatest(1, base - CASE WHEN promo.discount_type = 'percent'
      THEN floor(base::numeric * promo.discount_value / 100)::bigint ELSE least(promo.discount_value, base) END);
  END IF;
  IF op = 'promo-preview' THEN
    RETURN jsonb_build_object(
      'code', promo_key,
      'discountType', promo.discount_type,
      'discountValue', promo.discount_value,
      'discountVnd', (base - amount)::text,
      'finalAmountVnd', amount::text
    );
  END IF;
  INSERT INTO public.platform_vietqr_orders(store_id,plan_months,plan_tier,plan_code,amount_vnd,promo_code,transfer_ref,sender_note)
  VALUES (shop,(args->>'months')::integer,matched_tier,matched_code,amount,promo_key,
    COALESCE(NULLIF(left(regexp_replace(upper(COALESCE(bank->>'transferPrefix','SLK')),'[^A-Z0-9]','','g'),12),''),'SLK')
      || upper(left(replace(gen_random_uuid()::text,'-',''),12)),left(COALESCE(args->>'senderNote',''),300))
  RETURNING * INTO created;
  RETURN jsonb_build_object('bank',jsonb_build_object('enabled',true,'bankBin',bank->>'bankBin','bankName',bank->>'bankName',
    'accountNo',bank->>'accountNo','accountName',bank->>'accountName','transferPrefix',bank->>'transferPrefix','note',bank->>'note'),
    'order',jsonb_build_object('id',created.id,'plan_months',created.plan_months,'plan_tier',created.plan_tier,'plan_code',created.plan_code,
    'amount_vnd',created.amount_vnd::text,'promo_code',created.promo_code,'transfer_ref',created.transfer_ref,
    'sender_note',created.sender_note,'status',created.status,'created_at',created.created_at));
END $$;
REVOKE ALL ON FUNCTION public.platform_control_plane_store(text, uuid, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.platform_control_plane_review_vietqr(order_id uuid, decision text, note_text text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := public.platform_control_plane_actor(ARRAY['super','ops']);
  qr public.platform_vietqr_orders%ROWTYPE;
  previous_expiry timestamptz;
  next_expiry timestamptz;
  target_tier text;
BEGIN
  IF decision IS NULL OR decision NOT IN ('approved','rejected') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO qr FROM public.platform_vietqr_orders WHERE id = order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF qr.status <> 'pending' THEN RAISE EXCEPTION 'already_reviewed' USING ERRCODE = '40001'; END IF;
  IF decision = 'approved' THEN
    IF qr.promo_code IS NOT NULL THEN
      UPDATE public.platform_promo_codes SET used_count = used_count + 1
      WHERE code = qr.promo_code AND enabled
        AND (valid_from IS NULL OR valid_from <= now()) AND (valid_until IS NULL OR valid_until > now())
        AND (max_uses IS NULL OR used_count < max_uses);
      IF NOT FOUND THEN RAISE EXCEPTION 'promo_reconciliation_required' USING ERRCODE = '40001'; END IF;
    END IF;
    target_tier := COALESCE(qr.plan_tier, 'pro');
    INSERT INTO public.platform_store_access(store_id, plan_tier) VALUES(qr.store_id, target_tier) ON CONFLICT DO NOTHING;
    SELECT pro_until INTO previous_expiry FROM public.platform_store_access WHERE store_id = qr.store_id FOR UPDATE;
    UPDATE public.platform_store_access
      SET pro_until = greatest(now(), previous_expiry) + make_interval(days => qr.plan_months * 30),
          plan_tier = CASE
            WHEN target_tier = 'business' THEN 'business'
            WHEN platform_store_access.pro_until > now() AND platform_store_access.plan_tier = 'business' THEN 'business'
            ELSE target_tier
          END
      WHERE store_id = qr.store_id RETURNING pro_until INTO next_expiry;
    INSERT INTO public.platform_subscription_payments
      (store_id,reference,amount_vnd,months,resulting_pro_until,prior_pro_until,entitlement_baseline_known,plan_tier,plan_code)
    VALUES(qr.store_id,qr.transfer_ref,qr.amount_vnd,qr.plan_months,next_expiry,previous_expiry,true,target_tier,qr.plan_code);
  END IF;
  UPDATE public.platform_vietqr_orders SET status = decision, reviewed_by = actor, reviewed_at = now(),
    review_note = left(COALESCE(note_text, ''),300) WHERE id = qr.id;
  INSERT INTO public.platform_admin_events(actor_id,action,target_id,reason,before_value,after_value,request_id)
  VALUES(actor,'vietqr-review',qr.store_id,COALESCE(NULLIF(left(trim(note_text),300),''),'Duyệt VietQR'),
    jsonb_build_object('status',qr.status),jsonb_build_object('transferRef',qr.transfer_ref,'decision',decision,'amountVnd',qr.amount_vnd::text,'tier',COALESCE(qr.plan_tier,'pro')),gen_random_uuid());
  RETURN jsonb_build_object('status',decision,'transferRef',qr.transfer_ref);
END $$;
REVOKE ALL ON FUNCTION public.platform_control_plane_review_vietqr(uuid, text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.platform_store_subscription_status(shop uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  uid uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  s_rec record;
  trial_end timestamptz;
  effective_end timestamptz;
  grace_end timestamptz;
  plan_name text := 'free';
  in_grace boolean := false;
  days_left integer := 0;
  txs jsonb := '[]'::jsonb;
BEGIN
  IF uid IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.store_id = shop AND m.user_id = uid AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT s.id, s.name, s.created_at, a.pro_until, a.trial_until,
         COALESCE(a.plan_tier, 'pro') AS plan_tier,
         COALESCE((c.value->>'trialDays')::integer, 14) AS default_trial_days
    INTO s_rec
    FROM public.stores s
    LEFT JOIN public.platform_store_access a ON a.store_id = s.id
    LEFT JOIN public.platform_config c ON c.key = 'pricing'
   WHERE s.id = shop AND s.status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'store_not_found' USING ERRCODE = 'P0002';
  END IF;

  trial_end := COALESCE(s_rec.trial_until, s_rec.created_at + make_interval(days => GREATEST(0, s_rec.default_trial_days)));
  effective_end := GREATEST(COALESCE(s_rec.pro_until, '-infinity'::timestamptz), COALESCE(trial_end, '-infinity'::timestamptz));
  grace_end := CASE WHEN effective_end > '-infinity'::timestamptz THEN effective_end + interval '3 days' ELSE NULL END;

  IF s_rec.pro_until IS NOT NULL AND s_rec.pro_until > now() THEN
    plan_name := CASE WHEN s_rec.plan_tier = 'business' THEN 'business' ELSE 'pro' END;
    days_left := GREATEST(0, CEIL(EXTRACT(EPOCH FROM (s_rec.pro_until - now())) / 86400.0)::integer);
  ELSIF trial_end IS NOT NULL AND trial_end > now() THEN
    plan_name := 'trial';
    days_left := GREATEST(0, CEIL(EXTRACT(EPOCH FROM (trial_end - now())) / 86400.0)::integer);
  ELSIF grace_end IS NOT NULL AND grace_end > now() THEN
    plan_name := 'grace';
    in_grace := true;
    days_left := GREATEST(0, CEIL(EXTRACT(EPOCH FROM (grace_end - now())) / 86400.0)::integer);
  ELSE
    plan_name := 'free';
    days_left := 0;
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO txs
    FROM (
      SELECT * FROM (
        SELECT 'payos'::text AS channel,
               c.order_code::text AS reference,
               c.months AS months,
               COALESCE(c.plan_tier, 'pro') AS tier,
               c.plan_code AS plan_code,
               c.amount_vnd AS amount_vnd,
               CASE WHEN c.payment_id IS NOT NULL THEN 'paid'
                    WHEN c.expires_at <= now() THEN 'expired'
                    ELSE 'pending' END AS status,
               c.created_at AS created_at
          FROM public.platform_subscription_checkouts c
         WHERE c.store_id = shop
        UNION ALL
        SELECT 'vietqr'::text AS channel,
               v.transfer_ref AS reference,
               v.plan_months AS months,
               COALESCE(v.plan_tier, 'pro') AS tier,
               v.plan_code AS plan_code,
               v.amount_vnd AS amount_vnd,
               v.status AS status,
               v.created_at AS created_at
          FROM public.platform_vietqr_orders v
         WHERE v.store_id = shop
      ) combined
      ORDER BY combined.created_at DESC
      LIMIT 20
    ) t;

  RETURN jsonb_build_object(
    'storeId', s_rec.id,
    'storeName', s_rec.name,
    'plan', plan_name,
    'tier', plan_name,
    'inGrace', in_grace,
    'daysLeft', days_left,
    'proUntil', s_rec.pro_until,
    'trialUntil', trial_end,
    'graceUntil', grace_end,
    'transactions', txs
  );
END;
$$;
REVOKE ALL ON FUNCTION public.platform_store_subscription_status(uuid) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    GRANT EXECUTE ON FUNCTION public.platform_subscription_owner(uuid, text, jsonb) TO slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_subscription_receive(bigint, text, text, bigint) TO slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_control_plane_store(text, uuid, jsonb) TO slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_control_plane_review_vietqr(uuid, text, text) TO slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_store_subscription_status(uuid) TO slink_app;
  END IF;
END $$;

DO $$
DECLARE api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format(
      'REVOKE ALL ON FUNCTION public.platform_subscription_owner(uuid, text, jsonb), public.platform_subscription_receive(bigint, text, text, bigint), public.platform_control_plane_store(text, uuid, jsonb), public.platform_control_plane_review_vietqr(uuid, text, text), public.platform_store_subscription_status(uuid) FROM %I',
      api_role
    );
  END LOOP;
END $$;
