CREATE TABLE public.platform_ai_samples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id),
  submitted_by uuid NOT NULL REFERENCES public.users(id),
  request_key uuid NOT NULL,
  consent_version text NOT NULL CHECK (consent_version = 'slink-ai-sample-v1'),
  task text NOT NULL CHECK (task IN ('ai-order','ai-invoice','ai-voice')),
  input jsonb,
  output jsonb,
  payload_digest text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected','withdrawn')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id,submitted_by,request_key),
  CHECK ((state IN ('pending','approved') AND input IS NOT NULL AND output IS NOT NULL)
    OR (state IN ('rejected','withdrawn') AND input IS NULL AND output IS NULL))
);
CREATE INDEX platform_ai_samples_store ON public.platform_ai_samples(store_id,created_at DESC,id);
CREATE INDEX platform_ai_samples_queue ON public.platform_ai_samples(created_at DESC,id);
CREATE INDEX platform_ai_samples_export ON public.platform_ai_samples(task,id) WHERE state='approved';
ALTER TABLE public.platform_ai_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_ai_samples FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.platform_ai_sample_owner(shop uuid, op text, data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id',true),'')::uuid;
  sample public.platform_ai_samples%ROWTYPE;
  available boolean;
  sample_key uuid := (data->>'key')::uuid;
  digest text;
  rows jsonb;
BEGIN
  PERFORM 1 FROM public.memberships m JOIN public.stores s ON s.id=m.store_id JOIN public.users u ON u.id=m.user_id
  WHERE m.store_id=shop AND m.user_id=actor AND m.status='active' AND m.role='owner'
    AND u.status='active' AND u.email_verified_at IS NOT NULL
    AND (s.status='active' OR op IN ('list','withdraw')) FOR SHARE OF m,s,u;
  IF NOT FOUND THEN RAISE EXCEPTION 'sample_owner_required' USING ERRCODE='42501'; END IF;
  IF op='authorize' THEN RETURN NULL; END IF;
  SELECT EXISTS(SELECT 1 FROM public.platform_config WHERE key='flags' AND value->>'trainingSamples'='true') INTO available;
  IF op='list' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC,r.id),'[]'::jsonb) INTO rows FROM (
      SELECT id,task,state,created_at FROM public.platform_ai_samples WHERE store_id=shop
      ORDER BY created_at DESC,id LIMIT 51 OFFSET greatest(0,least(100000,COALESCE((data->>'offset')::integer,0)))
    ) r;
    RETURN jsonb_build_object('accepting',available,'items',rows,'storeName',(SELECT name FROM public.stores WHERE id=shop));
  ELSIF op='submit' THEN
    IF data->>'consentVersion' IS DISTINCT FROM 'slink-ai-sample-v1' OR data->>'confirmed' IS DISTINCT FROM 'true'
      OR sample_key IS NULL OR NOT COALESCE(data->>'task' IN ('ai-order','ai-invoice','ai-voice'),false)
      OR jsonb_typeof(data->'input') IS DISTINCT FROM 'object' OR jsonb_typeof(data->'output') IS DISTINCT FROM 'object'
      OR octet_length((data->'input')::text)>440000 OR octet_length((data->'output')::text)>12000 THEN
      RAISE EXCEPTION 'sample_invalid' USING ERRCODE='22023';
    END IF;
    digest := encode(sha256(convert_to((data-'key')::text,'UTF8')),'hex');
    PERFORM pg_advisory_xact_lock(hashtextextended('platform-sample:'||shop::text,0));
    SELECT * INTO sample FROM public.platform_ai_samples WHERE store_id=shop AND submitted_by=actor AND request_key=sample_key;
    IF FOUND THEN
      IF sample.payload_digest<>digest THEN RAISE EXCEPTION 'sample_content_changed' USING ERRCODE='40001'; END IF;
    ELSE
      IF NOT available THEN RAISE EXCEPTION 'sample_collection_disabled' USING ERRCODE='42501'; END IF;
      IF (SELECT count(*) FROM public.platform_ai_samples WHERE store_id=shop AND created_at>=now()-interval '1 day')>=20 THEN
        RAISE EXCEPTION 'sample_daily_limit' USING ERRCODE='54000';
      END IF;
      INSERT INTO public.platform_ai_samples(store_id,submitted_by,request_key,consent_version,task,input,output,payload_digest)
      VALUES(shop,actor,sample_key,data->>'consentVersion',data->>'task',data->'input',data->'output',digest) RETURNING * INTO sample;
    END IF;
  ELSIF op='withdraw' THEN
    SELECT * INTO sample FROM public.platform_ai_samples WHERE id=(data->>'id')::uuid AND store_id=shop FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'sample_not_found' USING ERRCODE='P0002'; END IF;
    IF sample.state IN ('pending','approved') THEN
      UPDATE public.platform_ai_samples SET state='withdrawn',input=NULL,output=NULL,updated_at=now()
      WHERE id=sample.id RETURNING * INTO sample;
    END IF;
  ELSE RAISE EXCEPTION 'sample_invalid' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('id',sample.id,'state',sample.state);
