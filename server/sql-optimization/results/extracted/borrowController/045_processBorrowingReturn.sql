SELECT id, tracking_type FROM inventory WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE
