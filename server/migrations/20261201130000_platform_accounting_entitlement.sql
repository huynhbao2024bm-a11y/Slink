-- Capabilities outside the base tier. Normal reads, CSV data export and queued writes
-- keep their existing permissions and never consult this extra feature gate.
CREATE FUNCTION public.platform_accounting_export_available(shop uuid) RETURNS boolean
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
        OR a.pro_until>now()
        OR greatest(a.trial_until,s.created_at+make_interval(days=>COALESCE((c.value->>'trialDays')::integer,0)))>now()
      )
  )
$$;
REVOKE ALL ON FUNCTION public.platform_accounting_export_available(uuid) FROM PUBLIC;
