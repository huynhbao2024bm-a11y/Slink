ALTER TABLE lodging_rooms
  ADD COLUMN IF NOT EXISTS hourly_base_vnd bigint NOT NULL DEFAULT 0 CHECK (hourly_base_vnd >= 0),
  ADD COLUMN IF NOT EXISTS hourly_extra_vnd bigint NOT NULL DEFAULT 0 CHECK (hourly_extra_vnd >= 0),
  ADD COLUMN IF NOT EXISTS hourly_base_hours integer NOT NULL DEFAULT 2 CHECK (hourly_base_hours BETWEEN 1 AND 12);

ALTER TABLE lodging_reservations
  ALTER COLUMN room_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS requested_room_type text CHECK (requested_room_type IS NULL OR length(requested_room_type) BETWEEN 1 AND 80),
  ADD COLUMN IF NOT EXISTS stay_mode text NOT NULL DEFAULT 'nightly' CHECK (stay_mode IN ('nightly', 'hourly')),
  ADD COLUMN IF NOT EXISTS planned_hours integer NOT NULL DEFAULT 2 CHECK (planned_hours BETWEEN 1 AND 24),
  ADD COLUMN IF NOT EXISTS group_code text NOT NULL DEFAULT '' CHECK (length(group_code) <= 40),
  ADD COLUMN IF NOT EXISTS payer_name text NOT NULL DEFAULT '' CHECK (length(payer_name) <= 120);

ALTER TABLE lodging_reservations DROP CONSTRAINT IF EXISTS lodging_reservations_check;
ALTER TABLE lodging_reservations
  ADD CONSTRAINT lodging_reservations_dates_check
  CHECK ((stay_mode = 'hourly' AND departure >= arrival AND departure - arrival <= 2) OR (stay_mode = 'nightly' AND departure > arrival AND departure - arrival <= 90));

ALTER TABLE lodging_folio_entries
  ADD COLUMN IF NOT EXISTS payer_label text NOT NULL DEFAULT '' CHECK (length(payer_label) <= 80);

CREATE INDEX IF NOT EXISTS lodging_unassigned_type_idx ON lodging_reservations (store_id, requested_room_type, arrival, departure) WHERE room_id IS NULL;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'slink_app') THEN
    GRANT UPDATE (hourly_base_vnd, hourly_extra_vnd, hourly_base_hours) ON lodging_rooms TO slink_app;
    GRANT UPDATE (requested_room_type, stay_mode, planned_hours, group_code, payer_name) ON lodging_reservations TO slink_app;
  END IF;
END $$;
