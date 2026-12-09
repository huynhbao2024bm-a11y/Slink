CREATE TABLE wholesale_quotes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 warehouse_id uuid NOT NULL,
 reference text NOT NULL CHECK(length(reference) BETWEEN 1 AND 40),
 valid_until date NOT NULL,
 submission_id uuid NOT NULL,
 issued_at timestamptz NOT NULL DEFAULT now(),
 state text NOT NULL DEFAULT 'issued' CHECK(state IN ('issued','converted','cancelled')),
 note text NOT NULL DEFAULT '' CHECK(length(note)<=240),
 UNIQUE(store_id,id), UNIQUE(store_id,reference), UNIQUE(store_id,submission_id),
 FOREIGN KEY(store_id,customer_id) REFERENCES customers(store_id,id),
 FOREIGN KEY(store_id,warehouse_id) REFERENCES warehouses(store_id,id)
);
CREATE INDEX wholesale_quotes_recent ON wholesale_quotes(store_id,issued_at DESC,id);
CREATE TABLE wholesale_quote_lines (
 store_id uuid NOT NULL,
 quote_id uuid NOT NULL,
 product_id uuid NOT NULL,
 product_name text NOT NULL,
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 1000000),
 unit_vnd bigint NOT NULL CHECK(unit_vnd BETWEEN 0 AND 999999999999),
 PRIMARY KEY(store_id,quote_id,product_id),
 FOREIGN KEY(store_id,quote_id) REFERENCES wholesale_quotes(store_id,id),
 FOREIGN KEY(store_id,product_id) REFERENCES products(store_id,id)
);
CREATE TABLE wholesale_orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id uuid NOT NULL,
 quote_id uuid NOT NULL,
 state text NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','partial','delivered','cancelled')),
 created_at timestamptz NOT NULL DEFAULT now(),
 cancel_reason text NOT NULL DEFAULT '' CHECK(length(cancel_reason)<=240),
 UNIQUE(store_id,id), UNIQUE(store_id,quote_id),
 FOREIGN KEY(store_id,quote_id) REFERENCES wholesale_quotes(store_id,id)
);
CREATE TABLE wholesale_deliveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id uuid NOT NULL,
 wholesale_order_id uuid NOT NULL,
 sale_order_id uuid NOT NULL,
 reference text NOT NULL CHECK(length(reference) BETWEEN 1 AND 40),
 delivered_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(store_id,id), UNIQUE(store_id,wholesale_order_id,reference), UNIQUE(store_id,sale_order_id),
 FOREIGN KEY(store_id,wholesale_order_id) REFERENCES wholesale_orders(store_id,id),
 FOREIGN KEY(store_id,sale_order_id) REFERENCES orders(store_id,id)
);
CREATE TABLE wholesale_delivery_lines (
 store_id uuid NOT NULL,
 delivery_id uuid NOT NULL,
 product_id uuid NOT NULL,
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 1000000),
 PRIMARY KEY(store_id,delivery_id,product_id),
 FOREIGN KEY(store_id,delivery_id) REFERENCES wholesale_deliveries(store_id,id),
 FOREIGN KEY(store_id,product_id) REFERENCES products(store_id,id)
);
DO $$
DECLARE tab text;
BEGIN
 FOREACH tab IN ARRAY ARRAY['wholesale_quotes','wholesale_quote_lines','wholesale_orders','wholesale_deliveries','wholesale_delivery_lines'] LOOP
   EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
   EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
   EXECUTE format('CREATE POLICY tenant_scope ON %I USING (store_id=(SELECT NULLIF(current_setting(''app.store_id'',true),'''')::uuid)) WITH CHECK (store_id=(SELECT NULLIF(current_setting(''app.store_id'',true),'''')::uuid))',tab);
 END LOOP;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='slink_app') THEN
   REVOKE ALL ON wholesale_quotes,wholesale_quote_lines,wholesale_orders,wholesale_deliveries,wholesale_delivery_lines FROM slink_app;
   GRANT SELECT,INSERT ON wholesale_quotes,wholesale_quote_lines,wholesale_orders,wholesale_deliveries,wholesale_delivery_lines TO slink_app;
   GRANT UPDATE(state) ON wholesale_quotes TO slink_app;
   GRANT UPDATE(state,cancel_reason) ON wholesale_orders TO slink_app;
 END IF;
END $$;
