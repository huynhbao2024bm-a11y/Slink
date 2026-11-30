CREATE TABLE public.platform_privacy_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id),
  store_id uuid REFERENCES public.stores(id),
  request_key uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('access','erase-account','erase-store')),
  state text NOT NULL DEFAULT 'received' CHECK (state IN ('received','reviewing','awaiting-user','approved','fulfilled','declined','cancelled')),
  subject_note text NOT NULL DEFAULT '' CHECK (length(subject_note)<=500),
  public_reply text CHECK (length(public_reply)<=1000),
  evidence_ref text CHECK (length(evidence_ref)<=120),
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,request_key),
  CHECK ((kind='erase-store') = (store_id IS NOT NULL))
);
CREATE UNIQUE INDEX platform_privacy_requests_single_open
  ON public.platform_privacy_requests(user_id,kind,COALESCE(store_id,'00000000-0000-0000-0000-000000000000'::uuid))
  WHERE state IN ('received','reviewing','awaiting-user','approved');
CREATE INDEX platform_privacy_requests_queue ON public.platform_privacy_requests(state,created_at,id);
ALTER TABLE public.platform_privacy_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_privacy_requests FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.platform_privacy_subject(op text, payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.user_id',true),'')::uuid;
  requested_kind text := payload->>'kind';
  shop uuid := (payload->>'storeId')::uuid;
  request_id uuid := (payload->>'requestId')::uuid;
  key uuid := (payload->>'key')::uuid;
  note text := trim(COALESCE(payload->>'note',''));
  item public.platform_privacy_requests%ROWTYPE;
  value jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=actor AND status='active' AND email_verified_at IS NOT NULL) THEN
    RAISE EXCEPTION 'privacy_verified_required' USING ERRCODE='42501';
  END IF;
  IF op='list' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(rows)),'[]'::jsonb) INTO value FROM (
      SELECT r.id,r.kind,r.state,r.revision,r.public_reply,r.created_at,r.updated_at,s.name AS store_name
      FROM public.platform_privacy_requests r LEFT JOIN public.stores s ON s.id=r.store_id
      WHERE r.user_id=actor ORDER BY r.created_at DESC,r.id LIMIT 50
    ) rows;
    RETURN value;
  ELSIF op='profile-export' THEN
    SELECT * INTO item FROM public.platform_privacy_requests
    WHERE id=request_id AND user_id=actor AND kind='access' AND state IN ('approved','fulfilled');
    IF NOT FOUND THEN RAISE EXCEPTION 'privacy_not_found' USING ERRCODE='P0002'; END IF;
    RETURN jsonb_build_object('scope','slink-account-profile','requestId',item.id,'exportedAt',now(),
      'account',(SELECT jsonb_build_object('id',u.id,'email',u.email,'name',u.display_name,
        'createdAt',u.created_at,'emailVerifiedAt',u.email_verified_at) FROM public.users u WHERE u.id=actor),
      'memberships', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('storeId',m.store_id,'storeName',s.name,'role',m.role,'state',m.status,'joinedAt',m.joined_at)
          ORDER BY s.name,m.store_id)
        FROM public.memberships m JOIN public.stores s ON s.id=m.store_id WHERE m.user_id=actor
      ),'[]'::jsonb));
  ELSIF op='submit' THEN
    IF requested_kind IS NULL OR requested_kind NOT IN ('access','erase-account','erase-store')
      OR key IS NULL OR (requested_kind='erase-store')<>(shop IS NOT NULL) OR length(note)>500 THEN
      RAISE EXCEPTION 'privacy_invalid_request' USING ERRCODE='22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('privacy-subject:'||actor::text,0));
    SELECT * INTO item FROM public.platform_privacy_requests WHERE user_id=actor AND request_key=key;
    IF FOUND THEN
      IF (item.kind,item.store_id,item.subject_note) IS DISTINCT FROM (requested_kind,shop,note) THEN
        RAISE EXCEPTION 'privacy_request_changed' USING ERRCODE='40001';
      END IF;
    ELSE
      IF shop IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.memberships WHERE user_id=actor AND store_id=shop AND role='owner' AND status='active'
      ) THEN RAISE EXCEPTION 'privacy_owner_required' USING ERRCODE='42501'; END IF;
      INSERT INTO public.platform_privacy_requests(user_id,store_id,request_key,kind,subject_note) VALUES(actor,shop,key,requested_kind,note)
        RETURNING * INTO item;
    END IF;
  ELSIF op IN ('cancel','respond') THEN
    SELECT * INTO item FROM public.platform_privacy_requests WHERE id=request_id AND user_id=actor FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'privacy_not_found' USING ERRCODE='P0002'; END IF;
    IF item.revision IS DISTINCT FROM (payload->>'revision')::integer THEN
      RAISE EXCEPTION 'privacy_request_changed' USING ERRCODE='40001';
    END IF;
    IF op='cancel' AND item.state IN ('received','reviewing','awaiting-user') THEN
      UPDATE public.platform_privacy_requests SET state='cancelled',revision=revision+1,updated_at=now()
        WHERE id=item.id RETURNING * INTO item;
    ELSIF op='respond' AND item.state='awaiting-user' AND length(note) BETWEEN 1 AND 500 THEN
      UPDATE public.platform_privacy_requests SET state='received',subject_note=note,revision=revision+1,updated_at=now()
        WHERE id=item.id RETURNING * INTO item;
    ELSE RAISE EXCEPTION 'privacy_invalid_transition' USING ERRCODE='40001';
    END IF;
  ELSE RAISE EXCEPTION 'privacy_invalid_request' USING ERRCODE='22023';
  END IF;
  RETURN jsonb_build_object('id',item.id,'kind',item.kind,'state',item.state,'revision',item.revision);
