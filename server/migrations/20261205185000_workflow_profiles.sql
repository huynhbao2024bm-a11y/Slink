ALTER TABLE stores
  ADD COLUMN workflow_model text NOT NULL DEFAULT 'general'
    CHECK(workflow_model IN ('general','cafe','restaurant','hotel','fashion','wholesale','warehouse')),
  ADD COLUMN workflow_dining boolean NOT NULL DEFAULT false,
  ADD COLUMN workflow_lodging boolean NOT NULL DEFAULT false,
  ADD COLUMN workflow_version int NOT NULL DEFAULT 1 CHECK(workflow_version>0);
