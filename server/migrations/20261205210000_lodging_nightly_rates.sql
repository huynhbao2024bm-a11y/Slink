CREATE TABLE lodging_rate_dates (
 store_id uuid NOT NULL,
 room_id uuid NOT NULL,
 business_day date NOT NULL,
 amount_vnd bigint NOT NULL CHECK(amount_vnd BETWEEN 0 AND 999999999999),
 PRIMARY KEY(store_id,room_id,business_day),
 FOREIGN KEY(store_id,room_id) REFERENCES lodging_rooms(store_id,id) ON DELETE CASCADE
);
ALTER TABLE lodging_rate_dates ENABLE ROW LEVEL SECURITY;
ALTER TABLE lodging_rate_dates FORCE ROW LEVEL SECURITY;
CREATE POLICY lodging_rate_tenant ON lodging_rate_dates
 USING(store_id=(SELECT NULLIF(current_setting('app.store_id',true),'')::uuid))
 WITH CHECK(store_id=(SELECT NULLIF(current_setting('app.store_id',true),'')::uuid));
ALTER TABLE lodging_reservations ADD COLUMN nightly_prices jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(nightly_prices)='object');
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='slink_app') THEN
    REVOKE ALL ON lodging_rate_dates FROM slink_app;
    GRANT SELECT,INSERT,DELETE ON lodging_rate_dates TO slink_app;
    GRANT UPDATE(amount_vnd) ON lodging_rate_dates TO slink_app;
    GRANT UPDATE(nightly_prices) ON lodging_reservations TO slink_app;
  END IF;
END $$;
