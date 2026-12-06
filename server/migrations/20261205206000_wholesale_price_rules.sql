ALTER TABLE products
  ADD COLUMN wholesale_pricing jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(wholesale_pricing)='object'),
  ADD COLUMN wholesale_pricing_version integer NOT NULL DEFAULT 0 CHECK(wholesale_pricing_version>=0);
ALTER TABLE wholesale_quote_lines
  ADD COLUMN pricing_snapshot jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(pricing_snapshot)='object');
