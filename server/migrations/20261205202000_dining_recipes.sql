ALTER TABLE products
  ADD COLUMN dining_recipe jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(dining_recipe)='array'),
  ADD COLUMN dining_recipe_version integer NOT NULL DEFAULT 0 CHECK(dining_recipe_version>=0);
ALTER TABLE dining_service_lines
  ADD COLUMN recipe_snapshot jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(recipe_snapshot)='array'),
  ADD COLUMN recipe_version integer NOT NULL DEFAULT 0 CHECK(recipe_version>=0);
