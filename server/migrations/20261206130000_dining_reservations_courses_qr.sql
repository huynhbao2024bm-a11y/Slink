ALTER TABLE dining_services
  ADD COLUMN IF NOT EXISTS queue_number int,
  ADD COLUMN IF NOT EXISTS service_fee_vnd bigint NOT NULL DEFAULT 0 CHECK (service_fee_vnd >= 0),
  ADD COLUMN IF NOT EXISTS packaging_fee_vnd bigint NOT NULL DEFAULT 0 CHECK (packaging_fee_vnd >= 0),
  ADD COLUMN IF NOT EXISTS qr_token text;

CREATE UNIQUE INDEX IF NOT EXISTS dining_services_qr_token_uidx
  ON dining_services (store_id, qr_token)
  WHERE qr_token IS NOT NULL;

ALTER TABLE dining_service_lines
  ADD COLUMN IF NOT EXISTS allergy_note text NOT NULL DEFAULT '' CHECK (length(allergy_note) <= 160),
  ADD COLUMN IF NOT EXISTS course_name text NOT NULL DEFAULT 'main' CHECK (course_name IN ('starter', 'main', 'dessert', 'drink')),
  ADD COLUMN IF NOT EXISTS weight_grams int CHECK (weight_grams IS NULL OR weight_grams > 0);

CREATE TABLE IF NOT EXISTS dining_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  table_id uuid REFERENCES dining_tables(id) ON DELETE SET NULL,
  customer_name text NOT NULL CHECK (length(customer_name) BETWEEN 1 AND 80),
  customer_phone text NOT NULL DEFAULT '' CHECK (length(customer_phone) <= 30),
  party_size int NOT NULL CHECK (party_size BETWEEN 1 AND 100),
  reserved_for timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'waitlist', 'seated', 'cancelled', 'no_show')),
  deposit_vnd bigint NOT NULL DEFAULT 0 CHECK (deposit_vnd >= 0),
  deposit_method text NOT NULL DEFAULT 'cash' CHECK (deposit_method IN ('cash', 'bank_transfer')),
  deposit_applied boolean NOT NULL DEFAULT false,
  service_id uuid REFERENCES dining_services(id) ON DELETE SET NULL,
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 240),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS dining_reservations_store_time_idx
  ON dining_reservations (store_id, reserved_for DESC);

CREATE TABLE IF NOT EXISTS dining_menu_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  label text NOT NULL DEFAULT '' CHECK (length(label) <= 60),
  start_minute int NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  end_minute int NOT NULL CHECK (end_minute BETWEEN 1 AND 1440 AND end_minute > start_minute),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, product_id) REFERENCES products(store_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS dining_prep_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  batch_code text NOT NULL CHECK (length(batch_code) BETWEEN 1 AND 40),
  yield_milli bigint NOT NULL CHECK (yield_milli > 0),
  consumed_milli bigint NOT NULL DEFAULT 0 CHECK (consumed_milli >= 0 AND consumed_milli <= yield_milli),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, product_id) REFERENCES products(store_id, id) ON DELETE CASCADE,
  UNIQUE (store_id, batch_code)
);

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['dining_reservations', 'dining_menu_schedules', 'dining_prep_batches'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid)) WITH CHECK (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid))', tab);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON dining_reservations, dining_menu_schedules, dining_prep_batches FROM slink_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON dining_reservations, dining_menu_schedules, dining_prep_batches TO slink_app;
    GRANT UPDATE (queue_number, service_fee_vnd, packaging_fee_vnd, qr_token) ON dining_services TO slink_app;
    GRANT UPDATE (allergy_note, course_name, weight_grams) ON dining_service_lines TO slink_app;
  END IF;
END $$;
