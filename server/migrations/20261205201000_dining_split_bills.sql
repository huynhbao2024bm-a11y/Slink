ALTER TABLE dining_services
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK(version>0),
  ADD COLUMN merged_into_id uuid,
  ADD CONSTRAINT dining_merge_destination_fk FOREIGN KEY(store_id,merged_into_id) REFERENCES dining_services(store_id,id),
  ADD CONSTRAINT dining_merged_is_closed_source CHECK(merged_into_id IS NULL OR (merged_into_id<>id AND state='cancelled'));

ALTER TABLE dining_service_lines
  ADD COLUMN paid_quantity integer NOT NULL DEFAULT 0 CHECK(paid_quantity>=0 AND paid_quantity<=quantity),
  ADD COLUMN original_service_id uuid,
  ADD CONSTRAINT dining_line_store_id_unique UNIQUE(store_id,id),
  ADD CONSTRAINT dining_line_origin_fk FOREIGN KEY(store_id,original_service_id) REFERENCES dining_services(store_id,id),
  ADD CONSTRAINT dining_paid_line_stays_served CHECK(paid_quantity=0 OR state='served');

CREATE TABLE dining_settlements (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id uuid NOT NULL,
 service_id uuid NOT NULL,
 order_id uuid NOT NULL,
 settled_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(store_id,id),
 UNIQUE(store_id,order_id),
 FOREIGN KEY(store_id,service_id) REFERENCES dining_services(store_id,id),
 FOREIGN KEY(store_id,order_id) REFERENCES orders(store_id,id)
);
CREATE INDEX dining_settlements_store_recent ON dining_settlements(store_id,settled_at DESC,id);
CREATE INDEX dining_settlements_store_service ON dining_settlements(store_id,service_id);
CREATE TABLE dining_settlement_lines (
 store_id uuid NOT NULL,
 settlement_id uuid NOT NULL,
 service_line_id uuid NOT NULL,
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 999),
 PRIMARY KEY(store_id,settlement_id,service_line_id),
 FOREIGN KEY(store_id,settlement_id) REFERENCES dining_settlements(store_id,id),
 FOREIGN KEY(store_id,service_line_id) REFERENCES dining_service_lines(store_id,id)
);

CREATE TRIGGER dining_settlements_append_only BEFORE UPDATE OR DELETE ON dining_settlements
  FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();
CREATE TRIGGER dining_settlement_lines_append_only BEFORE UPDATE OR DELETE ON dining_settlement_lines
  FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();
DO $$
DECLARE tab text;
BEGIN
 FOREACH tab IN ARRAY ARRAY['dining_settlements','dining_settlement_lines'] LOOP
   EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
   EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
   EXECUTE format('CREATE POLICY tenant_scope ON %I USING (store_id=(SELECT NULLIF(current_setting(''app.store_id'',true),'''')::uuid)) WITH CHECK (store_id=(SELECT NULLIF(current_setting(''app.store_id'',true),'''')::uuid))',tab);
 END LOOP;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='slink_app') THEN
   REVOKE ALL ON dining_settlements,dining_settlement_lines FROM slink_app;
   GRANT SELECT,INSERT ON dining_settlements,dining_settlement_lines TO slink_app;
   GRANT UPDATE(version,party_size,merged_into_id) ON dining_services TO slink_app;
   GRANT UPDATE(service_id,original_service_id,paid_quantity) ON dining_service_lines TO slink_app;
 END IF;
END $$;
