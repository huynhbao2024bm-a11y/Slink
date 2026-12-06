-- Locked business-model onboarding & extended store metadata (2026-12-06)

ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS workflow_locked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS workflow_locked_at timestamptz,
  ADD COLUMN IF NOT EXISTS workflow_features jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS business_scale text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS tax_code text NOT NULL DEFAULT '';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slink_app') THEN
    GRANT UPDATE (
      name, phone, address, receipt_footer, version, updated_at,
      business_profile, onboarding_completed_at,
      workflow_model, workflow_dining, workflow_lodging, workflow_version,
      workflow_locked, workflow_locked_at, workflow_features,
      business_scale, tax_code
    ) ON stores TO slink_app;
  END IF;
END $$;
