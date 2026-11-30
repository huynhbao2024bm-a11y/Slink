CREATE TABLE public.platform_referral_codes (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id),
  code uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  issued_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_referral_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_referral_codes FORCE ROW LEVEL SECURITY;

ALTER TABLE public.platform_referrals ADD COLUMN source text NOT NULL DEFAULT 'admin'
  CHECK (source IN ('admin','signup'));

CREATE FUNCTION public.platform_referral_code_for_owner(shop uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id',true),'')::uuid;
  result uuid;
BEGIN
  -- Lock the membership so a concurrent permission change cannot issue a code afterward.
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=actor AND status='active' AND email_verified_at IS NOT NULL) THEN
    RAISE EXCEPTION 'referral_owner_required' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.memberships m JOIN public.stores s ON s.id=m.store_id
    WHERE m.user_id=actor AND m.store_id=shop AND m.role='owner' AND m.status='active' AND s.status='active'
    FOR SHARE OF m,s;
  IF NOT FOUND THEN RAISE EXCEPTION 'referral_owner_required' USING ERRCODE='42501'; END IF;
  INSERT INTO public.platform_referral_codes(store_id) VALUES(shop) ON CONFLICT (store_id) DO NOTHING;
  SELECT code INTO result FROM public.platform_referral_codes WHERE store_id=shop;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.platform_referral_code_for_owner(uuid) FROM PUBLIC;

CREATE FUNCTION public.platform_referral_code_available(invite_code uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.platform_referral_codes r JOIN public.stores s ON s.id=r.store_id
    WHERE r.code=invite_code AND s.status='active'
      AND EXISTS (
        SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
        WHERE m.store_id=s.id AND m.role='owner' AND m.status='active'
          AND u.status='active' AND u.email_verified_at IS NOT NULL
      )
  )
$$;
REVOKE ALL ON FUNCTION public.platform_referral_code_available(uuid) FROM PUBLIC;

CREATE FUNCTION public.platform_referral_signup(shop uuid, invite_code uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id',true),'')::uuid;
  referrer uuid;
BEGIN
  -- This operation is only for a store and owner created in the current signup transaction.
  IF NOT EXISTS (
    SELECT 1 FROM public.stores s JOIN public.memberships m ON m.store_id=s.id
    WHERE s.id=shop AND s.created_at=transaction_timestamp() AND s.status='active'
      AND m.user_id=actor AND m.role='owner' AND m.status='active'
  ) THEN RAISE EXCEPTION 'referral_signup_context' USING ERRCODE='42501'; END IF;
  SELECT store_id INTO referrer FROM public.platform_referral_codes WHERE code=invite_code;
  IF referrer IS NULL OR referrer=shop OR NOT public.platform_referral_code_available(invite_code) OR EXISTS (
    SELECT 1 FROM public.memberships WHERE store_id=referrer AND user_id=actor AND role='owner'
  ) THEN RAISE EXCEPTION 'referral_code_invalid' USING ERRCODE='22023'; END IF;
  INSERT INTO public.platform_referrals(invitee_id,referrer_id,source) VALUES(shop,referrer,'signup');
END $$;
REVOKE ALL ON FUNCTION public.platform_referral_signup(uuid,uuid) FROM PUBLIC;
