-- Keep the tenant policy. The second, restrictive policy also checks the member's warehouse scope.
CREATE POLICY batch_member_warehouse_scope ON public.product_batches AS RESTRICTIVE TO PUBLIC
  USING (EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.store_id = product_batches.store_id AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
      AND m.status = 'active' AND (m.warehouse_scope_mode = 'all' OR EXISTS (
        SELECT 1 FROM public.membership_warehouse_scopes s
        WHERE s.store_id = m.store_id AND s.user_id = m.user_id AND s.warehouse_id = product_batches.warehouse_id
      ))
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.store_id = product_batches.store_id AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
      AND m.status = 'active' AND (m.warehouse_scope_mode = 'all' OR EXISTS (
        SELECT 1 FROM public.membership_warehouse_scopes s
        WHERE s.store_id = m.store_id AND s.user_id = m.user_id AND s.warehouse_id = product_batches.warehouse_id
      ))
  ));

DROP POLICY cp_promos_app_all ON public.platform_promo_codes;
DROP POLICY cp_vietqr_app_all ON public.platform_vietqr_orders;
DROP POLICY cp_announcements_app_all ON public.platform_announcements;
DROP POLICY cp_overrides_app_all ON public.platform_store_overrides;
REVOKE ALL ON public.platform_promo_codes, public.platform_vietqr_orders, public.platform_announcements, public.platform_store_overrides FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.platform_control_plane_log(text,uuid,text,jsonb) FROM PUBLIC;

CREATE FUNCTION public.platform_control_plane_actor(roles text[]) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.platform_admins a
    JOIN public.users u ON u.id = a.user_id
    JOIN public.sessions s ON s.user_id = a.user_id
    WHERE a.user_id = actor AND a.enabled AND a.role = ANY(roles)
      AND u.status = 'active' AND u.email_verified_at IS NOT NULL
      AND encode(s.token_digest,'hex') = current_setting('app.platform_session', true)
      AND s.revoked_at IS NULL AND s.expires_at > now() AND s.platform_verified_until > now()
      AND s.token_version = u.token_version
  ) THEN RAISE EXCEPTION 'platform_admin_required' USING ERRCODE = '42501'; END IF;
  RETURN actor;
END $$;
REVOKE ALL ON FUNCTION public.platform_control_plane_actor(text[]) FROM PUBLIC;

CREATE FUNCTION public.platform_control_plane_store(op text, shop uuid, args jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  member_role text;
  promo public.platform_promo_codes%ROWTYPE;
  promo_key text := NULLIF(trim(args->>'code'), '');
  access public.platform_store_access%ROWTYPE;
  created public.platform_vietqr_orders%ROWTYPE;
  amount bigint;
  base bigint;
  trial_days integer;
  bank jsonb;
  result jsonb;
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
      SELECT id, plan_months, amount_vnd::text, promo_code, transfer_ref, sender_note, status, review_note, created_at, reviewed_at
      FROM public.platform_vietqr_orders WHERE store_id = shop ORDER BY created_at DESC LIMIT 20
    ) r;
    RETURN result;
  END IF;

  IF op = 'create-order' THEN
    SELECT value INTO bank FROM public.platform_config WHERE key = 'vietqr';
    IF bank->>'enabled' IS DISTINCT FROM 'true' OR COALESCE(bank->>'bankBin','') = '' OR COALESCE(bank->>'accountNo','') = '' THEN
      RAISE EXCEPTION 'vietqr_disabled' USING ERRCODE = '22023';
    END IF;
    SELECT COALESCE((plan->>'promoVnd')::bigint, (plan->>'priceVnd')::bigint) INTO base
    FROM jsonb_array_elements(COALESCE((SELECT value->'plans' FROM public.platform_config WHERE key = 'pricing'),
      '[{"months":1,"priceVnd":99000},{"months":6,"priceVnd":500000},{"months":12,"priceVnd":900000}]'::jsonb)) plan
    WHERE plan->>'months' = args->>'months' AND plan->>'hidden' IS DISTINCT FROM 'true';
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
  IF op = 'promo-preview' THEN RETURN jsonb_build_object('code', promo_key, 'discountType', promo.discount_type, 'discountVnd', (base - amount)::text, 'finalAmountVnd', amount::text); END IF;
  INSERT INTO public.platform_vietqr_orders(store_id,plan_months,amount_vnd,promo_code,transfer_ref,sender_note)
  VALUES (shop,(args->>'months')::integer,amount,promo_key,
    COALESCE(NULLIF(left(regexp_replace(upper(COALESCE(bank->>'transferPrefix','SLK')),'[^A-Z0-9]','','g'),12),''),'SLK')
      || upper(left(replace(gen_random_uuid()::text,'-',''),12)),left(COALESCE(args->>'senderNote',''),300))
  RETURNING * INTO created;
  RETURN jsonb_build_object('bank',jsonb_build_object('enabled',true,'bankBin',bank->>'bankBin','bankName',bank->>'bankName',
    'accountNo',bank->>'accountNo','accountName',bank->>'accountName','transferPrefix',bank->>'transferPrefix','note',bank->>'note'),
    'order',jsonb_build_object('id',created.id,'plan_months',created.plan_months,'amount_vnd',created.amount_vnd::text,
    'promo_code',created.promo_code,'transfer_ref',created.transfer_ref,'sender_note',created.sender_note,
    'status',created.status,'created_at',created.created_at));
