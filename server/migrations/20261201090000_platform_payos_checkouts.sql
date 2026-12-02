-- Payment orders for Slink subscriptions. They are separate from merchant POS orders.
CREATE TABLE public.platform_subscription_checkouts (
  order_code bigint GENERATED ALWAYS AS IDENTITY (START WITH 1000000000000) PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES public.stores(id),
  request_id uuid NOT NULL,
  months integer NOT NULL CHECK (months IN (1,6,12)),
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  link_id text UNIQUE,
  checkout_url text,
  expires_at timestamptz NOT NULL DEFAULT (now()+interval '30 minutes'),
  payment_id uuid UNIQUE REFERENCES public.platform_subscription_payments(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id,request_id)
);
CREATE INDEX platform_subscription_checkouts_store_idx
  ON public.platform_subscription_checkouts(store_id,created_at DESC);
ALTER TABLE public.platform_subscription_checkouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_subscription_checkouts FORCE ROW LEVEL SECURITY;

CREATE TABLE public.platform_subscription_transfers (
  reference text PRIMARY KEY,
  order_code bigint NOT NULL REFERENCES public.platform_subscription_checkouts(order_code),
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_subscription_transfers_order_idx ON public.platform_subscription_transfers(order_code);
ALTER TABLE public.platform_subscription_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_subscription_transfers FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.platform_subscription_owner(shop uuid, operation text, payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id',true),'')::uuid;
  checkout public.platform_subscription_checkouts%ROWTYPE;
  key uuid;
  cycle integer;
  plan_price bigint;
  received bigint;
  refunded bigint;
  payment_refunded bigint;
BEGIN
  IF operation IN ('reserve','attach') THEN
    -- Same order as store-wide billing writes, before locking a checkout.
    PERFORM 1 FROM public.stores WHERE id=shop AND status='active' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'subscription_owner_required' USING ERRCODE='42501'; END IF;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.memberships m JOIN public.stores s ON s.id=m.store_id
    WHERE m.user_id=actor AND m.store_id=shop AND m.status='active' AND m.role='owner' AND s.status='active'
  ) THEN RAISE EXCEPTION 'subscription_owner_required' USING ERRCODE='42501'; END IF;
  IF operation='reserve' THEN
    key := (payload->>'requestId')::uuid;
    cycle := (payload->>'months')::integer;
    SELECT * INTO checkout FROM public.platform_subscription_checkouts WHERE store_id=shop AND request_id=key;
    IF FOUND THEN
      IF checkout.months<>cycle THEN RAISE EXCEPTION 'subscription_request_changed' USING ERRCODE='40001'; END IF;
    ELSE
      SELECT * INTO checkout FROM public.platform_subscription_checkouts
      WHERE store_id=shop AND payment_id IS NULL AND (
        (expires_at>now() AND NOT EXISTS (
          SELECT 1 FROM public.platform_subscription_refunds r WHERE r.order_code=platform_subscription_checkouts.order_code
        )) OR COALESCE((SELECT sum(t.amount_vnd) FROM public.platform_subscription_transfers t WHERE t.order_code=platform_subscription_checkouts.order_code),0)
          > COALESCE((SELECT sum(r.amount_vnd) FROM public.platform_subscription_refunds r WHERE r.order_code=platform_subscription_checkouts.order_code),0)
      ) ORDER BY created_at DESC LIMIT 1;
      IF FOUND THEN RAISE EXCEPTION 'subscription_checkout_open' USING ERRCODE='40001'; END IF;
      IF NOT FOUND THEN
        IF EXISTS (SELECT 1 FROM public.platform_referral_rewards WHERE store_id=shop AND months_left>0) THEN
          RAISE EXCEPTION 'subscription_referral_manual' USING ERRCODE='22023';
        END IF;
        SELECT COALESCE((plan->>'promoVnd')::bigint,(plan->>'priceVnd')::bigint) INTO plan_price
        FROM public.platform_config c CROSS JOIN LATERAL jsonb_array_elements(c.value->'plans') plan
        WHERE c.key='pricing' AND (plan->>'months')::integer=cycle;
        IF plan_price IS NULL THEN RAISE EXCEPTION 'subscription_price_missing' USING ERRCODE='22023'; END IF;
        IF plan_price IS DISTINCT FROM (payload->>'expectedAmount')::bigint THEN
          RAISE EXCEPTION 'subscription_price_changed' USING ERRCODE='40001';
        END IF;
        INSERT INTO public.platform_subscription_checkouts(store_id,request_id,months,amount_vnd)
          VALUES(shop,key,cycle,plan_price) RETURNING * INTO checkout;
      END IF;
    END IF;
    IF checkout.amount_vnd IS DISTINCT FROM (payload->>'expectedAmount')::bigint THEN
      RAISE EXCEPTION 'subscription_price_changed' USING ERRCODE='40001';
    END IF;
  ELSIF operation='latest' THEN
    SELECT * INTO checkout FROM public.platform_subscription_checkouts WHERE store_id=shop ORDER BY created_at DESC,order_code DESC LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSIF operation IN ('attach','status') THEN
    SELECT * INTO checkout FROM public.platform_subscription_checkouts
    WHERE store_id=shop AND order_code=(payload->>'orderCode')::bigint;
    IF NOT FOUND THEN RAISE EXCEPTION 'subscription_not_found' USING ERRCODE='P0002'; END IF;
    IF operation='attach' THEN
      IF checkout.link_id IS NOT NULL AND checkout.link_id <> payload->>'linkId' THEN
        RAISE EXCEPTION 'subscription_link_changed' USING ERRCODE='40001';
      END IF;
      UPDATE public.platform_subscription_checkouts SET link_id=payload->>'linkId',checkout_url=payload->>'checkoutUrl'
        WHERE order_code=checkout.order_code RETURNING * INTO checkout;
    END IF;
  ELSE
    RAISE EXCEPTION 'subscription_invalid_operation' USING ERRCODE='22023';
  END IF;
  SELECT COALESCE(sum(amount_vnd),0) INTO received FROM public.platform_subscription_transfers
    WHERE order_code=checkout.order_code;
  SELECT COALESCE(sum(amount_vnd),0) INTO refunded FROM public.platform_subscription_refunds WHERE order_code=checkout.order_code;
  SELECT COALESCE(sum(amount_vnd),0) INTO payment_refunded FROM public.platform_subscription_refunds WHERE payment_id=checkout.payment_id;
  RETURN jsonb_build_object('orderCode',checkout.order_code,'requestId',checkout.request_id,'amount',checkout.amount_vnd,'months',checkout.months,
    'expiresAt',checkout.expires_at,'received',received,'refunded',refunded,'paymentRefunded',payment_refunded,'checkoutUrl',checkout.checkout_url,
    'status',CASE WHEN received-refunded>checkout.amount_vnd THEN 'review'
      WHEN checkout.payment_id IS NOT NULL THEN CASE WHEN payment_refunded=checkout.amount_vnd THEN 'refunded' ELSE 'paid' END
      WHEN refunded>0 THEN CASE WHEN received=refunded THEN 'refunded' ELSE 'review' END
      WHEN received>0 THEN 'partial'
      WHEN checkout.expires_at<=now() THEN 'expired' ELSE 'pending' END);
END $$;
REVOKE ALL ON FUNCTION public.platform_subscription_owner(uuid,text,jsonb) FROM PUBLIC;

CREATE FUNCTION public.platform_subscription_receive(code bigint, link text, bank_ref text, received bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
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
    RAISE EXCEPTION 'subscription_invalid_transfer' USING ERRCODE='22023';
  END IF;
  SELECT store_id INTO shop FROM public.platform_subscription_checkouts WHERE order_code=code;
  IF NOT FOUND THEN RETURN 'unmatched'; END IF;
  PERFORM 1 FROM public.stores WHERE id=shop FOR UPDATE;
  SELECT * INTO checkout FROM public.platform_subscription_checkouts WHERE order_code=code FOR UPDATE;
  IF checkout.link_id IS NULL THEN RETURN 'awaiting_link'; END IF;
  IF checkout.link_id <> link THEN RETURN 'mismatch'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform-bank-reference:'||bank_ref,0));
  IF EXISTS (SELECT 1 FROM public.platform_subscription_refunds WHERE reference=bank_ref) THEN RETURN 'mismatch'; END IF;
  IF EXISTS (SELECT 1 FROM public.platform_subscription_payments WHERE reference=bank_ref)
    AND NOT EXISTS (SELECT 1 FROM public.platform_subscription_transfers WHERE reference=bank_ref) THEN
    RETURN 'mismatch';
  END IF;
  INSERT INTO public.platform_subscription_transfers(reference,order_code,amount_vnd)
    VALUES(bank_ref,code,received) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO previous FROM public.platform_subscription_transfers WHERE reference=bank_ref;
    IF previous.order_code<>code OR previous.amount_vnd<>received THEN RETURN 'mismatch'; END IF;
    RETURN 'duplicate';
  END IF;
  SELECT COALESCE(sum(amount_vnd),0) INTO total FROM public.platform_subscription_transfers WHERE order_code=code;
  IF EXISTS (SELECT 1 FROM public.platform_subscription_refunds WHERE order_code=code) THEN RETURN 'review'; END IF;
  IF total<checkout.amount_vnd THEN RETURN 'partial'; END IF;
  IF total>checkout.amount_vnd OR checkout.payment_id IS NOT NULL THEN RETURN 'review'; END IF;
  SELECT pro_until INTO prior_expiry FROM public.platform_store_access WHERE store_id=shop;
  INSERT INTO public.platform_store_access(store_id,pro_until) VALUES(shop,now()+make_interval(months=>checkout.months))
  ON CONFLICT (store_id) DO UPDATE SET pro_until=greatest(now(),platform_store_access.pro_until)+make_interval(months=>checkout.months)
  RETURNING pro_until INTO next_expiry;
  INSERT INTO public.platform_subscription_payments(store_id,reference,amount_vnd,months,resulting_pro_until,prior_pro_until,entitlement_baseline_known)
    VALUES(shop,bank_ref,checkout.amount_vnd,checkout.months,next_expiry,prior_expiry,true) RETURNING id INTO paid_id;
  UPDATE public.platform_subscription_checkouts SET payment_id=paid_id WHERE order_code=code;
  RETURN 'paid';
END $$;
REVOKE ALL ON FUNCTION public.platform_subscription_receive(bigint,text,text,bigint) FROM PUBLIC;
