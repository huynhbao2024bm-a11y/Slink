ALTER TABLE dining_service_lines ADD COLUMN remake_count integer NOT NULL DEFAULT 0 CHECK(remake_count>=0);
CREATE INDEX audit_dining_line_remedies_recent_idx
  ON audit_events (store_id,occurred_at DESC,id DESC) WHERE action='dining.line_remedy';
DO $$
BEGIN
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='slink_app') THEN
    GRANT UPDATE(remake_count) ON dining_service_lines TO slink_app;
  END IF;
END $$;
