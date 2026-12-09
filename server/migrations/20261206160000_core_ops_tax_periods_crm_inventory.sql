CREATE TABLE IF NOT EXISTS finance_period_locks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  period_month text NOT NULL CHECK (period_month ~ '^20\d{2}-(0[1-9]|1[0-2])$'),
  locked boolean NOT NULL DEFAULT true,
  locked_by uuid REFERENCES users(id) ON DELETE SET NULL,
  locked_at timestamptz NOT NULL DEFAULT now(),
  reopen_reason text NOT NULL DEFAULT '' CHECK (length(reopen_reason) <= 240),
  reopened_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reopened_at timestamptz,
  UNIQUE (store_id, period_month)
);

CREATE TABLE IF NOT EXISTS finance_budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  period_month text NOT NULL CHECK (period_month ~ '^20\d{2}-(0[1-9]|1[0-2])$'),
  scope_name text NOT NULL CHECK (length(scope_name) BETWEEN 1 AND 60),
  revenue_target_vnd bigint NOT NULL CHECK (revenue_target_vnd >= 0),
  expense_budget_vnd bigint NOT NULL CHECK (expense_budget_vnd >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, period_month, scope_name)
);

CREATE TABLE IF NOT EXISTS reconciliation_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  source_kind text NOT NULL CHECK (source_kind IN ('bank_qr', 'card', 'cod_shipper', 'ota', 'food_app', 'marketplace')),
  reference text NOT NULL CHECK (length(reference) BETWEEN 1 AND 60),
  expected_vnd bigint NOT NULL CHECK (expected_vnd >= 0),
  matched_vnd bigint NOT NULL CHECK (matched_vnd >= 0),
  fee_vnd bigint NOT NULL DEFAULT 0 CHECK (fee_vnd >= 0),
  discrepancy_vnd bigint NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'matched', 'discrepancy')),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 240),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, source_kind, reference)
);

CREATE TABLE IF NOT EXISTS einvoice_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  doc_kind text NOT NULL DEFAULT 'issue' CHECK (doc_kind IN ('issue', 'adjust', 'replace')),
  parent_einvoice_id uuid REFERENCES einvoice_documents(id) ON DELETE SET NULL,
  template_code text NOT NULL DEFAULT '1C26TAA',
  serial_code text NOT NULL DEFAULT 'K26MTT',
  invoice_number text NOT NULL CHECK (length(invoice_number) BETWEEN 1 AND 30),
  subtotal_vnd bigint NOT NULL CHECK (subtotal_vnd >= 0),
  tax_vnd bigint NOT NULL DEFAULT 0 CHECK (tax_vnd >= 0),
  total_vnd bigint NOT NULL CHECK (total_vnd >= 0),
  tax_authority_status text NOT NULL DEFAULT 'signed_local_mtt' CHECK (tax_authority_status IN ('draft_pos', 'signed_local_mtt', 'pending_gdt')),
  buyer_tax_code text NOT NULL DEFAULT '' CHECK (length(buyer_tax_code) <= 30),
  buyer_name text NOT NULL DEFAULT '' CHECK (length(buyer_name) <= 120),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 240),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, order_id) REFERENCES orders(store_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS product_extra_barcodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  barcode text NOT NULL CHECK (length(barcode) BETWEEN 1 AND 64),
  label text NOT NULL DEFAULT '' CHECK (length(label) <= 40),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, barcode),
  FOREIGN KEY (store_id, product_id) REFERENCES products(store_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS inventory_bins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL,
  product_id uuid NOT NULL,
  bin_code text NOT NULL CHECK (length(bin_code) BETWEEN 1 AND 40),
  quantity numeric(14,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, warehouse_id, product_id, bin_code),
  FOREIGN KEY (store_id, warehouse_id) REFERENCES warehouses(store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (store_id, product_id) REFERENCES products(store_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS gift_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  customer_id uuid,
  card_code text NOT NULL CHECK (length(card_code) BETWEEN 3 AND 40),
  initial_vnd bigint NOT NULL CHECK (initial_vnd > 0 AND initial_vnd <= 999999999999),
  balance_vnd bigint NOT NULL CHECK (balance_vnd >= 0 AND balance_vnd <= initial_vnd),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'exhausted', 'frozen')),
  expires_at date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, card_code),
  FOREIGN KEY (store_id, customer_id) REFERENCES customers(store_id, id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS crm_interactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('care', 'complaint', 'callback', 'b2b_lead')),
  stage text NOT NULL DEFAULT 'new' CHECK (stage IN ('new', 'contacted', 'qualified', 'won', 'lost', 'resolved')),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 120),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 300),
  due_at timestamptz,
  assigned_to text NOT NULL DEFAULT '' CHECK (length(assigned_to) <= 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  FOREIGN KEY (store_id, customer_id) REFERENCES customers(store_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS retail_unlinked_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  customer_id uuid,
  warehouse_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity int NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  refund_vnd bigint NOT NULL CHECK (refund_vnd >= 0),
  method text NOT NULL DEFAULT 'cash' CHECK (method IN ('cash', 'bank_transfer', 'store_credit')),
  condition_grade text NOT NULL DEFAULT 'good' CHECK (condition_grade IN ('good', 'dirty', 'damaged')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 2 AND 240),
  cash_movement_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, warehouse_id) REFERENCES warehouses(store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (store_id, product_id) REFERENCES products(store_id, id) ON DELETE RESTRICT
);

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS marketing_consent boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS marketing_consent_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS anonymized_at timestamptz;

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS tax_rate_bps int NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 5000),
  ADD COLUMN IF NOT EXISTS tax_inclusive boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS season_tag text NOT NULL DEFAULT '' CHECK (length(season_tag) <= 40),
  ADD COLUMN IF NOT EXISTS collection_name text NOT NULL DEFAULT '' CHECK (length(collection_name) <= 60),
  ADD COLUMN IF NOT EXISTS brand_name text NOT NULL DEFAULT '' CHECK (length(brand_name) <= 60);

