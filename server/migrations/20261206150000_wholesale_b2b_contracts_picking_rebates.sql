CREATE TABLE IF NOT EXISTS wholesale_buyers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  buyer_name text NOT NULL CHECK (length(buyer_name) BETWEEN 1 AND 80),
  buyer_phone text NOT NULL DEFAULT '' CHECK (length(buyer_phone) <= 30),
  delivery_location text NOT NULL CHECK (length(delivery_location) BETWEEN 1 AND 200),
  sales_route text NOT NULL DEFAULT '' CHECK (length(sales_route) <= 60),
  sales_rep_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, customer_id) REFERENCES customers(store_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS wholesale_blanket_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  contract_code text NOT NULL CHECK (length(contract_code) BETWEEN 1 AND 40),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  valid_from date NOT NULL,
  valid_to date NOT NULL CHECK (valid_to >= valid_from),
  committed_vnd bigint NOT NULL CHECK (committed_vnd > 0 AND committed_vnd <= 999999999999),
  called_off_vnd bigint NOT NULL DEFAULT 0 CHECK (called_off_vnd >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, contract_code),
  FOREIGN KEY (store_id, customer_id) REFERENCES customers(store_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS wholesale_rebate_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  customer_group text NOT NULL DEFAULT 'all' CHECK (customer_group IN ('all', 'agency', 'wholesale')),
  min_revenue_vnd bigint NOT NULL CHECK (min_revenue_vnd >= 0),
  rebate_bps int NOT NULL CHECK (rebate_bps BETWEEN 0 AND 5000),
  commission_bps int NOT NULL DEFAULT 0 CHECK (commission_bps BETWEEN 0 AND 5000),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE wholesale_orders
  ADD COLUMN IF NOT EXISTS picking_status text NOT NULL DEFAULT 'pending' CHECK (picking_status IN ('pending', 'picking', 'packed', 'handed_over')),
  ADD COLUMN IF NOT EXISTS billing_basis text NOT NULL DEFAULT 'delivered' CHECK (billing_basis IN ('ordered', 'delivered')),
  ADD COLUMN IF NOT EXISTS dropship_supplier_id uuid,
  ADD COLUMN IF NOT EXISTS price_override_approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS price_override_reason text NOT NULL DEFAULT '' CHECK (length(price_override_reason) <= 240),
  ADD COLUMN IF NOT EXISTS contract_id uuid REFERENCES wholesale_blanket_contracts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sales_route text NOT NULL DEFAULT '' CHECK (length(sales_route) <= 60),
  ADD COLUMN IF NOT EXISTS sales_rep_user_id uuid REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE wholesale_deliveries
  ADD COLUMN IF NOT EXISTS warehouse_id uuid,
  ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'delivered' CHECK (delivery_status IN ('dispatched', 'delivered', 'failed_retry', 'returned')),
  ADD COLUMN IF NOT EXISTS delivery_address text NOT NULL DEFAULT '' CHECK (length(delivery_address) <= 200),
  ADD COLUMN IF NOT EXISTS failed_reason text NOT NULL DEFAULT '' CHECK (length(failed_reason) <= 240);

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['wholesale_buyers', 'wholesale_blanket_contracts', 'wholesale_rebate_rules'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid)) WITH CHECK (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid))', tab);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON wholesale_buyers, wholesale_blanket_contracts, wholesale_rebate_rules FROM slink_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON wholesale_buyers, wholesale_blanket_contracts, wholesale_rebate_rules TO slink_app;
    GRANT UPDATE (picking_status, billing_basis, dropship_supplier_id, price_override_approved_by, price_override_reason, contract_id, sales_route, sales_rep_user_id) ON wholesale_orders TO slink_app;
    GRANT UPDATE (warehouse_id, delivery_status, delivery_address, failed_reason) ON wholesale_deliveries TO slink_app;
  END IF;
END $$;
