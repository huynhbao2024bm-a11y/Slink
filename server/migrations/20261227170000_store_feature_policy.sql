-- Only a member of this active store may read the effective policy inputs.
-- No CRM notes, transaction history or other stores' allowlists leave the function.
CREATE FUNCTION public.platform_store_feature_policy(shop uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  uid uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  policy jsonb;
BEGIN
  SELECT jsonb_build_object(
    'plan', CASE
      WHEN a.pro_until > now() THEN CASE WHEN a.plan_tier = 'business' THEN 'business' ELSE 'pro' END
      WHEN COALESCE(a.trial_until, s.created_at + make_interval(days => COALESCE((p.value->>'trialDays')::int,14))) > now() THEN 'trial'
      ELSE 'free' END,
    'overrides', COALESCE(o.feature_overrides, '{}'::jsonb),
    'rules', COALESCE((
      SELECT jsonb_object_agg(f.key, (f.value - 'allowedStoreIds') || jsonb_build_object(
        'priority', COALESCE((f.value->'allowedStoreIds') ? shop::text, false)))
      FROM jsonb_each(c.value) AS f
      WHERE f.key IN ('ai_voice_order','ai_invoice_scan','ai_channel_order','auto_tax_report')
    ), '{}'::jsonb)
  ) INTO policy
  FROM public.stores s
  JOIN public.memberships m ON m.store_id=s.id AND m.user_id=uid AND m.status='active'
  LEFT JOIN public.platform_store_access a ON a.store_id=s.id
  LEFT JOIN public.platform_store_overrides o ON o.store_id=s.id
  LEFT JOIN public.platform_config c ON c.key='feature-flags'
  LEFT JOIN public.platform_config p ON p.key='pricing'
  WHERE s.id=shop AND s.status='active';
  IF policy IS NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  RETURN policy;
END $$;
REVOKE ALL ON FUNCTION public.platform_store_feature_policy(uuid) FROM PUBLIC;
DO $$
DECLARE api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.platform_store_feature_policy(uuid) FROM %I', api_role);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='slink_app') THEN
    GRANT EXECUTE ON FUNCTION public.platform_store_feature_policy(uuid) TO slink_app;
  END IF;
END $$;