ALTER TABLE product_batches
  ADD COLUMN IF NOT EXISTS quarantined boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS quarantine_reason text NOT NULL DEFAULT '' CHECK (length(quarantine_reason) <= 200);

ALTER TABLE returns
  ADD COLUMN IF NOT EXISTS condition_grade text NOT NULL DEFAULT 'good' CHECK (condition_grade IN ('good', 'dirty', 'damaged')),
  ADD COLUMN IF NOT EXISTS quarantine_warehouse_id uuid,
  ADD COLUMN IF NOT EXISTS no_receipt boolean NOT NULL DEFAULT false;

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY[
    'finance_period_locks',
    'finance_budgets',
    'reconciliation_batches',
    'einvoice_documents',
    'product_extra_barcodes',
    'inventory_bins',
    'gift_cards',
    'crm_interactions',
    'retail_unlinked_returns'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid)) WITH CHECK (store_id = (SELECT NULLIF(current_setting(''app.store_id'', true), '''')::uuid))', tab);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON finance_period_locks, finance_budgets, reconciliation_batches, einvoice_documents, product_extra_barcodes, inventory_bins, gift_cards, crm_interactions, retail_unlinked_returns FROM slink_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON finance_period_locks, finance_budgets, reconciliation_batches, einvoice_documents, product_extra_barcodes, inventory_bins, gift_cards, crm_interactions, retail_unlinked_returns TO slink_app;
    GRANT UPDATE (marketing_consent, marketing_consent_updated_at, anonymized_at) ON customers TO slink_app;
    GRANT UPDATE (tax_rate_bps, tax_inclusive, season_tag, collection_name, brand_name) ON products TO slink_app;
    GRANT UPDATE (quarantined, quarantine_reason) ON product_batches TO slink_app;
    GRANT UPDATE (condition_grade, quarantine_warehouse_id, no_receipt) ON returns TO slink_app;
  END IF;
END $$;
