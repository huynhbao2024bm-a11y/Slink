-- Platform access is separate from store membership. No direct runtime writes.
CREATE TABLE platform_admins (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  role text NOT NULL DEFAULT 'super' CHECK (role IN ('super','ops')),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE sessions
  ADD COLUMN platform_otp_digest bytea,
  ADD COLUMN platform_otp_expires_at timestamptz,
  ADD COLUMN platform_otp_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN platform_verified_until timestamptz;
CREATE TABLE platform_config (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE platform_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_config FORCE ROW LEVEL SECURITY;
CREATE FUNCTION platform_public_config(scope text DEFAULT 'public') RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT COALESCE(jsonb_object_agg(key, jsonb_build_object('value',value,'revision',revision,'updatedAt',updated_at)), '{}'::jsonb)
  FROM public.platform_config WHERE CASE
    WHEN scope = 'maintenance' THEN key = 'maintenance'
    WHEN scope IN ('terms','privacy','payment-policy','service-policy') THEN key = scope
    ELSE key IN ('identity','terms','privacy','payment-policy','service-policy','banner','maintenance','pricing')
  END
$$;
REVOKE ALL ON FUNCTION platform_public_config(text) FROM PUBLIC;

CREATE TABLE platform_store_access (
  store_id uuid PRIMARY KEY REFERENCES stores(id),
  trial_until timestamptz,
  pro_until timestamptz,
  ai_bonus integer NOT NULL DEFAULT 0 CHECK (ai_bonus >= 0)
);
ALTER TABLE platform_store_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_store_access FORCE ROW LEVEL SECURITY;
CREATE TABLE platform_subscription_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  reference text UNIQUE NOT NULL,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  months integer NOT NULL CHECK (months IN (1,6,12)),
  paid_at timestamptz NOT NULL DEFAULT now(),
  resulting_pro_until timestamptz NOT NULL
);
ALTER TABLE platform_subscription_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_subscription_payments FORCE ROW LEVEL SECURITY;

CREATE TABLE platform_referrals (
  invitee_id uuid PRIMARY KEY REFERENCES stores(id),
  referrer_id uuid NOT NULL REFERENCES stores(id),
  status text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded','proposed','approved','rejected')),
  linked_at timestamptz NOT NULL DEFAULT now(),
  CHECK (invitee_id <> referrer_id)
);
CREATE INDEX platform_referrals_referrer ON platform_referrals(referrer_id,linked_at);
CREATE TABLE platform_referral_rewards (
  store_id uuid PRIMARY KEY REFERENCES stores(id),
  percent integer NOT NULL CHECK (percent BETWEEN 1 AND 99),
  months_left integer NOT NULL CHECK (months_left >= 0),
  approved_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE platform_referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_referrals FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_referral_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_referral_rewards FORCE ROW LEVEL SECURITY;
CREATE FUNCTION platform_referral_progress() RETURNS TABLE (
  invitee_id uuid, referrer_id uuid, status text, linked_at timestamptz, invoice_paid boolean,
  operating_days boolean, has_orders boolean, same_contact boolean, same_address boolean
) LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT r.invitee_id,r.referrer_id,r.status,r.linked_at,
    EXISTS(SELECT 1 FROM public.platform_subscription_payments p WHERE p.store_id=r.invitee_id AND p.amount_vnd>=99000),
    (SELECT count(DISTINCT (o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
       FROM public.orders o WHERE o.store_id=r.invitee_id AND o.status<>'voided' AND o.created_at>=r.linked_at)>=7,
    EXISTS(SELECT 1 FROM public.orders o WHERE o.store_id=r.invitee_id AND o.status<>'voided' AND o.created_at>=r.linked_at),
    (NULLIF(regexp_replace(COALESCE(invited.phone,''),'[^0-9]','','g'),'') IS NOT DISTINCT FROM
     NULLIF(regexp_replace(COALESCE(referrer.phone,''),'[^0-9]','','g'),'')
     AND NULLIF(regexp_replace(COALESCE(invited.phone,''),'[^0-9]','','g'),'') IS NOT NULL)
       OR EXISTS(SELECT 1 FROM public.memberships a JOIN public.memberships b ON a.user_id=b.user_id
                 WHERE a.store_id=r.invitee_id AND b.store_id=r.referrer_id AND a.role='owner' AND b.role='owner'),
    NULLIF(lower(trim(invited.address)),'') IS NOT NULL AND lower(trim(invited.address))=lower(trim(referrer.address))
  FROM public.platform_referrals r JOIN public.stores invited ON invited.id=r.invitee_id
  JOIN public.stores referrer ON referrer.id=r.referrer_id
$$;
REVOKE ALL ON FUNCTION platform_referral_progress() FROM PUBLIC;

CREATE TABLE platform_ai_usage (
  store_id uuid NOT NULL REFERENCES stores(id),
  day date NOT NULL,
  task text NOT NULL,
  calls integer NOT NULL DEFAULT 0,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  PRIMARY KEY(store_id,day,task)
);
ALTER TABLE platform_ai_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_ai_usage FORCE ROW LEVEL SECURITY;
CREATE FUNCTION platform_ai_access(shop uuid, task_key text, reserve boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  setup jsonb;
  settings jsonb;
  flags jsonb;
  shop_created timestamptz;
  access_row public.platform_store_access%ROWTYPE;
  quota integer;
  used bigint;
  day_local date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  trial_active boolean;
BEGIN
  IF task_key NOT IN ('ai-order','ai-invoice','ai-voice') OR NOT EXISTS (
    SELECT 1 FROM public.memberships m JOIN public.stores s ON s.id=m.store_id
    WHERE m.store_id=shop AND m.status='active' AND s.status='active'
      AND m.user_id=NULLIF(current_setting('app.user_id',true),'')::uuid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
  END IF;
  SELECT value INTO setup FROM public.platform_config WHERE key=task_key;
  SELECT value INTO flags FROM public.platform_config WHERE key='flags';
  IF setup->>'enabled'='false' OR flags->>(CASE task_key WHEN 'ai-voice' THEN 'orderAi' WHEN 'ai-invoice' THEN 'purchaseAi' ELSE 'channelAi' END)='false' THEN
    RETURN jsonb_build_object('denied','disabled');
  END IF;
  IF NOT reserve THEN RETURN COALESCE(setup,'{}'::jsonb); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform-ai:' || shop::text,0));
  SELECT value INTO settings FROM public.platform_config WHERE key='pricing';
  IF settings->>'enforceAiQuota'='true' THEN
    SELECT created_at INTO shop_created FROM public.stores WHERE id=shop;
    SELECT * INTO access_row FROM public.platform_store_access WHERE store_id=shop FOR UPDATE;
    trial_active := greatest(shop_created+make_interval(days=>(settings->>'trialDays')::integer),access_row.trial_until)>now();
    IF access_row.pro_until>now() OR NOT trial_active THEN
      quota := (settings->>(CASE WHEN access_row.pro_until>now() THEN 'proAi' ELSE 'freeAi' END))::integer;
      SELECT COALESCE(sum(calls),0) INTO used FROM public.platform_ai_usage WHERE store_id=shop AND day>=date_trunc('month',day_local::timestamp)::date;
    ELSE
      quota := (settings->>'trialAi')::integer;
      SELECT COALESCE(sum(calls),0) INTO used FROM public.platform_ai_usage WHERE store_id=shop;
    END IF;
    IF used>=quota THEN
      UPDATE public.platform_store_access SET ai_bonus=ai_bonus-1 WHERE store_id=shop AND ai_bonus>0;
      IF NOT FOUND THEN RETURN jsonb_build_object('denied','quota'); END IF;
    END IF;
  END IF;
  INSERT INTO public.platform_ai_usage(store_id,day,task,calls) VALUES(shop,day_local,task_key,1)
    ON CONFLICT(store_id,day,task) DO UPDATE SET calls=platform_ai_usage.calls+1;
  RETURN COALESCE(setup,'{}'::jsonb);
END $$;
REVOKE ALL ON FUNCTION platform_ai_access(uuid,text,boolean) FROM PUBLIC;
CREATE FUNCTION platform_ai_record_tokens(shop uuid, task_key text, input_count integer, output_count integer) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.platform_ai_usage SET input_tokens=input_tokens+greatest(0,input_count),output_tokens=output_tokens+greatest(0,output_count)
  WHERE store_id=shop AND task=task_key AND day=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
    AND EXISTS (SELECT 1 FROM public.memberships WHERE store_id=shop AND status='active'
      AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid)
$$;
REVOKE ALL ON FUNCTION platform_ai_record_tokens(uuid,text,integer,integer) FROM PUBLIC;
CREATE TABLE platform_admin_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES users(id),
  action text NOT NULL,
  target_id uuid,
  reason text NOT NULL,
  before_value jsonb,
  after_value jsonb,
  request_id uuid,
  request_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX platform_admin_request_unique ON platform_admin_events(actor_id, request_id);
ALTER TABLE platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admins FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_events FORCE ROW LEVEL SECURITY;
CREATE INDEX platform_admin_events_recent ON platform_admin_events(created_at DESC, id);

CREATE FUNCTION platform_is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins a JOIN public.users u ON u.id = a.user_id
    WHERE a.enabled AND a.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
      AND u.status = 'active' AND u.email_verified_at IS NOT NULL)
$$;
-- Read-only capability for the current authenticated context, never the roster.
-- Mutation and directory functions below remain restricted to the runtime role.
GRANT EXECUTE ON FUNCTION platform_is_admin() TO PUBLIC;

CREATE FUNCTION platform_admin_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT a.role FROM public.platform_admins a
  WHERE public.platform_is_admin() AND a.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
$$;
REVOKE ALL ON FUNCTION platform_admin_role() FROM PUBLIC;

CREATE FUNCTION platform_admin_execute(op text, target uuid DEFAULT NULL, payload jsonb DEFAULT '{}'::jsonb)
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
BEGIN
  IF op = 'admin-role' THEN
    -- Serialize reciprocal role changes before checking the acting administrator.
    PERFORM pg_advisory_xact_lock(hashtextextended('platform-admin-roster', 0));
  END IF;
  admin_role := public.platform_admin_role();
  IF admin_role IS NULL OR (admin_role = 'ops' AND op NOT IN
    ('overview','stores','events','settings','payments','traction','trial-extension','ai-usage','referrals','referral-proposal','subscription-checkouts')) THEN
    RAISE EXCEPTION 'platform_admin_required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sessions
      WHERE user_id=actor AND encode(token_digest,'hex')=current_setting('app.platform_session',true)
        AND revoked_at IS NULL AND expires_at>now() AND platform_verified_until>now()) THEN
    RAISE EXCEPTION 'platform_otp_required' USING ERRCODE='42501';
  END IF;
  IF op = 'referrals' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT p.*, registration.source, invited.name AS name, referrer.name AS referrer_name
      FROM public.platform_referral_progress() p
      JOIN public.platform_referrals registration ON registration.invitee_id=p.invitee_id
      JOIN public.stores invited ON invited.id=p.invitee_id JOIN public.stores referrer ON referrer.id=p.referrer_id
      WHERE invited.name ILIKE '%'||term||'%' OR referrer.name ILIKE '%'||term||'%'
        OR p.invitee_id::text=term OR p.referrer_id::text=term
      ORDER BY p.linked_at DESC,p.invitee_id LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'ai-usage' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT u.store_id, s.name AS store_name, u.day, u.task, u.calls,
        u.input_tokens::text,u.output_tokens::text,
        CASE WHEN (c.value->>'inputPerMillionVnd') IS NOT NULL AND (c.value->>'outputPerMillionVnd') IS NOT NULL
          THEN round((u.input_tokens::numeric*(c.value->>'inputPerMillionVnd')::numeric
                    +u.output_tokens::numeric*(c.value->>'outputPerMillionVnd')::numeric)/1000000)::text END AS estimated_cost_vnd
      FROM public.platform_ai_usage u JOIN public.stores s ON s.id=u.store_id
      LEFT JOIN public.platform_config c ON c.key=u.task
      ORDER BY u.day DESC,u.calls DESC,u.store_id,u.task LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'ai-samples' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC,r.id),'[]'::jsonb) INTO result FROM (
      SELECT id,task,state,created_at,(input ? 'image') AS has_image
      FROM public.platform_ai_samples WHERE term='' OR id::text=term
      ORDER BY created_at DESC,id LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'ai-sample-detail' THEN
    SELECT jsonb_build_object('id',id,'task',task,'state',state,'input',input,'output',output)
      INTO result FROM public.platform_ai_samples WHERE id=target AND state IN ('pending','approved');
    IF NOT FOUND THEN RAISE EXCEPTION 'sample_not_found' USING ERRCODE='P0002'; END IF;
    RETURN result;
  ELSIF op = 'ai-sample-export' THEN
    RETURN public.platform_ai_sample_export(actor,payload->>'task',(payload->>'after')::uuid,trim(payload->>'reason'));
  ELSIF op = 'overview' THEN
    RETURN jsonb_build_object('users', (SELECT count(*) FROM public.users),
      'stores', (SELECT count(*) FROM public.stores),
      'activeStores', (SELECT count(*) FROM public.stores WHERE status = 'active'),
      'disabledUsers', (SELECT count(*) FROM public.users WHERE status = 'disabled'));
  ELSIF op = 'settings' THEN
    SELECT COALESCE(jsonb_object_agg(key, jsonb_build_object('value',value,'revision',revision,'updatedAt',updated_at)), '{}'::jsonb)
    INTO result FROM public.platform_config
    WHERE admin_role = 'super' OR key NOT IN ('flags','ai-order','ai-invoice','ai-voice','maintenance');
    RETURN result;
  ELSIF op = 'payment-export' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT movements.reference,movements.amount_vnd::text,movements.months,movements.paid_at,movements.kind,s.name AS store_name
      FROM (
        SELECT id,store_id,reference,amount_vnd,months,paid_at,'receipt'::text AS kind FROM public.platform_subscription_payments
        UNION ALL
        SELECT id,store_id,reference,-amount_vnd,NULL,recorded_at,CASE WHEN payment_id IS NULL THEN 'checkout-refund' ELSE 'refund' END
          FROM public.platform_subscription_refunds
      ) movements JOIN public.stores s ON s.id=movements.store_id
      WHERE movements.paid_at >= (payload->>'from')::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
         AND movements.paid_at < ((payload->>'to')::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
      ORDER BY movements.paid_at,movements.id LIMIT 50001
    ) r;
    RETURN result;
  ELSIF op = 'privacy-requests' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT c.id,c.kind,c.state,c.subject_note,c.public_reply,c.evidence_ref,c.revision,c.created_at,c.updated_at,
        u.email,s.name AS store_name
      FROM public.platform_privacy_requests c JOIN public.users u ON u.id=c.user_id
      LEFT JOIN public.stores s ON s.id=c.store_id
      WHERE term='' OR u.email ILIKE '%'||term||'%' OR c.id::text=term OR s.name ILIKE '%'||term||'%'
      ORDER BY CASE WHEN c.state IN ('received','reviewing','awaiting-user','approved') THEN 0 ELSE 1 END,c.created_at DESC,c.id
      LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'subscription-checkouts' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT c.order_code, s.name AS store_name, c.amount_vnd, c.months, c.created_at, c.expires_at,
        totals.received, totals.refunded,
        greatest(0,totals.received-totals.refunded-CASE WHEN c.payment_id IS NOT NULL THEN c.amount_vnd ELSE 0 END) AS refundable_vnd,
        CASE WHEN totals.received-totals.refunded>c.amount_vnd THEN 'review'
          WHEN c.payment_id IS NOT NULL THEN 'paid'
          WHEN totals.refunded>0 THEN CASE WHEN totals.received=totals.refunded THEN 'refunded' ELSE 'review' END
          WHEN totals.received>0 THEN 'partial'
          WHEN c.expires_at<=now() THEN 'expired' ELSE 'pending' END AS status
      FROM public.platform_subscription_checkouts c JOIN public.stores s ON s.id=c.store_id
      CROSS JOIN LATERAL (
        SELECT COALESCE((SELECT sum(amount_vnd) FROM public.platform_subscription_transfers WHERE order_code=c.order_code),0) AS received,
          COALESCE((SELECT sum(amount_vnd) FROM public.platform_subscription_refunds WHERE order_code=c.order_code),0) AS refunded
      ) totals
      WHERE term='' OR s.name ILIKE '%'||term||'%' OR c.order_code::text=term
      ORDER BY c.created_at DESC,c.order_code DESC LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'payments' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT p.id,p.reference,p.amount_vnd::text,p.months,p.paid_at,s.name AS store_name,
        COALESCE(r.total,0)::text AS refunded_vnd, (p.amount_vnd-COALESCE(r.total,0))::text AS refundable_vnd,
        (p.entitlement_baseline_known AND a.pro_until=p.resulting_pro_until AND NOT EXISTS(
          SELECT 1 FROM public.platform_subscription_payments newer
            WHERE newer.store_id=p.store_id AND (newer.paid_at,newer.id)>(p.paid_at,p.id)
        )) AS may_revoke
      FROM public.platform_subscription_payments p JOIN public.stores s ON s.id=p.store_id
      LEFT JOIN public.platform_store_access a ON a.store_id=p.store_id
      LEFT JOIN LATERAL (SELECT sum(amount_vnd) AS total FROM public.platform_subscription_refunds WHERE payment_id=p.id) r ON true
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
      'retention7', (SELECT jsonb_build_object('eligible',count(*),'returned',count(*) FILTER (WHERE returned)) FROM (
        SELECT EXISTS (SELECT 1 FROM public.orders o WHERE o.store_id=s.id AND o.status<>'voided' AND
          o.created_at>=s.created_at+interval '7 days' AND o.created_at<s.created_at+interval '8 days') AS returned
        FROM public.stores s WHERE s.created_at<=now()-interval '8 days') cohort),
      'retention30', (SELECT jsonb_build_object('eligible',count(*),'returned',count(*) FILTER (WHERE returned)) FROM (
        SELECT EXISTS (SELECT 1 FROM public.orders o WHERE o.store_id=s.id AND o.status<>'voided' AND
          o.created_at>=s.created_at+interval '30 days' AND o.created_at<s.created_at+interval '31 days') AS returned
        FROM public.stores s WHERE s.created_at<=now()-interval '31 days') cohort),
      'monthlyEquivalentVnd', (SELECT COALESCE(sum(round(p.amount_vnd::numeric/p.months)),0)::text FROM (
        SELECT DISTINCT ON(p.store_id) p.store_id,p.amount_vnd-COALESCE(r.total,0) AS amount_vnd,p.months,p.resulting_pro_until
        FROM public.platform_subscription_payments p
        LEFT JOIN LATERAL (SELECT sum(amount_vnd) AS total FROM public.platform_subscription_refunds WHERE payment_id=p.id) r ON true
        ORDER BY p.store_id,p.paid_at DESC,p.id DESC
      ) p JOIN public.platform_store_access a ON a.store_id=p.store_id WHERE p.resulting_pro_until>now() AND a.pro_until>now()),
      'payingStores', (SELECT count(DISTINCT store_id) FROM public.platform_subscription_payments),
      'trialConversion', (SELECT jsonb_build_object('eligible',count(*),'converted',count(*) FILTER (WHERE converted)) FROM (
        SELECT EXISTS(SELECT 1 FROM public.platform_subscription_payments p WHERE p.store_id=s.id AND
          p.paid_at<s.created_at+make_interval(days=>(c.value->>'trialDays')::integer)+interval '1 day') AS converted
        FROM public.stores s JOIN public.platform_config c ON c.key='pricing'
        WHERE (c.value->>'trialDays')::integer>0 AND s.created_at<=now()-make_interval(days=>(c.value->>'trialDays')::integer)-interval '1 day'
      ) finalized),
      'revenueVnd', ((SELECT COALESCE(sum(amount_vnd),0) FROM public.platform_subscription_payments)
        -(SELECT COALESCE(sum(amount_vnd),0) FROM public.platform_subscription_refunds WHERE payment_id IS NOT NULL))::text);
  ELSIF op = 'users' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT u.id, u.email, u.display_name, u.status, u.created_at,
        u.email_verified_at IS NOT NULL AS verified,
        a.enabled AS is_admin, a.role AS admin_role
      FROM public.users u LEFT JOIN public.platform_admins a ON a.user_id=u.id WHERE u.email ILIKE '%' || term || '%' OR u.display_name ILIKE '%' || term || '%'
      ORDER BY u.created_at DESC, u.id LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'stores' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT s.id, s.name, s.status, s.created_at, a.trial_until, a.pro_until, a.ai_bonus,
        (SELECT jsonb_build_object('percent',r.percent,'monthsLeft',r.months_left) FROM public.platform_referral_rewards r WHERE r.store_id=s.id AND r.months_left>0) AS reward,
        (SELECT count(*) FROM public.platform_referrals r WHERE r.referrer_id=s.id AND r.status='approved') AS approved_referrals,
        CASE WHEN s.status <> 'active' THEN 'locked'
          WHEN a.pro_until>now() AND a.pro_until<now()+interval '3 days' THEN 'expiring'
          WHEN a.pro_until>now() THEN 'pro'
          WHEN greatest(a.trial_until,s.created_at+make_interval(days=>COALESCE((c.value->>'trialDays')::integer,0)))>now() THEN 'trial'
          ELSE 'free' END AS access_status,
        (SELECT COALESCE(sum(u.calls),0) FROM public.platform_ai_usage u WHERE u.store_id=s.id AND u.day>=date_trunc('month',now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS ai_calls_month,
        (SELECT count(*) FROM public.orders o WHERE o.store_id = s.id AND o.status <> 'voided') AS order_count,
        (SELECT max(o.created_at) FROM public.orders o WHERE o.store_id = s.id AND o.status <> 'voided') AS last_sale_at,
        (SELECT string_agg(u.email, ', ' ORDER BY u.email) FROM public.memberships m JOIN public.users u ON u.id = m.user_id
         WHERE m.store_id = s.id AND m.role = 'owner') AS owner_email
      FROM public.stores s LEFT JOIN public.platform_store_access a ON a.store_id = s.id LEFT JOIN public.platform_config c ON c.key='pricing'
      WHERE (s.name ILIKE '%' || term || '%' OR s.phone ILIKE '%' || term || '%' OR s.id::text=term OR EXISTS (
        SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
        WHERE m.store_id=s.id AND m.role='owner' AND u.email ILIKE '%' || term || '%'))
      AND (payload->>'filter' IS NULL OR payload->>'filter' = CASE WHEN s.status <> 'active' THEN 'locked'
          WHEN a.pro_until>now() AND a.pro_until<now()+interval '3 days' THEN 'expiring'
          WHEN a.pro_until>now() THEN 'pro'
          WHEN greatest(a.trial_until,s.created_at+make_interval(days=>COALESCE((c.value->>'trialDays')::integer,0)))>now() THEN 'trial'
          ELSE 'free' END)
      ORDER BY s.created_at DESC, s.id LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  ELSIF op = 'events' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO result FROM (
      SELECT e.id,e.action,e.target_id,e.reason,e.created_at,
        CASE WHEN admin_role='super' OR e.action NOT IN ('config','admin-role') THEN e.before_value END AS before_value,
        CASE WHEN admin_role='super' OR e.action NOT IN ('config','admin-role') THEN e.after_value END AS after_value,
        u.email AS actor_email FROM public.platform_admin_events e JOIN public.users u ON u.id = e.actor_id
      WHERE (term = '' OR u.email ILIKE '%' || term || '%' OR e.action ILIKE '%' || term || '%')
        AND (payload->>'from' IS NULL OR e.created_at >= (payload->>'from')::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND (payload->>'to' IS NULL OR e.created_at < ((payload->>'to')::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND (admin_role='super' OR e.action NOT IN ('privacy-review','ai-sample-review','ai-sample-export'))
      ORDER BY e.created_at DESC, e.id LIMIT 51 OFFSET page_offset
    ) r;
    RETURN result;
  END IF;
  audit_payload := CASE WHEN op='privacy-review' AND payload ? 'reply' THEN
    (payload-'reply') || jsonb_build_object('replyDigest',encode(sha256(convert_to(payload->>'reply','UTF8')),'hex'))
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
  IF op = 'config' THEN
    config_key := payload->>'key';
    IF config_key IS NULL OR config_key NOT IN ('identity','terms','privacy','payment-policy','service-policy','banner','maintenance','pricing','flags','ai-order','ai-invoice','ai-voice','referral') THEN
      RAISE EXCEPTION 'invalid_config' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('platform-config:' || config_key, 0));
    SELECT value, revision INTO before_data, current_revision FROM public.platform_config WHERE key=config_key;
    IF COALESCE(current_revision,0) IS DISTINCT FROM (payload->>'revision')::integer THEN
      RAISE EXCEPTION 'stale_config' USING ERRCODE = '40001';
    END IF;
    INSERT INTO public.platform_config(key,value) VALUES(config_key,payload->'value')
    ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, revision=platform_config.revision+1, updated_at=now();
    after_data := jsonb_build_object('key',config_key,'value',payload->'value','revision',COALESCE(current_revision,0)+1);
    before_data := jsonb_build_object('key',config_key,'value',before_data,'revision',COALESCE(current_revision,0));
  ELSIF op = 'referral-link' THEN
    referrer := (payload->>'referrerId')::uuid;
    IF referrer IS NULL OR target=referrer OR NOT EXISTS(
      SELECT 1 FROM public.stores a JOIN public.stores b ON b.id=referrer
      WHERE a.id=target AND a.created_at>=b.created_at AND a.status='active' AND b.status='active'
    ) THEN RAISE EXCEPTION 'invalid_referral' USING ERRCODE='22023'; END IF;
    INSERT INTO public.platform_referrals(invitee_id,referrer_id) VALUES(target,referrer);
    after_data := jsonb_build_object('referrerId',referrer,'status','recorded');
  ELSIF op IN ('referral-proposal','referral-review') THEN
    SELECT p.referrer_id INTO referrer FROM public.platform_referrals p WHERE p.invitee_id=target;
    IF referrer IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE='P0002'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('platform-referral:' || referrer::text,0));
    SELECT to_jsonb(r) INTO before_data FROM public.platform_referrals r WHERE r.invitee_id=target FOR UPDATE;
    IF before_data->>'status' NOT IN ('recorded','proposed') THEN RAISE EXCEPTION 'already_reviewed' USING ERRCODE='40001'; END IF;
    IF op='referral-review' AND payload->>'status'='rejected' THEN
      UPDATE public.platform_referrals SET status='rejected' WHERE invitee_id=target;
      after_data := jsonb_build_object('status','rejected','referrerId',referrer);
    ELSE
      SELECT value INTO referral_rules FROM public.platform_config WHERE key='referral';
      required_count := COALESCE((referral_rules->>'shops')::integer,5);
      IF NOT EXISTS (SELECT 1 FROM public.platform_referral_progress() p WHERE p.invitee_id=target
        AND p.invoice_paid AND p.operating_days AND p.has_orders AND NOT p.same_contact AND NOT COALESCE(p.same_address,false)) THEN
        RAISE EXCEPTION 'referral_not_eligible' USING ERRCODE='22023';
      END IF;
      IF op='referral-proposal' THEN
        UPDATE public.platform_referrals SET status='proposed' WHERE invitee_id=target;
        after_data := jsonb_build_object('status','proposed','referrerId',referrer);
      ELSE
        UPDATE public.platform_referrals SET status='approved' WHERE invitee_id=target;
        SELECT count(*) INTO eligible_count FROM public.platform_referrals WHERE referrer_id=referrer AND status='approved';
        IF eligible_count>=required_count THEN
          INSERT INTO public.platform_referral_rewards(store_id,percent,months_left) VALUES(referrer,
            COALESCE((referral_rules->>'percent')::integer,40),COALESCE((referral_rules->>'months')::integer,3)) ON CONFLICT DO NOTHING;
        END IF;
        after_data := jsonb_build_object('status','approved','referrerId',referrer,'approvedShops',eligible_count,'requiredShops',required_count);
      END IF;
    END IF;
  ELSIF op = 'privacy-review' THEN
    after_data := public.platform_privacy_review(target,payload);
    before_data := jsonb_build_object('state',after_data->'from');
  ELSIF op = 'ai-sample-review' THEN
    after_data := public.platform_ai_sample_review(target,payload->>'status',payload->>'expectedStatus');
    before_data := jsonb_build_object('state',after_data->'from');
  ELSIF op IN ('subscription-refund','checkout-refund') THEN
    after_data := public.platform_record_subscription_refund(actor,target,(payload->>'orderCode')::bigint,
      upper(trim(payload->>'reference')),(payload->>'amountVnd')::bigint,COALESCE((payload->>'revokeEntitlement')::boolean,false));
    before_data := jsonb_build_object('refundedVnd',after_data->'previousRefundedVnd');
  ELSIF op = 'admin-role' THEN
    IF target = actor THEN
      RAISE EXCEPTION 'admin_account_protected' USING ERRCODE = '22023';
    END IF;
    SELECT jsonb_build_object('role',role,'enabled',enabled)
    INTO before_data FROM public.platform_admins WHERE user_id=target FOR UPDATE;
    IF payload->>'role' IN ('ops','super') THEN
      SELECT lower(email) INTO reference_code FROM public.users
      WHERE id=target AND status='active' AND email_verified_at IS NOT NULL FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
      IF payload->>'role' = 'super' AND NOT (
        COALESCE(NULLIF(current_setting('app.platform_super_emails',true), '')::jsonb, '[]'::jsonb) ? reference_code
      ) THEN
        RAISE EXCEPTION 'super_email_not_allowed' USING ERRCODE = '42501';
      END IF;
      INSERT INTO public.platform_admins (user_id,role) VALUES(target,payload->>'role')
      ON CONFLICT (user_id) DO UPDATE SET role=EXCLUDED.role, enabled=true;
      after_data := jsonb_build_object('role',payload->>'role','enabled',true);
    ELSIF payload->>'role' = 'revoked' AND before_data->>'enabled' = 'true' THEN
      UPDATE public.platform_admins SET enabled=false WHERE user_id=target;
      after_data := jsonb_build_object('role',before_data->>'role','enabled',false);
    ELSE RAISE EXCEPTION 'invalid_role' USING ERRCODE = '22023';
    END IF;
    IF before_data IS DISTINCT FROM after_data THEN
      UPDATE public.sessions SET platform_verified_until=NULL, platform_otp_digest=NULL,
        platform_otp_expires_at=NULL, platform_otp_attempts=0 WHERE user_id=target;
    END IF;
  ELSIF op IN ('trial-extension','ai-bonus','pro-extension','payment') THEN
    PERFORM 1 FROM public.stores WHERE id=target AND status <> 'closed' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
    INSERT INTO public.platform_store_access(store_id) VALUES(target) ON CONFLICT DO NOTHING;
    SELECT to_jsonb(a) INTO before_data FROM public.platform_store_access a WHERE store_id=target FOR UPDATE;
    duration := (payload->>'duration')::integer;
    IF op = 'trial-extension' THEN
      IF duration IS NULL OR duration < 1 OR duration > (CASE WHEN admin_role='ops' THEN 7 ELSE 365 END) THEN
        RAISE EXCEPTION 'invalid_duration' USING ERRCODE = '22023';
      END IF;
      SELECT greatest(a.trial_until,s.created_at+make_interval(days=>COALESCE((c.value->>'trialDays')::integer,0)))
      INTO base_trial FROM public.stores s JOIN public.platform_store_access a ON a.store_id=s.id
      LEFT JOIN public.platform_config c ON c.key='pricing' WHERE s.id=target;
      IF admin_role='ops' AND EXISTS (SELECT 1 FROM public.platform_admin_events WHERE target_id=target AND action='trial-extension'
        AND created_at>=now()-interval '30 days') THEN
        RAISE EXCEPTION 'trial_limit' USING ERRCODE = '22023';
      END IF;
      UPDATE public.platform_store_access SET trial_until=greatest(now(),base_trial)+make_interval(days=>duration) WHERE store_id=target;
    ELSIF op = 'ai-bonus' THEN
      IF duration IS NULL OR duration NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'invalid_bonus' USING ERRCODE = '22023'; END IF;
      UPDATE public.platform_store_access SET ai_bonus=ai_bonus+duration WHERE store_id=target;
    ELSIF op = 'pro-extension' THEN
      IF duration IS NULL OR duration NOT BETWEEN 1 AND 730 THEN RAISE EXCEPTION 'invalid_duration' USING ERRCODE = '22023'; END IF;
      UPDATE public.platform_store_access SET pro_until=greatest(now(),pro_until)+make_interval(days=>duration) WHERE store_id=target;
    ELSE
      reference_code := trim(payload->>'reference');
      amount := (payload->>'amountVnd')::bigint;
      IF amount IS NULL OR amount NOT BETWEEN 1 AND 1000000000 OR duration IS NULL OR duration NOT IN (1,6,12)
         OR reference_code IS NULL OR length(reference_code) NOT BETWEEN 3 AND 120 THEN
        RAISE EXCEPTION 'invalid_payment' USING ERRCODE = '22023';
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('platform-bank-reference:'||upper(reference_code),0));
      IF EXISTS (SELECT 1 FROM public.platform_subscription_transfers WHERE reference=upper(reference_code))
        OR EXISTS (SELECT 1 FROM public.platform_subscription_refunds WHERE reference=upper(reference_code)) THEN
        RAISE EXCEPTION 'subscription_reference_already_received' USING ERRCODE='23505';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.platform_subscription_checkouts c WHERE c.store_id=target AND c.payment_id IS NULL
          AND ((c.expires_at>now() AND NOT EXISTS (SELECT 1 FROM public.platform_subscription_refunds r WHERE r.order_code=c.order_code))
            OR COALESCE((SELECT sum(t.amount_vnd) FROM public.platform_subscription_transfers t WHERE t.order_code=c.order_code),0)
              > COALESCE((SELECT sum(r.amount_vnd) FROM public.platform_subscription_refunds r WHERE r.order_code=c.order_code),0))
      ) THEN RAISE EXCEPTION 'subscription_checkout_requires_review' USING ERRCODE='40001'; END IF;
      SELECT * INTO reward FROM public.platform_referral_rewards WHERE store_id=target AND months_left>0 FOR UPDATE;
      IF FOUND THEN
        SELECT COALESCE((plan->>'promoVnd')::bigint,(plan->>'priceVnd')::bigint) INTO price
        FROM public.platform_config c CROSS JOIN LATERAL jsonb_array_elements(c.value->'plans') plan
        WHERE c.key='pricing' AND (plan->>'months')::integer=duration;
        IF price IS NULL THEN RAISE EXCEPTION 'configure_pricing_first' USING ERRCODE='22023'; END IF;
        price := price - round(price::numeric * reward.percent * least(duration,reward.months_left) / (100*duration))::bigint;
        IF amount <> price THEN RAISE EXCEPTION 'reward_price_mismatch' USING ERRCODE='22023'; END IF;
        UPDATE public.platform_referral_rewards SET months_left=greatest(0,months_left-duration) WHERE store_id=target;
      END IF;
      SELECT pro_until INTO prior_expiry FROM public.platform_store_access WHERE store_id=target;
      UPDATE public.platform_store_access SET pro_until=greatest(now(),pro_until)+make_interval(months=>duration)
        WHERE store_id=target RETURNING pro_until INTO next_expiry;
      INSERT INTO public.platform_subscription_payments(store_id,reference,amount_vnd,months,resulting_pro_until,prior_pro_until,entitlement_baseline_known)
        VALUES(target,upper(reference_code),amount,duration,next_expiry,prior_expiry,true);
    END IF;
    SELECT to_jsonb(a) INTO after_data FROM public.platform_store_access a WHERE store_id=target;
    IF op='payment' THEN
      after_data := after_data || jsonb_build_object('reference',upper(reference_code),'amountVnd',amount::text,'months',duration);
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
  before_data := COALESCE(before_data,jsonb_build_object('status',old_status));
  after_data := COALESCE(after_data,jsonb_build_object('status',COALESCE(new_status,old_status)));
  INSERT INTO public.platform_admin_events(actor_id, action, target_id, reason, before_value, after_value, request_id, request_payload)
    VALUES(actor, op, target, why, before_data, after_data, request_key, audit_payload);
  RETURN after_data;
END $$;
REVOKE ALL ON FUNCTION platform_admin_execute(text, uuid, jsonb) FROM PUBLIC;
