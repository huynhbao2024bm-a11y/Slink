-- SIK persistent chat threads & messages with strict store + user RLS isolation.

CREATE TABLE IF NOT EXISTS public.sik_chat_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'Cuộc trò chuyện mới' CHECK (length(trim(title)) BETWEEN 1 AND 120),
  message_count integer NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  last_message_preview text NOT NULL DEFAULT '' CHECK (length(last_message_preview) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sik_chat_threads_store_user_updated_idx
  ON public.sik_chat_threads (store_id, user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.sik_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES public.sik_chat_threads(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL CHECK (length(content) <= 8000),
  model_used text NOT NULL DEFAULT '' CHECK (length(model_used) <= 80),
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sik_chat_messages_thread_created_idx
  ON public.sik_chat_messages (thread_id, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS sik_chat_messages_store_user_idx
  ON public.sik_chat_messages (store_id, user_id, created_at DESC);

ALTER TABLE public.sik_chat_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sik_chat_threads FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_user_scope ON public.sik_chat_threads;
CREATE POLICY tenant_user_scope ON public.sik_chat_threads
  USING (
    store_id = (SELECT NULLIF(current_setting('app.store_id', true), '')::uuid)
    AND user_id = (SELECT NULLIF(current_setting('app.user_id', true), '')::uuid)
  )
  WITH CHECK (
    store_id = (SELECT NULLIF(current_setting('app.store_id', true), '')::uuid)
    AND user_id = (SELECT NULLIF(current_setting('app.user_id', true), '')::uuid)
  );

ALTER TABLE public.sik_chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sik_chat_messages FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_user_scope ON public.sik_chat_messages;
CREATE POLICY tenant_user_scope ON public.sik_chat_messages
  USING (
    store_id = (SELECT NULLIF(current_setting('app.store_id', true), '')::uuid)
    AND user_id = (SELECT NULLIF(current_setting('app.user_id', true), '')::uuid)
  )
  WITH CHECK (
    store_id = (SELECT NULLIF(current_setting('app.store_id', true), '')::uuid)
    AND user_id = (SELECT NULLIF(current_setting('app.user_id', true), '')::uuid)
  );

REVOKE ALL ON public.sik_chat_threads, public.sik_chat_messages FROM PUBLIC;

DO $$
DECLARE api_role text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON public.sik_chat_threads, public.sik_chat_messages FROM slink_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.sik_chat_threads TO slink_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.sik_chat_messages TO slink_app;
  END IF;
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON public.sik_chat_threads, public.sik_chat_messages FROM %I', api_role);
  END LOOP;
END $$;
