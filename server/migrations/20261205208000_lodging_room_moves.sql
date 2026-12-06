-- One stay can have historical nights in other rooms after moving. Independently
-- enforce each tenant reference and only one room per stay/night.
ALTER TABLE lodging_room_nights
 DROP CONSTRAINT lodging_room_nights_store_id_reservation_id_room_id_fkey,
 ADD CONSTRAINT lodging_room_nights_stay_fk FOREIGN KEY(store_id,reservation_id) REFERENCES lodging_reservations(store_id,id),
 ADD CONSTRAINT lodging_room_nights_room_fk FOREIGN KEY(store_id,room_id) REFERENCES lodging_rooms(store_id,id),
 ADD CONSTRAINT lodging_room_nights_one_room_per_stay UNIQUE(store_id,reservation_id,night);
CREATE UNIQUE INDEX lodging_room_move_submission_idx
 ON audit_events(store_id,(metadata->>'submissionId')) WHERE action='lodging.room_moved';
