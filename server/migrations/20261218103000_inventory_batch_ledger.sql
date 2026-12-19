-- The movement is immutable. Keep the exact batch split on the same row.
-- Older servers still deduct in JS until the new release takes over.
ALTER TABLE public.inventory_movements
  ADD COLUMN selected_batch_id uuid,
  ADD COLUMN batch_allocations jsonb CHECK (jsonb_typeof(batch_allocations) = 'array');

CREATE FUNCTION public.slink_apply_batch_movement() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  v_day date;
  v_available numeric;
  v_remaining numeric := abs(NEW.quantity_delta);
  v_skip numeric := 0;
  v_take numeric;
  v_lot record;
  v_count integer;
  v_source uuid;
  v_source_parts jsonb;
  v_part jsonb;
  v_received uuid;
  v_parts jsonb := '[]'::jsonb;
BEGIN
  IF current_setting('app.batch_ledger', true) IS DISTINCT FROM '1' THEN RETURN NEW; END IF;
  SELECT (now() AT TIME ZONE s.timezone)::date INTO v_day
  FROM products p JOIN stores s ON s.id = p.store_id
  WHERE p.store_id = NEW.store_id AND p.id = NEW.product_id AND p.batch_tracked;
  IF NOT FOUND THEN
    IF NEW.selected_batch_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SLB01'; END IF;
    RETURN NEW;
  END IF;

  -- The inventory balance was locked by the posting operation. Lock lots in
  -- deterministic order and re-evaluate eligibility under the same transaction.
  IF NEW.quantity_delta < 0 THEN
    SELECT coalesce(sum(quantity), 0), count(*) INTO v_available, v_count
      FROM product_batches WHERE store_id = NEW.store_id AND product_id = NEW.product_id
        AND warehouse_id = NEW.warehouse_id AND quantity > 0;
    IF v_available > NEW.quantity_after + v_remaining THEN
      RAISE EXCEPTION USING ERRCODE = 'SLB02';
    END IF;
    IF NEW.movement_type NOT IN ('sale','transfer_out') AND NEW.selected_batch_id IS NULL THEN
      -- A stock count or supplier return can consume unassigned stock. Never
      -- silently guess which of several lots was lost or sent back.
      v_remaining := greatest(0, v_available - NEW.quantity_after);
      IF v_remaining = 0 THEN RETURN NEW; END IF;
      IF v_count > 1 AND NEW.quantity_after > 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'SLB03';
      END IF;
    END IF;
    FOR v_lot IN
      SELECT id, batch_code, expiry_date, quantity, quarantined
      FROM product_batches WHERE store_id = NEW.store_id AND product_id = NEW.product_id
        AND warehouse_id = NEW.warehouse_id AND quantity > 0
        AND (NEW.selected_batch_id IS NULL OR id = NEW.selected_batch_id)
        AND (NEW.movement_type NOT IN ('sale','transfer_out') OR
             (NOT quarantined AND (expiry_date IS NULL OR expiry_date >= v_day)))
      ORDER BY expiry_date ASC NULLS LAST, received_at, id FOR UPDATE
    LOOP
      v_take := least(v_remaining, v_lot.quantity);
      UPDATE product_batches SET quantity = quantity - v_take, updated_at = now()
        WHERE store_id = NEW.store_id AND id = v_lot.id;
      v_parts := v_parts || jsonb_build_array(jsonb_build_object(
        'id', v_lot.id, 'code', v_lot.batch_code, 'expiry', v_lot.expiry_date, 'quantity', v_take::text));
      v_remaining := v_remaining - v_take;
      EXIT WHEN v_remaining = 0;
    END LOOP;
    IF v_remaining > 0 THEN
      IF NEW.selected_batch_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SLB01'; END IF;
      RAISE EXCEPTION USING ERRCODE = 'SLB04';
    END IF;
  ELSIF NEW.source_type = 'stock_adjustment' AND NEW.selected_batch_id IS NOT NULL THEN
    UPDATE product_batches SET quantity = quantity + v_remaining, updated_at = now()
      WHERE store_id = NEW.store_id AND product_id = NEW.product_id
        AND warehouse_id = NEW.warehouse_id AND id = NEW.selected_batch_id
      RETURNING id, batch_code, expiry_date INTO v_lot;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SLB01'; END IF;
    v_parts := jsonb_build_array(jsonb_build_object(
      'id', v_lot.id, 'code', v_lot.batch_code, 'expiry', v_lot.expiry_date, 'quantity', v_remaining::text));
  ELSIF NEW.source_type = 'batch' THEN
    SELECT id, batch_code, expiry_date INTO STRICT v_lot FROM product_batches
      WHERE store_id = NEW.store_id AND product_id = NEW.product_id AND warehouse_id = NEW.warehouse_id AND id = NEW.source_id;
    v_parts := jsonb_build_array(jsonb_build_object(
      'id', v_lot.id, 'code', v_lot.batch_code, 'expiry', v_lot.expiry_date, 'quantity', v_remaining::text));
  ELSIF NEW.movement_type = 'transfer_in' OR NEW.source_type IN ('return','order_void') THEN
    IF NEW.movement_type = 'transfer_in' THEN
      SELECT batch_allocations INTO v_source_parts FROM inventory_movements
        WHERE store_id = NEW.store_id AND source_type = NEW.source_type AND source_id = NEW.source_id
          AND product_id = NEW.product_id AND movement_type = 'transfer_out';
      SELECT coalesce(sum(quantity_delta), 0) INTO v_skip FROM inventory_movements
        WHERE store_id = NEW.store_id AND source_type = NEW.source_type AND source_id = NEW.source_id
          AND product_id = NEW.product_id AND movement_type = 'transfer_in';
    ELSE
      v_source := NEW.source_id;
      IF NEW.source_type = 'return' THEN
        SELECT order_id INTO v_source FROM returns WHERE store_id = NEW.store_id AND id = NEW.source_id;
      END IF;
      SELECT batch_allocations, -quantity_delta INTO v_source_parts, v_available FROM inventory_movements
        WHERE store_id = NEW.store_id AND source_type = 'order' AND source_id = v_source
          AND product_id = NEW.product_id AND movement_type = 'sale';
      -- A partial return spanning several possible lots needs physical identification.
      IF jsonb_array_length(v_source_parts) > 1 AND v_remaining <> v_available THEN RETURN NEW; END IF;
    END IF;
    -- Old sales and transfers have no reliable split. Leave them unassigned.
    IF v_source_parts IS NULL THEN RETURN NEW; END IF;
    FOR v_part IN SELECT value FROM jsonb_array_elements(v_source_parts) LOOP
      v_available := (v_part->>'quantity')::numeric;
      IF v_skip >= v_available THEN v_skip := v_skip - v_available; CONTINUE; END IF;
      v_take := least(v_remaining, v_available - v_skip);
      v_skip := 0;
      INSERT INTO product_batches AS b
        (store_id, product_id, warehouse_id, batch_code, expiry_date, quantity, created_by, quarantined, quarantine_reason)
      SELECT NEW.store_id, NEW.product_id, NEW.warehouse_id, v_part->>'code', (v_part->>'expiry')::date,
        v_take, NEW.actor_user_id, coalesce(src.quarantined, true),
        CASE WHEN src.id IS NULL THEN 'Cần kiểm tra lại lô gốc' ELSE src.quarantine_reason END
      FROM (SELECT 1) seed LEFT JOIN product_batches src
        ON src.store_id = NEW.store_id AND src.id = (v_part->>'id')::uuid AND src.product_id = NEW.product_id
      WHERE true
      ON CONFLICT (store_id, product_id, warehouse_id, lower(batch_code)) DO UPDATE
        SET quantity = b.quantity + EXCLUDED.quantity, updated_at = now(),
            quarantined = b.quarantined OR EXCLUDED.quarantined,
            quarantine_reason = CASE WHEN b.quarantined THEN b.quarantine_reason ELSE EXCLUDED.quarantine_reason END
        WHERE b.expiry_date IS NOT DISTINCT FROM EXCLUDED.expiry_date
      RETURNING id INTO v_received;
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SLB05'; END IF;
      v_parts := v_parts || jsonb_build_array(v_part || jsonb_build_object('id', v_received, 'quantity', v_take::text));
      v_remaining := v_remaining - v_take;
      EXIT WHEN v_remaining = 0;
    END LOOP;
    IF v_remaining > 0 THEN RAISE EXCEPTION USING ERRCODE = 'SLB02'; END IF;
  ELSE
    -- Receipts without a lot are waiting for assignment, never sold as undated stock.
    RETURN NEW;
  END IF;
  NEW.batch_allocations := v_parts;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.slink_apply_batch_movement() FROM PUBLIC;
CREATE TRIGGER slink_inventory_batch_posting BEFORE INSERT ON public.inventory_movements
  FOR EACH ROW EXECUTE FUNCTION public.slink_apply_batch_movement();
