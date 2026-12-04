-- Repair ticket/finance authorization using the verified Control Plane session.


CREATE OR REPLACE FUNCTION public.platform_admin_tickets_rpc(operation text, args jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  uid uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  aname text;
  tid uuid := NULLIF(args->>'ticketId', '')::uuid;
  st_filter text := NULLIF(args->>'status', '');
  msg_body text := trim(COALESCE(args->>'body', ''));
  new_status text := NULLIF(args->>'nextStatus', '');
  assignee text := args->>'assignedTo';
  t_rec public.platform_support_tickets%ROWTYPE;
  res jsonb;
BEGIN
  PERFORM public.platform_control_plane_actor(CASE WHEN operation = 'list' THEN ARRAY['super','ops','auditor'] ELSE ARRAY['super','ops'] END);
  SELECT COALESCE(NULLIF(display_name, ''), email) INTO aname FROM public.users WHERE id = uid;

  IF operation = 'list' THEN
    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO res FROM (
      SELECT tk.id, tk.ticket_code, tk.store_id, s.name AS store_name, u.email AS user_email,
             tk.category, tk.subject, tk.status, tk.priority, tk.assigned_to, tk.created_at, tk.updated_at, tk.closed_at,
             (SELECT COALESCE(jsonb_agg(row_to_json(m) ORDER BY m.created_at ASC), '[]'::jsonb)
                FROM (SELECT id, sender_type, sender_name, body, created_at FROM public.platform_support_messages WHERE ticket_id = tk.id) m
             ) AS messages
        FROM public.platform_support_tickets tk
        JOIN public.stores s ON s.id = tk.store_id
        JOIN public.users u ON u.id = tk.user_id
       WHERE (st_filter IS NULL OR tk.status = st_filter)
       ORDER BY CASE tk.status WHEN 'open' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'waiting_user' THEN 3 ELSE 4 END, tk.updated_at DESC
       LIMIT 60
    ) t;
    RETURN res;
  ELSIF operation = 'reply' THEN
    IF tid IS NULL OR char_length(msg_body) < 1 THEN
      RAISE EXCEPTION 'invalid_reply' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO t_rec FROM public.platform_support_tickets WHERE id = tid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
    INSERT INTO public.platform_support_messages (ticket_id, sender_type, sender_name, body)
    VALUES (t_rec.id, 'admin', COALESCE(aname, 'Hỗ trợ Slink'), msg_body);
    UPDATE public.platform_support_tickets
       SET status = COALESCE(CASE WHEN new_status IN ('open','in_progress','waiting_user','closed') THEN new_status END, 'waiting_user'),
           assigned_to = COALESCE(assignee, assigned_to),
           closed_at = CASE WHEN new_status = 'closed' THEN now() ELSE closed_at END,
           updated_at = now()
     WHERE id = t_rec.id;
    RETURN jsonb_build_object('id', t_rec.id, 'status', COALESCE(new_status, 'waiting_user'));
  ELSIF operation = 'update' THEN
    IF tid IS NULL THEN RAISE EXCEPTION 'invalid_id' USING ERRCODE = '22023'; END IF;
    UPDATE public.platform_support_tickets
       SET status = COALESCE(CASE WHEN new_status IN ('open','in_progress','waiting_user','closed') THEN new_status END, status),
           assigned_to = COALESCE(assignee, assigned_to),
           closed_at = CASE WHEN new_status = 'closed' THEN now() WHEN new_status IS NOT NULL THEN NULL ELSE closed_at END,
           updated_at = now()
     WHERE id = tid
     RETURNING * INTO t_rec;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
    RETURN jsonb_build_object('id', t_rec.id, 'status', t_rec.status, 'assigned_to', t_rec.assigned_to);
  END IF;
  RAISE EXCEPTION 'invalid_operation' USING ERRCODE = '22023';
END;
$$;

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
