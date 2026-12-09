CREATE UNIQUE INDEX lodging_night_close_store_day_idx
 ON audit_events(store_id,(metadata->>'businessDay')) WHERE action='lodging.business_day_closed';
