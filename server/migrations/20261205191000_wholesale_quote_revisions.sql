ALTER TABLE wholesale_quotes
  DROP CONSTRAINT wholesale_quotes_state_check,
  ADD CONSTRAINT wholesale_quotes_state_check
    CHECK(state IN ('issued','converted','cancelled','superseded')),
  ADD COLUMN previous_quote_id uuid,
  ADD CONSTRAINT wholesale_quote_previous_fk
    FOREIGN KEY (store_id,previous_quote_id) REFERENCES wholesale_quotes(store_id,id),
  ADD CONSTRAINT wholesale_quote_one_successor UNIQUE(store_id,previous_quote_id),
  ADD CONSTRAINT wholesale_quote_not_self CHECK(previous_quote_id IS NULL OR previous_quote_id<>id);
