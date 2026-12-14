-- SIK AI Workspace v2: expand pending action types + batch groups, and add
-- declarative 0-cost automations & scheduled execution audit trail.

ALTER TABLE public.sik_pending_actions
  ADD COLUMN IF NOT EXISTS batch_group_id uuid;

CREATE INDEX IF NOT EXISTS sik_pending_actions_batch_idx
  ON public.sik_pending_actions (store_id, batch_group_id, created_at DESC)
  WHERE batch_group_id IS NOT NULL;

ALTER TABLE public.sik_pending_actions
  DROP CONSTRAINT IF EXISTS sik_pending_actions_action_type_check;

ALTER TABLE public.sik_pending_actions
  ADD CONSTRAINT sik_pending_actions_action_type_check
  CHECK (action_type IN (
    'receive_stock',
    'record_expense',
    'update_price',
    'transfer_stock',
    'update_threshold',
    'update_category',
    'create_purchase_order'
  ));

CREATE TABLE IF NOT EXISTS public.sik_automations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 100),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  trigger_type text NOT NULL CHECK (trigger_type IN ('manual', 'daily', 'weekly', 'low_stock')),
  schedule_time text CHECK (schedule_time IS NULL OR schedule_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  schedule_day_of_week smallint CHECK (schedule_day_of_week IS NULL OR schedule_day_of_week BETWEEN 0 AND 6),
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  auto_execute boolean NOT NULL DEFAULT false,
  max_auto_vnd bigint NOT NULL DEFAULT 0 CHECK (max_auto_vnd >= 0 AND max_auto_vnd <= 50000000),
  max_auto_qty numeric(14,3) NOT NULL DEFAULT 0 CHECK (max_auto_qty >= 0 AND max_auto_qty <= 1000),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
  run_count integer NOT NULL DEFAULT 0 CHECK (run_count >= 0),
  last_run_at timestamptz,
  last_run_summary text NOT NULL DEFAULT '' CHECK (length(last_run_summary) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sik_automations_store_status_idx
  ON public.sik_automations (store_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.sik_automation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  automation_id uuid NOT NULL REFERENCES public.sik_automations(id) ON DELETE CASCADE,
  triggered_by text NOT NULL CHECK (triggered_by IN ('manual', 'schedule', 'chat')),
  actor_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  outcome text NOT NULL CHECK (outcome IN ('ok', 'queued_approval', 'partial', 'error')),
  summary text NOT NULL DEFAULT '' CHECK (length(summary) <= 500),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  executed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sik_automation_runs_store_idx
  ON public.sik_automation_runs (store_id, automation_id, executed_at DESC);

ALTER TABLE public.sik_automations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sik_automations FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_scope ON public.sik_automations;
CREATE POLICY tenant_scope ON public.sik_automations
  USING (store_id = (SELECT NULLIF(current_setting('app.store_id', true), '')::uuid))
  WITH CHECK (store_id = (SELECT NULLIF(current_setting('app.store_id', true), '')::uuid));

ALTER TABLE public.sik_automation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sik_automation_runs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_scope ON public.sik_automation_runs;
CREATE POLICY tenant_scope ON public.sik_automation_runs
  USING (store_id = (SELECT NULLIF(current_setting('app.store_id', true), '')::uuid))
  WITH CHECK (store_id = (SELECT NULLIF(current_setting('app.store_id', true), '')::uuid));

REVOKE ALL ON public.sik_automations, public.sik_automation_runs FROM PUBLIC;

DO $$
DECLARE api_role text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON public.sik_automations, public.sik_automation_runs FROM slink_app;
    GRANT SELECT, INSERT, UPDATE ON public.sik_automations TO slink_app;
    GRANT SELECT, INSERT ON public.sik_automation_runs TO slink_app;
  END IF;
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON public.sik_automations, public.sik_automation_runs FROM %I', api_role);
  END LOOP;
END $$;