END $$;
REVOKE ALL ON FUNCTION public.platform_privacy_subject(text,jsonb) FROM PUBLIC;

CREATE FUNCTION public.platform_privacy_review(request_id uuid, payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  item public.platform_privacy_requests%ROWTYPE;
  desired text := payload->>'status';
  response text := trim(COALESCE(payload->>'reply',''));
  proof text := trim(COALESCE(payload->>'evidenceRef',''));
  prior text;
BEGIN
  SELECT * INTO item FROM public.platform_privacy_requests WHERE id=request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'privacy_not_found' USING ERRCODE='P0002'; END IF;
  IF item.revision IS DISTINCT FROM (payload->>'revision')::integer THEN
    RAISE EXCEPTION 'privacy_request_changed' USING ERRCODE='40001';
  END IF;
  IF NOT COALESCE(
       (item.state='received' AND desired='reviewing') OR
       (item.state='reviewing' AND desired IN ('awaiting-user','approved','declined')) OR
       (item.state='approved' AND desired IN ('fulfilled','reviewing')),false
     ) THEN RAISE EXCEPTION 'privacy_invalid_transition' USING ERRCODE='40001'; END IF;
  IF item.store_id IS NOT NULL AND desired IN ('approved','fulfilled') THEN
    PERFORM 1 FROM public.memberships WHERE user_id=item.user_id AND store_id=item.store_id AND role='owner' AND status='active' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'privacy_owner_required' USING ERRCODE='42501'; END IF;
  END IF;
  IF length(response)>1000 OR (desired IN ('awaiting-user','declined','fulfilled') AND length(response)<3)
    OR (desired='fulfilled' AND proof !~ '^[A-Za-z0-9_./-]{3,120}$') THEN
    RAISE EXCEPTION 'privacy_evidence_required' USING ERRCODE='22023';
  END IF;
  prior := item.state;
  UPDATE public.platform_privacy_requests SET state=desired, public_reply=NULLIF(response,''),
    evidence_ref=CASE WHEN desired='fulfilled' THEN proof ELSE NULL END,
    revision=revision+1,updated_at=now()
    WHERE id=item.id RETURNING * INTO item;
  RETURN jsonb_build_object('id',item.id,'from',prior,'state',item.state,'revision',item.revision,'evidenceRef',item.evidence_ref);
END $$;
REVOKE ALL ON FUNCTION public.platform_privacy_review(uuid,jsonb) FROM PUBLIC;
