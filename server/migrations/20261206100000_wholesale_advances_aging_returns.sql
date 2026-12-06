ALTER TABLE wholesale_quotes
  ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365);

ALTER TABLE wholesale_orders
  ADD COLUMN IF NOT EXISTS due_date date;

CREATE TABLE wholesale_customer_advances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  quote_id uuid,
  submission_id uuid NOT NULL,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0 AND amount_vnd <= 999999999999),
  applied_vnd bigint NOT NULL DEFAULT 0 CHECK (applied_vnd >= 0),
  refunded_vnd bigint NOT NULL DEFAULT 0 CHECK (refunded_vnd >= 0),
  method text NOT NULL CHECK (method IN ('cash', 'bank_transfer', 'bank_qr', 'card', 'other')),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 240),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partial', 'settled', 'refunded')),
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (applied_vnd + refunded_vnd <= amount_vnd),
  UNIQUE (store_id, id),
  UNIQUE (store_id, submission_id),
  FOREIGN KEY (store_id, customer_id) REFERENCES customers(store_id, id),
  FOREIGN KEY (store_id, quote_id) REFERENCES wholesale_quotes(store_id, id)
);

CREATE INDEX wholesale_advances_customer_idx ON wholesale_customer_advances (store_id, customer_id, created_at DESC);

CREATE TABLE wholesale_advance_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  advance_id uuid NOT NULL,
  sale_order_id uuid NOT NULL,
  submission_id uuid NOT NULL,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  applied_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  applied_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, id),
  UNIQUE (store_id, submission_id),
  FOREIGN KEY (store_id, advance_id) REFERENCES wholesale_customer_advances(store_id, id),
  FOREIGN KEY (store_id, sale_order_id) REFERENCES orders(store_id, id)
);

CREATE TABLE wholesale_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  wholesale_order_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  sale_order_id uuid NOT NULL,
  submission_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 2 AND 240),
  total_refund_vnd bigint NOT NULL CHECK (total_refund_vnd > 0),
  refund_method text NOT NULL DEFAULT 'credit' CHECK (refund_method IN ('credit', 'cash', 'bank_transfer')),
  cash_refund_vnd bigint NOT NULL DEFAULT 0 CHECK (cash_refund_vnd >= 0),
  credit_applied_vnd bigint NOT NULL DEFAULT 0 CHECK (credit_applied_vnd >= 0),
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, id),
  UNIQUE (store_id, submission_id),
  FOREIGN KEY (store_id, wholesale_order_id) REFERENCES wholesale_orders(store_id, id),
  FOREIGN KEY (store_id, delivery_id) REFERENCES wholesale_deliveries(store_id, id),
  FOREIGN KEY (store_id, sale_order_id) REFERENCES orders(store_id, id)
);

CREATE TABLE wholesale_return_lines (
  store_id uuid NOT NULL,
  wholesale_return_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  unit_vnd bigint NOT NULL CHECK (unit_vnd >= 0),
  line_refund_vnd bigint NOT NULL CHECK (line_refund_vnd >= 0),
  PRIMARY KEY (store_id, wholesale_return_id, product_id),
  FOREIGN KEY (store_id, wholesale_return_id) REFERENCES wholesale_returns(store_id, id),
  FOREIGN KEY (store_id, product_id) REFERENCES products(store_id, id)
);

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['wholesale_customer_advances', 'wholesale_advance_applications', 'wholesale_returns', 'wholesale_return_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (store_id=(SELECT NULLIF(current_setting(''app.store_id'',true),'''')::uuid)) WITH CHECK (store_id=(SELECT NULLIF(current_setting(''app.store_id'',true),'''')::uuid))', tab);
  END LOOP;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'slink_app') THEN
    REVOKE ALL ON wholesale_customer_advances, wholesale_advance_applications, wholesale_returns, wholesale_return_lines FROM slink_app;
    GRANT SELECT, INSERT ON wholesale_customer_advances, wholesale_advance_applications, wholesale_returns, wholesale_return_lines TO slink_app;
    GRANT UPDATE(applied_vnd, refunded_vnd, status) ON wholesale_customer_advances TO slink_app;
  END IF;
END $$;
