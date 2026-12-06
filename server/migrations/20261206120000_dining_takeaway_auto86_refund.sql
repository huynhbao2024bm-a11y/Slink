ALTER TABLE dining_services
  ALTER COLUMN table_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS service_kind text NOT NULL DEFAULT 'dine_in' CHECK (service_kind IN ('dine_in', 'takeaway')),
  ADD COLUMN IF NOT EXISTS counter_label text NOT NULL DEFAULT '' CHECK (length(counter_label) <= 40);

ALTER TABLE dining_service_lines
  ADD COLUMN IF NOT EXISTS seat_label text NOT NULL DEFAULT '' CHECK (length(seat_label) <= 30),
  ADD COLUMN IF NOT EXISTS refunded_quantity int NOT NULL DEFAULT 0 CHECK (refunded_quantity >= 0);

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS dining_unavailable boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'slink_app') THEN
    GRANT UPDATE (seat_label, refunded_quantity) ON dining_service_lines TO slink_app;
    GRANT UPDATE (dining_unavailable) ON products TO slink_app;
  END IF;
END $$;
