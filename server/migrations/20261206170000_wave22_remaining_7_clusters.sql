CREATE TABLE IF NOT EXISTS retail_holds_alterations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  customer_id uuid,
  warehouse_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity int NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  hold_kind text NOT NULL CHECK (hold_kind IN ('hold', 'alteration')),
  deposit_vnd bigint NOT NULL DEFAULT 0 CHECK (deposit_vnd >= 0),
  deposit_method text NOT NULL DEFAULT 'cash' CHECK (deposit_method IN ('cash', 'bank_transfer')),
  cash_movement_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'cancelled')),
  due_at timestamptz,
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 240),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, warehouse_id) REFERENCES warehouses(store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (store_id, product_id) REFERENCES products(store_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS pos_hardware_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  station_name text NOT NULL CHECK (length(station_name) BETWEEN 1 AND 60),
  printer_type text NOT NULL DEFAULT 'escpos_80mm' CHECK (printer_type IN ('escpos_80mm', 'escpos_58mm', 'browser_print')),
  printer_target text NOT NULL DEFAULT 'USB001' CHECK (length(printer_target) <= 80),
  open_drawer_on_cash boolean NOT NULL DEFAULT true,
  scanner_mode text NOT NULL DEFAULT 'hid_keyboard' CHECK (scanner_mode IN ('hid_keyboard', 'camera')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, station_name)
);

CREATE TABLE IF NOT EXISTS bank_credit_webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'vietqr_bank' CHECK (length(provider) BETWEEN 1 AND 40),
  bank_tx_id text NOT NULL CHECK (length(bank_tx_id) BETWEEN 1 AND 80),
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  transfer_content text NOT NULL DEFAULT '' CHECK (length(transfer_content) <= 240),
  matched_order_id uuid,
  status text NOT NULL CHECK (status IN ('unmatched', 'matched', 'duplicate')),
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, bank_tx_id)
);

CREATE TABLE IF NOT EXISTS card_terminal_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  terminal_id text NOT NULL CHECK (length(terminal_id) BETWEEN 1 AND 40),
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  auth_code text NOT NULL CHECK (length(auth_code) BETWEEN 1 AND 40),
  card_brand text NOT NULL DEFAULT 'VISA' CHECK (length(card_brand) <= 20),
  last4 text NOT NULL DEFAULT '0000' CHECK (length(last4) = 4),
  status text NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'declined')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, order_id) REFERENCES orders(store_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS channel_inbound_webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  channel_code text NOT NULL CHECK (length(channel_code) BETWEEN 1 AND 40),
  external_order_id text NOT NULL CHECK (length(external_order_id) BETWEEN 1 AND 80),
  status text NOT NULL CHECK (status IN ('ingested', 'duplicate', 'unmapped_sku')),
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, channel_code, external_order_id)
);

CREATE TABLE IF NOT EXISTS lodging_ota_webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  ota_channel text NOT NULL CHECK (length(ota_channel) BETWEEN 1 AND 40),
  ota_booking_ref text NOT NULL CHECK (length(ota_booking_ref) BETWEEN 1 AND 80),
  reservation_id uuid,
  status text NOT NULL CHECK (status IN ('synced', 'duplicate', 'cancelled')),
  commission_bps int NOT NULL DEFAULT 0 CHECK (commission_bps BETWEEN 0 AND 10000),
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, ota_channel, ota_booking_ref)
);

ALTER TABLE einvoice_documents DROP CONSTRAINT IF EXISTS einvoice_documents_tax_authority_status_check;
ALTER TABLE einvoice_documents
  ADD COLUMN IF NOT EXISTS xml_payload text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gdt_lookup_code text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS provider_name text NOT NULL DEFAULT 'slink_mtt_local',
  ADD COLUMN IF NOT EXISTS transmitted_at timestamptz,
  ADD CONSTRAINT einvoice_documents_tax_authority_status_check
    CHECK (tax_authority_status IN ('draft_pos', 'signed_local_mtt', 'pending_gdt', 'transmitted_sandbox'));

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY[
    'retail_holds_alterations',
    'pos_hardware_profiles',
    'bank_credit_webhooks',
    'card_terminal_intents',
    'channel_inbound_webhooks',
    'lodging_ota_webhooks'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid)) WITH CHECK (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid))', tab);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON retail_holds_alterations, pos_hardware_profiles, bank_credit_webhooks, card_terminal_intents, channel_inbound_webhooks, lodging_ota_webhooks FROM slink_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON retail_holds_alterations, pos_hardware_profiles, bank_credit_webhooks, card_terminal_intents, channel_inbound_webhooks, lodging_ota_webhooks TO slink_app;
    GRANT UPDATE (xml_payload, gdt_lookup_code, provider_name, transmitted_at, tax_authority_status) ON einvoice_documents TO slink_app;
  END IF;
END $$;