END $$;
REVOKE ALL ON FUNCTION public.platform_ai_sample_owner(uuid,text,jsonb) FROM PUBLIC;

CREATE FUNCTION public.platform_ai_sample_review(sample_id uuid, desired text, expected text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  sample public.platform_ai_samples%ROWTYPE;
BEGIN
  IF desired NOT IN ('approved','rejected') OR desired IS NULL THEN
    RAISE EXCEPTION 'sample_invalid' USING ERRCODE='22023';
  END IF;
  SELECT * INTO sample FROM public.platform_ai_samples WHERE id=sample_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'sample_not_found' USING ERRCODE='P0002'; END IF;
  IF sample.state IS DISTINCT FROM expected OR sample.state NOT IN ('pending','approved')
      OR desired=sample.state THEN RAISE EXCEPTION 'sample_state_changed' USING ERRCODE='40001'; END IF;
  UPDATE public.platform_ai_samples SET state=desired,updated_at=now(),
    input=CASE WHEN desired='approved' THEN input END,output=CASE WHEN desired='approved' THEN output END WHERE id=sample.id;
  RETURN jsonb_build_object('id',sample.id,'task',sample.task,'from',sample.state,'state',desired);
END $$;
REVOKE ALL ON FUNCTION public.platform_ai_sample_review(uuid,text,text) FROM PUBLIC;

CREATE FUNCTION public.platform_ai_sample_export(actor uuid, task_key text, after_id uuid, why text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  samples jsonb;
  last_id uuid;
  sample_count integer;
BEGIN
  IF task_key NOT IN ('ai-order','ai-invoice','ai-voice') OR task_key IS NULL OR length(why)<3 OR length(why)>500 OR why IS NULL THEN
    RAISE EXCEPTION 'sample_invalid' USING ERRCODE='22023';
  END IF;
  WITH batch AS MATERIALIZED (
    SELECT id,input,output FROM public.platform_ai_samples
    WHERE task=task_key AND state='approved' AND (after_id IS NULL OR id>after_id)
    ORDER BY id LIMIT 13 FOR SHARE
  ), page AS (SELECT * FROM batch ORDER BY id LIMIT 12)
  SELECT COALESCE(jsonb_agg(to_jsonb(page) ORDER BY id),'[]'::jsonb),count(*),
    CASE WHEN (SELECT count(*) FROM batch)>12 THEN (array_agg(id ORDER BY id DESC))[1] END
    INTO samples,sample_count,last_id FROM page;
  INSERT INTO public.platform_admin_events(actor_id,action,reason,after_value)
  VALUES(actor,'ai-sample-export','Xuất mẫu huấn luyện: '||why,
    jsonb_build_object('task',task_key,'count',sample_count,'sampleIds',COALESCE((SELECT jsonb_agg(r->'id') FROM jsonb_array_elements(samples) r),'[]'::jsonb)));
  RETURN jsonb_build_object('samples',samples,'next',last_id);
END $$;
REVOKE ALL ON FUNCTION public.platform_ai_sample_export(uuid,text,uuid,text) FROM PUBLIC;
