CREATE TABLE lodging_housekeeping_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id uuid NOT NULL,
 room_id uuid NOT NULL,
 source text NOT NULL CHECK(source IN ('checkout','move_out','manual')),
 state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','assigned','awaiting_check','verified')),
 assignee_id uuid,
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz,
 completed_by uuid,
 inspected_at timestamptz,
 inspected_by uuid,
 last_note text NOT NULL DEFAULT '' CHECK(length(last_note)<=240),
 FOREIGN KEY(store_id,room_id) REFERENCES lodging_rooms(store_id,id) ON DELETE CASCADE,
 CHECK ((state='open')=(assignee_id IS NULL)),
 CHECK ((state IN ('awaiting_check','verified'))=(completed_at IS NOT NULL AND completed_by IS NOT NULL)),
 CHECK ((state='verified')=(inspected_at IS NOT NULL AND inspected_by IS NOT NULL))
);
CREATE UNIQUE INDEX lodging_cleaning_one_open_per_room
 ON lodging_housekeeping_jobs(store_id,room_id) WHERE state<>'verified';
CREATE INDEX lodging_cleaning_team_queue ON lodging_housekeeping_jobs(store_id,assignee_id,state,created_at);
ALTER TABLE lodging_housekeeping_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE lodging_housekeeping_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_housekeeping ON lodging_housekeeping_jobs
 USING(store_id=(SELECT NULLIF(current_setting('app.store_id',true),'')::uuid)
   AND (assignee_id=(SELECT NULLIF(current_setting('app.user_id',true),'')::uuid) OR EXISTS(
     SELECT 1 FROM memberships AS member
     WHERE member.store_id=lodging_housekeeping_jobs.store_id
       AND member.user_id=(SELECT NULLIF(current_setting('app.user_id',true),'')::uuid)
       AND member.status='active' AND member.role IN ('owner','manager'))))
 WITH CHECK(store_id=(SELECT NULLIF(current_setting('app.store_id',true),'')::uuid)
   AND (assignee_id=(SELECT NULLIF(current_setting('app.user_id',true),'')::uuid) OR EXISTS(
     SELECT 1 FROM memberships AS member
     WHERE member.store_id=lodging_housekeeping_jobs.store_id
       AND member.user_id=(SELECT NULLIF(current_setting('app.user_id',true),'')::uuid)
       AND member.status='active' AND member.role IN ('owner','manager'))));
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='slink_app') THEN
    REVOKE ALL ON lodging_housekeeping_jobs FROM slink_app;
    GRANT SELECT,INSERT ON lodging_housekeeping_jobs TO slink_app;
    GRANT UPDATE(state,assignee_id,version,completed_at,completed_by,inspected_at,inspected_by,last_note) ON lodging_housekeeping_jobs TO slink_app;
  END IF;
END $$;
