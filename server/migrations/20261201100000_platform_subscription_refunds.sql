-- Confirmed outbound transfers only. Posting a row does not initiate a bank payout.
ALTER TABLE public.platform_subscription_payments ADD COLUMN prior_pro_until timestamptz;
ALTER TABLE public.platform_subscription_payments ADD COLUMN entitlement_baseline_known boolean NOT NULL DEFAULT false;

CREATE TABLE public.platform_subscription_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id),
  payment_id uuid REFERENCES public.platform_subscription_payments(id),
  order_code bigint REFERENCES public.platform_subscription_checkouts(order_code),
  reference text NOT NULL UNIQUE CHECK (reference ~ '^[A-Z0-9_-]{3,120}$'),
  amount_vnd bigint NOT NULL CHECK (amount_vnd BETWEEN 1 AND 1000000000),
  recorded_by uuid NOT NULL REFERENCES public.users(id),
  entitlement_revoked boolean NOT NULL DEFAULT false,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((payment_id IS NULL) <> (order_code IS NULL))
);
CREATE INDEX platform_subscription_refunds_payment ON public.platform_subscription_refunds(payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX platform_subscription_refunds_checkout ON public.platform_subscription_refunds(order_code) WHERE order_code IS NOT NULL;
ALTER TABLE public.platform_subscription_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_subscription_refunds FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.platform_record_subscription_refund(actor uuid, payment uuid, code bigint, bank_ref text, amount bigint, revoke boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  original public.platform_subscription_payments%ROWTYPE;
  checkout public.platform_subscription_checkouts%ROWTYPE;
  shop uuid;
  prior_refunds bigint;
  available bigint;
  next_refund public.platform_subscription_refunds%ROWTYPE;
BEGIN
  IF (payment IS NULL)=(code IS NULL) OR bank_ref IS NULL OR bank_ref !~ '^[A-Z0-9_-]{3,120}$'
    OR amount IS NULL OR amount NOT BETWEEN 1 AND 1000000000 THEN
    RAISE EXCEPTION 'invalid_refund' USING ERRCODE='22023';
  END IF;
  IF payment IS NOT NULL THEN
    SELECT store_id INTO shop FROM public.platform_subscription_payments WHERE id=payment;
  ELSE
    SELECT store_id INTO shop FROM public.platform_subscription_checkouts WHERE order_code=code;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'subscription_not_found' USING ERRCODE='P0002'; END IF;
  PERFORM 1 FROM public.stores WHERE id=shop FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform-bank-reference:'||bank_ref,0));

  IF payment IS NOT NULL THEN
    SELECT * INTO original FROM public.platform_subscription_payments WHERE id=payment;
    SELECT COALESCE(sum(amount_vnd),0) INTO prior_refunds FROM public.platform_subscription_refunds WHERE payment_id=payment;
    available := original.amount_vnd-prior_refunds;
  ELSE
    SELECT * INTO checkout FROM public.platform_subscription_checkouts WHERE order_code=code;
    SELECT COALESCE(sum(amount_vnd),0) INTO prior_refunds FROM public.platform_subscription_refunds WHERE order_code=code;
    SELECT COALESCE(sum(amount_vnd),0) INTO available FROM public.platform_subscription_transfers WHERE order_code=code;
    -- Money applied to a paid subscription is refunded from the original receipt.
    available := available - prior_refunds - CASE WHEN checkout.payment_id IS NOT NULL THEN checkout.amount_vnd ELSE 0 END;
  END IF;
  IF amount>available THEN RAISE EXCEPTION 'refund_exceeds_received' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM public.platform_subscription_payments WHERE reference=bank_ref)
    OR EXISTS(SELECT 1 FROM public.platform_subscription_transfers WHERE reference=bank_ref) THEN
    RAISE EXCEPTION 'subscription_reference_already_received' USING ERRCODE='23505';
  END IF;

  IF revoke THEN
    IF payment IS NULL OR amount<>available OR NOT original.entitlement_baseline_known OR EXISTS (
      SELECT 1 FROM public.platform_subscription_payments
      WHERE store_id=shop AND (paid_at,id)>(original.paid_at,original.id)
    ) THEN RAISE EXCEPTION 'refund_entitlement_changed' USING ERRCODE='40001'; END IF;
    UPDATE public.platform_store_access SET pro_until=original.prior_pro_until
      WHERE store_id=shop AND pro_until=original.resulting_pro_until;
    IF NOT FOUND THEN RAISE EXCEPTION 'refund_entitlement_changed' USING ERRCODE='40001'; END IF;
  END IF;
  INSERT INTO public.platform_subscription_refunds(store_id,payment_id,order_code,reference,amount_vnd,recorded_by,entitlement_revoked)
    VALUES(shop,payment,code,bank_ref,amount,actor,revoke) RETURNING * INTO next_refund;
  RETURN to_jsonb(next_refund) || jsonb_build_object('previousRefundedVnd',prior_refunds,'remainingVnd',available-amount);
END $$;
REVOKE ALL ON FUNCTION public.platform_record_subscription_refund(uuid,uuid,bigint,text,bigint,boolean) FROM PUBLIC;

-- Unconfirmed or refunded receipts do not satisfy a new referral eligibility check.
CREATE OR REPLACE FUNCTION platform_referral_progress() RETURNS TABLE (
  invitee_id uuid, referrer_id uuid, status text, linked_at timestamptz, invoice_paid boolean,
  operating_days boolean, has_orders boolean, same_contact boolean, same_address boolean
) LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT r.invitee_id,r.referrer_id,r.status,r.linked_at,
    EXISTS(SELECT 1 FROM public.platform_subscription_payments p WHERE p.store_id=r.invitee_id AND p.amount_vnd -
      COALESCE((SELECT SUM(f.amount_vnd) FROM public.platform_subscription_refunds f WHERE f.payment_id=p.id),0)>=99000),
    (SELECT count(DISTINCT (o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
       FROM public.orders o WHERE o.store_id=r.invitee_id AND o.status<>'voided' AND o.created_at>=r.linked_at)>=7,
    EXISTS (SELECT 1 FROM public.orders o WHERE o.store_id=r.invitee_id AND o.status<>'voided' AND o.created_at>=r.linked_at),
    (NULLIF(regexp_replace(COALESCE(invited.phone,''),'[^0-9]','','g'),'') IS NOT DISTINCT FROM
      NULLIF(regexp_replace(COALESCE(referrer.phone,''),'[^0-9]','','g'),'')
      AND NULLIF(regexp_replace(COALESCE(invited.phone,''),'[^0-9]','','g'),'') IS NOT NULL)
      OR EXISTS (SELECT 1 FROM public.memberships a JOIN public.memberships b ON a.user_id=b.user_id
        WHERE a.store_id=r.invitee_id AND b.store_id=r.referrer_id AND a.role='owner' AND b.role='owner'),
    NULLIF(lower(trim(invited.address)),'') IS NOT NULL AND lower(trim(invited.address))=lower(trim(referrer.address))
  FROM public.platform_referrals r JOIN public.stores invited ON invited.id=r.invitee_id
  JOIN public.stores referrer ON referrer.id=r.referrer_id
$$;
