ALTER TABLE lodging_reservations
  ADD COLUMN checked_in_day date,
  ADD COLUMN checked_out_day date,
  ADD CONSTRAINT lodging_stay_dates_order CHECK(checked_out_day IS NULL OR
    (checked_in_day IS NOT NULL AND checked_out_day >= checked_in_day));

ALTER TABLE lodging_reservations ADD CONSTRAINT lodging_reservation_stable_id UNIQUE(store_id,id);

CREATE TABLE lodging_folio_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('night','service','deposit','settlement','refund')),
  business_day date NOT NULL,
  amount_vnd bigint NOT NULL CHECK(amount_vnd BETWEEN 0 AND 999999999999),
  description text NOT NULL CHECK(length(description) BETWEEN 1 AND 160),
  method text CHECK(method IN ('cash','bank_transfer')),
  cash_movement_id uuid,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(store_id,id),
  UNIQUE(store_id,cash_movement_id),
  FOREIGN KEY(store_id,reservation_id) REFERENCES lodging_reservations(store_id,id),
  FOREIGN KEY(store_id,cash_movement_id) REFERENCES cash_movements(store_id,id),
  CHECK (
    (kind='night' AND method IS NULL AND cash_movement_id IS NULL)
    OR (kind='service' AND amount_vnd>0 AND method IS NULL AND cash_movement_id IS NULL)
    OR (kind IN ('deposit','settlement','refund') AND amount_vnd>0 AND method IS NOT NULL AND cash_movement_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX lodging_one_charge_per_night
  ON lodging_folio_entries(store_id,reservation_id,business_day) WHERE kind='night';
CREATE INDEX lodging_folio_stay_history ON lodging_folio_entries(store_id,reservation_id,created_at,id);
CREATE INDEX lodging_folio_business_date ON lodging_folio_entries(store_id,business_day,kind);
CREATE TRIGGER lodging_folio_append_only BEFORE UPDATE OR DELETE ON lodging_folio_entries
  FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();

ALTER TABLE lodging_folio_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE lodging_folio_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON lodging_folio_entries
  USING(store_id=(SELECT NULLIF(current_setting('app.store_id',true),'')::uuid))
  WITH CHECK(store_id=(SELECT NULLIF(current_setting('app.store_id',true),'')::uuid));
DO $$ BEGIN
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='slink_app') THEN
    REVOKE ALL ON lodging_folio_entries FROM slink_app;
    GRANT SELECT,INSERT ON lodging_folio_entries TO slink_app;
    GRANT UPDATE(checked_in_day,checked_out_day) ON lodging_reservations TO slink_app;
  END IF;
END $$;
