CREATE OR REPLACE FUNCTION public.platform_admin_finance_rpc(operation text, args jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  month_start timestamptz := date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh';
  month_end timestamptz := (date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') + interval '1 month') AT TIME ZONE 'Asia/Ho_Chi_Minh';
  trial_length interval := make_interval(days => COALESCE((SELECT (value->>'trialDays')::integer FROM public.platform_config WHERE key='pricing'),14));
  active_pro integer := 0;
  trial_cnt integer := 0;
  grace_cnt integer := 0;
  churned_30d integer := 0;
  mrr_vnd bigint := 0;
  arr_vnd bigint := 0;
  arpu_vnd bigint := 0;
  churn_pct numeric := 0;
  ltv_vnd bigint := 0;
  rev_month bigint := 0;
  ref_month bigint := 0;
  pending_vqr_cnt integer := 0;
  pending_vqr_vnd bigint := 0;
  infra_monthly bigint := 0;
  costs_json jsonb := '[]'::jsonb;
  cid uuid := NULLIF(args->>'id', '')::uuid;
BEGIN
  PERFORM public.platform_control_plane_actor(CASE WHEN operation = 'summary' THEN ARRAY['super','auditor'] ELSE ARRAY['super'] END);

  IF operation = 'upsert-cost' THEN
    IF cid IS NULL THEN
      INSERT INTO public.platform_infra_costs (vendor, category, cycle, amount_vnd, billing_day, owner_email, note)
      VALUES (
        trim(COALESCE(args->>'vendor', '')),
        COALESCE(args->>'category', 'hosting'),
        COALESCE(args->>'cycle', 'monthly'),
        GREATEST(0, COALESCE((args->>'amountVnd')::bigint, 0)),
        NULLIF(args->>'billingDay', '')::integer,
        trim(COALESCE(args->>'ownerEmail', '')),
        trim(COALESCE(args->>'note', ''))
      );
    ELSE
      UPDATE public.platform_infra_costs
         SET vendor = trim(COALESCE(args->>'vendor', vendor)),
             category = COALESCE(args->>'category', category),
             cycle = COALESCE(args->>'cycle', cycle),
             amount_vnd = GREATEST(0, COALESCE((args->>'amountVnd')::bigint, amount_vnd)),
             billing_day = NULLIF(args->>'billingDay', '')::integer,
             owner_email = trim(COALESCE(args->>'ownerEmail', owner_email)),
             note = trim(COALESCE(args->>'note', note)),
             updated_at = now()
       WHERE id = cid;
    END IF;
    RETURN jsonb_build_object('ok', true);
  ELSIF operation = 'delete-cost' THEN
    IF cid IS NULL THEN RAISE EXCEPTION 'invalid_id' USING ERRCODE = '22023'; END IF;
    UPDATE public.platform_infra_costs SET active = false, updated_at = now() WHERE id = cid;
    RETURN jsonb_build_object('ok', true);
  ELSIF operation <> 'summary' THEN
    RAISE EXCEPTION 'invalid_operation' USING ERRCODE = '22023';
  END IF;

  SELECT COUNT(*) FILTER (WHERE a.pro_until > now()),
         COUNT(*) FILTER (WHERE (a.pro_until IS NULL OR a.pro_until <= now()) AND COALESCE(a.trial_until, s.created_at + trial_length) > now()),
         COUNT(*) FILTER (WHERE GREATEST(COALESCE(a.pro_until, '-infinity'::timestamptz), COALESCE(a.trial_until, s.created_at + trial_length)) <= now()
                            AND GREATEST(COALESCE(a.pro_until, '-infinity'::timestamptz), COALESCE(a.trial_until, s.created_at + trial_length)) + interval '3 days' > now()),
         COUNT(*) FILTER (WHERE a.pro_until IS NOT NULL AND a.pro_until <= now() AND a.pro_until >= now() - interval '30 days')
    INTO active_pro, trial_cnt, grace_cnt, churned_30d
    FROM public.stores s
    LEFT JOIN public.platform_store_access a ON a.store_id = s.id
   WHERE s.status = 'active';


  -- Use the latest receipt with a positive balance. A manual entitlement
  -- without a receipt contributes no revenue. Never infer a list price.
  SELECT COALESCE(sum(round(last_payment.amount_vnd::numeric / last_payment.months)),0)
    INTO mrr_vnd
    FROM public.platform_store_access a
    JOIN public.stores s ON s.id = a.store_id
    JOIN LATERAL (
      SELECT p.amount_vnd - refunds.total AS amount_vnd, p.months
        FROM public.platform_subscription_payments p
        CROSS JOIN LATERAL (
          SELECT COALESCE(sum(r.amount_vnd), 0) AS total FROM public.platform_subscription_refunds r WHERE r.payment_id = p.id
        ) refunds
       WHERE p.store_id = a.store_id AND p.resulting_pro_until > now()
         AND refunds.total < p.amount_vnd
       ORDER BY p.paid_at DESC, p.id DESC LIMIT 1
    ) last_payment ON true
   WHERE a.pro_until > now() AND s.status = 'active';

  arr_vnd := mrr_vnd * 12;
  arpu_vnd := CASE WHEN active_pro > 0 THEN (mrr_vnd / active_pro)::bigint ELSE 0 END;
  churn_pct := CASE WHEN (active_pro + churned_30d) > 0
                    THEN ROUND((churned_30d::numeric * 100.0) / (active_pro + churned_30d), 2)
                    ELSE 0 END;
  ltv_vnd := CASE WHEN churn_pct > 0 THEN round(arpu_vnd::numeric * 100 / churn_pct)::bigint END;

  -- VietQR approval posts exactly one payment with reference = transfer_ref.
  -- A request is not a second receipt. Unallocated overpayments are not sales.
  SELECT COALESCE(sum(amount_vnd),0) INTO rev_month
    FROM public.platform_subscription_payments
   WHERE paid_at >= month_start AND paid_at < month_end;

  SELECT COALESCE(sum(amount_vnd),0) INTO ref_month
    FROM public.platform_subscription_refunds
   WHERE payment_id IS NOT NULL AND recorded_at >= month_start AND recorded_at < month_end;

  SELECT COUNT(*), COALESCE(SUM(amount_vnd), 0)::bigint
    INTO pending_vqr_cnt, pending_vqr_vnd
    FROM public.platform_vietqr_orders
   WHERE status = 'pending';

  SELECT COALESCE(SUM(
    CASE cycle WHEN 'monthly' THEN amount_vnd WHEN 'yearly' THEN round(amount_vnd::numeric / 12) ELSE 0 END
  ), 0)::bigint INTO infra_monthly
    FROM public.platform_infra_costs
   WHERE active = true;

  SELECT COALESCE(jsonb_agg(row_to_json(c) ORDER BY c.updated_at DESC, c.id), '[]'::jsonb) INTO costs_json
    FROM (SELECT id, vendor, category, cycle, amount_vnd, billing_day, owner_email, note, updated_at
            FROM public.platform_infra_costs WHERE active = true) c;

  RETURN jsonb_build_object(
    'activeProStores', active_pro,
    'trialStores', trial_cnt,
    'graceStores', grace_cnt,
    'churned30d', churned_30d,
    'mrrVnd', mrr_vnd,
    'arrVnd', arr_vnd,
    'arpuVnd', arpu_vnd,
    'churnPct', churn_pct,
    'ltvVnd', ltv_vnd,
    'revenueThisMonthVnd', rev_month,
    'refundedThisMonthVnd', ref_month,
    'pendingVietqrCount', pending_vqr_cnt,
    'pendingVietqrVnd', pending_vqr_vnd,
    'monthlyInfraCostVnd', infra_monthly,
    'netProfitThisMonthVnd', rev_month - ref_month - infra_monthly,
    'costs', costs_json
  );
END;
$$;

-- Return the receipt only to the caller that just settled this checkout.
-- The application role still cannot query the checkout table directly.
CREATE FUNCTION public.platform_settle_subscription(code bigint, link text, bank_ref text, received bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE outcome text;
BEGIN
  outcome := public.platform_subscription_receive(code,link,bank_ref,received);
  IF outcome <> 'paid' THEN RETURN jsonb_build_object('status',outcome); END IF;
  RETURN (SELECT jsonb_build_object('status',outcome,'storeId',c.store_id,'months',c.months,'amountVnd',c.amount_vnd::text)
            FROM public.platform_subscription_checkouts c WHERE c.order_code=code AND c.payment_id IS NOT NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.platform_settle_subscription(bigint,text,text,bigint) FROM PUBLIC;

-- Show the purchased tier to the person reconciling the transfer.
CREATE FUNCTION public.platform_admin_vietqr_queue() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.platform_control_plane_actor(ARRAY['super','ops','auditor']);
  RETURN (
    SELECT COALESCE(jsonb_agg(to_jsonb(q) ORDER BY (q.status = 'pending') DESC,q.created_at DESC,q.id),'[]'::jsonb)
      FROM (
        SELECT v.id,v.store_id,s.name AS store_name,v.plan_months,v.plan_tier,v.plan_code,
               v.amount_vnd::text,v.promo_code,v.transfer_ref,v.sender_note,v.status,
               v.review_note,v.created_at,v.reviewed_at
          FROM public.platform_vietqr_orders v JOIN public.stores s ON s.id = v.store_id
         ORDER BY (v.status = 'pending') DESC,v.created_at DESC,v.id LIMIT 100
      ) q
  );
END;
$$;
REVOKE ALL ON FUNCTION public.platform_admin_vietqr_queue() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    GRANT EXECUTE ON FUNCTION public.platform_admin_vietqr_queue(),
      public.platform_settle_subscription(bigint,text,text,bigint) TO slink_app;
  END IF;
END $$;

-- Renew by calendar months like payOS. Only new approvals change an entitlement.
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
      SET pro_until = greatest(now(), previous_expiry) + make_interval(months => qr.plan_months),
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
  RETURN jsonb_build_object('status',decision,'transferRef',qr.transfer_ref, 'storeId',qr.store_id,
                            'amountVnd',qr.amount_vnd::text, 'planMonths',qr.plan_months);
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
               CASE WHEN refunds.total >= c.amount_vnd THEN 'refunded'
                    WHEN refunds.total > 0 THEN 'partially_refunded'
                    WHEN c.payment_id IS NOT NULL THEN 'paid'
                    WHEN c.cancelled_at IS NOT NULL THEN 'cancelled'
                    WHEN c.expires_at <= now() THEN 'expired'
                    ELSE 'pending' END AS status,
               c.created_at AS created_at
          FROM public.platform_subscription_checkouts c
          LEFT JOIN LATERAL (
            SELECT sum(f.amount_vnd) AS total FROM public.platform_subscription_refunds f WHERE f.payment_id = c.payment_id
          ) refunds ON true
         WHERE c.store_id = shop
        UNION ALL
        SELECT 'vietqr'::text AS channel,
               v.transfer_ref AS reference,
               v.plan_months AS months,
               COALESCE(v.plan_tier, 'pro') AS tier,
               v.plan_code AS plan_code,
               v.amount_vnd AS amount_vnd,
               CASE WHEN qr_refunds.total >= v.amount_vnd THEN 'refunded'
                    WHEN qr_refunds.total > 0 THEN 'partially_refunded'
                    ELSE v.status END AS status,
               v.created_at AS created_at
          FROM public.platform_vietqr_orders v
          LEFT JOIN LATERAL (
            SELECT sum(f.amount_vnd) AS total
              FROM public.platform_subscription_payments p
              JOIN public.platform_subscription_refunds f ON f.payment_id = p.id
             WHERE p.reference = v.transfer_ref AND p.store_id = v.store_id
          ) qr_refunds ON true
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