END $$;
REVOKE ALL ON FUNCTION public.platform_control_plane_store(text,uuid,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.platform_control_plane_review_vietqr(order_id uuid, decision text, note_text text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := public.platform_control_plane_actor(ARRAY['super','ops']);
  qr public.platform_vietqr_orders%ROWTYPE;
  previous_expiry timestamptz;
  next_expiry timestamptz;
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
    INSERT INTO public.platform_store_access(store_id) VALUES(qr.store_id) ON CONFLICT DO NOTHING;
    SELECT pro_until INTO previous_expiry FROM public.platform_store_access WHERE store_id = qr.store_id FOR UPDATE;
    UPDATE public.platform_store_access SET pro_until = greatest(now(), previous_expiry) + make_interval(days => qr.plan_months * 30)
      WHERE store_id = qr.store_id RETURNING pro_until INTO next_expiry;
    INSERT INTO public.platform_subscription_payments
      (store_id,reference,amount_vnd,months,resulting_pro_until,prior_pro_until,entitlement_baseline_known)
    VALUES(qr.store_id,qr.transfer_ref,qr.amount_vnd,qr.plan_months,next_expiry,previous_expiry,true);
  END IF;
  UPDATE public.platform_vietqr_orders SET status = decision, reviewed_by = actor, reviewed_at = now(),
    review_note = left(COALESCE(note_text, ''),300) WHERE id = qr.id;
  INSERT INTO public.platform_admin_events(actor_id,action,target_id,reason,before_value,after_value,request_id)
  VALUES(actor,'vietqr-review',qr.store_id,COALESCE(NULLIF(left(trim(note_text),300),''),'Duyệt VietQR'),
    jsonb_build_object('status',qr.status),jsonb_build_object('transferRef',qr.transfer_ref,'decision',decision,'amountVnd',qr.amount_vnd::text),gen_random_uuid());
  RETURN jsonb_build_object('status',decision,'transferRef',qr.transfer_ref);
END $$;

CREATE FUNCTION public.platform_control_plane_admin(op text, args jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid;
  shop uuid := NULLIF(args->>'storeId','')::uuid;
  promo_code text := args->>'code';
  term text := '%' || left(COALESCE(args->>'query',''),80) || '%';
  result jsonb;
  prior jsonb;
  action_name text;
  journal_reason text;
  journal_target uuid;
BEGIN
  actor := public.platform_control_plane_actor(CASE
    WHEN op = 'config-history' THEN ARRAY['super']
    WHEN op = 'inspector' THEN ARRAY['super','auditor']
    WHEN op IN ('search','store-detail','promo-list','announcement-list','vietqr-list') THEN ARRAY['super','ops','auditor']
    ELSE ARRAY['super','ops'] END);
  IF op = 'search' THEN
    SELECT jsonb_build_object(
      'stores', (SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]') FROM (
        SELECT id,name,status FROM public.stores WHERE name ILIKE term OR id::text ILIKE term ORDER BY created_at DESC LIMIT 8) r),
      'users', (SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]') FROM (
        SELECT id,email,display_name AS name,status FROM public.users WHERE email ILIKE term OR display_name ILIKE term ORDER BY created_at DESC LIMIT 8) r),
      'promos', (SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]') FROM (
        SELECT code,discount_type,discount_value::text,enabled FROM public.platform_promo_codes WHERE code ILIKE term ORDER BY code LIMIT 5) r)
    ) INTO result;
    RETURN result;
  ELSIF op = 'store-detail' THEN
    SELECT to_jsonb(r) INTO result FROM (
      SELECT id,name,status,is_demo_sandbox,created_at FROM public.stores WHERE id=shop
    ) r;
    IF result IS NULL THEN RAISE EXCEPTION 'store_not_found' USING ERRCODE='P0002'; END IF;
    RETURN jsonb_build_object('store',result,
      'counts',jsonb_build_object(
        'products',(SELECT count(*) FROM public.products WHERE store_id=shop),
        'orders',(SELECT count(*) FROM public.orders WHERE store_id=shop),
        'staff',(SELECT count(*) FROM public.memberships WHERE store_id=shop AND status='active')),
      'access',(SELECT to_jsonb(r) FROM (SELECT trial_until,pro_until,ai_bonus FROM public.platform_store_access WHERE store_id=shop) r),
      'override',COALESCE((SELECT to_jsonb(r) FROM (
        SELECT tags,crm_note,feature_overrides,updated_at FROM public.platform_store_overrides WHERE store_id=shop) r),
        '{"tags":[],"crm_note":"","feature_overrides":{}}'::jsonb),
      'payments',(SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.paid_at DESC),'[]') FROM (
        SELECT id,reference,amount_vnd::text,months,paid_at FROM public.platform_subscription_payments WHERE store_id=shop ORDER BY paid_at DESC LIMIT 10) r),
      'events',(SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC),'[]') FROM (
        SELECT id,action,reason,created_at FROM public.platform_admin_events WHERE target_id=shop ORDER BY created_at DESC LIMIT 15) r));
  ELSIF op = 'promo-list' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC),'[]') INTO result FROM (
      SELECT code,discount_type,discount_value::text,max_uses,used_count,valid_from,valid_until,enabled,note,created_at
      FROM public.platform_promo_codes ORDER BY created_at DESC LIMIT 100) r;
    RETURN result;
  ELSIF op = 'announcement-list' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC),'[]') INTO result FROM (
      SELECT id,title,body,channel,target_segment,target_store_id,enabled,starts_at,ends_at,created_at
      FROM public.platform_announcements ORDER BY created_at DESC LIMIT 50) r;
    RETURN result;
  ELSIF op = 'vietqr-list' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY (r.status='pending') DESC,r.created_at DESC),'[]') INTO result FROM (
      SELECT v.id,v.store_id,s.name AS store_name,v.plan_months,v.amount_vnd::text,v.promo_code,v.transfer_ref,v.sender_note,
        v.status,v.review_note,v.created_at,v.reviewed_at
      FROM public.platform_vietqr_orders v JOIN public.stores s ON s.id=v.store_id
      ORDER BY (v.status='pending') DESC,v.created_at DESC LIMIT 100) r;
    RETURN result;
  ELSIF op = 'inspector' THEN
    RETURN jsonb_build_object(
      'checkouts',(SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC),'[]') FROM (
        SELECT order_code::text AS id,order_code::text,store_id,amount_vnd::text,
          CASE WHEN payment_id IS NOT NULL THEN 'paid' WHEN expires_at <= now() THEN 'expired' ELSE 'pending' END AS status,created_at
        FROM public.platform_subscription_checkouts ORDER BY created_at DESC LIMIT 20) r),
      'vietqr',(SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC),'[]') FROM (
        SELECT id,store_id,transfer_ref,amount_vnd::text,status,created_at FROM public.platform_vietqr_orders ORDER BY created_at DESC LIMIT 20) r),
      'events',(SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC),'[]') FROM (
        SELECT id,action,target_id,reason,before_value,after_value,created_at
        FROM public.platform_admin_events
        WHERE public.platform_admin_role()='super' OR action NOT IN ('config','admin-role','privacy-review','ai-sample-review','ai-sample-export')
        ORDER BY created_at DESC LIMIT 30) r));
  ELSIF op = 'config-history' THEN
    RETURN (SELECT jsonb_build_object('key',e.before_value->>'key','value',e.before_value->'value','revision',COALESCE(c.revision,0))
      FROM public.platform_admin_events e LEFT JOIN public.platform_config c ON c.key=e.before_value->>'key'
      WHERE e.id=(args->>'eventId')::uuid AND e.action='config');
  END IF;

  IF op IN ('store-override','impersonate') THEN
    SELECT jsonb_build_object('id',id,'name',name) INTO result FROM public.stores WHERE id=shop FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'store_not_found' USING ERRCODE='P0002'; END IF;
    journal_target := shop;
  END IF;
  IF op = 'store-override' THEN
    SELECT jsonb_build_object('tags',tags,'crmNote',crm_note,'featureOverrides',feature_overrides) INTO prior
      FROM public.platform_store_overrides WHERE store_id=shop;
    INSERT INTO public.platform_store_overrides(store_id,tags,crm_note,feature_overrides,updated_by)
    VALUES(shop,ARRAY(SELECT left(tag,40) FROM jsonb_array_elements_text(args->'tags') tag LIMIT 20),
      left(COALESCE(args->>'crmNote',''),2000),COALESCE(args->'featureOverrides','{}'),actor)
    ON CONFLICT(store_id) DO UPDATE SET tags=EXCLUDED.tags,crm_note=EXCLUDED.crm_note,
      feature_overrides=EXCLUDED.feature_overrides,updated_by=actor,updated_at=now()
    RETURNING jsonb_build_object('tags',tags,'crmNote',crm_note,'featureOverrides',feature_overrides) INTO result;
    action_name := 'store-override';
    journal_reason := 'Cập nhật CRM cửa hàng';
  ELSIF op IN ('impersonate','impersonate-exit') THEN
    journal_reason := left(trim(COALESCE(args->>'reason','')),500);
    IF op = 'impersonate' AND length(journal_reason)<3 THEN RAISE EXCEPTION 'reason_required' USING ERRCODE='22023'; END IF;
    SELECT jsonb_build_object('storeId',impersonate_store_id) INTO prior
      FROM public.sessions WHERE user_id=actor AND encode(token_digest,'hex')=current_setting('app.platform_session',true) FOR UPDATE;
    UPDATE public.sessions SET impersonate_store_id=CASE WHEN op='impersonate' THEN shop END,
      impersonation_reason=CASE WHEN op='impersonate' THEN journal_reason END
      WHERE user_id=actor AND encode(token_digest,'hex')=current_setting('app.platform_session',true) AND revoked_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'platform_admin_required' USING ERRCODE='42501'; END IF;
    action_name := CASE WHEN op='impersonate' THEN 'store-impersonate-readonly' ELSE 'store-impersonate-exit' END;
    result := CASE WHEN op='impersonate' THEN jsonb_build_object('status','impersonating_read_only','store',result)
      ELSE jsonb_build_object('status','exited') END;
  ELSIF op IN ('promo-upsert','promo-toggle') THEN
    IF promo_code IS NULL OR promo_code !~ '^[A-Z0-9_-]{3,32}$' THEN RAISE EXCEPTION 'invalid_promo' USING ERRCODE='22023'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('platform-promo:'||promo_code,0));
    SELECT to_jsonb(p) INTO prior FROM public.platform_promo_codes p WHERE code=promo_code FOR UPDATE;
    IF op='promo-upsert' THEN
      IF args->>'discountType' NOT IN ('fixed','percent') OR (args->>'discountValue')::bigint NOT BETWEEN 1 AND 1000000000000
        OR (args->>'discountType'='percent' AND (args->>'discountValue')::bigint > 99)
        OR (args->>'maxUses')::integer < COALESCE((prior->>'used_count')::integer,0) THEN
        RAISE EXCEPTION 'invalid_promo' USING ERRCODE='22023';
      END IF;
      INSERT INTO public.platform_promo_codes(code,discount_type,discount_value,max_uses,valid_until,note,created_by)
      VALUES(promo_code,args->>'discountType',(args->>'discountValue')::bigint,(args->>'maxUses')::integer,
        (args->>'validUntil')::timestamptz,left(COALESCE(args->>'note',''),240),actor)
      ON CONFLICT(code) DO UPDATE SET discount_type=EXCLUDED.discount_type,discount_value=EXCLUDED.discount_value,
        max_uses=EXCLUDED.max_uses,valid_until=EXCLUDED.valid_until,note=EXCLUDED.note,enabled=true
      RETURNING to_jsonb(platform_promo_codes) INTO result;
    ELSE
      UPDATE public.platform_promo_codes SET enabled=NOT enabled WHERE code=promo_code
        RETURNING jsonb_build_object('code',code,'enabled',enabled) INTO result;
      IF NOT FOUND THEN RAISE EXCEPTION 'promo_not_found' USING ERRCODE='P0002'; END IF;
    END IF;
    action_name := op;
    journal_reason := 'Cập nhật mã khuyến mãi ' || promo_code;
  ELSIF op = 'announcement-create' THEN
    IF length(trim(COALESCE(args->>'title','')))<1 OR length(trim(COALESCE(args->>'body','')))<1
      OR ((args->>'targetSegment'='store') IS DISTINCT FROM (shop IS NOT NULL)) THEN
      RAISE EXCEPTION 'invalid_announcement' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.platform_announcements(title,body,channel,target_segment,target_store_id,created_by)
    VALUES(left(args->>'title',160),left(args->>'body',2000),args->>'channel',args->>'targetSegment',shop,actor)
    RETURNING to_jsonb(platform_announcements) INTO result;
    action_name := op;
    journal_reason := args->>'title';
    journal_target := shop;
  ELSE RAISE EXCEPTION 'invalid_operation' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.platform_admin_events(actor_id,action,target_id,reason,before_value,after_value,request_id)
  VALUES(actor,action_name,journal_target,COALESCE(NULLIF(left(journal_reason,500),''),action_name),prior,result,gen_random_uuid());
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.platform_control_plane_admin(text,jsonb) FROM PUBLIC;

