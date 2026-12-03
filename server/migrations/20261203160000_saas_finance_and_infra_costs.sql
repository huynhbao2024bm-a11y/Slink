-- SaaS Financial Metrics (MRR, ARR, Churn, ARPU, LTV) & Infrastructure Cost Ledger
CREATE TABLE IF NOT EXISTS public.platform_infra_costs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor text NOT NULL CHECK (char_length(trim(vendor)) BETWEEN 1 AND 80),
  category text NOT NULL DEFAULT 'hosting' CHECK (category IN ('domain', 'cloud', 'database', 'hosting', 'email', 'tools', 'marketing', 'other')),
  cycle text NOT NULL DEFAULT 'monthly' CHECK (cycle IN ('monthly', 'yearly', 'one_time')),
  amount_vnd bigint NOT NULL CHECK (amount_vnd >= 0),
  billing_day integer CHECK (billing_day IS NULL OR (billing_day BETWEEN 1 AND 31)),
  owner_email text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_infra_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_infra_costs FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.platform_admin_finance_rpc(operation text, args jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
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
  IF NOT public.platform_is_verified_admin() THEN
    RAISE EXCEPTION 'admin_forbidden' USING ERRCODE = '42501';
  END IF;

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
         COUNT(*) FILTER (WHERE (a.pro_until IS NULL OR a.pro_until <= now()) AND COALESCE(a.trial_until, s.created_at + interval '14 days') > now()),
         COUNT(*) FILTER (WHERE GREATEST(COALESCE(a.pro_until, '-infinity'::timestamptz), COALESCE(a.trial_until, s.created_at + interval '14 days')) <= now()
                            AND GREATEST(COALESCE(a.pro_until, '-infinity'::timestamptz), COALESCE(a.trial_until, s.created_at + interval '14 days')) + interval '3 days' > now()),
         COUNT(*) FILTER (WHERE a.pro_until IS NOT NULL AND a.pro_until <= now() AND a.pro_until >= now() - interval '30 days')
    INTO active_pro, trial_cnt, grace_cnt, churned_30d
    FROM public.stores s
    LEFT JOIN public.platform_store_access a ON a.store_id = s.id
   WHERE s.status = 'active';

  SELECT COALESCE(SUM(monthly_eq), 0)::bigint INTO mrr_vnd FROM (
    SELECT COALESCE(
      (SELECT (p.amount_vnd / GREATEST(1, p.months))::bigint
         FROM public.platform_subscription_payments p
        WHERE p.store_id = a.store_id
        ORDER BY p.paid_at DESC LIMIT 1),
      (SELECT (v.amount_vnd / GREATEST(1, v.plan_months))::bigint
         FROM public.platform_vietqr_orders v
        WHERE v.store_id = a.store_id AND v.status = 'approved'
        ORDER BY v.reviewed_at DESC NULLS LAST LIMIT 1),
      99000::bigint
    ) AS monthly_eq
    FROM public.platform_store_access a
    JOIN public.stores s ON s.id = a.store_id
   WHERE s.status = 'active' AND a.pro_until > now()
  ) active_mrr;

  arr_vnd := mrr_vnd * 12;
  arpu_vnd := CASE WHEN active_pro > 0 THEN (mrr_vnd / active_pro)::bigint ELSE 0 END;
  churn_pct := CASE WHEN (active_pro + churned_30d) > 0
                    THEN ROUND((churned_30d::numeric * 100.0) / (active_pro + churned_30d), 2)
                    ELSE 0 END;
  ltv_vnd := CASE WHEN churn_pct > 0 THEN ((arpu_vnd::numeric * 100.0) / churn_pct)::bigint ELSE arpu_vnd * 12 END;

  SELECT (
    COALESCE((SELECT SUM(amount_vnd) FROM public.platform_subscription_payments WHERE paid_at >= date_trunc('month', now())), 0)
    + COALESCE((SELECT SUM(amount_vnd) FROM public.platform_vietqr_orders WHERE status = 'approved' AND COALESCE(reviewed_at, created_at) >= date_trunc('month', now())), 0)
  )::bigint INTO rev_month;

  SELECT COALESCE(SUM(amount_vnd), 0)::bigint INTO ref_month
    FROM public.platform_subscription_refunds
   WHERE recorded_at >= date_trunc('month', now());

  SELECT COUNT(*), COALESCE(SUM(amount_vnd), 0)::bigint
    INTO pending_vqr_cnt, pending_vqr_vnd
    FROM public.platform_vietqr_orders
   WHERE status = 'pending';

  SELECT COALESCE(SUM(
    CASE cycle WHEN 'monthly' THEN amount_vnd WHEN 'yearly' THEN (amount_vnd / 12) ELSE 0 END
  ), 0)::bigint INTO infra_monthly
    FROM public.platform_infra_costs
   WHERE active = true;

  SELECT COALESCE(jsonb_agg(row_to_json(c) ORDER BY c.created_at DESC), '[]'::jsonb) INTO costs_json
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
REVOKE ALL ON FUNCTION public.platform_admin_finance_rpc(text, jsonb) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON public.platform_infra_costs FROM slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_admin_finance_rpc(text, jsonb) TO slink_app;
  END IF;
END $$;
