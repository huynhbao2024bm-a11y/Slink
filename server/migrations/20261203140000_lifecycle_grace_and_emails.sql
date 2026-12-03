-- 3-day grace period before Free fallback + store subscription status/receipts + lifecycle email log
CREATE OR REPLACE FUNCTION public.platform_accounting_export_available(shop uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.stores s
    LEFT JOIN public.platform_store_access a ON a.store_id=s.id
    LEFT JOIN public.platform_config c ON c.key='pricing'
    WHERE s.id=shop AND s.status='active'
      AND EXISTS (
        SELECT 1 FROM public.memberships m
        WHERE m.store_id=s.id AND m.user_id=NULLIF(current_setting('app.user_id',true),'')::uuid AND m.status='active'
      )
      AND (
        COALESCE(c.value->>'enforceAccountingExport','false')<>'true'
        OR a.pro_until + interval '3 days' > now()
        OR greatest(a.trial_until, s.created_at + make_interval(days => COALESCE((c.value->>'trialDays')::integer, 0))) > now()
      )
  )
$$;
REVOKE ALL ON FUNCTION public.platform_accounting_export_available(uuid) FROM PUBLIC;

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
    plan_name := 'pro';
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

CREATE TABLE IF NOT EXISTS public.platform_lifecycle_email_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid REFERENCES public.stores(id) ON DELETE CASCADE,
  event_key text NOT NULL,
  recipient text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, event_key)
);
ALTER TABLE public.platform_lifecycle_email_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_lifecycle_email_log FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.platform_store_owner_contact(shop uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object(
    'storeId', s.id,
    'storeName', s.name,
    'email', u.email,
    'displayName', u.display_name,
    'proUntil', a.pro_until,
    'trialUntil', COALESCE(a.trial_until, s.created_at + make_interval(days => COALESCE((c.value->>'trialDays')::integer, 14)))
  )
  FROM public.stores s
  JOIN public.memberships m ON m.store_id = s.id AND m.role = 'owner' AND m.status = 'active'
  JOIN public.users u ON u.id = m.user_id AND u.status = 'active'
  LEFT JOIN public.platform_store_access a ON a.store_id = s.id
  LEFT JOIN public.platform_config c ON c.key = 'pricing'
  WHERE s.id = shop AND s.status = 'active'
  ORDER BY m.created_at ASC
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.platform_store_owner_contact(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.platform_due_expiry_emails() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  FROM (
    SELECT s.id AS store_id,
           s.name AS store_name,
           u.email AS email,
           u.display_name AS display_name,
           COALESCE(a.pro_until, a.trial_until, s.created_at + make_interval(days => COALESCE((c.value->>'trialDays')::integer, 14))) AS expires_at,
           CASE
             WHEN COALESCE(a.pro_until, a.trial_until, s.created_at + make_interval(days => COALESCE((c.value->>'trialDays')::integer, 14))) <= now() + interval '1 day' THEN 'expiring_1d'
             ELSE 'expiring_3d'
           END AS event_kind
      FROM public.stores s
      JOIN public.memberships m ON m.store_id = s.id AND m.role = 'owner' AND m.status = 'active'
      JOIN public.users u ON u.id = m.user_id AND u.status = 'active' AND u.email_verified_at IS NOT NULL
      LEFT JOIN public.platform_store_access a ON a.store_id = s.id
      LEFT JOIN public.platform_config c ON c.key = 'pricing'
     WHERE s.status = 'active'
       AND COALESCE(a.pro_until, a.trial_until, s.created_at + make_interval(days => COALESCE((c.value->>'trialDays')::integer, 14))) > now()
       AND COALESCE(a.pro_until, a.trial_until, s.created_at + make_interval(days => COALESCE((c.value->>'trialDays')::integer, 14))) <= now() + interval '3 days'
       AND NOT EXISTS (
         SELECT 1 FROM public.platform_lifecycle_email_log l
          WHERE l.store_id = s.id
            AND l.event_key = (
              CASE
                WHEN COALESCE(a.pro_until, a.trial_until, s.created_at + make_interval(days => COALESCE((c.value->>'trialDays')::integer, 14))) <= now() + interval '1 day' THEN 'expiring_1d:'
                ELSE 'expiring_3d:'
              END || to_char(COALESCE(a.pro_until, a.trial_until, s.created_at + make_interval(days => COALESCE((c.value->>'trialDays')::integer, 14))), 'YYYY-MM-DD')
            )
       )
     LIMIT 50
  ) t
$$;
REVOKE ALL ON FUNCTION public.platform_due_expiry_emails() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.platform_record_lifecycle_email(shop uuid, ev_key text, rcpt text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  INSERT INTO public.platform_lifecycle_email_log (store_id, event_key, recipient)
  VALUES (shop, ev_key, rcpt)
  ON CONFLICT (store_id, event_key) DO NOTHING;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.platform_record_lifecycle_email(uuid, text, text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON public.platform_lifecycle_email_log FROM slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_accounting_export_available(uuid) TO slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_store_subscription_status(uuid) TO slink_app;
  END IF;
END $$;