ALTER FUNCTION public.platform_control_plane_save_config(text,integer,jsonb,text)
  RENAME TO platform_control_plane_save_config_unchecked;
REVOKE ALL ON FUNCTION public.platform_control_plane_save_config_unchecked(text,integer,jsonb,text) FROM PUBLIC;

CREATE FUNCTION public.platform_control_plane_save_config(text,integer,jsonb,text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.platform_control_plane_actor(ARRAY['super']);
  RETURN public.platform_control_plane_save_config_unchecked($1,$2,$3,$4);
END $$;
REVOKE ALL ON FUNCTION public.platform_control_plane_save_config(text,integer,jsonb,text) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON public.platform_promo_codes, public.platform_vietqr_orders, public.platform_announcements, public.platform_store_overrides FROM slink_app;
    REVOKE EXECUTE ON FUNCTION public.platform_control_plane_log(text,uuid,text,jsonb),
      public.platform_control_plane_save_config_unchecked(text,integer,jsonb,text) FROM slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_control_plane_store(text,uuid,jsonb),
      public.platform_control_plane_admin(text,jsonb), public.platform_control_plane_review_vietqr(uuid,text,text),
      public.platform_control_plane_save_config(text,integer,jsonb,text) TO slink_app;
  END IF;
END $$;

DO $$
DECLARE api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON public.platform_promo_codes, public.platform_vietqr_orders, public.platform_announcements, public.platform_store_overrides FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON FUNCTION public.platform_control_plane_actor(text[]),
      public.platform_control_plane_store(text,uuid,jsonb), public.platform_control_plane_admin(text,jsonb),
      public.platform_control_plane_review_vietqr(uuid,text,text), public.platform_control_plane_save_config(text,integer,jsonb,text),
      public.platform_control_plane_save_config_unchecked(text,integer,jsonb,text), public.platform_control_plane_log(text,uuid,text,jsonb) FROM %I', api_role);
  END LOOP;
END $$;
