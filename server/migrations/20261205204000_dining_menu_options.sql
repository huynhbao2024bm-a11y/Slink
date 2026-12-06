ALTER TABLE products
  ADD COLUMN dining_menu jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(dining_menu)='array'),
  ADD COLUMN dining_menu_version integer NOT NULL DEFAULT 0 CHECK(dining_menu_version>=0);
ALTER TABLE dining_service_lines
  ADD COLUMN menu_snapshot jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(menu_snapshot)='object');
