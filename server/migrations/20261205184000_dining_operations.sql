CREATE TABLE dining_tables (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id uuid NOT NULL REFERENCES stores(id),
 area text NOT NULL CHECK(length(area) BETWEEN 1 AND 80),
 label text NOT NULL CHECK(length(label) BETWEEN 1 AND 40),
 capacity int NOT NULL CHECK(capacity BETWEEN 1 AND 100),
 UNIQUE(store_id,id), UNIQUE(store_id,area,label)
);
CREATE TABLE dining_services (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id uuid NOT NULL,
 table_id uuid NOT NULL,
 party_size int NOT NULL CHECK(party_size BETWEEN 1 AND 100),
 state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','closed','cancelled')),
 order_id uuid,
 opened_at timestamptz NOT NULL DEFAULT now(),
 closed_at timestamptz,
 UNIQUE(store_id,id), UNIQUE(store_id,order_id),
 FOREIGN KEY(store_id,table_id) REFERENCES dining_tables(store_id,id),
 FOREIGN KEY(store_id,order_id) REFERENCES orders(store_id,id),
 CHECK((state='open' AND order_id IS NULL AND closed_at IS NULL)
    OR (state='closed' AND order_id IS NOT NULL AND closed_at IS NOT NULL)
    OR (state='cancelled' AND order_id IS NULL AND closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX dining_one_open_per_table ON dining_services(store_id,table_id) WHERE state='open';
CREATE INDEX dining_services_recent ON dining_services(store_id,opened_at DESC);
CREATE TABLE dining_service_lines (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id uuid NOT NULL,
 service_id uuid NOT NULL,
 product_id uuid NOT NULL,
 submission_id uuid NOT NULL,
 item_name text NOT NULL,
 quantity int NOT NULL CHECK(quantity BETWEEN 1 AND 999),
 unit_vnd bigint NOT NULL CHECK(unit_vnd >= 0),
 station text NOT NULL CHECK(station IN ('bar','kitchen')),
 note text NOT NULL DEFAULT '' CHECK(length(note)<=240),
 state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','sent','preparing','ready','served','cancelled')),
 cancel_reason text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(store_id,submission_id),
 FOREIGN KEY(store_id,service_id) REFERENCES dining_services(store_id,id),
 FOREIGN KEY(store_id,product_id) REFERENCES products(store_id,id)
);
CREATE INDEX dining_lines_service ON dining_service_lines(store_id,service_id,created_at);
DO $$
DECLARE tab text;
BEGIN
 FOREACH tab IN ARRAY ARRAY['dining_tables','dining_services','dining_service_lines'] LOOP
   EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
   EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
   EXECUTE format('CREATE POLICY tenant_scope ON %I USING (store_id=(SELECT NULLIF(current_setting(''app.store_id'',true),'''')::uuid)) WITH CHECK (store_id=(SELECT NULLIF(current_setting(''app.store_id'',true),'''')::uuid))',tab);
 END LOOP;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='slink_app') THEN
   REVOKE ALL ON dining_tables,dining_services,dining_service_lines FROM slink_app;
   GRANT SELECT,INSERT ON dining_tables,dining_services,dining_service_lines TO slink_app;
   GRANT UPDATE (table_id,state,order_id,closed_at) ON dining_services TO slink_app;
   GRANT UPDATE (state,cancel_reason) ON dining_service_lines TO slink_app;
 END IF;
END $$;
