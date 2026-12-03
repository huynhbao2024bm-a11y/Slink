-- Support Ticket System (SLK-TK-...) for Store CSKH & Admin Operations
CREATE TABLE IF NOT EXISTS public.platform_support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_code text UNIQUE NOT NULL,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('technical', 'billing', 'account', 'operations')),
  subject text NOT NULL CHECK (char_length(trim(subject)) BETWEEN 3 AND 160),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'waiting_user', 'closed')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high', 'urgent')),
  assigned_to text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE INDEX IF NOT EXISTS platform_support_tickets_store_idx ON public.platform_support_tickets(store_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS platform_support_tickets_status_idx ON public.platform_support_tickets(status, updated_at DESC);
ALTER TABLE public.platform_support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_support_tickets FORCE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.platform_support_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES public.platform_support_tickets(id) ON DELETE CASCADE,
  sender_type text NOT NULL CHECK (sender_type IN ('store', 'admin')),
  sender_name text NOT NULL DEFAULT '',
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_support_messages_ticket_idx ON public.platform_support_messages(ticket_id, created_at ASC);
ALTER TABLE public.platform_support_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_support_messages FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.platform_store_tickets_rpc(operation text, shop uuid, args jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  uid uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  uname text;
  tid uuid := NULLIF(args->>'ticketId', '')::uuid;
  cat text := COALESCE(args->>'category', 'technical');
  subj text := trim(COALESCE(args->>'subject', ''));
  msg_body text := trim(COALESCE(args->>'body', ''));
  prio text := CASE WHEN args->>'priority' IN ('normal', 'high', 'urgent') THEN args->>'priority' ELSE 'normal' END;
  code text;
  t_rec public.platform_support_tickets%ROWTYPE;
  res jsonb;
BEGIN
  IF uid IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.memberships m
    JOIN public.stores s ON s.id = m.store_id
    WHERE m.store_id = shop AND m.user_id = uid AND m.status = 'active' AND s.status = 'active'
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(NULLIF(display_name, ''), email) INTO uname FROM public.users WHERE id = uid;

  IF operation = 'list' THEN
    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO res FROM (
      SELECT tk.id, tk.ticket_code, tk.category, tk.subject, tk.status, tk.priority, tk.assigned_to, tk.created_at, tk.updated_at, tk.closed_at,
             (SELECT COALESCE(jsonb_agg(row_to_json(m) ORDER BY m.created_at ASC), '[]'::jsonb)
                FROM (SELECT id, sender_type, sender_name, body, created_at FROM public.platform_support_messages WHERE ticket_id = tk.id) m
             ) AS messages
        FROM public.platform_support_tickets tk
       WHERE tk.store_id = shop
       ORDER BY tk.updated_at DESC
       LIMIT 30
    ) t;
    RETURN res;
  ELSIF operation = 'create' THEN
    IF cat NOT IN ('technical', 'billing', 'account', 'operations') OR char_length(subj) < 3 OR char_length(msg_body) < 1 THEN
      RAISE EXCEPTION 'invalid_ticket' USING ERRCODE = '22023';
    END IF;
    code := 'SLK-TK-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
    INSERT INTO public.platform_support_tickets (ticket_code, store_id, user_id, category, subject, priority)
    VALUES (code, shop, uid, cat, subj, prio)
    RETURNING * INTO t_rec;
    INSERT INTO public.platform_support_messages (ticket_id, sender_type, sender_name, body)
    VALUES (t_rec.id, 'store', COALESCE(uname, 'Chủ cửa hàng'), msg_body);
    RETURN jsonb_build_object('id', t_rec.id, 'ticket_code', t_rec.ticket_code, 'status', t_rec.status);
  ELSIF operation = 'reply' THEN
    IF tid IS NULL OR char_length(msg_body) < 1 THEN
      RAISE EXCEPTION 'invalid_reply' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO t_rec FROM public.platform_support_tickets WHERE id = tid AND store_id = shop FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
    END IF;
    IF t_rec.status = 'closed' THEN
      RAISE EXCEPTION 'ticket_closed' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.platform_support_messages (ticket_id, sender_type, sender_name, body)
    VALUES (t_rec.id, 'store', COALESCE(uname, 'Cửa hàng'), msg_body);
    UPDATE public.platform_support_tickets
       SET status = CASE WHEN status = 'waiting_user' THEN 'open' ELSE status END,
           updated_at = now()
     WHERE id = t_rec.id;
    RETURN jsonb_build_object('id', t_rec.id, 'status', 'open');
  END IF;
  RAISE EXCEPTION 'invalid_operation' USING ERRCODE = '22023';
END;
$$;
REVOKE ALL ON FUNCTION public.platform_store_tickets_rpc(text, uuid, jsonb) FROM PUBLIC;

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
  IF NOT public.platform_is_verified_admin() THEN
    RAISE EXCEPTION 'admin_forbidden' USING ERRCODE = '42501';
  END IF;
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
REVOKE ALL ON FUNCTION public.platform_admin_tickets_rpc(text, jsonb) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON public.platform_support_tickets, public.platform_support_messages FROM slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_store_tickets_rpc(text, uuid, jsonb) TO slink_app;
    GRANT EXECUTE ON FUNCTION public.platform_admin_tickets_rpc(text, jsonb) TO slink_app;
  END IF;
END $$;
