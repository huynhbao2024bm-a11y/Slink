-- No retroactive repricing. Existing products retain their recorded unit cost
-- until the first receipt reconciles remaining units and the new invoice.
ALTER TABLE products
  ADD COLUMN cost_basis_vnd numeric(40,0),
  ADD COLUMN cost_basis_qty numeric(25,3),
  ADD CONSTRAINT products_cost_basis_pair CHECK (
    (cost_basis_vnd IS NULL AND cost_basis_qty IS NULL) OR
    (cost_basis_vnd IS NOT NULL AND cost_basis_vnd >= 0 AND cost_basis_qty IS NOT NULL AND cost_basis_qty > 0)
  );

ALTER TABLE orders
  ADD COLUMN ghn_status_at timestamptz,
  ADD COLUMN ghn_fee_at timestamptz;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    GRANT SELECT (cost_basis_vnd, cost_basis_qty), UPDATE (cost_basis_vnd, cost_basis_qty) ON products TO slink_app;
    GRANT SELECT (ghn_status_at, ghn_fee_at), UPDATE (ghn_status_at, ghn_fee_at) ON orders TO slink_app;
  END IF;
END $$;
