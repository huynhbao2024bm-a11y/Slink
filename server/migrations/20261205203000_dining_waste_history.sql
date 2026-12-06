CREATE INDEX audit_dining_waste_by_warehouse_idx
  ON audit_events (store_id, (metadata->>'warehouseId'), occurred_at DESC, id DESC)
  WHERE action='dining.waste_recorded';
