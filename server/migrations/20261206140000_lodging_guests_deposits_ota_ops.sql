ALTER TABLE lodging_reservations
  ADD COLUMN IF NOT EXISTS hold_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS deposit_vnd bigint NOT NULL DEFAULT 0 CHECK (deposit_vnd >= 0),
  ADD COLUMN IF NOT EXISTS card_auth_vnd bigint NOT NULL DEFAULT 0 CHECK (card_auth_vnd >= 0),
  ADD COLUMN IF NOT EXISTS card_auth_ref text NOT NULL DEFAULT '' CHECK (length(card_auth_ref) <= 80),
  ADD COLUMN IF NOT EXISTS rate_plan_code text NOT NULL DEFAULT '' CHECK (length(rate_plan_code) <= 40),
  ADD COLUMN IF NOT EXISTS channel_source text NOT NULL DEFAULT 'direct' CHECK (length(channel_source) <= 40),
  ADD COLUMN IF NOT EXISTS commission_bps int NOT NULL DEFAULT 0 CHECK (commission_bps BETWEEN 0 AND 10000),
  ADD COLUMN IF NOT EXISTS checkout_debt_vnd bigint NOT NULL DEFAULT 0 CHECK (checkout_debt_vnd >= 0);

ALTER TABLE lodging_rooms
  ADD COLUMN IF NOT EXISTS assigned_housekeeper text NOT NULL DEFAULT '' CHECK (length(assigned_housekeeper) <= 80);

CREATE TABLE IF NOT EXISTS lodging_guests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL,
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 100),
  id_number text NOT NULL DEFAULT '' CHECK (length(id_number) <= 40),
  nationality text NOT NULL DEFAULT 'VN' CHECK (length(nationality) <= 40),
  phone text NOT NULL DEFAULT '' CHECK (length(phone) <= 30),
  permanent_address text NOT NULL DEFAULT '' CHECK (length(permanent_address) <= 200),
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, reservation_id) REFERENCES lodging_reservations(store_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS lodging_rate_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (length(code) BETWEEN 1 AND 40),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  room_type text NOT NULL CHECK (length(room_type) BETWEEN 1 AND 80),
  nightly_vnd bigint NOT NULL CHECK (nightly_vnd >= 0),
  cancellation_policy text NOT NULL DEFAULT 'flexible' CHECK (length(cancellation_policy) <= 160),
  breakfast_included boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, code)
);

CREATE TABLE IF NOT EXISTS lodging_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  room_id uuid REFERENCES lodging_rooms(id) ON DELETE SET NULL,
  ticket_kind text NOT NULL CHECK (ticket_kind IN ('maintenance', 'lost_found')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'returned')),
  assigned_to text NOT NULL DEFAULT '' CHECK (length(assigned_to) <= 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['lodging_guests', 'lodging_rate_plans', 'lodging_tickets'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid)) WITH CHECK (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid))', tab);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON lodging_guests, lodging_rate_plans, lodging_tickets FROM slink_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON lodging_guests, lodging_rate_plans, lodging_tickets TO slink_app;
    GRANT UPDATE (hold_expires_at, deposit_vnd, card_auth_vnd, card_auth_ref, rate_plan_code, channel_source, commission_bps, checkout_debt_vnd) ON lodging_reservations TO slink_app;
    GRANT UPDATE (assigned_housekeeper) ON lodging_rooms TO slink_app;
  END IF;
END $$;
