CREATE TABLE lodging_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  room_code text NOT NULL CHECK (length(room_code) BETWEEN 1 AND 24),
  room_type text NOT NULL CHECK (length(room_type) BETWEEN 1 AND 80),
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 50),
  nightly_vnd bigint NOT NULL CHECK (nightly_vnd BETWEEN 0 AND 999999999999),
  condition text NOT NULL DEFAULT 'clean' CHECK (condition IN ('clean','dirty','out_of_service')),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (store_id,id),
  UNIQUE (store_id,room_code)
);

CREATE TABLE lodging_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  room_id uuid NOT NULL,
  submission_id uuid NOT NULL,
  guest_name text NOT NULL CHECK (length(guest_name) BETWEEN 1 AND 120),
  guest_count integer NOT NULL CHECK (guest_count BETWEEN 1 AND 50),
  arrival date NOT NULL,
  departure date NOT NULL CHECK (departure > arrival AND departure - arrival <= 90),
  nightly_vnd bigint NOT NULL CHECK (nightly_vnd BETWEEN 0 AND 999999999999),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','in_house','departed','cancelled','no_show')),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 240),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id,id,room_id),
  UNIQUE (store_id,submission_id),
  FOREIGN KEY (store_id,room_id) REFERENCES lodging_rooms(store_id,id)
);

CREATE TABLE lodging_room_nights (
  store_id uuid NOT NULL,
  room_id uuid NOT NULL,
  night date NOT NULL,
  reservation_id uuid NOT NULL,
  PRIMARY KEY (store_id,room_id,night),
  FOREIGN KEY (store_id,reservation_id,room_id) REFERENCES lodging_reservations(store_id,id,room_id)
);
CREATE INDEX lodging_bookings_period_idx ON lodging_reservations(store_id,arrival,departure);
CREATE INDEX lodging_night_reservation_idx ON lodging_room_nights(store_id,reservation_id);

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['lodging_rooms','lodging_reservations','lodging_room_nights'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid)) WITH CHECK (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid))',tab);
  END LOOP;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON lodging_rooms,lodging_reservations,lodging_room_nights FROM slink_app;
    GRANT SELECT,INSERT ON lodging_rooms,lodging_reservations,lodging_room_nights TO slink_app;
    GRANT UPDATE (condition,version) ON lodging_rooms TO slink_app;
    GRANT UPDATE (room_id,guest_name,guest_count,arrival,departure,nightly_vnd,status,reason,version) ON lodging_reservations TO slink_app;
    GRANT DELETE ON lodging_room_nights TO slink_app;
  END IF;
END $$;
